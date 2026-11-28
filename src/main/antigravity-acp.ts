
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { AntigravityAcpLaunchDescription } from './antigravity-acp-policy.js';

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

export interface AntigravityAcpRunInput {
  launch: AntigravityAcpLaunchDescription;
  task: string;
  signal?: AbortSignal;

  spawnProcess?: typeof spawn;
  initTimeoutMs?: number;
  turnTimeoutMs?: number;
}
export interface AntigravityAcpRunResult {
  final: string;
  sessionId: string;
  rejectedPermissions: number;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout>;
}


export async function runAntigravityAcp(input: AntigravityAcpRunInput): Promise<AntigravityAcpRunResult> {
  input.signal?.throwIfAborted();
  if (!input.task.trim()) throw rpcError('ANTIGRAVITY_EMPTY_TASK');
  if (input.launch.shell !== false ||
      input.launch.args.join('\u0000') !== ['acp', '--sandbox', '--disable-telemetry'].join('\u0000') ||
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
  let peerViolation = false;
  let closed = false;
  let fatal: Error | null = null;
  let diagnosticBytes = 0;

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
        rejectedPermissions++;
        try { send({ id, result: { outcome: { outcome: 'cancelled' } } }); }
        catch { fail(rpcError('ANTIGRAVITY_PERMISSION_DENIAL_FAILED')); }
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
    if (!sessionId || params?.sessionId !== sessionId) return;
    const update = record(params.update);
    if (update?.sessionUpdate !== 'agent_message_chunk') return;
    const content = record(update.content);
    if (content?.type !== 'text' || typeof content.text !== 'string') return;
    messageBytes += Buffer.byteLength(content.text, 'utf8');
    if (messageBytes > MAX_TEXT_BYTES) {
      fail(rpcError('ANTIGRAVITY_OUTPUT_TOO_LARGE'));
      return;
    }
    messageText += content.text;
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
      cwd: input.launch.cwd, mcpServers: []
    }, input.initTimeoutMs ?? INIT_TIMEOUT_MS));
    const selectedSession = created?.sessionId;
    if (typeof selectedSession !== 'string' || selectedSession.length < 1 || selectedSession.length > 512) {
      throw rpcError('ANTIGRAVITY_SESSION_ID_INVALID');
    }
    sessionId = selectedSession;

    const completed = record(await request('session/prompt', {
      sessionId, prompt: [{ type: 'text', text: input.task }]
    }, input.turnTimeoutMs ?? TURN_TIMEOUT_MS));
    if (completed?.stopReason !== 'end_turn') throw rpcError('ANTIGRAVITY_PROMPT_NOT_COMPLETED');
    if (peerViolation) throw rpcError('ANTIGRAVITY_UNSUPPORTED_TOOL_REQUEST');
    if (rejectedPermissions) throw rpcError('ANTIGRAVITY_PERMISSION_REQUIRES_HUMAN');
    const final = messageText.trim();
    if (!final) throw rpcError('ANTIGRAVITY_EMPTY_ANSWER');
    return { final, sessionId, rejectedPermissions };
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
