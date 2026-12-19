import { spawn as spawnProcess } from 'node:child_process';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '', getVersion: () => '0.0.0', getAppPath: () => process.cwd(), isPackaged: false },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (value: string) => Buffer.from(value, 'utf8'),
    decryptStringAsync: async (buffer: Buffer) => ({ result: buffer.toString('utf8'), shouldReEncrypt: false })
  },
  clipboard: { readText: () => '', writeText: () => undefined },
  shell: { openExternal: async () => undefined }
}));

const { defaultConfig, getConfig, initConfigPath, saveConfig } = await import('../src/main/config.js');
const {
  BRIDGE_SHIM_SOURCE, bridgePipePath, isBridgeToolCall, runGeminiChatTurn, startDelegationBridge
} = await import('../src/main/gemini-orchestrator.js');
const { antigravityExecutableName } = await import('../src/main/antigravity-cli-integrity.js');
const { issueLocalAgentExecutionPrincipal } = await import('../src/main/local-agent-runtime.js');
const { resetWorkspaces, setWorkspaceFor } = await import('../src/main/workspace.js');
const { makeTempDir, removeTempDir } = await import('./helpers.js');
import type { AntigravityAcpRunInput } from '../src/main/antigravity-acp.js';
import type { LocalAgentTool } from '../src/main/local-agent-runtime.js';

let dir = '';
let project = '';
let shimPath = '';

beforeAll(async () => {
  dir = await makeTempDir('eve-gemini-orchestrator-');
  project = path.join(dir, 'approved', 'repo');
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(path.join(project, 'README.md'), 'hello\n');
  shimPath = path.join(dir, 'shim.cjs');
  await fs.writeFile(shimPath, BRIDGE_SHIM_SOURCE);
  initConfigPath(dir);
});

afterAll(async () => {
  resetWorkspaces();
  await removeTempDir(dir);
});

function mcpClient(command: string, args: string[], env: Record<string, string>) {
  const child = spawnProcess(command, args, { env: { ...process.env, ...env }, stdio: 'pipe' });
  let buffer = '';
  const waiting = new Map<number, (message: any) => void>();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      waiting.get(message.id)?.(message);
    }
  });
  let id = 0;
  return {
    call: (method: string, params: unknown = {}) => new Promise<any>((resolve) => {
      const next = ++id;
      waiting.set(next, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: next, method, params }) + '\n');
    }),
    close: () => child.kill()
  };
}

