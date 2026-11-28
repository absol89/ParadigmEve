/**
 * Gemini as an Eve chat orchestrator (spec gate 5), offline.
 *
 * The MCP shim is the real script, run by this test's Node exactly as the CLI would start it
 * from the `mcpServers` declaration. Only the Antigravity process itself is faked.
 */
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

/** Starts the shim like the CLI does and returns a tiny MCP client over its stdio. */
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

  it('approves only a call to its own delegate tool with exactly its arguments', () => {
    const ok = { kind: 'other', title: 'delegate_worker (paradigmeve MCP Server)', rawInput: { task: 'Edit README', label: 'docs' } };
    expect(isBridgeToolCall(ok)).toBe(true);
    for (const spoof of [
      { ...ok, kind: 'execute' },
      { ...ok, kind: 'edit' },
      { ...ok, title: 'delegate_worker (other MCP Server)' },
      { ...ok, title: 'run_shell (paradigmeve MCP Server)' },
      { ...ok, rawInput: { task: 'x', command: 'rm -rf /' } },
      { ...ok, rawInput: { task: '' } },
      { ...ok, rawInput: 'delegate_worker' },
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
      sessionId: 's-1', conversationId: 'ollama-chat-1', system: 'SYSTEM',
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
        await ask({ kind: 'other', title: 'delegate_worker (paradigmeve MCP Server)', rawInput: { task: 'Update README' } });
        // Start the MCP server exactly as declared, as the CLI would, and call it.
        const server = input.mcpServers![0] as { command: string; args: string[]; env: Array<{ name: string; value: string }> };
        const client = mcpClient(server.command, server.args, Object.fromEntries(server.env.map(row => [row.name, row.value])));
        const called = await client.call('tools/call', { name: 'delegate_worker', arguments: { task: 'Update README' } });
        client.close();
        return { final: `Delegated: ${called.result.content[0].text}`, sessionId: 's', rejectedPermissions: 0, approvedPermissions: 0, toolCalls: [] };
      }
    });
    expect(reply).toBe('Delegated: [worker-1 finished] README updated');
    expect(seen?.launch.cwd).toBe(project);
    expect(seen?.requireMode).toBe('default');
    expect(seen?.task).toContain('User: Please update the README.');
    expect(seen?.launch.env.GEMINI_API_KEY).toBe('test-only-key');
    expect(JSON.stringify(seen?.mcpServers)).not.toContain('test-only-key');
    expect(outcomes).toEqual(['once', 'no', 'no', 'once']);
    expect(delegated).toEqual([{ args: { task: 'Update README' }, agentId: 'turn-1' }]);
  });

  it('delegates only to Gemini workers unless the user configured otherwise (O-04)', async () => {
    await saveConfig({ ...getConfig(), multiAgent: { ...getConfig().multiAgent, workerRuntime: 'chatgpt' } });
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'antigravity', runId: 'chat:s-2', agentId: 'turn-2' });
    const delegated: unknown[] = [];
    const reply = await runGeminiChatTurn({
      sessionId: 's-2', conversationId: 'ollama-chat-2', system: 'S', history: [{ role: 'user', text: 'hi' }],
      principal, delegateTools: [delegateTool(delegated)], signal: new AbortController().signal, onText: () => undefined
    }, {
      verifyCli: async () => 'hash', apiKey: async () => 'k', nodeExecutable: process.execPath,
      runAcp: async (input) => {
        // No chat project: an empty disposable folder, never the user's files.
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
});
