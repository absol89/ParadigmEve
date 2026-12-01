
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { AntigravityAcpLaunchDescription } from './antigravity-acp-policy.js';
import { BUILD_FLAVOR } from '../shared/build-flavor.js';

const MAX_WIRE_LINE_BYTES = 1_048_576;
const MAX_TEXT_BYTES = 131_072;
const MAX_RPC_PENDING = 4;
const INIT_TIMEOUT_MS = 120_000;
const TURN_TIMEOUT_MS = 180_000;
const MINIMUM_CLI_VERSION = [1, 5, 1] as const;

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
  buildFlavor?: string;
  task: string;
  signal?: AbortSignal;
  decidePermission?: (request: { requestId: string | number; toolCall: unknown; options: unknown }) => Promise<AcpPermissionOutcome>;
  requireMode?: 'default';
  mcpServers?: readonly unknown[];
  onText?: (chunk: string) => void;
  onToolCall?: (call: AcpObservedToolCall) => void;

  spawnProcess?: typeof spawn;
  initTimeoutMs?: number;
  turnTimeoutMs?: number;
}
export interface AntigravityAcpRunResult {
  final: string;
  sessionId: string;
  rejectedPermissions: number;
  approvedPermissions: number;
  toolCalls: AcpObservedToolCall[];
}

const MAX_TOOL_CALLS = 512;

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
  timeout: ReturnType<typeof setTimeout>;
}


export async function runAntigravityAcp(input: AntigravityAcpRunInput): Promise<AntigravityAcpRunResult> {
  input.signal?.throwIfAborted();
  if (!input.task.trim()) throw rpcError('ANTIGRAVITY_EMPTY_TASK');
  const tail = input.launch.args.slice(-ANTIGRAVITY_ACP_ARGS.length);
  if (input.launch.shell !== false ||
      tail.join('\u0000') !== ANTIGRAVITY_ACP_ARGS.join('\u0000') ||
      (input.launch.args.length !== ANTIGRAVITY_ACP_ARGS.length && !input.launch.containment) ||
      !input.launch.env.GEMINI_API_KEY?.trim()) {
    throw rpcError('ANTIGRAVITY_UNSAFE_LAUNCH');
  }
  if (/(?:^|\n)\s*\/[a-z][a-z0-9-]*(?:\s|$)/im.test(input.task)) {
    throw rpcError('ANTIGRAVITY_SLASH_COMMAND_WORKER_FORBIDDEN');
  }

  const start = input.spawnProcess ?? spawn;
  const child = start(input.launch.command, [...input.launch.args], {
    cwd: input.launch.cwd,
    env: input.launch.env,
    shell: false,
    windowsHide: true,
    stdio: 'pipe'
  }) as ChildProcessWithoutNullStreams;
  const stdin = child.stdin;
  const stdout = child.stdout;
  if (!stdin || !stdout) throw rpcError('ANTIGRAVITY_STDIO_UNAVAILABLE');
  const stderr = child.stderr;

  const pending = new Map<string | number, Pending>();
  const decoder = new StringDecoder('utf8');
  let nextId = 1;
  let buffer = '';
  let sessionId: string | null = null;
  let messageText = '';
  let messageBytes = 0;
  let rejectedPermissions = 0;
  let approvedPermissions = 0;
  let peerViolation = false;
  const seenPermissionIds = new Set<string | number>();
  const toolCalls = new Map<string, AcpObservedToolCall>();
  let pendingDecisions = 0;
  let closed = false;
  let fatal: Error | null = null;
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
    for (const [, waiting] of pending) {
      clearTimeout(waiting.timeout);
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
      if (message.method === 'session/request_permission') {
        handlePermission(id, record(message.params));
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
        fail(rpcError('ANTIGRAVITY_UNMATCHED_RESPONSE'));
        return;
      }
      pending.delete(id);
      clearTimeout(waiting.timeout);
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
    if (seenPermissionIds.has(id)) {
      peerViolation = true;
      decline();
      return;
    }
    seenPermissionIds.add(id);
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

  const onAbort = () => {
    if (sessionId) {
      try { send({ method: 'session/cancel', params: { sessionId } }); } catch {  }
    }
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
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'paradigmeve', title: 'ParadigmEve', version: '2.4.8' }
    }, input.initTimeoutMs ?? INIT_TIMEOUT_MS));
    if (initialized?.protocolVersion !== 1) throw rpcError('ANTIGRAVITY_UNSUPPORTED_ACP_VERSION');
    if (!supportedAntigravityCliVersion(record(initialized.agentInfo)?.version)) {
      throw rpcError('ANTIGRAVITY_CLI_VERSION_UNSUPPORTED_OR_UNKNOWN');
    }

    const advertised = Array.isArray(initialized.authMethods) ? initialized.authMethods : [];
    const supportsKey = advertised.some((entry) => record(entry)?.id === 'gemini-api-key');
    if (!supportsKey) {
      throw rpcError('ANTIGRAVITY_API_KEY_AUTH_NOT_ADVERTISED');
    }
    await request('authenticate', { methodId: 'gemini-api-key' }, input.initTimeoutMs ?? INIT_TIMEOUT_MS);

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

    const completed = record(await request('session/prompt', {
      sessionId, prompt: [{ type: 'text', text: input.task }]
    }, input.turnTimeoutMs ?? TURN_TIMEOUT_MS));
    if (completed?.stopReason !== 'end_turn') throw rpcError('ANTIGRAVITY_PROMPT_NOT_COMPLETED');
    if (pendingDecisions) throw rpcError('ANTIGRAVITY_PERMISSION_STILL_PENDING');
    if (peerViolation) throw rpcError('ANTIGRAVITY_UNSUPPORTED_TOOL_REQUEST');
    if (rejectedPermissions && !input.decidePermission) throw rpcError('ANTIGRAVITY_PERMISSION_REQUIRES_HUMAN');
    const final = messageText.trim();
    if (!final) throw Object.assign(rpcError('ANTIGRAVITY_EMPTY_ANSWER'), localDiagnostics ? { acpDiagnostic: acpDiagnostic() } : {});
    const providerError = providerErrorInText(final);
    if (providerError) throw rpcError(providerError);
    return { final, sessionId, rejectedPermissions, approvedPermissions, toolCalls: [...toolCalls.values()] };
  } finally {
    input.signal?.removeEventListener('abort', onAbort);
    fail(rpcError('ANTIGRAVITY_PROCESS_CLOSED'));
    stdout.off('data', receive);
    stdout.off('error', onStdoutError);
    stderr?.off('data', onStderrData);
    try { child.kill(); } catch {  }
    stdin.destroy();
  }
}
