import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, open, readFile, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PROVIDER_CLI_MODEL_PATTERN,cliEffortSupported,type ProviderCliEffort } from '../shared/agent-backends.js';
import { assertLinuxFileTrust } from './antigravity-cli-integrity.js';

const execFileAsync = promisify(execFile);

export const PROVIDER_CLI_IDS = ['codex', 'claude'] as const;
export type ProviderCliId = (typeof PROVIDER_CLI_IDS)[number];
export const PROVIDER_CLI_LABELS: Record<ProviderCliId, string> = { codex: 'Codex CLI', claude: 'Claude Code' };

export const PROVIDER_CLI_MAX_PROMPT = 24_000;
export const CLAUDE_READ_ONLY_TOOLS = 'Read,Grep,Glob';
const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{7,79}$/;

interface Publisher {
  windows: ReadonlySet<string>;
  mac: ReadonlySet<string>;
}

const PUBLISHERS: Record<ProviderCliId, Publisher> = {
  codex: { windows: new Set(['openai opco, llc']), mac: new Set(['OpenAI OpCo, LLC', 'OpenAI, L.L.C.']) },
  claude: { windows: new Set(['anthropic, pbc']), mac: new Set(['Anthropic, PBC']) }
};

export interface CandidateEnvironment {
  platform: NodeJS.Platform;
  arch: string;
  home: string;
  appData?: string;
  npmPrefix?: string;
}

function liveEnvironment(): CandidateEnvironment {
  return {
    platform: process.platform,
    arch: process.arch,
    home: os.homedir(),
    ...(process.env.APPDATA ? { appData: process.env.APPDATA } : {}),
    ...(process.env.npm_config_prefix ? { npmPrefix: process.env.npm_config_prefix } : {})
  };
}

const CODEX_TRIPLES: Record<string, string> = {
  'linux-x64': 'x86_64-unknown-linux-musl', 'linux-arm64': 'aarch64-unknown-linux-musl',
  'darwin-x64': 'x86_64-apple-darwin', 'darwin-arm64': 'aarch64-apple-darwin',
  'win32-x64': 'x86_64-pc-windows-msvc', 'win32-arm64': 'aarch64-pc-windows-msvc'
};

function npmGlobalRoots(env: CandidateEnvironment): string[] {
  const join = env.platform === 'win32' ? path.win32.join : path.posix.join;
  const roots: string[] = [];
  if (env.platform === 'win32') {
    if (env.appData) roots.push(join(env.appData, 'npm', 'node_modules'));
    if (env.npmPrefix) roots.push(join(env.npmPrefix, 'node_modules'));
  } else {
    if (env.npmPrefix) roots.push(join(env.npmPrefix, 'lib', 'node_modules'));
    roots.push(join(env.home, '.npm-global', 'lib', 'node_modules'), join(env.home, '.local', 'lib', 'node_modules'));
    if (env.platform === 'darwin') roots.push('/opt/homebrew/lib/node_modules');
    roots.push('/usr/local/lib/node_modules', '/usr/lib/node_modules');
  }
  return [...new Set(roots)];
}

export function providerCliCandidates(provider: ProviderCliId, env: CandidateEnvironment = liveEnvironment()): string[] {
  const win = env.platform === 'win32';
  const join = win ? path.win32.join : path.posix.join;
  const exe = (name: string) => win ? name + '.exe' : name;
  if (provider === 'claude') {
    const list = [join(env.home, '.local', 'bin', exe('claude'))];
    if (!win) {
      if (env.platform === 'darwin') list.push('/opt/homebrew/bin/claude');
      list.push('/usr/local/bin/claude');
    }
    for (const root of npmGlobalRoots(env)) list.push(join(root, '@anthropic-ai', 'claude-code', 'bin', exe('claude')));
    return list;
  }
  const triple = CODEX_TRIPLES[`${env.platform}-${env.arch}`];
  const list: string[] = [];
  if (triple) {
    const platformPackage = `codex-${env.platform}-${env.arch}`;
    for (const root of npmGlobalRoots(env)) {
      list.push(
        join(root, '@openai', 'codex', 'node_modules', '@openai', platformPackage, 'vendor', triple, 'bin', exe('codex')),
        join(root, '@openai', platformPackage, 'vendor', triple, 'bin', exe('codex')),
        join(root, '@openai', 'codex', 'vendor', triple, 'bin', exe('codex'))
      );
    }
  }
  if (env.platform === 'darwin') list.push('/opt/homebrew/bin/codex');
  if (!win) list.push('/usr/local/bin/codex');
  return list;
}

