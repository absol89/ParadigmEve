
import { APP_VERSION } from './version.js';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { AntigravityAcpLaunchDescription } from './antigravity-acp-policy.js';
import { selectAntigravityWorkerModel } from './antigravity-worker-model.js';
import { terminateProcessTree } from './exec.js';
import { BUILD_FLAVOR } from '../shared/build-flavor.js';
import {
  GEMINI_EFFORT_STEPS,
  type GeminiAuthMode,
  type GeminiEffort,
  type GeminiModelCatalog,
  type GeminiModelOption,
  type ReasoningEffort
} from '../shared/session.js';

const MAX_WIRE_LINE_BYTES = 1_048_576;
const MAX_TEXT_BYTES = 131_072;
const MAX_RPC_PENDING = 4;
const INIT_TIMEOUT_MS = 120_000;
const MINIMUM_CLI_VERSION = [1, 5, 10] as const;
const ACP_SESSION_CLOSE_TIMEOUT_MS = 500;
const ACP_SHUTDOWN_GRACE_MS = 1_000;
const ACP_SHUTDOWN_FORCE_MS = 2_500;

function closedWithin(close: Promise<void>, timeoutMs: number): Promise<boolean> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    timer.unref?.();
    void close.then(() => { clearTimeout(timer); resolve(true); });
  });
}

async function retireAcpProcess(
  child: ChildProcessWithoutNullStreams,
  close: Promise<void>,
  stopTree: (pid: number) => Promise<void>,
  graceMs = ACP_SHUTDOWN_GRACE_MS,
  forceMs = ACP_SHUTDOWN_FORCE_MS
): Promise<void> {
  child.stdout?.resume?.();
  child.stderr?.resume?.();
  try { child.stdin.end(); } catch { }
  const pid = child.pid;
  if (!Number.isSafeInteger(pid) || !pid || pid <= 0) {
    try { child.kill(); } catch { }
    child.stdin.destroy();
    return;
  }
  if (await closedWithin(close, graceMs)) return;
  if (child.exitCode === null && child.signalCode === null) {
    await stopTree(pid);
  }
  if (!await closedWithin(close, forceMs)) {
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr?.destroy();
    throw rpcError('ANTIGRAVITY_PROCESS_SHUTDOWN_UNCONFIRMED');
  }
}

type RpcObject = Record<string, unknown>;

function record(value: unknown): RpcObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as RpcObject : null;
}
function rpcError(code: string): Error {
  return new Error(code);
}
function rpcId(value: unknown): string | number | null {
  return typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value)) ? value : null;
}

export function supportedAntigravityCliVersion(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const match = /^(?:agy_acp_server_)?v?(\d+)\.(\d+)\.(\d+)$/.exec(value.trim());
  if (!match) return false;
  const parts = match.slice(1).map(Number);
  if (parts.some(part => !Number.isSafeInteger(part))) return false;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i]! > MINIMUM_CLI_VERSION[i]!) return true;
    if (parts[i]! < MINIMUM_CLI_VERSION[i]!) return false;
  }
  return true;
}

