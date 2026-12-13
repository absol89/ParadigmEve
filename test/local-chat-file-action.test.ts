import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'basic_text',
    encryptStringAsync: async (value: string) => Buffer.from(value, 'utf8'),
    decryptStringAsync: async (buffer: Buffer) => ({ result: buffer.toString('utf8'), shouldReEncrypt: false })
  },
  clipboard: { readText: () => '', writeText: () => undefined },
  shell: { openExternal: async () => undefined }
}));

vi.mock('../src/main/platform.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/platform.js')>();
  return { ...actual, desktopAutomationSupported: () => false };
});

const { localChatCoreTools } = await import('../src/main/local-chat-tools.js');
const { createCopilotAgentModelRuntime } = await import('../src/main/copilot-agent-runtime.js');
const { issueLocalAgentExecutionPrincipal, resetLocalAgentRuntimeForTests } = await import('../src/main/local-agent-runtime.js');
const { DEFAULT_CAPABILITIES } = await import('../src/shared/types.js');
const { makeTempDir, removeTempDir } = await import('./helpers.js');
const { defaultConfig, initConfigPath, saveConfig } = await import('../src/main/config.js');
const { initDurableStore, resetDurableForTests } = await import('../src/main/durable.js');
const { initSessionStore, resetSessionStoreForTests } = await import('../src/main/session/store.js');

afterEach(() => resetLocalAgentRuntimeForTests());

