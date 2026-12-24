/**
 * App-owned local agent runtime primitives.
 *
 * This is deliberately below the broker/executor activation boundary. A local model must not
 * inherit ChatGPT's conversation-id authority, and a reachable inference endpoint is not a
 * worker identity. The broker will eventually re-issue one of these principals from its own
 * durable run/worker record before handing work to a local executor.
 */

import { randomUUID } from 'node:crypto';
import type { AgentBackendId } from '../shared/agent-backends.js';

export type LocalAgentBackendId = Extract<AgentBackendId, 'ollama' | 'openrouter' | 'custom' | 'antigravity'> | 'llamacpp';

export interface LocalAgentExecutionPrincipal {
  kind: 'local-agent';
  /** Process-local unguessable handle. Never sent to the model. */
  runtimeId: string;
  /** Exact backend frozen on the worker that owns this runtime. */
  backend: LocalAgentBackendId;
  /** Exact broker incarnation. A restarted/re-keyed run must receive a new principal. */
  runId: string;
  /** Exact worker slot inside that run. */
  agentId: string;
}

const issuedPrincipals = new Map<string, Omit<LocalAgentExecutionPrincipal, 'runtimeId'>>();

/**
 * Issues local execution authority inside the app process.
 *
 * This is not a credential for a model to carry. It is an internal capability handed directly
 * to the runtime/tool adapter after the broker has already decided which durable worker owns it.
 */
export function issueLocalAgentExecutionPrincipal(input: {
  backend: LocalAgentBackendId;
  runId: string;
  agentId: string;
}): LocalAgentExecutionPrincipal {
  if (!input.runId.trim()) throw new Error('LOCAL_AGENT_PRINCIPAL_INVALID: run id is required');
  if (!input.agentId.trim()) throw new Error('LOCAL_AGENT_PRINCIPAL_INVALID: agent id is required');
  const principal: LocalAgentExecutionPrincipal = {
    kind: 'local-agent',
    runtimeId: randomUUID(),
    backend: input.backend,
    runId: input.runId,
    agentId: input.agentId
  };
  issuedPrincipals.set(principal.runtimeId, {
    kind: principal.kind,
    backend: principal.backend,
    runId: principal.runId,
    agentId: principal.agentId
  });
  return principal;
}

export function revokeLocalAgentExecutionPrincipal(principal: LocalAgentExecutionPrincipal): void {
  issuedPrincipals.delete(principal.runtimeId);
}

export function localAgentExecutionPrincipalIssued(principal: LocalAgentExecutionPrincipal | null | undefined): boolean {
  if (!principal || principal.kind !== 'local-agent') return false;
  const issued = issuedPrincipals.get(principal.runtimeId);
  return !!issued &&
    issued.kind === principal.kind &&
    issued.backend === principal.backend &&
    issued.runId === principal.runId &&
    issued.agentId === principal.agentId;
}

export interface LocalAgentToolResult {
  content: string;
  isError?: boolean;
}

export interface LocalAgentTool {
  name: string;
  description: string;
  /** JSON Schema supplied to the local model. The adapter remains the execution authority. */
  inputSchema: Record<string, unknown>;
  invoke: (args: unknown, principal: LocalAgentExecutionPrincipal) => Promise<LocalAgentToolResult>;
}

export interface LocalAgentToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export type LocalAgentContent = string | Array<
  | { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }
  | { type: 'image_url'; image_url: { url: string } }
>;

export type LocalAgentMessage =
  | { role: 'system' | 'user'; content: LocalAgentContent }
  | { role: 'assistant'; content: LocalAgentContent; toolCalls?: LocalAgentToolCall[] }
  | { role: 'tool'; content: string; toolCallId: string; name: string; isError: boolean };

export type LocalAgentCompletion =
  | { type: 'final'; content: string }
  | { type: 'tool_calls'; content?: string; calls: LocalAgentToolCall[] };

export interface LocalAgentModelRequest {
  endpoint: string;
  model: string;
  messages: readonly LocalAgentMessage[];
  tools: ReadonlyArray<Pick<LocalAgentTool, 'name' | 'description' | 'inputSchema'>>;
  signal?: AbortSignal;
}

export interface LocalAgentModelRuntime {
  complete(request: LocalAgentModelRequest): Promise<LocalAgentCompletion>;
}

export type LocalAgentRuntimePrerequisiteReason =
  | 'principal-not-issued'
  | 'principal-backend-mismatch'
  | 'endpoint-missing'
  | 'endpoint-invalid'
  | 'model-missing'
  | 'tools-unavailable';

export type LocalAgentRuntimePrerequisites =
  | { ready: true; endpoint: string; model: string }
  | { ready: false; reason: LocalAgentRuntimePrerequisiteReason; detail: string };

