import { app } from 'electron';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import type { GeminiAuthMode, ReasoningEffort } from '../shared/session.js';
import type { AcpPermissionOutcome, AntigravityAcpRunInput } from './antigravity-acp.js';
import { runAntigravityAcp } from './antigravity-acp.js';
import { antigravityOAuthProfileRoot } from './antigravity-acp-policy.js';
import { decideAcpPermission, parsePermissionOptions, type AcpProjectGrant } from './antigravity-acp-permissions.js';
import { verifyOfficialAntigravityExecutable } from './antigravity-cli-integrity.js';
import { stageAntigravityRun } from './antigravity-run.js';
import { effectiveCapabilities, getConfig } from './config.js';
import type { LocalAgentTool, LocalAgentExecutionPrincipal } from './local-agent-runtime.js';
import { isContained } from './sandbox.js';
import { getSecret } from './secrets.js';
import { workspaceForChat } from './workspace.js';

export const ORCHESTRATOR_MCP_SERVER = 'paradigmeve';
const DELEGATE_TOOL = 'delegate_worker';
const MAX_BRIDGE_LINE = 64 * 1024;
const ORCHESTRATOR_TURN_TIMEOUT_MS = 15 * 60_000;

export const BRIDGE_SHIM_SOURCE = String.raw`'use strict';
const net = require('node:net');
const readline = require('node:readline');
const PIPE = process.env.EVE_ACP_BRIDGE;
const TOKEN = process.env.EVE_ACP_TOKEN;
const TOOLS = [{
  name: 'delegate_worker',
  description: 'Delegate one tool-requiring task (reading, editing or testing files) to a ParadigmEve worker and wait for that exact worker result.',
  inputSchema: { type: 'object', properties: { task: { type: 'string', minLength: 1, maxLength: 4000 }, label: { type: 'string', minLength: 1, maxLength: 60 }, model: { type: 'string', minLength: 1, maxLength: 80, description: 'Exact worker model id; omit for app settings.' }, reasoning_effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh'] }, scope: { type: 'string', enum: ['project', 'text-only'], description: 'project (default) or text-only (no files).' } }, required: ['task'], additionalProperties: false }
}];
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
function forward(name, args) {
  return new Promise((resolve) => {
    const socket = net.connect(PIPE);
    let reply = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(JSON.stringify({ token: TOKEN, name, arguments: args }) + '\n'));
    socket.on('data', (chunk) => { reply += chunk; if (reply.length > 1048576) socket.destroy(); });
    socket.on('error', () => resolve({ content: [{ type: 'text', text: 'PARADIGMEVE_BRIDGE_UNAVAILABLE: this turn has ended or Eve refused the call.' }], isError: true }));
    socket.on('close', () => {
      try { resolve(JSON.parse(reply)); }
      catch { resolve({ content: [{ type: 'text', text: 'PARADIGMEVE_BRIDGE_UNAVAILABLE' }], isError: true }); }
    });
  });
}
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (!message || message.id === undefined || typeof message.method !== 'string') return;
  if (message.method === 'initialize') {
    send({ id: message.id, result: { protocolVersion: (message.params && message.params.protocolVersion) || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'paradigmeve', version: '1' } } });
  } else if (message.method === 'tools/list') {
    send({ id: message.id, result: { tools: TOOLS } });
  } else if (message.method === 'tools/call') {
    const params = message.params || {};
    const args = Object.assign({}, params.arguments || {});
    delete args.toolSummary;
    send({ id: message.id, result: await forward(String(params.name), args) });
  } else if (message.method === 'ping') {
    send({ id: message.id, result: {} });
  } else {
    send({ id: message.id, error: { code: -32601, message: 'Method not found' } });
  }
});
`;

export interface BridgeResult {
  content: Array<{ type: 'text'; text: string }>;
  isError: boolean;
}

export interface DelegationBridge {
  pipe: string;
  token: string;
  close(): Promise<void>;
}

export function bridgePipePath(runDir: string, platform: NodeJS.Platform = process.platform): string {
  const id = randomBytes(8).toString('hex');
  if (platform === 'win32') return `\\\\.\\pipe\\paradigmeve-acp-${id}`;
  const socket = path.posix.join(runDir, `b-${id}.sock`);
  return Buffer.byteLength(socket, 'utf8') <= 100 ? socket : path.posix.join('/tmp', `b-${id}.sock`);
}

