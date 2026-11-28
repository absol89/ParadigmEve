/**
 * Gemini as the orchestrator of an Eve chat (spec §9, gate 5).
 *
 * The user picks Gemini in Eve's own composer. Each turn is one Antigravity ACP session that
 * answers in the chat and may delegate tool work to ParadigmEve workers. Identity is the real
 * app-owned chat session and conversation (O-01/O-02): delegation goes through the same
 * `delegate_worker` the other app chats use, so the broker sees this chat as the parent, and a
 * worker's result returns to exactly this chat.
 *
 * Gemini reaches `delegate_worker` through a stdio MCP server that the CLI starts: a tiny shim
 * run by Eve's own Node (Electron as Node). The shim holds no authority. It forwards each call
 * over a per-turn local pipe guarded by a random token; Eve checks the token, then runs the
 * call as this chat. The bridge closes when the turn ends, so a later call cannot reach it.
 *
 * The orchestrator itself never edits or runs commands: permission requests for those are
 * refused, and it may read only the chat's current project. Delegation is Gemini → Gemini
 * only (O-04); other worker providers need their own consent design first.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import type { AcpPermissionOutcome, AntigravityAcpRunInput } from './antigravity-acp.js';
import { runAntigravityAcp } from './antigravity-acp.js';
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
/** A delegated worker may run for minutes; the turn must outlive the broker's own wait. */
const ORCHESTRATOR_TURN_TIMEOUT_MS = 15 * 60_000;

/**
 * The MCP stdio server the CLI starts. Plain Node, no dependencies; it is written into the
 * disposable run folder per turn. It forwards `tools/call` to Eve and nothing else.
 */
export const BRIDGE_SHIM_SOURCE = String.raw`'use strict';
const net = require('node:net');
const readline = require('node:readline');
const PIPE = process.env.EVE_ACP_BRIDGE;
const TOKEN = process.env.EVE_ACP_TOKEN;
const TOOLS = [{
  name: 'delegate_worker',
  description: 'Delegate one tool-requiring task (reading, editing or testing files) to a ParadigmEve worker and wait for that exact worker result.',
  inputSchema: { type: 'object', properties: { task: { type: 'string', minLength: 1, maxLength: 4000 }, label: { type: 'string', minLength: 1, maxLength: 60 } }, required: ['task'], additionalProperties: false }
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
    send({ id: message.id, result: await forward(String(params.name), params.arguments || {}) });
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

/** Pipe name for this turn: a named pipe on Windows, a socket in the run folder elsewhere. */
export function bridgePipePath(runDir: string, platform: NodeJS.Platform = process.platform): string {
  const id = randomBytes(8).toString('hex');
  return platform === 'win32' ? `\\\\.\\pipe\\paradigmeve-acp-${id}` : path.join(runDir, `b-${id}.sock`);
}

/**
 * Serves exactly one turn. Each connection carries one call; a wrong token, an oversized line
 * or a call after close is refused without running anything.
 */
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

/** True only for a permission request that is a call to this chat's own delegate tool. */
export function isBridgeToolCall(toolCall: unknown): boolean {
  if (!toolCall || typeof toolCall !== 'object') return false;
  const row = toolCall as { kind?: unknown; title?: unknown; rawInput?: unknown };
  if (row.kind !== undefined && row.kind !== 'other') return false;
  if (typeof row.title !== 'string' || !row.title.includes(DELEGATE_TOOL) || !row.title.toLowerCase().includes(ORCHESTRATOR_MCP_SERVER)) return false;
  const input = row.rawInput;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const keys = Object.keys(input);
  const args = input as { task?: unknown; label?: unknown };
  return keys.every(key => key === 'task' || key === 'label') && typeof args.task === 'string' &&
    args.task.length > 0 && args.task.length <= 4000 && (args.label === undefined || typeof args.label === 'string');
}

/** The chat's current project as a read-only grant, or null. Never a write grant. */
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
  /** Prior turns, oldest first, already text-only. */
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  system: string;
  principal: LocalAgentExecutionPrincipal;
  /** The app chat's broker tools (delegate mode); only `delegate_worker` is used. */
  delegateTools: LocalAgentTool[];
  signal: AbortSignal;
  onText(chunk: string): void;
}

export interface GeminiChatDeps {
  verifyCli(executable: string): Promise<string>;
  apiKey(): Promise<string>;
  runAcp(input: AntigravityAcpRunInput): ReturnType<typeof runAntigravityAcp>;
  nodeExecutable: string;
}

const defaultDeps: GeminiChatDeps = {
  verifyCli: verifyOfficialAntigravityExecutable,
  apiKey: async () => (await getSecret('antigravityGeminiApiKey'))?.trim() ?? '',
  runAcp: runAntigravityAcp,
  nodeExecutable: process.execPath
};

function transcript(input: GeminiChatTurnInput): string {
  const lines = input.history.map(turn => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.text}`);
  return `${input.system}\n\n# Conversation so far (the last User message is the one to answer)\n\n${lines.join('\n\n')}`;
}

export async function runGeminiChatTurn(input: GeminiChatTurnInput, deps: GeminiChatDeps = defaultDeps): Promise<string> {
  const config = getConfig();
  const cli = config.agentRuntime.antigravity?.executablePath.trim() ?? '';
  if (!cli) throw new Error('ANTIGRAVITY_CLI_NOT_CONFIGURED');
  const grant = orchestratorGrant(input.conversationId);
  const staged = await stageAntigravityRun({
    purpose: 'orchestrator', cli, projectReal: grant?.projectReal ?? null,
    verifyCli: deps.verifyCli, apiKey: deps.apiKey, signal: input.signal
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
      // The orchestrator only reads its chat's project; it never edits or runs commands itself.
      const decision = await decideAcpPermission(request.toolCall, request.options, grant, {
        globalReadOnly: true, editCapability: false, commandCapability: false, shellContainmentProofId: null
      });
      if (!decision.allow) return decision.outcome;
      return effectiveCapabilities(getConfig()).read !== false ? decision.outcome : { outcome: 'cancelled' };
    };
    const result = await deps.runAcp({
      launch: staged.launch,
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