export type AcpPermissionOutcome = { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' };

export interface AcpObservedToolCall {
  toolCallId: string;
  kind: string;
  status: string;
}

export interface AntigravityAcpRunInput {
  launch: AntigravityAcpLaunchDescription;
  authMethod?: GeminiAuthMode;
  buildFlavor?: string;
  task: string | Promise<string>;
  onPrompt?: () => void;
  model?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  workerModelPolicy?: true;
  signal?: AbortSignal;
  decidePermission?: (request: { requestId: string | number; toolCall: unknown; options: unknown }) => Promise<AcpPermissionOutcome>;
  readTextFile?: (path: string, line?: number, limit?: number) => Promise<string>;
  requireMode?: 'default';
  mcpServers?: readonly unknown[];
  onText?: (chunk: string) => void;
  onToolCall?: (call: AcpObservedToolCall) => void;

  spawnProcess?: typeof spawn;
  terminateTree?: (pid: number) => Promise<void>;
  initTimeoutMs?: number;
  shutdownGraceMs?: number;
  shutdownForceMs?: number;
}
export interface AntigravityAcpRunResult {
  final: string;
  sessionId: string;
  rejectedPermissions: number;
  approvedPermissions: number;
  toolCalls: AcpObservedToolCall[];
  observedModel?: string;
  observedEffort?: GeminiEffort;
}

export interface AntigravityModelDiscoveryInput {
  launch: AntigravityAcpLaunchDescription;
  authMethod?: GeminiAuthMode;
  buildFlavor?: string;
  signal?: AbortSignal;
  spawnProcess?: typeof spawn;
  terminateTree?: (pid: number) => Promise<void>;
  initTimeoutMs?: number;
  shutdownGraceMs?: number;
  shutdownForceMs?: number;
  hasKey?: boolean;
  oauthSignedIn?: boolean;
}

const GEMINI_EFFORT_SET = new Set<string>(GEMINI_EFFORT_STEPS);
function isGeminiEffort(value: unknown): value is GeminiEffort {
  return typeof value === 'string' && GEMINI_EFFORT_SET.has(value);
}

interface ParsedConfigOption {
  id: string;
  category: string;
  currentValue: string | null;
  options: Array<{ value: string; name: string }>;
}

function parseConfigOptions(raw: unknown): ParsedConfigOption[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedConfigOption[] = [];
  for (const entry of raw) {
    const row = record(entry);
    if (!row || typeof row.id !== 'string' || !row.id.trim()) continue;
    if (row.type != null && row.type !== 'select') continue;
    const options: Array<{ value: string; name: string }> = [];
    const seen = new Set<string>();
    const addOption = (opt: unknown): void => {
      const o = record(opt);
      const value = typeof o?.value === 'string' ? o.value.trim() : '';
      if (!value || seen.has(value)) return;
      seen.add(value);
      options.push({ value, name: typeof o?.name === 'string' && o.name.trim() ? o.name.trim() : value });
    };
    if (Array.isArray(row.options)) {
      for (const opt of row.options) {
        const group = record(opt);
        if (typeof group?.group === 'string' && group.group.trim() && Array.isArray(group.options)) {
          for (const leaf of group.options) addOption(leaf);
        } else {
          addOption(opt);
        }
      }
    }
    out.push({
      id: row.id.trim(),
      category: typeof row.category === 'string' ? row.category.trim() : row.id.trim(),
      currentValue: typeof row.currentValue === 'string' && row.currentValue.trim() ? row.currentValue.trim() : null,
      options
    });
  }
  return out;
}

function findConfigOption(options: readonly ParsedConfigOption[], key: 'model' | 'thought_level'): ParsedConfigOption | undefined {
  return options.find(opt => opt.id === key || opt.category === key);
}

export function parseAntigravityModelCatalog(
  created: RpcObject | null,
  cliVersion: string | null,
  meta: { authMode: GeminiAuthMode; hasKey: boolean; oauthSignedIn: boolean }
): GeminiModelCatalog {
  const configs = parseConfigOptions(created?.configOptions);
  const modelOpt = findConfigOption(configs, 'model');
  const thoughtOpt = findConfigOption(configs, 'thought_level');
  const modelsObj = record(created?.models);
  const availableModels = Array.isArray(modelsObj?.availableModels) ? modelsObj.availableModels : [];
  const availableIds = new Set<string>();
  const flatModels = new Map<string, { label: string; efforts: Set<GeminiEffort> }>();

  for (const entry of availableModels) {
    const row = record(entry);
    const modelId = typeof row?.modelId === 'string' ? row.modelId.trim() : '';
    if (!modelId) continue;
    availableIds.add(modelId);
    const suffix = /-(low|medium|high|xhigh)$/.exec(modelId);
    if (suffix && isGeminiEffort(suffix[1])) {
      const baseId = modelId.slice(0, -suffix[0].length);
      const rawName = typeof row?.name === 'string' ? row.name.trim() : baseId;
      const baseLabel = rawName.replace(/\s*\((?:low|medium|high|xhigh|extra)\)\s*$/i, '').trim() || baseId;
      const existing = flatModels.get(baseId) ?? { label: baseLabel, efforts: new Set<GeminiEffort>() };
      existing.efforts.add(suffix[1]);
      flatModels.set(baseId, existing);
    }
  }

  const currentModelId = modelOpt?.currentValue ?? null;
  const currentEffort = isGeminiEffort(thoughtOpt?.currentValue) ? thoughtOpt.currentValue : null;
  const currentThoughtLevels = (thoughtOpt?.options ?? [])
    .map(opt => opt.value)
    .filter(isGeminiEffort);

  const models: GeminiModelOption[] = [];
  const seen = new Set<string>();
  const sourceEntries = modelOpt?.options.length
    ? modelOpt.options
    : [...flatModels.entries()].map(([value, info]) => ({ value, name: info.label }));

  for (const entry of sourceEntries) {
    if (seen.has(entry.value)) continue;
    seen.add(entry.value);
    const found = new Set<GeminiEffort>();
    for (const effort of GEMINI_EFFORT_STEPS) {
      if (availableIds.has(`${entry.value}-${effort}`)) found.add(effort);
    }
    if (entry.value === currentModelId) {
      for (const effort of currentThoughtLevels) found.add(effort);
    }
    const efforts = GEMINI_EFFORT_STEPS.filter(effort => found.has(effort));
    const defaultEffort: GeminiEffort | null = entry.value === currentModelId && currentEffort && efforts.includes(currentEffort)
      ? currentEffort
      : efforts.includes('high') ? 'high' : efforts[0] ?? null;
    models.push({ id: entry.value, label: entry.name, efforts, defaultEffort });
  }

  let defaultModelId = currentModelId;
  let defaultEffort = currentEffort;
  if (!defaultModelId && typeof modelsObj?.currentModelId === 'string') {
    const raw = modelsObj.currentModelId.trim();
    const suffix = /-(low|medium|high|xhigh)$/.exec(raw);
    if (suffix && isGeminiEffort(suffix[1])) {
      defaultModelId = raw.slice(0, -suffix[0].length);
      defaultEffort = defaultEffort ?? suffix[1];
    } else if (raw) {
      defaultModelId = raw;
    }
  }
  if (!defaultModelId && models.length) defaultModelId = models[0]!.id;
  if (!defaultEffort && defaultModelId) {
    defaultEffort = models.find(m => m.id === defaultModelId)?.defaultEffort ?? null;
  }

  return {
    models,
    defaultModelId,
    defaultEffort,
    cliVersion,
    authMode: meta.authMode,
    hasKey: meta.hasKey,
    oauthSignedIn: meta.oauthSignedIn
  };
}

const MAX_TOOL_CALLS = 512;
const MAX_CLIENT_FILE_READS = 256;
const MAX_PENDING_CLIENT_FILE_READS = 8;
const FILE_READ_REPLIES: Record<string, { code: number; message: string }> = {
  ACP_FILE_NOT_FOUND: { code: -32002, message: 'File not found in approved project' },
  ACP_FILE_TOO_LARGE: { code: -32003, message: 'File too large for this reader (limit 1 MiB)' },
  ACP_FILE_RANGE_TOO_LARGE: { code: -32003, message: 'Requested lines exceed 64 KiB; read fewer lines' },
  ACP_FILE_ACCESS_REFUSED: { code: -32003, message: 'File read refused by Eve' }
};

export function providerErrorInText(text: string): string | null {
  if (/\bAPI_KEY_INVALID\b|API key not valid/i.test(text)) return 'ANTIGRAVITY_PROVIDER_API_KEY_INVALID';
  if (/\bRESOURCE_EXHAUSTED\b|\b429\b[^\n]{0,80}(quota|rate)/i.test(text)) return 'ANTIGRAVITY_PROVIDER_QUOTA_EXHAUSTED';
  if (/\bPERMISSION_DENIED\b[^\n]{0,120}(api|billing|project)/i.test(text)) return 'ANTIGRAVITY_PROVIDER_PERMISSION_DENIED';
  if (/"code"\s*:\s*(4\d\d|5\d\d)[\s\S]{0,200}"status"\s*:\s*"[A-Z_]+"/.test(text)) return 'ANTIGRAVITY_PROVIDER_HTTP_ERROR';
  return null;
}

export const ANTIGRAVITY_ACP_ARGS = ['acp', '--sandbox', '--disable-telemetry'] as const;

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout> | null;
}