export function isNativeExecutableHeader(header: Buffer, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') return header.length >= 2 && header[0] === 0x4d && header[1] === 0x5a;
  if (platform === 'linux') return header.length >= 4 && header.readUInt32BE(0) === 0x7f454c46;
  if (platform === 'darwin') {
    if (header.length < 4) return false;
    const magic = header.readUInt32BE(0);
    return [0xfeedfacf, 0xcffaedfe, 0xfeedface, 0xcefaedfe, 0xcafebabe, 0xbebafeca].includes(magic);
  }
  return false;
}

export function subjectFields(subject: string): Map<string, string> {
  const fields = new Map<string, string>();
  const pattern = /\s*([A-Za-z0-9.]+)=("(?:[^"]|"")*"|[^,]*)\s*(?:,|$)/g;
  for (const match of subject.matchAll(pattern)) {
    const key = match[1]!.toUpperCase();
    const raw = match[2]!.trim();
    const value = raw.startsWith('"') ? raw.slice(1, -1).replace(/""/g, '"') : raw;
    if (!fields.has(key)) fields.set(key, value.trim().toLowerCase());
  }
  return fields;
}

export function assertWindowsPublisher(provider: ProviderCliId, inspection: { status: string; subject: string }): void {
  const fields = subjectFields(inspection.subject);
  const expected = PUBLISHERS[provider].windows;
  if (inspection.status !== 'Valid' || !expected.has(fields.get('CN') ?? '') || !expected.has(fields.get('O') ?? '')) {
    throw new Error('PROVIDER_CLI_SIGNATURE_NOT_VERIFIED');
  }
}

export function assertMacPublisher(provider: ProviderCliId, codesignDetails: string): void {
  const team = /^TeamIdentifier=(\S+)$/m.exec(codesignDetails)?.[1];
  const authority = /^Authority=Developer ID Application: (.+) \(([A-Z0-9]{10})\)$/m.exec(codesignDetails);
  if (!team || !authority || authority[2] !== team || !PUBLISHERS[provider].mac.has(authority[1]!)) {
    throw new Error('PROVIDER_CLI_SIGNATURE_NOT_VERIFIED');
  }
}

async function windowsSignature(executable: string): Promise<{ status: string; subject: string }> {
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!systemRoot || !path.win32.isAbsolute(systemRoot)) throw new Error('PROVIDER_CLI_TRUST_CHECK_UNAVAILABLE');
  const powershell = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = [
    "$ErrorActionPreference='Stop'",
    '$signature=Get-AuthenticodeSignature -LiteralPath $env:EVE_CLI_SIGNATURE_TARGET',
    '$subject=if($signature.SignerCertificate){$signature.SignerCertificate.Subject}else{""}',
    '@{status=[string]$signature.Status;subject=$subject}|ConvertTo-Json -Compress'
  ].join(';');
  try {
    const { stdout } = await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: 15_000, maxBuffer: 8_192,
      env: { SystemRoot: systemRoot, WINDIR: systemRoot, EVE_CLI_SIGNATURE_TARGET: executable }
    });
    const parsed: unknown = JSON.parse(stdout.trim());
    if (!parsed || typeof parsed !== 'object' || typeof (parsed as { status?: unknown }).status !== 'string' ||
        typeof (parsed as { subject?: unknown }).subject !== 'string') throw new Error('invalid');
    return parsed as { status: string; subject: string };
  } catch {
    throw new Error('PROVIDER_CLI_TRUST_CHECK_FAILED');
  }
}

