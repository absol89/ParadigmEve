import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { prependPath } from '../env.js';
import {
  bashExe, cmdExe, gitExe, gitSha, isProjectShell, npmCli, npmSha,
  powershellExe, projectArguments, projectInput, shellExecutable
} from './windows-project-command.js';
import { childEnv, terminateProcessTree } from '../exec.js';
import type { PreparedUnsandboxedProgram, UnsandboxedProgramBackend } from './contained-program-runtime.js';

const MAX_BYTES = 12_000_000;
const MAX_FILE_BYTES = 2_000_000;
const MAX_LOG_BYTES = 96_000;
const DEFAULT_TIMEOUT_MS = 14_000;
const APPROVAL_TTL_MS = 120_000;

export interface UnsandboxedNodeOptions {
  executable?: string;
  executableSha256?: string;
  runAsNode?: boolean;
  supervisor?: { path: string; sha256: string };
  timeoutMs?: number;
}

interface UnsandboxedGrant {
  args: readonly string[];
  preview: PreparedUnsandboxedProgram['preview'];
  until: number;
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function inside(root: string, candidate: string, allowRoot = false): boolean {
  if (allowRoot && samePath(root, candidate)) return true;
  const relative = path.relative(root, candidate);
  return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex').toUpperCase();
}

function validateRelativeName(value: string): string {
  if (typeof value !== 'string' || !value || value.length >= 180 ||
      !/^[a-z0-9_][a-z0-9_./ -]*$/i.test(value) || path.posix.normalize(value) !== value) {
    throw new Error('Expected explicit normalized project-relative filename');
  }
  for (const segment of value.split('/')) {
    if (segment === '.' || segment === '..' || segment.endsWith('.') || segment.endsWith(' ') ||
        /^(aux|prn|con|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(segment)) {
      throw new Error('Reserved path component');
    }
  }
  return value;
}

async function resolveCanonicalRegularFile(target: string): Promise<{ real: string; sha256: string }> {
  const st = await lstat(target);
  if (!st.isFile() || st.isSymbolicLink()) throw new Error('Expected a canonical regular file');
  if (target === gitExe) {
    const aliases = ['git-receive-pack.exe', 'git-upload-archive.exe', 'git-upload-pack.exe'];
    const image = await lstat(target, { bigint: true });
    if (image.nlink !== 4n || !image.ino) throw new Error('Unexpected Git image links');
    for (const alias of aliases) {
      const link = await lstat(path.join(path.dirname(target), alias), { bigint: true });
      if (!link.isFile() || link.dev !== image.dev || link.ino !== image.ino) throw new Error('Unexpected Git installation');
    }
  } else if (target === powershellExe || target === cmdExe) {
    if (st.nlink < 1) throw new Error('Missing system image identity');
  } else if (st.nlink !== 1) throw new Error('Unexpected hard links');
  const real = await realpath(target);
  if (!samePath(real, path.resolve(target))) throw new Error('Canonical path mismatch');
  const bytes = await readFile(real);
  return { real, sha256: sha256Hex(bytes) };
}

async function resolveNodeExecutable(options?: UnsandboxedNodeOptions): Promise<{
  executable: string;
  executableIdentity: string;
  runAsNode: boolean;
}> {
  if (options?.executable) {
    const verified = await resolveCanonicalRegularFile(path.resolve(options.executable));
    const expected = options.executableSha256?.toUpperCase();
    if ((options.supervisor && !expected) || (expected && verified.sha256 !== expected)) {
      throw new Error('Pinned executable mismatch');
    }
    return {
      executable: verified.real,
      executableIdentity: expected ?? verified.sha256,
      runAsNode: options.runAsNode === true
    };
  }
  throw new Error('A verified Node executable is required');
}

function runDirectProcess(
  executable: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  timeoutMs: number, receiptNonce?: string, build = false
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const supervised = receiptNonce !== undefined;
    const child = spawn(executable, [...args], {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: [supervised ? 'pipe' : 'ignore', 'pipe', 'pipe']
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let bytes = 0;
    let stopReason: string | null = null;
    const halt = (reason: string) => {
      stopReason ??= reason;
      if (!supervised && child.pid !== undefined) void terminateProcessTree(child.pid, true);
      try { child.kill(); } catch { undefined; }
    };
    child.stdin?.on('error', () => halt('Windows host guard input failed'));
    if (receiptNonce) child.stdin?.write(receiptNonce, 'ascii');
    const timer = setTimeout(() => halt('Program deadline exceeded'), timeoutMs);
    const onAbort = () => halt('Program cancelled');
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });

    const collect = (list: Buffer[]) => (chunk: Buffer) => {
      bytes += chunk.length;
      if (build) {
        const tail = Buffer.concat([...list, chunk]);
        list.splice(0, list.length, tail.subarray(-MAX_LOG_BYTES));
      } else if (bytes > MAX_LOG_BYTES) halt('Program exceeded output limit');
      else list.push(chunk);
    };
    child.stdout?.on('data', collect(out));
    child.stderr?.on('data', collect(err));
    child.once('error', () => {
      cleanup();
      reject(new Error('Unsandboxed program failed to start'));
    });
    child.once('close', (code, exitSignal) => {
      cleanup();
      if (stopReason || exitSignal || code === null) {
        reject(new Error(stopReason ?? 'Unsandboxed program interrupted'));
      } else {
        const stderr = Buffer.concat(err).toString('utf8');
        if (receiptNonce) {
          try {
            resolve({ ...parseWindowsHostGuardReceipt(code, stderr, receiptNonce), stdout: Buffer.concat(out).toString('utf8') });
          } catch (error) { reject(error); }
        } else {
          resolve({ exitCode: code, stdout: Buffer.concat(out).toString('utf8'), stderr });
        }
      }
    });
  });
}