describe('per-turn delegation bridge and MCP shim', () => {
  it('keeps Unix socket addresses short when the staged directory is too long for macOS', () => {
    const longRunDir = path.join(dir, 'nested-'.repeat(24));
    for (const platform of ['darwin', 'linux'] as const) {
      const socket = bridgePipePath(longRunDir, platform);
      expect(Buffer.byteLength(socket, 'utf8')).toBeLessThan(104);
      expect(socket).toMatch(/^\/tmp\/b-[0-9a-f]{16}\.sock$/);
    }
    expect(bridgePipePath('/tmp/eve-run', 'darwin')).toMatch(/^\/tmp\/eve-run\/b-[0-9a-f]{16}\.sock$/);
  });

  it.runIf(process.platform !== 'win32')('starts and closes the authenticated bridge with a long Unix run path', async () => {
    const socket = bridgePipePath(path.join(dir, 'nested-'.repeat(24)));
    const bridge = await startDelegationBridge(socket, async () => ({ content: [{ type: 'text', text: 'ok' }], isError: false }));
    const client = mcpClient(process.execPath, [shimPath], { EVE_ACP_BRIDGE: bridge.pipe, EVE_ACP_TOKEN: bridge.token });
    try {
      const reply = await client.call('tools/call', { name: 'delegate_worker', arguments: { task: 'hello' } });
      expect(reply.result).toEqual({ content: [{ type: 'text', text: 'ok' }], isError: false });
    } finally {
      client.close();
      await bridge.close();
    }
  });

  it('lists only delegate_worker and forwards a call with the right token', async () => {
    const calls: Array<[string, unknown]> = [];
    const bridge = await startDelegationBridge(bridgePipePath(dir), async (name, args) => {
      calls.push([name, args]);
      return { content: [{ type: 'text', text: 'worker said ok' }], isError: false };
    });
    const client = mcpClient(process.execPath, [shimPath], { EVE_ACP_BRIDGE: bridge.pipe, EVE_ACP_TOKEN: bridge.token });
    try {
      expect((await client.call('initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.name).toBe('paradigmeve');
      expect((await client.call('tools/list')).result.tools.map((tool: { name: string }) => tool.name)).toEqual(['delegate_worker']);
      const result = await client.call('tools/call', { name: 'delegate_worker', arguments: { task: 'Run the tests.' } });
      expect(result.result).toEqual({ content: [{ type: 'text', text: 'worker said ok' }], isError: false });
      expect(calls).toEqual([['delegate_worker', { task: 'Run the tests.' }]]);
    } finally {
      client.close();
      await bridge.close();
    }
  });

  it('refuses a wrong token and every call after the turn has ended', async () => {
    let ran = 0;
    const bridge = await startDelegationBridge(bridgePipePath(dir), async () => { ran++; return { content: [], isError: false }; });
    const wrong = mcpClient(process.execPath, [shimPath], { EVE_ACP_BRIDGE: bridge.pipe, EVE_ACP_TOKEN: 'f'.repeat(64) });
    const late = mcpClient(process.execPath, [shimPath], { EVE_ACP_BRIDGE: bridge.pipe, EVE_ACP_TOKEN: bridge.token });
    try {
      const refused = await wrong.call('tools/call', { name: 'delegate_worker', arguments: { task: 'x' } });
      expect(refused.result).toMatchObject({ isError: true, content: [{ text: 'PARADIGMEVE_BRIDGE_REFUSED' }] });
      await bridge.close();
      const closed = await late.call('tools/call', { name: 'delegate_worker', arguments: { task: 'x' } });
      expect(closed.result.isError).toBe(true);
      expect(ran).toBe(0);
    } finally {
      wrong.close();
      late.close();
    }
  });

  it('approves agy permission requests for its own delegate tool in both shapes agy sends (T3 fixtures)', () => {
    const direct = { toolCallId: 'c1', kind: 'execute', title: 'Run mcp_paradigmeve_delegate_worker?',
      rawInput: { task: 'Edit README', label: 'docs', toolSummary: 'Delegating README edit' } };
    const proxied = { toolCallId: 'c2', kind: 'execute', title: 'MCP Tool delegate_worker',
      rawInput: { ServerName: 'paradigmeve', ToolName: 'delegate_worker', Arguments: { task: 'Edit README' } } };
    expect(isBridgeToolCall(direct)).toBe(true);
    expect(isBridgeToolCall({ ...direct, title: 'Run mcp_paradigmeve_delegate_worker' })).toBe(true);
    expect(isBridgeToolCall({ ...direct, kind: 'other' })).toBe(true);
    expect(isBridgeToolCall(proxied)).toBe(true);
    for (const spoof of [
      { ...direct, kind: 'edit' },
      { ...direct, title: 'Running delegate_worker' },
      { ...direct, title: 'Run mcp_other_delegate_worker?' },
      { ...direct, title: 'Run mcp_paradigmeve_run_shell?' },
      { ...direct, rawInput: { task: 'x', command: 'rm -rf /' } },
      { ...direct, rawInput: { task: '' } },
      { ...direct, rawInput: { task: 'x', CommandLine: 'Run mcp_paradigmeve_delegate_worker' } },
      { ...direct, rawInput: 'delegate_worker' },
      { ...proxied, rawInput: { ServerName: 'other', ToolName: 'delegate_worker' } },
      { ...proxied, rawInput: { ServerName: 'paradigmeve', ToolName: 'run_shell' } },
      { ...proxied, title: 'MCP Tool create_issue' },
      { ...proxied, rawInput: { ServerName: 'paradigmeve', ToolName: 'delegate_worker', Arguments: { task: 'x', cmd: 'y' } } },
      null
    ]) expect(isBridgeToolCall(spoof), JSON.stringify(spoof)).toBe(false);
  });
});

describe('Gemini chat turn (T-21)', () => {
  let cli = '';
  beforeEach(async () => {
    resetWorkspaces();
    cli = path.join(dir, antigravityExecutableName());
    await fs.writeFile(cli, 'fake CLI');
    const base = defaultConfig();
    await saveConfig({
      ...base,
      roots: [{ name: 'approved', path: path.join(dir, 'approved') }],
      multiAgent: { ...base.multiAgent, enabled: true, workerRuntime: 'antigravity', workerAccess: 'read-write' },
      agentRuntime: { ...base.agentRuntime, antigravity: { executablePath: cli, shell: 'off' } }
    });
  });

  function delegateTool(log: unknown[]): LocalAgentTool {
    return {
      name: 'delegate_worker', description: '', inputSchema: {},
      invoke: async (args, principal) => { log.push({ args, agentId: principal.agentId }); return { content: '[worker-1 finished] README updated' }; }
    };
  }

  it('reads the chat project, refuses its own edits and commands, and delegates through the exact chat principal', async () => {
    setWorkspaceFor('chat:ollama-chat-1', { virtual: '/approved/repo', real: project });
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'antigravity', runId: 'chat:s-1', agentId: 'turn-1' });
    const delegated: unknown[] = [];
    const outcomes: string[] = [];
    let seen: AntigravityAcpRunInput | undefined;
    const reply = await runGeminiChatTurn({
      sessionId: 's-1', conversationId: 'ollama-chat-1', model: 'gemini-pro-orchestrator', system: 'SYSTEM',
      history: [{ role: 'user', text: 'Please update the README.' }],
      principal, delegateTools: [delegateTool(delegated)], signal: new AbortController().signal, onText: () => undefined
    }, {
      verifyCli: async () => 'hash', apiKey: async () => 'test-only-key', nodeExecutable: process.execPath,
      runAcp: async (input) => {
        seen = input;
        const ask = async (toolCall: unknown) => {
          const outcome = await input.decidePermission!({ requestId: outcomes.length, toolCall, options: [{ optionId: 'once', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] });
          outcomes.push(outcome.outcome === 'selected' ? outcome.optionId : 'cancelled');
        };
        await ask({ kind: 'read', locations: [{ path: path.join(project, 'README.md') }] });
        await ask({ kind: 'edit', locations: [{ path: path.join(project, 'README.md') }] });
        await ask({ kind: 'execute', rawInput: { command: 'npm test', cwd: project } });
        await ask({ kind: 'execute', title: 'Run mcp_paradigmeve_delegate_worker?', rawInput: { task: 'Update README', toolSummary: 'Delegate' } });
        const server = input.mcpServers![0] as { command: string; args: string[]; env: Array<{ name: string; value: string }> };
        const client = mcpClient(server.command, server.args, Object.fromEntries(server.env.map(row => [row.name, row.value])));
        const called = await client.call('tools/call', { name: 'delegate_worker', arguments: { task: 'Update README', toolSummary: 'Delegate' } });
        client.close();
        return { final: `Delegated: ${called.result.content[0].text}`, sessionId: 's', rejectedPermissions: 0, approvedPermissions: 0, toolCalls: [] };
      }
    });
    expect(reply).toBe('Delegated: [worker-1 finished] README updated');
    expect(seen?.launch.cwd).toBe(project);
    expect(seen?.requireMode).toBe('default');
    expect(seen?.model).toBe('gemini-pro-orchestrator');
    expect(seen?.reasoningEffort).toBeNull();
    expect(seen?.task).toContain('User: Please update the README.');
    expect(seen?.launch.env.GEMINI_API_KEY).toBe('test-only-key');
    expect(JSON.stringify(seen?.mcpServers)).not.toContain('test-only-key');
    expect(outcomes).toEqual(['once', 'no', 'no', 'once']);
    expect(delegated).toEqual([{ args: { task: 'Update README' }, agentId: 'turn-1' }]);
  });

  it('refuses missing model selection instead of starting the CLI on an implicit account default', async () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'antigravity', runId: 'chat:missing-model', agentId: 'turn-missing-model' });
    for (const model of [undefined, 'default']) {
      await expect(runGeminiChatTurn({
        sessionId: 'missing-model', conversationId: 'ollama-chat-missing-model', model,
        system: 'S', history: [{ role: 'user', text: 'hi' }], principal, delegateTools: [],
        signal: new AbortController().signal, onText: () => undefined
      }, {
        verifyCli: async () => { throw new Error('not reached'); },
        apiKey: async () => { throw new Error('not reached'); },
        nodeExecutable: process.execPath,
        runAcp: async () => { throw new Error('not reached'); }
      })).rejects.toThrow('ANTIGRAVITY_CHAT_MODEL_REQUIRED');
    }
  });

  it('delegates only to Gemini workers unless the user configured otherwise (O-04)', async () => {
    await saveConfig({ ...getConfig(), multiAgent: { ...getConfig().multiAgent, workerRuntime: 'chatgpt' } });
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'antigravity', runId: 'chat:s-2', agentId: 'turn-2' });
    const delegated: unknown[] = [];
    const reply = await runGeminiChatTurn({
      sessionId: 's-2', conversationId: 'ollama-chat-2', model: 'gemini-pro-orchestrator', system: 'S', history: [{ role: 'user', text: 'hi' }],
      principal, delegateTools: [delegateTool(delegated)], signal: new AbortController().signal, onText: () => undefined
    }, {
      verifyCli: async () => 'hash', apiKey: async () => 'k', nodeExecutable: process.execPath,
      runAcp: async (input) => {
        expect(input.launch.cwd).not.toContain(project);
        const server = input.mcpServers![0] as { command: string; args: string[]; env: Array<{ name: string; value: string }> };
        const client = mcpClient(server.command, server.args, Object.fromEntries(server.env.map(row => [row.name, row.value])));
        const called = await client.call('tools/call', { name: 'delegate_worker', arguments: { task: 'x' } });
        client.close();
        return { final: called.result.content[0].text, sessionId: 's', rejectedPermissions: 0, approvedPermissions: 0, toolCalls: [] };
      }
    });
    expect(reply).toMatch(/^GEMINI_ORCHESTRATOR_GEMINI_WORKERS_ONLY/);
    expect(delegated).toEqual([]);
  });

  it('forwards model and effort and runs oauth-personal chat without GEMINI_API_KEY while gating workers on an API key', async () => {
    await saveConfig({
      ...getConfig(),
      agentRuntime: {
        ...getConfig().agentRuntime,
        antigravity: {
          executablePath: getConfig().agentRuntime.antigravity!.executablePath,
          shell: 'off',
          authMode: 'oauth-personal'
        }
      },
      multiAgent: { ...getConfig().multiAgent, workerRuntime: 'antigravity' }
    });
    const oauthProfile = path.join(dir, 'oauth-profile');
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'antigravity', runId: 'chat:s-3', agentId: 'turn-3' });
    const delegated: unknown[] = [];
    let seen: AntigravityAcpRunInput | undefined;
    const reply = await runGeminiChatTurn({
      sessionId: 's-3',
      conversationId: 'ollama-chat-3',
      model: 'gemini-4-neon',
      reasoningEffort: 'xhigh',
      system: 'S',
      history: [{ role: 'user', text: 'hi' }],
      principal,
      delegateTools: [delegateTool(delegated)],
      signal: new AbortController().signal,
      onText: () => undefined
    }, {
      verifyCli: async () => 'hash',
      apiKey: async () => '',
      oauthProfileRoot: () => oauthProfile,
      nodeExecutable: process.execPath,
      runAcp: async (input) => {
        seen = input;
        const server = input.mcpServers![0] as { command: string; args: string[]; env: Array<{ name: string; value: string }> };
        const client = mcpClient(server.command, server.args, Object.fromEntries(server.env.map(row => [row.name, row.value])));
        const called = await client.call('tools/call', { name: 'delegate_worker', arguments: { task: 'edit file' } });
        client.close();
        return { final: called.result.content[0].text, sessionId: 's', rejectedPermissions: 0, approvedPermissions: 0, toolCalls: [] };
      }
    });
    expect(seen?.authMethod).toBe('oauth-personal');
    expect(seen?.model).toBe('gemini-4-neon');
    expect(seen?.reasoningEffort).toBe('xhigh');
    expect(seen?.launch.env.GEMINI_API_KEY).toBeUndefined();
    expect(seen?.launch.env.USERPROFILE).toBe(oauthProfile);
    expect(reply).toMatch(/^ANTIGRAVITY_EXPLICIT_API_KEY_REQUIRED/);
    expect(delegated).toEqual([]);
  });
});