async function macSignature(executable: string): Promise<string> {
  try {
    await execFileAsync('/usr/bin/codesign', ['--verify', '--strict', executable], { timeout: 15_000, maxBuffer: 16_384 });
    const { stderr } = await execFileAsync('/usr/bin/codesign', ['-dv', '--verbose=2', executable], { timeout: 15_000, maxBuffer: 65_536 });
    return stderr;
  } catch {
    throw new Error('PROVIDER_CLI_SIGNATURE_NOT_VERIFIED');
  }
}

export interface VerifiedProviderCli {
  provider: ProviderCliId;
  executable: string;
  sha256: string;
  trust: 'authenticode' | 'developer-id' | 'owner-only-file';
}

export async function verifyProviderCli(provider: ProviderCliId, candidate: string,
    platform: NodeJS.Platform = process.platform): Promise<VerifiedProviderCli> {
  if (platform !== 'win32' && platform !== 'darwin' && platform !== 'linux') throw new Error('PROVIDER_CLI_PLATFORM_UNSUPPORTED');
  if (!path.isAbsolute(candidate)) throw new Error('PROVIDER_CLI_ABSOLUTE_PATH_REQUIRED');
  const link = await lstat(candidate).catch(() => null);
  if (!link) throw new Error('PROVIDER_CLI_NOT_INSTALLED');
  const executable = await realpath(candidate).catch(() => null);
  if (!executable) throw new Error('PROVIDER_CLI_NOT_INSTALLED');
  if (platform === 'win32' && (link.isSymbolicLink() ||
      path.win32.normalize(executable).toLowerCase() !== path.win32.normalize(candidate).toLowerCase())) {
    throw new Error('PROVIDER_CLI_REPARSE_PATH_UNTRUSTED');
  }
  const info = await stat(executable);
  if (!info.isFile() || info.size === 0) throw new Error('PROVIDER_CLI_NOT_INSTALLED');
  const handle = await open(executable, 'r');
  try {
    const header = Buffer.alloc(4);
    await handle.read(header, 0, 4, 0);
    if (!isNativeExecutableHeader(header, platform)) throw new Error('PROVIDER_CLI_NOT_NATIVE');
  } finally {
    await handle.close();
  }
  let trust: VerifiedProviderCli['trust'];
  if (platform === 'win32') {
    assertWindowsPublisher(provider, await windowsSignature(executable));
    trust = 'authenticode';
  } else if (platform === 'darwin') {
    assertMacPublisher(provider, await macSignature(executable));
    trust = 'developer-id';
  } else {
    try { assertLinuxFileTrust(info, process.getuid?.() ?? -1); }
    catch { throw new Error('PROVIDER_CLI_LINUX_FILE_TRUST_FAILED'); }
    trust = 'owner-only-file';
  }
  return { provider, executable, sha256: createHash('sha256').update(await readFile(executable)).digest('hex'), trust };
}

export interface DiscoveryResult {
  verified: VerifiedProviderCli | null;
  rejected: { path: string; reason: string }[];
}

export async function discoverProviderCli(provider: ProviderCliId,
    candidates: readonly string[] = providerCliCandidates(provider)): Promise<DiscoveryResult> {
  const rejected: DiscoveryResult['rejected'] = [];
  for (const candidate of candidates) {
    try {
      return { verified: await verifyProviderCli(provider, candidate), rejected };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'PROVIDER_CLI_UNVERIFIED';
      if (reason !== 'PROVIDER_CLI_NOT_INSTALLED') rejected.push({ path: candidate, reason });
    }
  }
  return { verified: null, rejected };
}

export interface ProviderRunPlan {
  provider: ProviderCliId;
  model: string;
  resumeSessionId: string | null;
  maxTurns: number;
  reasoningEffort?:ProviderCliEffort;
}