function assertSafeAcpLaunch(launch: AntigravityAcpLaunchDescription, authMethod: GeminiAuthMode): void {
  const tail = launch.args.slice(-ANTIGRAVITY_ACP_ARGS.length);
  const keyPresent = Boolean(launch.env.GEMINI_API_KEY?.trim());
  const authEnvValid = authMethod === 'gemini-api-key' ? keyPresent : !keyPresent;
  if (launch.shell !== false ||
      tail.join('\u0000') !== ANTIGRAVITY_ACP_ARGS.join('\u0000') ||
      (launch.args.length !== ANTIGRAVITY_ACP_ARGS.length && !launch.containment) ||
      !authEnvValid) {
    throw rpcError('ANTIGRAVITY_UNSAFE_LAUNCH');
  }
}

function assertSafeTask(task: string): void {
  if (!task.trim()) throw rpcError('ANTIGRAVITY_EMPTY_TASK');
  if (/(?:^|\n)\s*\/[a-z][a-z0-9-]*(?:\s|$)/im.test(task)) throw rpcError('ANTIGRAVITY_SLASH_COMMAND_WORKER_FORBIDDEN');
}

export async function runAntigravityAcp(input: AntigravityAcpRunInput): Promise<AntigravityAcpRunResult> {
  input.signal?.throwIfAborted();
  if (typeof input.task === 'string') assertSafeTask(input.task);
  const authMethod: GeminiAuthMode = input.authMethod ?? 'gemini-api-key';
  assertSafeAcpLaunch(input.launch, authMethod);

  const start = input.spawnProcess ?? spawn;
  const child = start(input.launch.command, [...input.launch.args], {
    cwd: input.launch.cwd,
    env: input.launch.env,
    shell: false,
    windowsHide: true,
    detached: process.platform !== 'win32' && !input.spawnProcess,
    stdio: 'pipe'
  }) as ChildProcessWithoutNullStreams;
  const childClosed = new Promise<void>(resolve => child.once('close', () => resolve()));
  const stdin = child.stdin;
  const stdout = child.stdout;
  if (!stdin || !stdout) throw rpcError('ANTIGRAVITY_STDIO_UNAVAILABLE');
  const stderr = child.stderr;

  const pending = new Map<string | number, Pending>();
  const decoder = new StringDecoder('utf8');
  let nextId = 1;
  let buffer = '';
  let sessionId: string | null = null;
  let supportsSessionClose = false;
  let cancelSent = false;
  let retiring = false;
  let tryFailed = false;
  let messageText = '';
  let messageBytes = 0;
  let rejectedPermissions = 0;
  let approvedPermissions = 0;
  let peerViolation = false;
  const seenClientRequestIds = new Set<string | number>();
  const toolCalls = new Map<string, AcpObservedToolCall>();
  let pendingDecisions = 0;
  let clientFileReads = 0;
  let pendingClientFileReads = 0;
  let closed = false;
  let fatal: Error | null = null;
  let stopWaiting: ((error: Error) => void) | null = null;
  let diagnosticBytes = 0;
  const localDiagnostics = (input.buildFlavor ?? BUILD_FLAVOR) === 'debug';
  let stderrTail = '';
  const updateKinds = new Map<string, number>();
  const countUpdate = (kind: string) => {
    if (!localDiagnostics) return;
    if (updateKinds.size < 24 || updateKinds.has(kind)) updateKinds.set(kind, (updateKinds.get(kind) ?? 0) + 1);
  };

  function fail(error: Error): void {
    if (fatal) return;
    fatal = error;
    stopWaiting?.(error);
    for (const [, waiting] of pending) {
      if (waiting.timeout) clearTimeout(waiting.timeout);
      waiting.reject(error);
    }
    pending.clear();
  }

  function send(payload: RpcObject): void {
    if (fatal || closed || !stdin.writable) throw fatal ?? rpcError('ANTIGRAVITY_CONNECTION_CLOSED');
    const message = JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n';
    if (!stdin.write(message, 'utf8')) {
      if (stdin.writableLength > MAX_WIRE_LINE_BYTES) throw rpcError('ANTIGRAVITY_STDIO_BACKPRESSURE');
    }
  }

  const onStdinError = () => fail(rpcError('ANTIGRAVITY_STDIN_FAILED'));
  const onStdoutError = () => fail(rpcError('ANTIGRAVITY_STDOUT_FAILED'));
  const onStderrError = () => fail(rpcError('ANTIGRAVITY_STDERR_FAILED'));
  const onStderrData = (chunk: Buffer | string) => {
    diagnosticBytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
    if (localDiagnostics) stderrTail = (stderrTail + (typeof chunk === 'string' ? chunk : chunk.toString('utf8'))).slice(-1200);
    if (diagnosticBytes > MAX_WIRE_LINE_BYTES) {
      fail(rpcError('ANTIGRAVITY_STDERR_LIMIT_EXCEEDED'));
    }
  };

  function onMessage(line: string): void {
    let message: RpcObject | null;
    try { message = record(JSON.parse(line)); } catch {
      fail(rpcError('ANTIGRAVITY_INVALID_JSON_RPC'));
      return;
    }
    if (!message || message.jsonrpc !== '2.0') {
      fail(rpcError('ANTIGRAVITY_INVALID_JSON_RPC'));
      return;
    }
    const id = rpcId(message.id);
    if (id !== null && typeof message.method === 'string') {
      if (retiring) return;
      if (message.method === 'session/request_permission') {
        handlePermission(id, record(message.params));
      } else if (message.method === 'fs/read_text_file' && input.readTextFile) {
        handleFileRead(id, record(message.params));
      } else {
        peerViolation = true;
        try { send({ id, error: { code: -32601, message: 'Method not available in this Eve worker' } }); }
        catch { fail(rpcError('ANTIGRAVITY_UNSUPPORTED_REQUEST')); }
      }
      return;
    }
    if (id !== null) {
      const waiting = pending.get(id);
      if (!waiting) {
        if (retiring) return;
        fail(rpcError('ANTIGRAVITY_UNMATCHED_RESPONSE'));
        return;
      }
      pending.delete(id);
      if (waiting.timeout) clearTimeout(waiting.timeout);
      if (message.error !== undefined) {
        const error = record(message.error);
        const code = typeof error?.code === 'number' ? error.code : 'unknown';
        waiting.reject(rpcError(`ANTIGRAVITY_ACP_ERROR_${code}`));
      } else if ('result' in message) {
        waiting.resolve(message.result);
      } else {
        waiting.reject(rpcError('ANTIGRAVITY_MISSING_RPC_RESULT'));
      }
      return;
    }
    if (retiring) return;
    if (message.method !== 'session/update') return;
    const params = record(message.params);
    if (!sessionId || params?.sessionId !== sessionId) { countUpdate('other-session'); return; }
    const update = record(params.update);
    countUpdate(typeof update?.sessionUpdate === 'string' ? update.sessionUpdate.slice(0, 40) : 'malformed');
    if (update?.sessionUpdate === 'tool_call' || update?.sessionUpdate === 'tool_call_update') {
      noteToolCall(update);
      return;
    }
    if (update?.sessionUpdate !== 'agent_message_chunk') return;
    const content = record(update.content);
    if (content?.type !== 'text' || typeof content.text !== 'string') {
      countUpdate(`message-content-${typeof content?.type === 'string' ? content.type.slice(0, 20) : Array.isArray(update.content) ? 'array' : 'missing'}`);
      return;
    }
    messageBytes += Buffer.byteLength(content.text, 'utf8');
    if (messageBytes > MAX_TEXT_BYTES) {
      fail(rpcError('ANTIGRAVITY_OUTPUT_TOO_LARGE'));
      return;
    }
    messageText += content.text;
    try { input.onText?.(content.text); } catch {   }
  }

  function acpDiagnostic(): string {
    const kinds = [...updateKinds].map(([kind, count]) => `${kind}=${count}`).join(',') || 'none';
    const tail = stderrTail.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted-key]')
      .replace(/((?:api[_-]?key|token|authorization|secret)["'\s:=]+)[^\s"',]+/gi, '$1[redacted]')
      .replace(/[\r\n]+/g, ' | ').replace(/[^\x20-\x7e|]/g, '').trim().slice(-600);
    return `updates=${kinds} stopReason=end_turn stderr_bytes=${diagnosticBytes}${tail ? ` stderr_tail="${tail}"` : ''}`;
  }

  function noteToolCall(update: RpcObject): void {
    const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : null;
    if (!toolCallId || toolCallId.length > 512) {
      fail(rpcError('ANTIGRAVITY_TOOL_CALL_INVALID'));
      return;
    }
    const known = toolCalls.get(toolCallId);
    if (!known && toolCalls.size >= MAX_TOOL_CALLS) {
      fail(rpcError('ANTIGRAVITY_TOO_MANY_TOOL_CALLS'));
      return;
    }
    const next: AcpObservedToolCall = {
      toolCallId,
      kind: typeof update.kind === 'string' ? update.kind.slice(0, 32) : known?.kind ?? 'other',
      status: typeof update.status === 'string' ? update.status.slice(0, 32) : known?.status ?? 'pending'
    };
    toolCalls.set(toolCallId, next);
    try { input.onToolCall?.({ ...next }); } catch {   }
  }

  function handlePermission(id: string | number, params: RpcObject | null): void {
    const decline = () => {
      rejectedPermissions++;
      countUpdate('permission-declined');
      try { send({ id, result: { outcome: { outcome: 'cancelled' } } }); }
      catch { fail(rpcError('ANTIGRAVITY_PERMISSION_DENIAL_FAILED')); }
    };
    if (seenClientRequestIds.has(id)) {
      peerViolation = true;
      decline();
      return;
    }
    seenClientRequestIds.add(id);
    if (!sessionId || params?.sessionId !== sessionId || !input.decidePermission) {
      if (sessionId && params?.sessionId !== sessionId) peerViolation = true;
      decline();
      return;
    }
    const decide = input.decidePermission;
    pendingDecisions++;
    void (async () => {
      let outcome: AcpPermissionOutcome = { outcome: 'cancelled' };
      try {
        outcome = await decide({ requestId: id, toolCall: params.toolCall, options: params.options });
      } catch {
        outcome = { outcome: 'cancelled' };
      }
      pendingDecisions--;
      if (fatal || closed) return;
      if (outcome.outcome === 'selected') approvedPermissions++; else rejectedPermissions++;
      countUpdate(outcome.outcome === 'selected' ? 'permission-allowed' : 'permission-declined');
      try { send({ id, result: { outcome } }); }
      catch { fail(rpcError('ANTIGRAVITY_PERMISSION_REPLY_FAILED')); }
    })();
  }

  function handleFileRead(id: string | number, params: RpcObject | null): void {
    const invalid = (code: number, message: string) => {
      try { send({ id, error: { code, message } }); }
      catch { fail(rpcError('ANTIGRAVITY_FILE_READ_REPLY_FAILED')); }
    };
    if (seenClientRequestIds.has(id) || !sessionId || params?.sessionId !== sessionId) {
      peerViolation = true;
      invalid(-32602, 'Invalid or duplicate ACP file request');
      return;
    }
    seenClientRequestIds.add(id);
    clientFileReads++;
    if (clientFileReads > MAX_CLIENT_FILE_READS || pendingClientFileReads >= MAX_PENDING_CLIENT_FILE_READS) {
      invalid(-32003, 'ACP file read limit reached');
      return;
    }
    const file = params?.path;
    const line = params?.line;
    const limit = params?.limit;
    if (typeof file !== 'string' || !file.trim() ||
        (line != null && (!Number.isSafeInteger(line) || Number(line) < 1)) ||
        (limit != null && (!Number.isSafeInteger(limit) || Number(limit) < 1))) {
      invalid(-32602, 'Invalid ACP file range or path');
      return;
    }
    pendingClientFileReads++;
    void (async () => {
      try {
        const content = await input.readTextFile!(file, line == null ? undefined : Number(line), limit == null ? undefined : Number(limit));
        if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_TEXT_BYTES) {
          if (!fatal && !closed) invalid(-32003, 'ACP file read exceeds response limits');
          return;
        }
        if (!fatal && !closed) send({ id, result: { content } });
      } catch (error) {
        if (fatal || closed) return;
        const code = error instanceof Error ? error.message : '';
        const reply = FILE_READ_REPLIES[code] ?? FILE_READ_REPLIES.ACP_FILE_ACCESS_REFUSED!;
        invalid(reply.code, reply.message);
      } finally {
        pendingClientFileReads--;
      }
    })();
  }

  function receive(chunk: Buffer | string): void {
    if (fatal) return;
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    if (Buffer.byteLength(buffer, 'utf8') > MAX_WIRE_LINE_BYTES) {
      fail(rpcError('ANTIGRAVITY_WIRE_LINE_TOO_LARGE'));
      return;
    }
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) onMessage(line);
      if (fatal) return;
    }
  }

  function request(method: string, params: RpcObject, timeoutMs: number | null): Promise<unknown> {
    if (pending.size >= MAX_RPC_PENDING) return Promise.reject(rpcError('ANTIGRAVITY_TOO_MANY_PENDING_REQUESTS'));
    if (fatal) return Promise.reject(fatal);
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timeout = timeoutMs === null ? null : setTimeout(() => {
        pending.delete(id);
        reject(rpcError('ANTIGRAVITY_RPC_TIMEOUT'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timeout });
      try { send({ id, method, params }); }
      catch (error) {
        if (timeout) clearTimeout(timeout);
        pending.delete(id);
        reject(error instanceof Error ? error : rpcError('ANTIGRAVITY_STDIO_SEND_FAILED'));
      }
    });
  }

  const cancelSession = () => {
    if (!sessionId || cancelSent || closed || !stdin.writable) return;
    try {
      stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } }) + '\n', 'utf8');
      cancelSent = true;
    } catch { }
  };
  const onAbort = () => {
    cancelSession();
    fail(rpcError('ANTIGRAVITY_ABORTED'));
  };
  stdout.on('data', receive);
  stdout.on('end', () => fail(rpcError('ANTIGRAVITY_STDOUT_CLOSED')));
  stdout.on('error', onStdoutError);
  stdin.on('error', onStdinError);
  stderr?.on('error', onStderrError);
  stderr?.on('data', onStderrData);
  child.on('error', () => fail(rpcError('ANTIGRAVITY_PROCESS_START_FAILED')));
  child.on('exit', () => { closed = true; fail(rpcError('ANTIGRAVITY_PROCESS_EXITED')); });
  input.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    input.signal?.throwIfAborted();
    const initialized = record(await request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: Boolean(input.readTextFile), writeTextFile: false }, terminal: false },
      clientInfo: { name: 'paradigmeve', title: 'ParadigmEve', version: APP_VERSION }
    }, input.initTimeoutMs ?? INIT_TIMEOUT_MS));
    if (initialized?.protocolVersion !== 1) throw rpcError('ANTIGRAVITY_UNSUPPORTED_ACP_VERSION');
    if (!supportedAntigravityCliVersion(record(initialized.agentInfo)?.version)) {
      throw rpcError('ANTIGRAVITY_CLI_VERSION_UNSUPPORTED_OR_UNKNOWN');
    }
    supportsSessionClose = Boolean(record(record(initialized.agentCapabilities)?.sessionCapabilities)?.close);

    const advertised = Array.isArray(initialized.authMethods) ? initialized.authMethods : [];
    const supportsAuth = advertised.some((entry) => record(entry)?.id === authMethod);
    if (!supportsAuth) {
      throw rpcError(authMethod === 'gemini-api-key' ? 'ANTIGRAVITY_API_KEY_AUTH_NOT_ADVERTISED' : 'ANTIGRAVITY_OAUTH_AUTH_NOT_ADVERTISED');
    }
    await request('authenticate', { methodId: authMethod }, input.initTimeoutMs ?? INIT_TIMEOUT_MS);

    const created = record(await request('session/new', {
      cwd: input.launch.cwd, mcpServers: [...(input.mcpServers ?? [])]
    }, input.initTimeoutMs ?? INIT_TIMEOUT_MS));
    const selectedSession = created?.sessionId;
    if (typeof selectedSession !== 'string' || selectedSession.length < 1 || selectedSession.length > 512) {
      throw rpcError('ANTIGRAVITY_SESSION_ID_INVALID');
    }
    sessionId = selectedSession;
    if (input.requireMode) {
      const modes = record(created?.modes);
      const available = Array.isArray(modes?.availableModes) ? modes.availableModes : [];
      if (!available.some(mode => record(mode)?.id === input.requireMode)) throw rpcError('ANTIGRAVITY_REQUIRED_MODE_UNAVAILABLE');
      if (modes?.currentModeId !== input.requireMode) {
        await request('session/set_mode', { sessionId, modeId: input.requireMode }, input.initTimeoutMs ?? INIT_TIMEOUT_MS);
      }
    }

    let activeConfigs = parseConfigOptions(created?.configOptions);
    const workerRoute = input.workerModelPolicy ? selectAntigravityWorkerModel(
      findConfigOption(activeConfigs, 'model')?.options.map(option => option.value) ?? [],
      input.model, input.reasoningEffort
    ) : null;
    const requestedModel = workerRoute?.model ?? (input.model && input.model.trim() && input.model.trim() !== 'default' ? input.model.trim() : null);
    const requestedEffort = workerRoute ? workerRoute.reasoningEffort : input.reasoningEffort ?? null;
    if (requestedEffort && !isGeminiEffort(requestedEffort)) {
      throw rpcError('ANTIGRAVITY_EFFORT_UNAVAILABLE');
    }
    if (requestedModel) {
      const modelOption = findConfigOption(activeConfigs, 'model');
      if (!modelOption || !modelOption.options.some(opt => opt.value === requestedModel)) {
        throw rpcError('ANTIGRAVITY_MODEL_UNAVAILABLE');
      }
      if (workerRoute || modelOption.currentValue !== requestedModel) {
        const updated = record(await request('session/set_config_option', {
          sessionId, configId: modelOption.id, value: requestedModel
        }, input.initTimeoutMs ?? INIT_TIMEOUT_MS));
        activeConfigs = parseConfigOptions(updated?.configOptions);
        const confirmedModel = findConfigOption(activeConfigs, 'model')?.currentValue;
        if (confirmedModel !== requestedModel) throw rpcError('ANTIGRAVITY_MODEL_UNCONFIRMED');
      }
    }
    if (requestedEffort) {
      const thoughtOption = findConfigOption(activeConfigs, 'thought_level');
      if (!thoughtOption || !thoughtOption.options.some(opt => opt.value === requestedEffort)) {
        throw rpcError('ANTIGRAVITY_EFFORT_UNAVAILABLE');
      }
      if (thoughtOption.currentValue !== requestedEffort) {
        const updated = record(await request('session/set_config_option', {
          sessionId, configId: thoughtOption.id, value: requestedEffort
        }, input.initTimeoutMs ?? INIT_TIMEOUT_MS));
        activeConfigs = parseConfigOptions(updated?.configOptions);
        const confirmedModel = findConfigOption(activeConfigs, 'model')?.currentValue;
        const confirmedEffort = findConfigOption(activeConfigs, 'thought_level')?.currentValue;
        if ((requestedModel && confirmedModel !== requestedModel) || confirmedEffort !== requestedEffort) {
          throw rpcError('ANTIGRAVITY_EFFORT_UNCONFIRMED');
        }
      }
    }
    const observedModel = findConfigOption(activeConfigs, 'model')?.currentValue ?? undefined;
    if (workerRoute && observedModel !== workerRoute.model) throw rpcError('ANTIGRAVITY_MODEL_UNCONFIRMED');
    const rawObservedEffort = findConfigOption(activeConfigs, 'thought_level')?.currentValue;
    const observedEffort = isGeminiEffort(rawObservedEffort) ? rawObservedEffort : undefined;

    let task = input.task;
    if (typeof task !== 'string') {
      const ended = new Promise<never>((_resolve, reject) => { stopWaiting = reject; });
      if (fatal) throw fatal;
      task = await Promise.race([task, ended]);
      stopWaiting = null;
      assertSafeTask(task);
    }
    input.onPrompt?.();
    // An admitted prompt may keep working through many tool requests and updates.
    // Never discard its progress on a wall-clock deadline; only explicit abort,
    // transport failure or process exit may stop it. Startup RPCs remain bounded.
    const completed = record(await request('session/prompt', {
      sessionId, prompt: [{ type: 'text', text: task }]
    }, null));
    if (completed?.stopReason !== 'end_turn') throw rpcError('ANTIGRAVITY_PROMPT_NOT_COMPLETED');
    if (pendingDecisions) throw rpcError('ANTIGRAVITY_PERMISSION_STILL_PENDING');
    if (pendingClientFileReads) throw rpcError('ANTIGRAVITY_FILE_READ_STILL_PENDING');
    if (peerViolation) throw rpcError('ANTIGRAVITY_UNSUPPORTED_TOOL_REQUEST');
    if (rejectedPermissions && !input.decidePermission) throw rpcError('ANTIGRAVITY_PERMISSION_REQUIRES_HUMAN');
    const final = messageText.trim();
    if (!final) throw Object.assign(rpcError('ANTIGRAVITY_EMPTY_ANSWER'), localDiagnostics ? { acpDiagnostic: acpDiagnostic() } : {});
    const providerError = providerErrorInText(final);
    if (providerError) throw rpcError(providerError);
    return {
      final,
      sessionId,
      rejectedPermissions,
      approvedPermissions,
      toolCalls: [...toolCalls.values()],
      ...(observedModel ? { observedModel } : {}),
      ...(observedEffort ? { observedEffort } : {})
    };
  } catch (error) {
    tryFailed = true;
    throw error;
  } finally {
    retiring = true;
    input.signal?.removeEventListener('abort', onAbort);
    cancelSession();
    if (supportsSessionClose && sessionId && !closed && !fatal && stdin.writable) {
      await request('session/close', { sessionId }, ACP_SESSION_CLOSE_TIMEOUT_MS).catch(() => undefined);
    }
    fail(rpcError('ANTIGRAVITY_PROCESS_CLOSED'));
    stdout.off('data', receive);
    stderr?.off('data', onStderrData);
    try {
      await retireAcpProcess(
        child,
        childClosed,
        input.terminateTree ?? (pid => terminateProcessTree(pid, true)),
        input.shutdownGraceMs,
        input.shutdownForceMs
      );
    } catch (shutdownError) {
      if (!tryFailed) throw shutdownError;
    }
  }
}