export async function startDelegationBridge(
  pipe: string,
  handle: (name: string, args: unknown) => Promise<BridgeResult>
): Promise<DelegationBridge> {
  const token = randomBytes(32).toString('hex');
  const expected = Buffer.from(token, 'utf8');
  let open = true;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    let buffer = '';
    let handled = false;
    const refuse = (text: string) => socket.end(JSON.stringify({ content: [{ type: 'text', text }], isError: true }));
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk: string) => {
      if (handled) return;
      buffer += chunk;
      if (buffer.length > MAX_BRIDGE_LINE) {
        handled = true;
        refuse('PARADIGMEVE_BRIDGE_REQUEST_TOO_LARGE');
        return;
      }
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      handled = true;
      let request: { token?: unknown; name?: unknown; arguments?: unknown };
      try { request = JSON.parse(buffer.slice(0, newline)); } catch { refuse('PARADIGMEVE_BRIDGE_INVALID_REQUEST'); return; }
      const presented = Buffer.from(typeof request.token === 'string' ? request.token : '', 'utf8');
      if (!open || presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
        refuse('PARADIGMEVE_BRIDGE_REFUSED');
        return;
      }
      void handle(String(request.name), request.arguments ?? {})
        .catch((): BridgeResult => ({ content: [{ type: 'text', text: 'PARADIGMEVE_BRIDGE_CALL_FAILED' }], isError: true }))
        .then(result => { if (!socket.destroyed) socket.end(JSON.stringify(result)); });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(pipe, () => { server.off('error', reject); resolve(); });
  });
  return {
    pipe,
    token,
    close: () => new Promise<void>((resolve) => {
      open = false;
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    })
  };
}

const DIRECT_BRIDGE_TITLE = /^Run mcp_paradigmeve_delegate_worker\??$/;
const PROXIED_BRIDGE_TITLE = /^MCP Tool delegate_worker\??$/;

function plainRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

const DELEGATE_ARGUMENT_KEYS = new Set(['task', 'label', 'model', 'reasoning_effort', 'scope', 'toolSummary']);

function delegateArguments(value: unknown): boolean {
  const args = plainRecord(value);
  if (!args) return false;
  return Object.keys(args).every(key => DELEGATE_ARGUMENT_KEYS.has(key)) &&
    typeof args.task === 'string' && args.task.length > 0 && args.task.length <= 4000 &&
    ['label', 'model', 'reasoning_effort', 'scope'].every(key => args[key] === undefined || typeof args[key] === 'string');
}

export function isBridgeToolCall(toolCall: unknown): boolean {
  const row = plainRecord(toolCall);
  if (!row || ['edit', 'delete', 'move', 'read', 'search', 'fetch'].includes(String(row.kind))) return false;
  const title = typeof row.title === 'string' ? row.title.trim() : '';
  const input = plainRecord(row.rawInput);
  if (!input || typeof input.CommandLine === 'string') return false;
  if (DIRECT_BRIDGE_TITLE.test(title)) return delegateArguments(input);
  if (PROXIED_BRIDGE_TITLE.test(title)) {
    return input.ServerName === ORCHESTRATOR_MCP_SERVER && input.ToolName === DELEGATE_TOOL &&
      (input.Arguments === undefined || delegateArguments(input.Arguments));
  }
  return false;
}

export function orchestratorGrant(conversationId: string | null): AcpProjectGrant | null {
  const workspace = workspaceForChat(conversationId);
  if (!workspace) return null;
  const rootName = workspace.virtual.split('/').filter(Boolean)[0]?.toLowerCase();
  const root = getConfig().roots.find(candidate => candidate.name.toLowerCase() === rootName);
  if (!root || !isContained(root.path, workspace.real)) return null;
  return {
    grantId: `orchestrator:${randomBytes(8).toString('hex')}`, access: 'read-only', rootName: root.name, rootPath: root.path,
    projectReal: workspace.real, projectVirtual: workspace.virtual, issuedAt: Date.now()
  };
}

export interface GeminiChatTurnInput {
  sessionId: string;
  conversationId: string;
  model?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  system: string;
  principal: LocalAgentExecutionPrincipal;
  delegateTools: LocalAgentTool[];
  signal: AbortSignal;
  onText(chunk: string): void;
}

export interface GeminiChatDeps {
  verifyCli(executable: string): Promise<string>;
  apiKey(): Promise<string>;
  runAcp(input: AntigravityAcpRunInput): ReturnType<typeof runAntigravityAcp>;
  oauthProfileRoot?(): string;
  nodeExecutable: string;
}

const defaultDeps: GeminiChatDeps = {
  verifyCli: verifyOfficialAntigravityExecutable,
  apiKey: async () => (await getSecret('antigravityGeminiApiKey'))?.trim() ?? '',
  runAcp: runAntigravityAcp,
  oauthProfileRoot: () => antigravityOAuthProfileRoot(app.getPath('userData')),
  nodeExecutable: process.execPath
};