function ipv4(host: string): number[] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  const parts = host.split('.').map(Number);
  return parts.every(part => part <= 255) ? parts : null;
}

function loopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

function sharedAddressSpace(host: string): boolean {
  const ip = ipv4(host);
  return !!ip && ip[0] === 100 && ip[1]! >= 64 && ip[1]! <= 127;
}

function privateNetworkHost(host: string): boolean {
  const ip = ipv4(host);
  if (ip) {
    const [a, b] = ip as [number, number];
    if (host === '100.100.100.100') return false;
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || sharedAddressSpace(host);
  }
  if (host.startsWith('[') && host.endsWith(']')) {
    if (host === '[fd7a:115c:a1e0::53]') return false;
    return /^\[f[cd][0-9a-f]{0,2}:/.test(host);
  }
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}ts\.net$/.test(host);
}

export const LOCAL_AGENT_ENDPOINT_RULE =
  'Use HTTPS, or HTTP on this computer (localhost). Ollama also accepts HTTP on a Tailscale address or MagicDNS name (machine.tailnet.ts.net) ' +
  'and on private VPN/LAN addresses (10.x, 172.16-31.x, 192.168.x, IPv6 fc00::/7). No credentials, query or fragment.';

export function normalizeLocalAgentEndpoint(raw: string, backend?: LocalAgentBackendId): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  if (/[?#@\\]/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  const host = url.hostname.toLowerCase();
  const plainHttpAllowed = loopbackHost(host) || (backend === 'ollama' && privateNetworkHost(host));
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && plainHttpAllowed)) return null;
  return url.toString().replace(/\/+$/, '');
}

export function unencryptedRemoteEndpoint(endpoint: string): boolean {
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  const host = url.hostname.toLowerCase();
  if (loopbackHost(host)) return false;
  return url.protocol === 'http:' || sharedAddressSpace(host);
}

export function localAgentRuntimePrerequisites(input: {
  backend: LocalAgentBackendId;
  principal?: LocalAgentExecutionPrincipal | null;
  endpoint?: string | null;
  model?: string | null;
  tools?: readonly LocalAgentTool[] | null;
  allowNoTools?: boolean;
}): LocalAgentRuntimePrerequisites {
  const principal = input.principal;
  if (!localAgentExecutionPrincipalIssued(principal)) {
    return {
      ready: false,
      reason: 'principal-not-issued',
      detail: 'A local worker needs an app-issued execution principal before it may call a model or a tool.'
    };
  }
  if (principal!.backend !== input.backend) {
    return {
      ready: false,
      reason: 'principal-backend-mismatch',
      detail: `The issued principal belongs to ${principal!.backend}, not ${input.backend}.`
    };
  }
  if (!input.endpoint?.trim()) {
    return { ready: false, reason: 'endpoint-missing', detail: 'No local-agent endpoint is configured.' };
  }
  const endpoint = normalizeLocalAgentEndpoint(input.endpoint, input.backend);
  if (!endpoint) {
    return {
      ready: false,
      reason: 'endpoint-invalid',
      detail: LOCAL_AGENT_ENDPOINT_RULE
    };
  }
  const model = input.model?.trim() ?? '';
  if (!model || model.length > 160) {
    return { ready: false, reason: 'model-missing', detail: 'A concrete local-agent model id is required.' };
  }
  if (!input.allowNoTools && !input.tools?.length) {
    return {
      ready: false,
      reason: 'tools-unavailable',
      detail: 'No app-authorized local tool surface is available for this worker.'
    };
  }
  const names = new Set<string>();
  for (const tool of input.tools ?? []) {
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(tool.name) || names.has(tool.name)) {
      return {
        ready: false,
        reason: 'tools-unavailable',
        detail: 'The local tool surface contains an invalid or duplicate tool name.'
      };
    }
    names.add(tool.name);
  }
  return { ready: true, endpoint, model };
}

export interface RunLocalAgentOptions {
  backend: LocalAgentBackendId;
  principal: LocalAgentExecutionPrincipal;
  endpoint: string;
  model: string;
  system: string;
  task: string;
  /** Exact prebuilt conversation, used by direct local chat. Worker callers omit this. */
  initialMessages?: readonly LocalAgentMessage[];
  tools: readonly LocalAgentTool[];
  runtime: LocalAgentModelRuntime;
  signal?: AbortSignal;
  /** Maximum tool-bearing rounds; one final-answer completion is reserved beyond this budget. */
  maxTurns?: number;
  maxToolCalls?: number;
  allowNoTools?: boolean;
}