export async function discoverAntigravityModels(input: AntigravityModelDiscoveryInput): Promise<GeminiModelCatalog> {
  input.signal?.throwIfAborted();
  const authMethod: GeminiAuthMode = input.authMethod ?? 'gemini-api-key';
  assertSafeAcpLaunch(input.launch, authMethod);

  const start = input.spawnProcess ?? spawn;
  const child = start(input.launch.command, [...input.launch.args], {
    cwd: input.launch.cwd,
    env: input.launch.env,
    shell: false,
    windowsHide: true,
    detached: process.platform !== 'win32' && !input.spawnProcess,
    stdio: 'pipe'
  }) as ChildProcessWithoutNullStreams;
  const childClosed = new Promise<void>(resolve => child.once('close', () => resolve()));
  const stdin = child.stdin;
  const stdout = child.stdout;
  if (!stdin || !stdout) throw rpcError('ANTIGRAVITY_STDIO_UNAVAILABLE');

  const pending = new Map<string | number, Pending>();
  const decoder = new StringDecoder('utf8');
  let nextId = 1;
  let buffer = '';
  let closed = false;
  let fatal: Error | null = null;
  let sessionId: string | null = null;
  let supportsSessionClose = false;
  let cancelSent = false;
  let retiring = false;
  let tryFailed = false;

  function fail(error: Error): void {
    if (fatal) return;
    fatal = error;
    for (const [, waiting] of pending) {
      if (waiting.timeout) clearTimeout(waiting.timeout);
      waiting.reject(error);
    }
    pending.clear();
  }

  function send(payload: RpcObject): void {
    if (fatal || closed || !stdin.writable) throw fatal ?? rpcError('ANTIGRAVITY_CONNECTION_CLOSED');
    stdin.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n', 'utf8');
  }

  function request(method: string, params: RpcObject, timeoutMs: number): Promise<unknown> {
    if (pending.size >= MAX_RPC_PENDING) return Promise.reject(rpcError('ANTIGRAVITY_TOO_MANY_PENDING_REQUESTS'));
    if (fatal) return Promise.reject(fatal);
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(rpcError('ANTIGRAVITY_RPC_TIMEOUT'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timeout });
      try { send({ id, method, params }); }
      catch (error) {
        clearTimeout(timeout);
        pending.delete(id);
        reject(error instanceof Error ? error : rpcError('ANTIGRAVITY_STDIO_SEND_FAILED'));
      }
    });
  }

  function receive(chunk: Buffer | string): void {
    if (fatal) return;
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    if (Buffer.byteLength(buffer, 'utf8') > MAX_WIRE_LINE_BYTES) {
      fail(rpcError('ANTIGRAVITY_WIRE_LINE_TOO_LARGE'));
      return;
    }
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message: RpcObject | null;
      try { message = record(JSON.parse(line)); } catch { fail(rpcError('ANTIGRAVITY_INVALID_JSON_RPC')); return; }
      if (!message || message.jsonrpc !== '2.0') { fail(rpcError('ANTIGRAVITY_INVALID_JSON_RPC')); return; }
      const id = rpcId(message.id);
      if (id !== null && typeof message.method === 'string') {
        if (retiring) continue;
        try { send({ id, error: { code: -32601, message: 'Method not available during model discovery' } }); }
        catch { fail(rpcError('ANTIGRAVITY_UNSUPPORTED_REQUEST')); }
        continue;
      }
      if (id !== null) {
        const waiting = pending.get(id);
        if (!waiting) {
          if (retiring) continue;
          fail(rpcError('ANTIGRAVITY_UNMATCHED_RESPONSE'));
          return;
        }
        pending.delete(id);
        if (waiting.timeout) clearTimeout(waiting.timeout);
        if (message.error !== undefined) {
          const error = record(message.error);
          const code = typeof error?.code === 'number' ? error.code : 'unknown';
          waiting.reject(rpcError(`ANTIGRAVITY_ACP_ERROR_${code}`));
        } else if ('result' in message) {
          waiting.resolve(message.result);
        } else {
          waiting.reject(rpcError('ANTIGRAVITY_MISSING_RPC_RESULT'));
        }
      }
    }
  }

  const cancelSession = () => {
    if (!sessionId || cancelSent || closed || !stdin.writable) return;
    try {
      stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } }) + '\n', 'utf8');
      cancelSent = true;
    } catch { }
  };
  const onAbort = () => { cancelSession(); fail(rpcError('ANTIGRAVITY_ABORTED')); };
  const onStdoutError = () => fail(rpcError('ANTIGRAVITY_STDOUT_FAILED'));
  const onStdinError = () => fail(rpcError('ANTIGRAVITY_STDIN_FAILED'));
  stdout.on('data', receive);
  stdout.on('end', () => fail(rpcError('ANTIGRAVITY_STDOUT_CLOSED')));
  stdout.on('error', onStdoutError);
  stdin.on('error', onStdinError);
  child.stderr?.on('error', () => undefined);
  child.stderr?.resume?.();
  child.on('error', () => fail(rpcError('ANTIGRAVITY_PROCESS_START_FAILED')));
  child.on('exit', () => { closed = true; fail(rpcError('ANTIGRAVITY_PROCESS_EXITED')); });
  input.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    input.signal?.throwIfAborted();
    const timeout = input.initTimeoutMs ?? INIT_TIMEOUT_MS;
    const initialized = record(await request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'paradigmeve', title: 'ParadigmEve', version: APP_VERSION }
    }, timeout));
    if (initialized?.protocolVersion !== 1) throw rpcError('ANTIGRAVITY_UNSUPPORTED_ACP_VERSION');
    const rawVersion = record(initialized.agentInfo)?.version;
    if (!supportedAntigravityCliVersion(rawVersion)) {
      throw rpcError('ANTIGRAVITY_CLI_VERSION_UNSUPPORTED_OR_UNKNOWN');
    }
    supportsSessionClose = Boolean(record(record(initialized.agentCapabilities)?.sessionCapabilities)?.close);
    const advertised = Array.isArray(initialized.authMethods) ? initialized.authMethods : [];
    if (!advertised.some(entry => record(entry)?.id === authMethod)) {
      throw rpcError(authMethod === 'gemini-api-key' ? 'ANTIGRAVITY_API_KEY_AUTH_NOT_ADVERTISED' : 'ANTIGRAVITY_OAUTH_AUTH_NOT_ADVERTISED');
    }
    await request('authenticate', { methodId: authMethod }, timeout);
    const created = record(await request('session/new', { cwd: input.launch.cwd, mcpServers: [] }, timeout));
    const selectedSession = created?.sessionId;
    if (typeof selectedSession !== 'string' || selectedSession.length < 1 || selectedSession.length > 512) {
      throw rpcError('ANTIGRAVITY_SESSION_ID_INVALID');
    }
    sessionId = selectedSession;
    return parseAntigravityModelCatalog(created, typeof rawVersion === 'string' ? rawVersion : null, {
      authMode: authMethod,
      hasKey: input.hasKey === true,
      oauthSignedIn: input.oauthSignedIn ?? authMethod === 'oauth-personal'
    });
  } catch (error) {
    tryFailed = true;
    throw error;
  } finally {
    retiring = true;
    input.signal?.removeEventListener('abort', onAbort);
    cancelSession();
    if (supportsSessionClose && sessionId && !closed && !fatal && stdin.writable) {
      await request('session/close', { sessionId }, ACP_SESSION_CLOSE_TIMEOUT_MS).catch(() => undefined);
    }
    fail(rpcError('ANTIGRAVITY_PROCESS_CLOSED'));
    stdout.off('data', receive);
    try {
      await retireAcpProcess(
        child,
        childClosed,
        input.terminateTree ?? (pid => terminateProcessTree(pid, true)),
        input.shutdownGraceMs,
        input.shutdownForceMs
      );
    } catch (shutdownError) {
      if (!tryFailed) throw shutdownError;
    }
  }
}
