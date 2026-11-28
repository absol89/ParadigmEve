/**
 * Eve's decision for one Antigravity ACP `session/request_permission`.
 *
 * Antigravity keeps its own native editor and terminal (spec G-03). It runs in the ACP
 * `default` mode, which asks before edits and commands, so every native effect it announces
 * arrives here first. This module decides that request against the worker's frozen
 * project grant; it never widens the grant and never trusts the request title.
 *
 * Path containment is not reimplemented: each candidate path is resolved through the same
 * `resolvePath` the Core file tools use (segment checks, ADS/UNC/device refusal,
 * realpath of the deepest existing ancestor, junction/symlink escape detection), against a
 * single synthetic root that is the grant's canonical project folder.
 *
 * This is policy control (spec S-02), not hard containment: a native effect the CLI performs
 * without asking is not stopped here. The executor's change inventory and the optional OS
 * containment adapter cover that separately and say so in the worker report.
 */
import path from 'node:path';
import { isContained, resolvePath, SandboxError } from './sandbox.js';
import type { Root } from '../shared/types.js';

export type AcpWorkerAccess = 'read-only' | 'read-write';

/** Frozen at spawn by the broker. Model text cannot create or change one. */
export interface AcpProjectGrant {
  grantId: string;
  access: AcpWorkerAccess;
  /** Approved root this project belongs to, as configured when the grant was issued. */
  rootName: string;
  rootPath: string;
  /** Canonical project folder used as ACP `cwd`; always inside `rootPath`. */
  projectReal: string;
  projectVirtual: string;
  issuedAt: number;
}

/** Live narrowing inputs, read again for every request. They can only remove authority. */
export interface AcpLiveLimits {
  globalReadOnly: boolean;
  editCapability: boolean;
  commandCapability: boolean;
  /** Proof id from a containment adapter whose negative probe passed, or null. */
  shellContainmentProofId: string | null;
}

export type AcpEffectKind = 'read' | 'search' | 'edit' | 'delete' | 'move' | 'execute' | 'fetch' | 'other';

export interface AcpPermissionOption {
  optionId: string;
  kind: string;
}

export interface AcpPermissionDecision {
  allow: boolean;
  /** ACP response `outcome` object to send back. */
  outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' };
  kind: AcpEffectKind;
  /** Canonical in-project paths this approval covers; empty for a denial or a command. */
  approvedPaths: string[];
  /** Redacted, bounded description for the parent report. Never includes raw env or secrets. */
  summary: string;
  /** Machine code for the denial; null when allowed. */
  reason: string | null;
}

const KNOWN_KINDS = new Set<AcpEffectKind>(['read', 'search', 'edit', 'delete', 'move', 'execute', 'fetch']);
const PATH_KEYS = [
  'path', 'file_path', 'filePath', 'filepath', 'target_file', 'targetFile', 'file', 'filename',
  'source', 'destination', 'src', 'dest', 'from', 'to', 'old_path', 'new_path', 'oldPath', 'newPath',
  'paths', 'files', 'AbsolutePath', 'TargetFile'
];
/** Working-directory fields: checked for commands, not treated as an edit target. */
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

/** Secrets that commonly appear inline in commands; replaced before anything is reported. */
export function redactCommand(command: string): string {
  return bounded(command
    .replace(/\b(AIza[0-9A-Za-z_-]{20,})/g, '[redacted-key]')
    .replace(/\b(gh[pousr]_[0-9A-Za-z]{20,}|sk-[0-9A-Za-z_-]{16,})/g, '[redacted-token]')
    .replace(/((?:api[_-]?key|token|password|secret)\s*[=:]\s*)\S+/gi, '$1[redacted]'));
}

/** Every path-like string the request names, from structured fields only. */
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
      // A structured field that is present but not a string/array of strings is ambiguous.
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

/**
 * Canonical in-project path for one candidate, or a refusal code.
 *
 * Requires an absolute native path lexically under the project, then resolves it through the
 * shared sandbox so a link inside the project that points outside is refused.
 */
export async function resolveGrantPath(grant: AcpProjectGrant, candidate: string): Promise<{ real: string } | { refused: string }> {
  if (!path.isAbsolute(candidate) || /^\\\\[?.]\\/.test(candidate)) return { refused: 'ACP_PATH_NOT_ABSOLUTE_LOCAL' };
  if (candidate.split(/[\\/]+/).includes('..')) return { refused: 'ACP_PATH_TRAVERSAL' };
  if (!isContained(grant.projectReal, path.resolve(candidate))) return { refused: 'ACP_PATH_OUTSIDE_PROJECT' };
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

/** Repository internals whose edit becomes code execution later (hooks, config, filters). */
function protectedProjectPath(grant: AcpProjectGrant, real: string): boolean {
  const relative = path.relative(grant.projectReal, real).split(path.sep).map(part => part.toLowerCase());
  return relative[0] === '.git';
}

/**
 * A command is eligible for automatic approval only when it is a recognisable local project
 * command with no network, install, publish, credential or privilege effect. Anything else is
 * refused even inside a proven containment boundary (spec S-08: folder scope is not a network
 * policy). Shell metacharacters that chain or substitute commands make it opaque.
 */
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
  // Never an "always" option: each approval covers exactly this one request.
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

/**
 * Decide one permission request. `grant` null means a text-only session with no project:
 * every effect is refused, which is the original pilot behavior.
 */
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
    // No allow_once option offered means the request cannot be approved narrowly.
    if (outcome.outcome !== 'selected') return deny('ACP_NO_SINGLE_USE_APPROVAL', summary);
    return { allow: true, outcome, kind, approvedPaths, summary: bounded(summary), reason: null };
  };

  if (!grant) return deny('ACP_NO_PROJECT_GRANT', `${kind} requested in a text-only session`);
  const writable = grant.access === 'read-write' && !live.globalReadOnly && live.editCapability;

  if (kind === 'execute') {
    const command = commandText(toolCall);
    if (!command) return deny('ACP_COMMAND_OPAQUE', 'command with no readable command line');
    const shown = `run: ${redactCommand(command)}`;
    if (!writable || !live.commandCapability) return deny('ACP_WORKER_READ_ONLY', shown);
    if (!live.shellContainmentProofId) return deny('ACP_SHELL_NOT_CONTAINED', shown);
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
  const shown = `${kind}: ${approved.map(real => path.relative(grant.projectReal, real) || '.').join(', ')}`;
  if (kind === 'read' || kind === 'search') return allowWith(approved, shown);
  if (!writable) return deny('ACP_WORKER_READ_ONLY', shown);
  if (approved.some(real => protectedProjectPath(grant, real))) return deny('ACP_PROTECTED_PROJECT_PATH', shown);
  // The project folder itself is not a narrow target; approving it would cover every file.
  if (approved.some(real => isContained(real, grant.projectReal))) return deny('ACP_TARGET_TOO_BROAD', shown);
  if (kind === 'move' && approved.length < 2) return deny('ACP_MOVE_ENDPOINT_MISSING', shown);
  return allowWith(approved, shown);
}