export function parseWindowsHostGuardReceipt(guardCode: number, stderr: string, nonce: string): { exitCode: number; stderr: string } {
  const start = stderr.lastIndexOf('\nEVE_HOST_JOB_DONE:' + nonce + ':');
  const trailer = start < 0 ? null : /^\nEVE_HOST_JOB_DONE:[a-f0-9]{32}:(\d{1,10})\r?\n$/.exec(stderr.slice(start));
  const exitCode = Number(trailer?.[1]);
  if (guardCode !== 0 || !trailer || trailer[0].length !== stderr.length - start || exitCode > 0xffffffff) {
    throw new Error('The Windows host guard did not confirm completion');
  }
  return { exitCode, stderr: stderr.slice(0, start) };
}

export async function createUnsandboxedNodeBackend(options?: UnsandboxedNodeOptions): Promise<UnsandboxedProgramBackend> {
  const { executable, executableIdentity, runAsNode } = await resolveNodeExecutable(options);
  async function verifyProjectTool(git: boolean) {
    const file = await resolveCanonicalRegularFile(git ? gitExe : npmCli);
    if (file.sha256 !== (git ? gitSha : npmSha)) throw new Error('Project tool pin mismatch');
  }
  const grants = new WeakMap<object, UnsandboxedGrant>();

  async function prepare(
    command: Parameters<UnsandboxedProgramBackend['prepare']>[0]
  ): Promise<PreparedUnsandboxedProgram> {
    command.signal.throwIfAborted();
    const root = await realpath(command.approvedRoot);
    const selected = await realpath(command.cwd);
    if (!samePath(root, path.resolve(command.approvedRoot)) ||
        !samePath(selected, path.resolve(command.cwd)) ||
        !inside(root, selected, !!command.project)) {
      throw new Error('Approved root must contain selected cwd');
    }
    if (!Array.isArray(command.files) || (!isProjectShell(command.project) && command.files.length < 1) || command.files.length > 48 ||
        !Array.isArray(command.argv) || command.argv.length < 1 || command.argv.length > 32) {
      throw new Error('Malformed input lists');
    }
    for (const token of command.argv) {
      if (typeof token !== 'string' || token.length > 2048 || /[\x00-\x1f]/.test(token)) {
        throw new Error('Invalid literal argv token');
      }
    }
    let args: string[];
    const names = [...command.files];
    let shellSha: string | undefined;
    if (isProjectShell(command.project)) {
      if (!options?.supervisor || runAsNode || names.length) throw new Error('Invalid shell request');
      args = projectArguments(command.project, command.argv);
      shellSha = (await resolveCanonicalRegularFile(shellExecutable(command.project))).sha256;
    } else if (command.project) {
      if (!options?.supervisor || runAsNode || names.length !== 1 || names[0] !== projectInput(command.project)) {
        throw new Error('Project command requires a supervised launch and exact project input');
      }
      args = projectArguments(command.project, command.argv);
      await verifyProjectTool(command.project === 'git');
    } else {
      const script = validateRelativeName(command.argv[0]!);
      if (!/\.(?:mjs|cjs|js)$/i.test(script)) throw new Error('Node entry must be an explicit input script');
      names.forEach(validateRelativeName);
      if (new Set(names.map(name => name.toLowerCase())).size !== names.length || !names.includes(script)) {
        throw new Error('Missing explicit entry or duplicate input');
      }
      args = [path.join(selected, script), ...command.argv.slice(1)];
    }

    const digests: Array<{ relativePath: string; sha256: string }> = [];
    let totalBytes = 0;
    for (const name of names) {
      command.signal.throwIfAborted();
      const target = path.join(selected, name);
      if (!inside(selected, target)) throw new Error('Input outside selected cwd');
      const st = await lstat(target);
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > MAX_FILE_BYTES) {
        throw new Error('Invalid or oversized input file');
      }
      const real = await realpath(target);
      if (!samePath(real, path.resolve(target)) || !inside(selected, real)) {
        throw new Error('Canonical path mismatch');
      }
      const data = await readFile(real);
      if (command.project === 'npm') {
        const scripts = JSON.parse(data.toString('utf8'))?.scripts;
        if (typeof scripts?.[command.argv[1]!] !== 'string') throw new Error('Missing local package script');
      }
      totalBytes += data.length;
      if (totalBytes > MAX_BYTES) throw new Error('Input files exceed total cap');
      digests.push(Object.freeze({ relativePath: name, sha256: sha256Hex(data) }));
    }

    const binding = Object.freeze({});
    const preview: PreparedUnsandboxedProgram['preview'] = Object.freeze({
      ...(shellSha ? { shellSha } : {}),
      program: command.project ?? 'node',
      argv: Object.freeze([...command.argv]),
      approvedRoot: root,
      cwd: selected,
      inputDigests: Object.freeze(digests),
      originalWrites: true
    });
    grants.set(binding, {
      args: Object.freeze(args),
      preview,
      until: Date.now() + APPROVAL_TTL_MS
    });
    return { binding, preview };
  }

  async function discard(binding: object): Promise<void> {
    grants.delete(binding);
  }

  async function dispatch(
    binding: object,
    dispatchOptions: { signal: AbortSignal; beforeLaunch: () => Promise<boolean> }
  ): Promise<{ staging: 'direct'; exitCode: number; stdout: string; stderr: string; originalWrites: true }> {
    const entry = grants.get(binding);
    if (!entry) throw new Error('Unknown or consumed launch binding');
    grants.delete(binding);
    dispatchOptions.signal.throwIfAborted();
    if (Date.now() > entry.until) throw new Error('Staged approval expired');

    const program = entry.preview.program;
    const git = program === 'git';
    const shell = isProjectShell(program);
    const build = shell || program === 'npm';
    const timeoutMs = build ? 3_600_000 : options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (shell) {
      if (!entry.preview.shellSha ||
          (await resolveCanonicalRegularFile(shellExecutable(program))).sha256 !== entry.preview.shellSha) {
        throw new Error('Shell changed before launch');
      }
    } else if (program !== 'node') await verifyProjectTool(git);
    const verifiedExecutable = await resolveCanonicalRegularFile(executable);
    if (verifiedExecutable.sha256 !== executableIdentity) {
      throw new Error('Pinned executable mismatch');
    }
    const currentRoot = await realpath(entry.preview.approvedRoot);
    const currentCwd = await realpath(entry.preview.cwd);
    if (!samePath(currentRoot, entry.preview.approvedRoot) ||
        !samePath(currentCwd, entry.preview.cwd) ||
        !inside(currentRoot, currentCwd, program !== 'node')) {
      throw new Error('Approved directory changed before launch');
    }
    for (const digest of entry.preview.inputDigests) {
      dispatchOptions.signal.throwIfAborted();
      const target = path.join(currentCwd, digest.relativePath);
      if (!inside(currentCwd, target)) throw new Error('Input outside selected cwd');
      const verified = await resolveCanonicalRegularFile(target);
      if (!inside(currentCwd, verified.real) || verified.sha256 !== digest.sha256) {
        throw new Error('Input file changed before launch');
      }
    }

    const allowed = await dispatchOptions.beforeLaunch();
    if (allowed !== true || Date.now() > entry.until) throw new Error('Live scope revoked or expired before launch');
    dispatchOptions.signal.throwIfAborted();

    const supervisor = options?.supervisor;
    const env = supervisor
      ? Object.fromEntries(Object.entries(childEnv()).filter(([name]) =>
        /^(?:SystemRoot|SystemDrive|windir|TEMP|TMP|USERPROFILE|PATH|PATHEXT|COMSPEC)$/i.test(name)))
      : childEnv(runAsNode ? { ELECTRON_RUN_AS_NODE: '1' } : undefined);
    if (supervisor) {
      const current = await resolveCanonicalRegularFile(supervisor.path);
      if (current.sha256.toLowerCase() !== supervisor.sha256.toLowerCase() ||
          !await dispatchOptions.beforeLaunch() || Date.now() > entry.until) {
        throw new Error('Windows host guard changed or approval expired');
      }
    }
    dispatchOptions.signal.throwIfAborted();
    const launchArgs = supervisor ? [
      shell ? shellExecutable(program) : git ? gitExe : executable, currentCwd, String(timeoutMs),
      shell ? entry.preview.shellSha! : git ? gitSha : executableIdentity,
      program === 'node' ? String(entry.preview.inputDigests.length) : program + '-v1',
      ...entry.preview.inputDigests.flatMap(digest => [path.join(currentCwd, digest.relativePath), digest.sha256]),
      ...(program === 'npm' ? [npmSha] : []), ...entry.args
    ] : entry.args;
    if (program === 'bash') {
      prependPath(env, String.raw`C:\Program Files\PowerShell\7`);
      prependPath(env, path.dirname(bashExe));
      prependPath(env, path.dirname(gitExe));
      prependPath(env, path.dirname(executable));
      env.GIT_TERMINAL_PROMPT = '0';
    } else if (!shell && program !== 'node') {
      env.GIT_TERMINAL_PROMPT = '0';
      env.GIT_CONFIG_NOSYSTEM = '1';
      env.GIT_CONFIG_GLOBAL = 'NUL';
      if (build) {
        env.npm_config_workspaces = 'false';
        env.npm_config_prefix = currentCwd;
      }
    }
    const result = await runDirectProcess(supervisor?.path ?? executable, launchArgs,
      supervisor ? path.dirname(supervisor.path) : currentCwd, env,
      dispatchOptions.signal, supervisor ? timeoutMs + 3000 : timeoutMs, supervisor ? randomBytes(16).toString('hex') : undefined, build);
    return { ...result, staging: 'direct', originalWrites: true };
  }

  return Object.freeze({
    mode: 'unsandboxed',
    executable,
    executableIdentity,
    policyFingerprint: 'windows-unsandboxed-node-project-v3',
    prepare,
    dispatch,
    discard
  });
}
