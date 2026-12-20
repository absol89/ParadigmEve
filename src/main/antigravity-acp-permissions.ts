import path from 'node:path';
import { constants as fsConstants } from 'node:fs';
import { rawPromises as fs } from './rawfs.js';
import { isContained, resolvePath, SandboxError } from './sandbox.js';
import type { Root } from '../shared/types.js';

export type AcpWorkerAccess = 'read-only' | 'read-write';

export interface AcpProjectGrant {
  grantId: string;
  access: AcpWorkerAccess;
  rootName: string;
  rootPath: string;
  projectReal: string;
  projectVirtual: string;
  issuedAt: number;
}

export interface AcpLiveLimits {
  globalReadOnly: boolean;
  editCapability: boolean;
  commandCapability: boolean;
  shellContainmentProofId: string | null;
}

export type AcpEffectKind = 'read' | 'search' | 'edit' | 'delete' | 'move' | 'execute' | 'fetch' | 'other';

export interface AcpPermissionOption {
  optionId: string;
  kind: string;
}

export interface AcpPermissionDecision {
  allow: boolean;
  outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' };
  kind: AcpEffectKind;
  approvedPaths: string[];
  summary: string;
  reason: string | null;
}

const KNOWN_KINDS = new Set<AcpEffectKind>(['read', 'search', 'edit', 'delete', 'move', 'execute', 'fetch']);
const PATH_KEYS = [
  'path', 'file_path', 'filePath', 'filepath', 'target_file', 'targetFile', 'file', 'filename',
  'source', 'destination', 'src', 'dest', 'from', 'to', 'old_path', 'new_path', 'oldPath', 'newPath',
  'paths', 'files', 'AbsolutePath', 'TargetFile'
];
const CWD_KEYS = ['cwd', 'workdir', 'directory', 'dir', 'Cwd'];
const COMMAND_KEYS = ['command', 'commandLine', 'command_line', 'cmd', 'CommandLine', 'script'];
const MAX_PATHS = 64;
const MAX_SUMMARY = 240;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function bounded(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > MAX_SUMMARY ? `${oneLine.slice(0, MAX_SUMMARY - 1)}…` : oneLine;
}

export function redactCommand(command: string): string {
  return bounded(command
    .replace(/\b(AIza[0-9A-Za-z_-]{20,})/g, '[redacted-key]')
    .replace(/\b(gh[pousr]_[0-9A-Za-z]{20,}|sk-[0-9A-Za-z_-]{16,})/g, '[redacted-token]')
    .replace(/((?:api[_-]?key|token|password|secret)\s*[=:]\s*)\S+/gi, '$1[redacted]'));
}

export function candidatePaths(toolCall: Record<string, unknown>, keys: readonly string[] = PATH_KEYS): string[] | null {
  const found: string[] = [];
  const push = (value: unknown): boolean => {
    if (typeof value === 'string') {
      if (value.trim()) found.push(value.trim());
      return true;
    }
    if (Array.isArray(value)) return value.every(push);
    return value === undefined || value === null;
  };
  const locations = toolCall.locations;
  if (Array.isArray(locations)) {
    for (const location of locations) {
      const row = record(location);
      if (!row || !push(row.path)) return null;
    }
  }
  const content = toolCall.content;
  if (Array.isArray(content)) {
    for (const item of content) {
      const row = record(item);
      if (row?.type === 'diff' && !push(row.path)) return null;
    }
  }
  const raw = record(toolCall.rawInput);
  if (raw) {
    for (const key of keys) {
      if (key in raw && !push(raw[key])) return null;
    }
  }
  if (found.length > MAX_PATHS) return null;
  return [...new Set(found)];
}

export function commandText(toolCall: Record<string, unknown>): string | null {
  const raw = record(toolCall.rawInput);
  for (const key of COMMAND_KEYS) {
    const value = raw?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (Array.isArray(value) && value.length > 0 && value.every(part => typeof part === 'string')) return value.join(' ');
  }
  return null;
}