function transcript(input: GeminiChatTurnInput): string {
  const lines = input.history.map(turn => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.text}`);
  return `${input.system}\n\n# Conversation so far (the last User message is the one to answer)\n\n${lines.join('\n\n')}`;
}

export async function runGeminiChatTurn(input: GeminiChatTurnInput, deps: GeminiChatDeps = defaultDeps): Promise<string> {
  const model = input.model?.trim();
  if (!model || model === 'default') throw new Error('ANTIGRAVITY_CHAT_MODEL_REQUIRED');
  const config = getConfig();
  const cli = config.agentRuntime.antigravity?.executablePath.trim() ?? '';
  if (!cli) throw new Error('ANTIGRAVITY_CLI_NOT_CONFIGURED');
  const authMode: GeminiAuthMode = config.agentRuntime.antigravity?.authMode ?? 'gemini-api-key';
  const grant = orchestratorGrant(input.conversationId);
  const staged = await stageAntigravityRun({
    purpose: 'orchestrator',
    cli,
    projectReal: grant?.projectReal ?? null,
    authMode,
    ...(authMode === 'oauth-personal' ? { oauthProfileRoot: (deps.oauthProfileRoot ?? defaultDeps.oauthProfileRoot!)() } : {}),
    verifyCli: deps.verifyCli,
    apiKey: deps.apiKey,
    signal: input.signal
  });
  const delegate = input.delegateTools.find(tool => tool.name === DELEGATE_TOOL);
  let bridge: DelegationBridge | null = null;
  try {
    bridge = await startDelegationBridge(bridgePipePath(staged.workDir), async (name, args) => {
      if (name !== DELEGATE_TOOL || !delegate) {
        return { content: [{ type: 'text', text: 'PARADIGMEVE_DELEGATION_UNAVAILABLE: turn on multi-agent work in Settings to delegate.' }], isError: true };
      }
      if (getConfig().multiAgent.workerRuntime !== 'antigravity') {
        return { content: [{ type: 'text', text: 'GEMINI_ORCHESTRATOR_GEMINI_WORKERS_ONLY: a Gemini chat delegates only to Gemini workers. Choose Google Antigravity ACP under Worker execution, or answer without delegating.' }], isError: true };
      }
      if (authMode === 'oauth-personal' && !(await deps.apiKey())) {
        return { content: [{ type: 'text', text: 'ANTIGRAVITY_EXPLICIT_API_KEY_REQUIRED: delegated Gemini workers use a Gemini API key under Settings → Agents & automation. Answer directly without delegating, or add an API key for workers.' }], isError: true };
      }
      const result = await delegate.invoke(args, input.principal);
      return { content: [{ type: 'text', text: result.content }], isError: result.isError === true };
    });
    const shim = path.join(staged.workDir, 'paradigmeve-mcp-bridge.cjs');
    await writeFile(shim, BRIDGE_SHIM_SOURCE, { mode: 0o600 });
    const decidePermission = async (request: { toolCall: unknown; options: unknown }): Promise<AcpPermissionOutcome> => {
      if (isBridgeToolCall(request.toolCall)) {
        const once = parsePermissionOptions(request.options).find(option => option.kind === 'allow_once');
        return once ? { outcome: 'selected', optionId: once.optionId } : { outcome: 'cancelled' };
      }
      const decision = await decideAcpPermission(request.toolCall, request.options, grant, {
        globalReadOnly: true, editCapability: false, commandCapability: false, shellContainmentProofId: null
      });
      if (!decision.allow) return decision.outcome;
      return effectiveCapabilities(getConfig()).read !== false ? decision.outcome : { outcome: 'cancelled' };
    };
    const result = await deps.runAcp({
      launch: staged.launch,
      authMethod: authMode,
      model,
      reasoningEffort: input.reasoningEffort ?? null,
      task: transcript(input),
      signal: input.signal,
      requireMode: 'default',
      decidePermission,
      onText: input.onText,
      turnTimeoutMs: ORCHESTRATOR_TURN_TIMEOUT_MS,
      mcpServers: [{
        name: ORCHESTRATOR_MCP_SERVER,
        command: deps.nodeExecutable,
        args: [shim],
        env: [
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
          { name: 'EVE_ACP_BRIDGE', value: bridge.pipe },
          { name: 'EVE_ACP_TOKEN', value: bridge.token }
        ]
      }]
    });
    return result.final;
  } finally {
    await bridge?.close().catch(() => undefined);
    await staged.remove().catch(() => undefined);
  }
}