export interface LocalAgentRunResult {
  final: string;
  turns: number;
  toolCalls: number;
}

/** The worker must stop; only a fresh, human-authorized continuation can proceed. */
export class LocalAgentAuthorizationRequired extends Error {
  constructor(readonly toolName: string, readonly detail: string) {
    super(`AWAITING_AUTHORIZATION: ${toolName}: ${detail}`);
  }
}

function needsHumanAuthorization(result: LocalAgentToolResult): boolean {
  // Explicit authorization contracts only. An ordinary TOOL_REJECTED, timeout or
  // ambiguous result is not evidence of a human denial or an approval request.
  return result.isError === true && /\b(?:APPROVAL_REQUIRED|AWAITING_AUTHORIZATION|HUMAN_APPROVAL_REQUIRED)\b/.test(result.content);
}

/**
 * Minimal app-owned model/tool loop.
 *
 * The model chooses only tool *names + arguments*. The principal never enters the prompt or
 * request body and is supplied to the app-owned tool adapter out-of-band. Unknown tools are
 * returned to the model as an error result rather than executed by guessing another surface.
 */
export async function runLocalAgent(options: RunLocalAgentOptions): Promise<LocalAgentRunResult> {
  const prerequisites = localAgentRuntimePrerequisites(options);
  if (!prerequisites.ready) {
    throw new Error(`LOCAL_AGENT_NOT_READY: ${prerequisites.reason}: ${prerequisites.detail}`);
  }
  const maxTurns = Math.max(1, Math.min(128, Math.floor(options.maxTurns ?? 32)));
  const maxToolCalls = Math.max(1, Math.min(512, Math.floor(options.maxToolCalls ?? 64)));
  const messages: LocalAgentMessage[] = options.initialMessages?.length
    ? options.initialMessages.map(message => ({ ...message })) as LocalAgentMessage[]
    : [
        { role: 'system', content: options.system },
        { role: 'user', content: options.task }
      ];
  const tools = new Map(options.tools.map((tool) => [tool.name, tool] as const));
  let toolCalls = 0;

  for (let turn = 1; turn <= maxTurns + 1; turn += 1) {
    options.signal?.throwIfAborted();
    const completion = await options.runtime.complete({
      endpoint: prerequisites.endpoint,
      model: prerequisites.model,
      messages,
      tools: turn > maxTurns || toolCalls >= maxToolCalls ? []
        : options.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      signal: options.signal
    });
    options.signal?.throwIfAborted();

    if (completion.type === 'final') {
      const final = completion.content.trim();
      if (!final) throw new Error('LOCAL_AGENT_PROTOCOL_ERROR: model returned an empty final answer');
      return { final, turns: turn, toolCalls };
    }
    if (turn > maxTurns) {
      throw new Error(`LOCAL_AGENT_TURN_LIMIT: model did not finish after ${maxTurns} tool rounds`);
    }
    if (!completion.calls.length) {
      throw new Error('LOCAL_AGENT_PROTOCOL_ERROR: tool-call completion contained no calls');
    }
    if (toolCalls + completion.calls.length > maxToolCalls) {
      throw new Error(`LOCAL_AGENT_TOOL_LIMIT: more than ${maxToolCalls} tool calls were requested`);
    }
    const ids = new Set<string>();
    for (const call of completion.calls) {
      if (!call.id || ids.has(call.id)) throw new Error('LOCAL_AGENT_PROTOCOL_ERROR: tool call ids must be non-empty and unique per turn');
      ids.add(call.id);
    }
    messages.push({ role: 'assistant', content: completion.content ?? '', toolCalls: completion.calls.map((call) => ({ ...call })) });
    for (const call of completion.calls) {
      toolCalls += 1;
      const tool = tools.get(call.name);
      let result: LocalAgentToolResult;
      if (!tool) {
        result = { content: `UNKNOWN_TOOL: ${call.name} is not available to this local worker.`, isError: true };
      } else {
        try {
          result = await tool.invoke(call.arguments, options.principal);
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          result = { content: `TOOL_EXECUTION_ERROR: ${detail}`, isError: true };
        }
      }
      if (needsHumanAuthorization(result)) {
        throw new LocalAgentAuthorizationRequired(call.name, result.content);
      }
      messages.push({
        role: 'tool',
        content: result.content,
        toolCallId: call.id,
        name: call.name,
        isError: result.isError === true
      });
    }
  }
  throw new Error(`LOCAL_AGENT_TURN_LIMIT: model did not finish within ${maxTurns} turns`);
}

/** Test seam only. Production principals are process-lifetime capabilities. */
export function resetLocalAgentRuntimeForTests(): void {
  issuedPrincipals.clear();
}