export function providerRunArguments(plan: ProviderRunPlan): string[] {
  if (!PROVIDER_CLI_MODEL_PATTERN.test(plan.model)) throw new Error('PROVIDER_CLI_MODEL_INVALID');
  if (plan.resumeSessionId !== null && !SESSION_ID_PATTERN.test(plan.resumeSessionId)) {
    throw new Error('PROVIDER_CLI_SESSION_INVALID');
  }
  if(plan.reasoningEffort!==undefined && !cliEffortSupported(plan.provider,plan.reasoningEffort))
    throw new Error('PROVIDER_CLI_EFFORT_INVALID: select an effort accepted by the configured CLI; no silent fallback.');
  const effort=plan.reasoningEffort;
  if (plan.provider === 'codex') {
    const option=effort?['-c','model_reasoning_effort='+JSON.stringify(effort)]:[];
    return plan.resumeSessionId
      ? ['exec', 'resume', '--json', '--skip-git-repo-check', '--ignore-user-config',
          '-c', 'sandbox_mode="read-only"', '--model', plan.model, ...option,plan.resumeSessionId, '-']
      : ['exec', '--json', '--sandbox', 'read-only', '--skip-git-repo-check', '--ignore-user-config',
          '--model', plan.model, ...option,'-'];
  }
  if (!Number.isInteger(plan.maxTurns) || plan.maxTurns < 1 || plan.maxTurns > 40) throw new Error('PROVIDER_CLI_TURNS_INVALID');
  return ['-p', '--model', plan.model, '--output-format', 'json', '--tools', CLAUDE_READ_ONLY_TOOLS,
    '--strict-mcp-config', '--disable-slash-commands', '--max-turns', String(plan.maxTurns),...(effort?['--effort',effort]:[]),
    ...(plan.resumeSessionId ? ['--resume', plan.resumeSessionId] : [])];
}

export interface ProviderRunOutcome {
  ok: boolean;
  sessionId: string | null;
  answer: string | null;
  observedModels: string[];
  observedEfforts?:ProviderCliEffort[];
  costUsd: number | null;
  usage: Record<string, number> | null;
  error: string | null;
}

const clip = (text: string, max: number) => text.length > max ? text.slice(0, max) + '…' : text;

function numbers(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value).filter((entry): entry is [string, number] =>
    typeof entry[1] === 'number' && Number.isFinite(entry[1]));
  return entries.length ? Object.fromEntries(entries) : null;
}

export function parseClaudeResult(stdout: string, exitCode: number): ProviderRunOutcome {
  let parsed: Record<string, unknown> | null = null;
  try {
    const value: unknown = JSON.parse(stdout.trim());
    if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value as Record<string, unknown>;
  } catch {}
  if (!parsed || parsed.type !== 'result') {
    return { ok: false, sessionId: null, answer: null, observedModels: [], costUsd: null, usage: null,
      error: `Claude Code exited ${exitCode} without a JSON result.` };
  }
  const sessionId = typeof parsed.session_id === 'string' && SESSION_ID_PATTERN.test(parsed.session_id) ? parsed.session_id : null;
  const answer = typeof parsed.result === 'string' ? parsed.result : null;
  const modelUsage = parsed.modelUsage && typeof parsed.modelUsage === 'object' && !Array.isArray(parsed.modelUsage)
    ? Object.keys(parsed.modelUsage).filter(model => PROVIDER_CLI_MODEL_PATTERN.test(model)) : [];
  const isError = parsed.is_error !== false;
  return {
    ok: exitCode === 0 && !isError && sessionId !== null,
    sessionId,
    answer,
    observedModels: modelUsage,
    ...(cliEffortSupported('claude',parsed.effort)?{observedEfforts:[parsed.effort]}:{}),
    costUsd: typeof parsed.total_cost_usd === 'number' && Number.isFinite(parsed.total_cost_usd) ? parsed.total_cost_usd : null,
    usage: numbers(parsed.usage),
    error: isError ? clip(String(parsed.subtype ?? parsed.terminal_reason ?? answer ?? 'error'), 600) : null
  };
}

