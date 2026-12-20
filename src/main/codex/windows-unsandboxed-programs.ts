import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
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
  scriptPath: string;
  preview: PreparedUnsandboxedProgram['preview'];
  until: number;
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function inside(root: string, candidate: string): boolean {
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
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) throw new Error('Expected a canonical regular file');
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
  timeoutMs: number, receiptNonce?: string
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
      if (bytes > MAX_LOG_BYTES) halt('Program exceeded output limit');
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
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const grants = new WeakMap<object, UnsandboxedGrant>();

  async function prepare(
    command: Parameters<UnsandboxedProgramBackend['prepare']>[0]
  ): Promise<PreparedUnsandboxedProgram> {
    command.signal.throwIfAborted();
    const root = await realpath(command.approvedRoot);
    const selected = await realpath(command.cwd);
    if (!samePath(root, path.resolve(command.approvedRoot)) ||
        !samePath(selected, path.resolve(command.cwd)) ||
        !inside(root, selected)) {
      throw new Error('Approved root must contain selected cwd');
    }
    if (!Array.isArray(command.files) || command.files.length < 1 || command.files.length > 48 ||
        !Array.isArray(command.argv) || command.argv.length < 1 || command.argv.length > 32) {
      throw new Error('Malformed input lists');
    }
    for (const token of command.argv) {
      if (typeof token !== 'string' || token.length > 2048 || /[\x00-\x1f]/.test(token)) {
        throw new Error('Invalid literal argv token');
      }
    }
    const entryToken = command.argv[0];
    if (entryToken === undefined) throw new Error('Missing entry script');
    const script = validateRelativeName(entryToken);
    if (!/\.(?:mjs|cjs|js)$/i.test(script)) {
      throw new Error('Node entry must be an explicit input script');
    }
    const names = command.files.map(validateRelativeName);
    if (new Set(names.map(name => name.toLowerCase())).size !== names.length || !names.includes(script)) {
      throw new Error('Missing explicit entry or duplicate input');
    }

    const digests: Array<{ relativePath: string; sha256: string }> = [];
    let totalBytes = 0;
    for (const name of names) {
      command.signal.throwIfAborted();
      const target = path.join(selected, name);
      if (!inside(selected, target)) throw new Error('Input outside selected cwd');
      const st = await lstat(target);
      if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_FILE_BYTES) {
        throw new Error('Invalid or oversized input file');
      }
      const real = await realpath(target);
      if (!samePath(real, path.resolve(target)) || !inside(selected, real)) {
        throw new Error('Canonical path mismatch');
      }
      const data = await readFile(real);
      totalBytes += data.length;
      if (totalBytes > MAX_BYTES) throw new Error('Input files exceed total cap');
      digests.push(Object.freeze({ relativePath: name, sha256: sha256Hex(data) }));
    }

    const binding = Object.freeze({});
    const preview: PreparedUnsandboxedProgram['preview'] = Object.freeze({
      program: 'node',
      argv: Object.freeze([...command.argv]),
      approvedRoot: root,
      cwd: selected,
      inputDigests: Object.freeze(digests),
      originalWrites: true
    });
    grants.set(binding, {
      scriptPath: path.join(selected, script),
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

    const verifiedExecutable = await resolveCanonicalRegularFile(executable);
    if (verifiedExecutable.sha256 !== executableIdentity) {
      throw new Error('Pinned executable mismatch');
    }
    const currentRoot = await realpath(entry.preview.approvedRoot);
    const currentCwd = await realpath(entry.preview.cwd);
    if (!samePath(currentRoot, entry.preview.approvedRoot) ||
        !samePath(currentCwd, entry.preview.cwd) ||
        !inside(currentRoot, currentCwd)) {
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
    const scriptArgs = [entry.scriptPath, ...entry.preview.argv.slice(1)];
    const launchArgs = supervisor ? [
      executable, currentCwd, String(timeoutMs), executableIdentity, String(entry.preview.inputDigests.length),
      ...entry.preview.inputDigests.flatMap(digest => [path.join(currentCwd, digest.relativePath), digest.sha256]), ...scriptArgs
    ] : scriptArgs;
    const result = await runDirectProcess(supervisor?.path ?? executable, launchArgs,
      supervisor ? path.dirname(supervisor.path) : currentCwd, env,
      dispatchOptions.signal, supervisor ? timeoutMs + 3000 : timeoutMs, supervisor ? randomBytes(16).toString('hex') : undefined);
    return { ...result, staging: 'direct', originalWrites: true };
  }

  return Object.freeze({
    mode: 'unsandboxed',
    executable,
    executableIdentity,
    policyFingerprint: 'windows-unsandboxed-user-node-v1',
    prepare,
    dispatch,
    discard
  });
}