describe('provider-neutral file_action exposure', () => {
  it('does not let a provider-switched ChatGPT conversation bypass a Native Work parent lock', async () => {
    const temp = await makeTempDir('eve-copilot-host-lock-');
    initConfigPath(temp);
    initDurableStore(temp);
    initSessionStore(temp);
    await saveConfig(defaultConfig());
    try {
    const principal = issueLocalAgentExecutionPrincipal({
      backend: 'custom', runId: 'chat:chatgpt-owner', agentId: 'copilot-turn:owner'
    });
    const ctx = {
      roots: [{ name: 'workspace', path: process.cwd() }],
      caps: { ...DEFAULT_CAPABILITIES, read: true, edit: true },
      exposedCaps: { ...DEFAULT_CAPABILITIES, read: true, edit: true },
      readOnly: false, sessionTools: true, agentTools: true
    };
    const tools = await localChatCoreTools({
      getContext: () => ctx, principal, sessionId: 'chatgpt-owner',
      conversationId: '6ae12345-1234-8333-8555-123456789abc', route: 'copilot', mode: 'direct'
    });
    const updatePlan = tools.find(tool => tool.name === 'update_plan');
    expect(updatePlan).toBeDefined();
    const result = await updatePlan!.invoke({
      plan: [{ step: 'Attempt an unauthorized plan mutation', status: 'in_progress' }]
    }, principal);
    expect(result.isError).toBe(true);
    expect(result.content).toContain('NATIVE_DELEGATION_PARENT_LOCKED');
    } finally {
      resetSessionStoreForTests();
      resetDurableForTests();
      await removeTempDir(temp);
    }
  });

  it('fits the actual Copilot tool catalog into the bounded gateway prompt and includes read and Plan', async () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'custom', runId: 'copilot-schema', agentId: 'turn' });
    const ctx = {
      roots: [{ name: 'workspace', path: process.cwd() }],
      caps: { ...DEFAULT_CAPABILITIES, read: true },
      exposedCaps: { ...DEFAULT_CAPABILITIES, read: true },
      readOnly: false, sessionTools: true, agentTools: true
    };
    const keep = new Set(['work_context', 'read', 'find', 'view_image', 'apply_patch', 'exec_command',
      'write_stdin', 'update_plan', 'file_action', 'pins']);
    const tools = (await localChatCoreTools({
      getContext: () => ctx, principal, sessionId: 'copilot-schema', conversationId: 'copilot-schema',
      route: 'copilot', mode: 'direct'
    })).filter(tool => keep.has(tool.name));
    expect(tools.map(tool => tool.name)).toContain('read');
    expect(tools.map(tool => tool.name)).toContain('update_plan');
    let prompt = '';
    const runtime = createCopilotAgentModelRuntime(async (_model, messages) => {
      prompt = messages[0]!.content;
      return '{"kind":"final","content":"Ready."}';
    });
    expect(await runtime.complete({
      endpoint: 'http://127.0.0.1:8000', model: 'copilot',
      messages: [{ role: 'user', content: 'Create a Plan' }], tools,
      signal: new AbortController().signal
    })).toMatchObject({ type: 'final', content: 'Ready.' });
    expect(prompt).toContain('update_plan');
    expect(prompt.length).toBeLessThan(180_000);
  });
  it('converts tool schemas for a remote or VPN Ollama exactly as for the local daemon', async () => {
    const ctx = {
      roots: [{ name: 'workspace', path: process.cwd() }],
      caps: { ...DEFAULT_CAPABILITIES, read: true },
      exposedCaps: { ...DEFAULT_CAPABILITIES, read: true },
      readOnly: false, sessionTools: true, agentTools: true
    };
    const schemas = async (route: 'ollama-local' | 'ollama-remote' | 'openrouter') => {
      const principal = issueLocalAgentExecutionPrincipal({ backend: route === 'openrouter' ? 'openrouter' : 'ollama', runId: `schema-${route}`, agentId: 'local-chat' });
      const tools = await localChatCoreTools({
        getContext: () => ctx, principal, sessionId: `schema-${route}`, conversationId: `schema-${route}`, route, mode: 'direct'
      });
      return Object.fromEntries(tools.map(tool => [tool.name, tool.inputSchema]));
    };
    const local = await schemas('ollama-local');
    expect(await schemas('ollama-remote')).toEqual(local);
    expect(await schemas('openrouter')).not.toEqual(local);
  });

  it('publishes root object properties for every direct local tool', async () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'ollama', runId: 'schema-check', agentId: 'local-chat' });
    const ctx = {
      roots: [{ name: 'workspace', path: process.cwd() }],
      caps: { ...DEFAULT_CAPABILITIES, read: true },
      exposedCaps: { ...DEFAULT_CAPABILITIES, read: true },
      readOnly: false,
      sessionTools: true,
      agentTools: true
    };
    const tools = await localChatCoreTools({
      getContext: () => ctx,
      principal,
      sessionId: 'schema-check',
      conversationId: 'schema-check',
      route: 'ollama-local',
      mode: 'direct'
    });
    const invalid = tools.filter((tool) => {
      const props = tool.inputSchema.properties;
      return !props || typeof props !== 'object' || Array.isArray(props);
    });
    expect(invalid.map((tool) => tool.name)).toEqual([]);
    const file = tools.find((tool) => tool.name === 'file_action')!;
    expect((file.inputSchema.properties as Record<string, { enum?: string[] }>).op?.enum).toEqual(['inspect', 'read', 'providers']);
    expect(file.inputSchema.required).toEqual(['op']);
    const pins = tools.find((tool) => tool.name === 'pins')!;
    expect((pins.inputSchema.properties as Record<string, { enum?: string[] }>).action?.enum).toContain('create_thread');
    expect(pins.inputSchema.required).toEqual(['action']);
    const source = (pins.inputSchema.properties as Record<string, { properties?: Record<string, { enum?: string[] }> }>).source;
    expect(source?.properties?.kind?.enum).toEqual(['session_event', 'plan']);
  });

  it.each([['ollama', 'ollama-local'], ['llamacpp', 'llamacpp-local'], ['openrouter', 'openrouter']] as const)('publishes file_action to direct %s model loops', async (backend, route) => {
    const principal = issueLocalAgentExecutionPrincipal({ backend, runId: `test-${backend}`, agentId: 'local-chat' });
    const ctx = {
      roots: [{ name: 'workspace', path: process.cwd() }],
      caps: { ...DEFAULT_CAPABILITIES, read: true },
      exposedCaps: { ...DEFAULT_CAPABILITIES, read: true },
      readOnly: true,
      sessionTools: false,
      agentTools: false
    };
    const tools = await localChatCoreTools({
      getContext: () => ctx,
      principal,
      sessionId: `session-${backend}`,
      conversationId: `conversation-${backend}`,
      route,
      mode: 'direct'
    });
    expect(tools.map((tool) => tool.name)).toContain('file_action');
    const declaration = tools.find((tool) => tool.name === 'file_action');
    expect(JSON.stringify(declaration?.inputSchema)).toContain('inspect');
    expect(JSON.stringify(declaration?.inputSchema)).toContain('read');
    if (backend === 'openrouter') expect(declaration?.inputSchema).toHaveProperty('anyOf');
  });
});