export function parseCodexEvents(stdout: string, exitCode: number): ProviderRunOutcome {
  let sessionId: string | null = null;
  let answer: string | null = null;
  let usage: Record<string, number> | null = null;
  let completed = false;
  let error: string | null = null;
  const models = new Set<string>();
  const efforts = new Set<ProviderCliEffort>();
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue;
    let event: Record<string, unknown>;
    try { event = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (event.type === 'thread.started' && typeof event.thread_id === 'string' && SESSION_ID_PATTERN.test(event.thread_id)) {
      sessionId = event.thread_id;
    }
    if (typeof event.model === 'string' && PROVIDER_CLI_MODEL_PATTERN.test(event.model)) models.add(event.model);
    if((event.type==='thread.started'||event.type==='turn.completed') && cliEffortSupported('codex',event.reasoning_effort))
      efforts.add(event.reasoning_effort);
    const item = event.item as Record<string, unknown> | undefined;
    if (event.type === 'item.completed' && item?.type === 'agent_message' && typeof item.text === 'string') answer = item.text;
    if (event.type === 'turn.completed') { completed = true; usage = numbers(event.usage); }
    if (event.type === 'turn.failed' || event.type === 'error') {
      const detail = (event.error as { message?: unknown } | undefined)?.message ?? event.message;
      error = clip(typeof detail === 'string' ? detail : 'Codex reported an error.', 600);
    }
  }
  const ok = exitCode === 0 && completed && error === null && sessionId !== null;
  return { ok, sessionId, answer, observedModels: [...models], ...(efforts.size?{observedEfforts:[...efforts]}:{}),costUsd: null, usage,
    error: ok ? null : error ?? `Codex exited ${exitCode} without a completed turn.` };
}

export function providerSignInArguments(provider: ProviderCliId): string[] {
  return provider === 'codex' ? ['login'] : ['auth', 'login'];
}

export function providerStatusArguments(provider: ProviderCliId): { version: string[]; login: string[] } {
  return provider === 'codex'
    ? { version: ['--version'], login: ['login', 'status'] }
    : { version: ['--version'], login: ['auth', 'status'] };
}

export function summarizeLogin(provider: ProviderCliId, stdout: string, stderr: string, exitCode: number):
    { loggedIn: boolean | null; method: string | null; detail: string } {
  const text = (stdout.trim() || stderr.trim()).replace(/[^\s@]+@[^\s@]+/g, '<email>');
  if (provider === 'claude') {
    try {
      const value = JSON.parse(stdout.trim()) as Record<string, unknown>;
      if (typeof value.loggedIn === 'boolean') {
        const method = typeof value.authMethod === 'string' ? value.authMethod : null;
        const apiProvider = typeof value.apiProvider === 'string' ? value.apiProvider : null;
        return { loggedIn: value.loggedIn, method, detail: [method, apiProvider].filter(Boolean).join(' · ') || (value.loggedIn ? 'logged in' : 'not logged in') };
      }
    } catch {}
  }
  const loggedIn = exitCode === 0 && /logged in/i.test(text) && !/not logged in/i.test(text) ? true
    : /not logged in|logged out|no credentials/i.test(text) ? false : null;
  const method = /chatgpt/i.test(text) ? 'chatgpt' : /api key/i.test(text) ? 'api-key' : null;
  return { loggedIn, method, detail: clip(text.split(/\r?\n/)[0] ?? '', 160) };
}

export function providerChildEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source };
  for (const key of Object.keys(env)) {
    if (/^(?:ELECTRON_|NODE_OPTIONS$|NODE_PATH$|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$|CODEX_SANDBOX)/i.test(key)) delete env[key];
  }
  env.NO_COLOR = '1';
  return env;
}