function isGrantVirtualPath(grant: AcpProjectGrant, candidate: string): boolean {
  const first = /^\/([^/\\]+)(?:\/|$)/.exec(candidate)?.[1];
  return !!first && (process.platform === 'win32' ? first.toLowerCase() === grant.rootName.toLowerCase() : first === grant.rootName);
}

export async function resolveGrantPath(grant: AcpProjectGrant, candidate: string): Promise<{ real: string } | { refused: string }> {
  if (!path.isAbsolute(candidate) || /^\\\\[?.]\\/.test(candidate)) return { refused: 'ACP_PATH_NOT_ABSOLUTE_LOCAL' };
  if (candidate.split(/[\\/]+/).includes('..')) return { refused: 'ACP_PATH_TRAVERSAL' };
  if (!isContained(grant.projectReal, path.resolve(candidate)) && !isGrantVirtualPath(grant, candidate)) {
    return { refused: 'ACP_PATH_OUTSIDE_PROJECT' };
  }
  const root: Root = { name: grant.rootName, path: grant.rootPath } as Root;
  try {
    const resolved = await resolvePath([root], candidate, { allowMissing: true });
    if (!isContained(grant.projectReal, resolved.real)) return { refused: 'ACP_PATH_OUTSIDE_PROJECT' };
    return { real: resolved.real };
  } catch (error) {
    if (error instanceof SandboxError && /link/i.test(error.message)) return { refused: 'ACP_PATH_ESCAPES_VIA_LINK' };
    return { refused: 'ACP_PATH_REFUSED' };
  }
}

export const ACP_READ_MAX_FILE_BYTES = 1_048_576;
const ACP_READ_MAX_RESPONSE_BYTES = 65_536;

let beforeOpenForTests: ((real: string) => Promise<void>) | null = null;
export function setAcpReadRaceHookForTests(hook: ((real: string) => Promise<void>) | null): void {
  beforeOpenForTests = hook;
}

function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

async function unresolvedLink(real: string): Promise<boolean> {
  for (let probe = real; ; ) {
    try {
      return (await fs.lstat(probe)).isSymbolicLink();
    } catch (error) {
      const code = errno(error);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return true;
      const parent = path.dirname(probe);
      if (parent === probe) return false;
      probe = parent;
    }
  }
}

const GIT_CREDENTIAL_NAMES = new Set(['config', 'config.worktree', 'credentials', '.git-credentials']);

export function protectedReadPath(grant: AcpProjectGrant, real: string): boolean {
  const parts = path.relative(grant.projectReal, real).split(/[\\/]+/).map(part => part.toLowerCase());
  const name = parts[parts.length - 1] ?? '';
  if (name === '.git-credentials') return true;
  return parts[0] === '.git' && GIT_CREDENTIAL_NAMES.has(name);
}

export async function readAcpProjectTextFile(
  grant: AcpProjectGrant, candidate: string, line = 1, limit = 1000
): Promise<string> {
  if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 10000) {
    throw new Error('ACP_FILE_RANGE_REFUSED');
  }
  const refused = () => new Error('ACP_FILE_ACCESS_REFUSED');
  const resolved = await resolveGrantPath(grant, candidate);
  if ('refused' in resolved || protectedReadPath(grant, resolved.real)) throw refused();
  if (await unresolvedLink(resolved.real)) throw refused();
  await beforeOpenForTests?.(resolved.real);
  const noFollow = process.platform !== 'win32' && typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(resolved.real, fsConstants.O_RDONLY | noFollow);
  } catch (error) {
    if (errno(error) === 'ENOENT') throw new Error('ACP_FILE_NOT_FOUND');
    throw refused();
  }
  try {
    const held = await handle.stat({ bigint: true });
    if (!held.isFile() || held.nlink > 1n) throw refused();
    if (held.size > BigInt(ACP_READ_MAX_FILE_BYTES)) throw new Error('ACP_FILE_TOO_LARGE');
    const again = await resolveGrantPath(grant, candidate);
    if ('refused' in again || again.real !== resolved.real || protectedReadPath(grant, again.real)) throw refused();
    const named = await fs.stat(again.real, { bigint: true }).catch(() => null);
    if (!named || named.dev !== held.dev || named.ino !== held.ino) throw refused();
    const bytes = Buffer.alloc(ACP_READ_MAX_FILE_BYTES + 1);
    let filled = 0;
    while (filled < bytes.length) {
      const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    if (filled > ACP_READ_MAX_FILE_BYTES) throw new Error('ACP_FILE_TOO_LARGE');
    const text = bytes.subarray(0, filled).toString('utf8');
    if (text.includes('\0')) throw refused();
    const selected = text.split(/\r?\n/).slice(line - 1, line - 1 + limit).join('\n');
    if (Buffer.byteLength(selected, 'utf8') > ACP_READ_MAX_RESPONSE_BYTES) throw new Error('ACP_FILE_RANGE_TOO_LARGE');
    return selected;
  } catch (error) {
    if (error instanceof Error && /^ACP_FILE_[A-Z_]+$/.test(error.message)) throw error;
    throw refused();
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function protectedProjectPath(grant: AcpProjectGrant, real: string): boolean {
  const relative = path.relative(grant.projectReal, real).split(path.sep).map(part => part.toLowerCase());
  return relative[0] === '.git';
}

export function classifyProjectCommand(command: string): { eligible: true } | { eligible: false; reason: string } {
  const text = command.trim();
  if (!text || text.length > 400) return { eligible: false, reason: 'ACP_COMMAND_OPAQUE' };
  if (/[;&|`<>]|\$\(|\r|\n/.test(text)) return { eligible: false, reason: 'ACP_COMMAND_OPAQUE' };
  const words = text.split(/\s+/);
  const program = path.basename(words[0]!).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
  const rest = words.slice(1).map(word => word.toLowerCase());
  const sub = rest[0] ?? '';
  const network = /\b(https?:|ftp:|ssh:|scp|rsync|curl|wget|invoke-webrequest|iwr|invoke-restmethod|irm|nc|ncat|telnet)\b/i;
  if (network.test(text)) return { eligible: false, reason: 'ACP_COMMAND_NETWORK' };
  switch (program) {
    case 'npm': case 'pnpm': case 'yarn': case 'bun':
      if (['test', 't', 'run'].includes(sub) && !rest.some(word => /^(publish|install|i|add|login|adduser|token)$/.test(word))) {
        return { eligible: true };
      }
      return { eligible: false, reason: 'ACP_COMMAND_PACKAGE_MANAGER' };
    case 'npx':
      return ['vitest', 'tsc', 'eslint', 'prettier', 'jest', 'mocha'].includes(sub) && !rest.includes('--yes') && !rest.includes('-y')
        ? { eligible: true } : { eligible: false, reason: 'ACP_COMMAND_PACKAGE_MANAGER' };
    case 'git':
      return ['status', 'diff', 'log', 'show', 'blame', 'ls-files', 'rev-parse', 'grep'].includes(sub)
        ? { eligible: true } : { eligible: false, reason: 'ACP_COMMAND_GIT_EFFECT' };
    case 'pytest': case 'tsc': case 'vitest': case 'jest': case 'eslint': case 'prettier':
    case 'cargo': case 'go': case 'make': case 'dotnet':
      if (/^(publish|install|get|login|push)$/.test(sub)) return { eligible: false, reason: 'ACP_COMMAND_PACKAGE_MANAGER' };
      return { eligible: true };
    case 'ls': case 'dir': case 'cat': case 'type': case 'rg': case 'grep': case 'echo': case 'pwd':
      return { eligible: true };
    default:
      return { eligible: false, reason: 'ACP_COMMAND_NOT_RECOGNISED' };
  }
}

function optionFor(options: readonly AcpPermissionOption[], allow: boolean): AcpPermissionDecision['outcome'] {
  const wanted = allow ? 'allow_once' : 'reject_once';
  const match = options.find(option => option.kind === wanted);
  return match ? { outcome: 'selected', optionId: match.optionId } : { outcome: 'cancelled' };
}

export function parsePermissionOptions(value: unknown): AcpPermissionOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    const row = record(entry);
    return row && typeof row.optionId === 'string' && typeof row.kind === 'string'
      ? [{ optionId: row.optionId, kind: row.kind }] : [];
  });
}

export async function decideAcpPermission(
  toolCallValue: unknown,
  optionsValue: unknown,
  grant: AcpProjectGrant | null,
  live: AcpLiveLimits
): Promise<AcpPermissionDecision> {
  const options = parsePermissionOptions(optionsValue);
  const toolCall = record(toolCallValue) ?? {};
  const declared = typeof toolCall.kind === 'string' ? toolCall.kind : 'other';
  const kind: AcpEffectKind = KNOWN_KINDS.has(declared as AcpEffectKind) ? declared as AcpEffectKind : 'other';
  const deny = (reason: string, summary: string): AcpPermissionDecision =>
    ({ allow: false, outcome: optionFor(options, false), kind, approvedPaths: [], summary: bounded(summary), reason });
  const allowWith = (approvedPaths: string[], summary: string): AcpPermissionDecision => {
    const outcome = optionFor(options, true);
    if (outcome.outcome !== 'selected') return deny('ACP_NO_SINGLE_USE_APPROVAL', summary);
    return { allow: true, outcome, kind, approvedPaths, summary: bounded(summary), reason: null };
  };

  if (!grant) return deny('ACP_NO_PROJECT_GRANT', `${kind} requested in a text-only session`);
  const writable = grant.access === 'read-write' && !live.globalReadOnly && live.editCapability;

  if (kind === 'execute') {
    const command = commandText(toolCall);
    if (!command) return deny('ACP_COMMAND_OPAQUE', 'command with no readable command line');
    const shown = `run: ${redactCommand(command)}`;
    if (!writable) return deny('ACP_WORKER_READ_ONLY', shown);
    if (!live.shellContainmentProofId) return deny('ACP_SHELL_NOT_CONTAINED', shown);
    if (!live.commandCapability) return deny('ACP_COMMAND_DISABLED', shown);
    const cwdPaths = candidatePaths(toolCall, [...PATH_KEYS, ...CWD_KEYS]);
    if (cwdPaths === null) return deny('ACP_PATH_AMBIGUOUS', shown);
    for (const candidate of cwdPaths) {
      const resolved = await resolveGrantPath(grant, candidate);
      if ('refused' in resolved) return deny(resolved.refused, shown);
    }
    const classified = classifyProjectCommand(command);
    if (!classified.eligible) return deny(classified.reason, shown);
    return allowWith([], shown);
  }
  if (kind === 'fetch') return deny('ACP_NETWORK_NOT_GRANTED', 'network fetch requested');
  if (kind === 'other') return deny('ACP_UNKNOWN_TOOL_KIND', `unrecognised tool kind "${bounded(declared)}"`);

  const candidates = candidatePaths(toolCall);
  if (candidates === null) return deny('ACP_PATH_AMBIGUOUS', `${kind} with malformed path fields`);
  if (candidates.length === 0) return deny('ACP_PATH_MISSING', `${kind} with no target path`);
  const approved: string[] = [];
  for (const candidate of candidates) {
    const resolved = await resolveGrantPath(grant, candidate);
    if ('refused' in resolved) return deny(resolved.refused, `${kind} outside the project grant`);
    approved.push(resolved.real);
  }
  const shown = `${kind}: ${approved.map(real => path.relative(grant.projectReal, real).split(path.sep).join('/') || '.').join(', ')}`;
  if (kind === 'read' || kind === 'search') {
    if (approved.some(real => protectedReadPath(grant, real))) return deny('ACP_PROTECTED_PROJECT_PATH', shown);
    return allowWith(approved, shown);
  }
  if (!writable) return deny('ACP_WORKER_READ_ONLY', shown);
  if (approved.some(real => protectedProjectPath(grant, real))) return deny('ACP_PROTECTED_PROJECT_PATH', shown);
  if (approved.some(real => isContained(real, grant.projectReal))) return deny('ACP_TARGET_TOO_BROAD', shown);
  if (kind === 'move' && approved.length < 2) return deny('ACP_MOVE_ENDPOINT_MISSING', shown);
  return allowWith(approved, shown);
}
