import path from 'node:path';
import { promises as fs } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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

vi.mock('../src/main/local-model-fetch.js', () => ({ localModelFetch: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init) }));

const { defaultConfig, getConfig, initConfigPath, loadConfig, saveConfig } = await import('../src/main/config.js');
const {
  activateWorkerExecutionPrincipal,
  agentForCaller,
  finishAgent,
  issueWorkerExecutionPrincipal,
  onExecutorSpawnRequest,
  offerMessages,
  pendingCount,
  resetAgentsForTests,
  restoreSwarm,
  snapshotSwarm,
  spawn,
  workerInfo
} = await import('../src/main/agents.js');
const { startOllamaWorkerExecutor, resetOllamaWorkerExecutorForTests } = await import('../src/main/ollama-worker-executor.js');
const { startAntigravityWorkerExecutor } = await import('../src/main/antigravity-worker-executor.js');
const { localAgentExecutionPrincipalIssued } = await import('../src/main/local-agent-runtime.js');
const { localAgentCoreTools, resetLocalAgentToolAdapterForTests } = await import('../src/main/local-agent-tools.js');
const { lastToolCallAt, onMcpToolCallSeen, resetToolClock } = await import('../src/main/mcp/kernel.js');
const { ollamaAgentRuntimePrerequisites } = await import('../src/main/ollama-agent-runtime.js');
const { DEFAULT_CAPABILITIES } = await import('../src/shared/types.js');
const { initSessionStore, listSessions, readEvents, resetSessionStoreForTests } = await import('../src/main/session/store.js');
const { flushRecorder, resetRecorderForTests } = await import('../src/main/session/recorder.js');
const { resetWorkspaces, setWorkspaceFor } = await import('../src/main/workspace.js');
const { makeTempDir, removeTempDir } = await import('./helpers.js');

let dir = '';

beforeAll(async () => {
  dir = await makeTempDir('eve-local-agent-broker-');
  initConfigPath(dir);
  initSessionStore(dir);
});

afterAll(async () => {
  resetOllamaWorkerExecutorForTests();
  resetAgentsForTests();
  resetRecorderForTests();
  resetSessionStoreForTests();
  resetWorkspaces();
  await removeTempDir(dir);
});

beforeEach(async () => {
  resetOllamaWorkerExecutorForTests();
  resetAgentsForTests();
  resetRecorderForTests();
  resetLocalAgentToolAdapterForTests();
  resetToolClock();
  resetWorkspaces();
  const base = defaultConfig();
  await saveConfig({
    ...base,
    sessions: { ...base.sessions, record: true },
    multiAgent: { ...base.multiAgent, enabled: true }
  });
});

describe('production Ollama worker executor', () => {
  it('routes an Ollama worker locally, reports its result to Prime, and never opens a GPT Chat worker', async () => {
    const approved = path.join(dir, 'ollama-executor');
    await fs.mkdir(approved, { recursive: true });
    const base = getConfig();
    await saveConfig({
      ...base,
      execution: { orchestrator: 'gpt-chat', worker: 'ollama' },
      agentRuntime: { ollama: { endpoint: 'http://127.0.0.1:11434/v1', model: 'fixture-model:cloud' } },
      roots: [{ name: 'workspace', path: approved }],
      capabilities: { ...base.capabilities, read: true },
      multiAgent: { ...base.multiAgent, enabled: true }
    });
    setWorkspaceFor('chat:prime-local-executor', { virtual: '/workspace', real: approved });

    const browser = vi.fn();
    const dropBrowser = onExecutorSpawnRequest('gpt-chat', browser);
    const fetch = vi.fn(async (input: string | URL | Request, _init?: RequestInit) =>
      String(input).endsWith('/api/tags')
        ? Response.json({ models: [{ name: 'fixture-model:cloud', remote_host: 'https://ollama.com' }] })
        : Response.json({ choices: [{ message: { content: 'OLLAMA_WORKER_OK' } }] }));
    vi.stubGlobal('fetch', fetch);
    const stop = startOllamaWorkerExecutor();
    try {
      const started = spawn({
        caller: { conversationId: 'prime-local-executor' },
        workers: [{ task: 'Return the bounded result.' }]
      });
      await vi.waitFor(() => expect(workerInfo('worker-1', started.runId)).toMatchObject({
        state: 'finished',
        revivable: false,
        result: 'OLLAMA_WORKER_OK'
      }));
      expect(browser).not.toHaveBeenCalled();
      expect(pendingCount('prime', started.runId)).toBe(1);
      // The cloud stub is already on this computer: one tag check, no pull, one chat request.
      expect(fetch.mock.calls.map(call => String(call[0]))).toEqual([
        'http://127.0.0.1:11434/api/tags',
        'http://127.0.0.1:11434/v1/chat/completions'
      ]);
      const request = fetch.mock.calls[1]?.[1] as RequestInit;
      expect(JSON.parse(String(request.body))).toMatchObject({ model: 'fixture-model:cloud', stream: false });
    } finally {
      stop();
      dropBrowser();
      vi.unstubAllGlobals();
    }
  });

  it('runs a llama.cpp worker on its frozen local model and refuses a server that serves another model', async () => {
    const base = getConfig();
    await saveConfig({
      ...base,
      multiAgent: { ...base.multiAgent, enabled: true, workerRuntime: 'llamacpp',
        experimentalApiWorkers: { enabled: true, provider: 'llamacpp', model: 'Ternary-Bonsai-2.5-27B-Q2_0.gguf' } }
    });
    let served = 'Ternary-Bonsai-2.5-27B-Q2_0.gguf';
    const fetch = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/v1/models')) return Response.json({ data: [{ id: served }] });
      if (url.endsWith('/props')) return Response.json({ default_generation_settings: { n_ctx: 65536 } });
      return Response.json({ choices: [{ message: { content: 'LLAMACPP_WORKER_OK' } }] });
    });
    vi.stubGlobal('fetch', fetch);
    const browser = vi.fn();
    const dropBrowser = onExecutorSpawnRequest('gpt-chat', browser);
    const stop = startOllamaWorkerExecutor();
    try {
      const started = spawn({ caller: { conversationId: 'prime-llamacpp' }, workers: [{ task: 'Return the bounded result.' }] });
      expect(workerInfo('worker-1', started.runId)?.model).toBe('Ternary-Bonsai-2.5-27B-Q2_0.gguf');
      expect(snapshotSwarm()?.activeRuns?.find(run => run.runId === started.runId)?.agents
        .find(row => row.info.id === 'worker-1')?.backend).toBe('llamacpp');
      await vi.waitFor(() => expect(workerInfo('worker-1', started.runId)).toMatchObject({ state: 'finished', revivable: false, result: 'LLAMACPP_WORKER_OK' }));
      const chat = fetch.mock.calls.find(call => String(call[0]).endsWith('/chat/completions'));
      expect(String(chat?.[0])).toBe('http://127.0.0.1:8080/v1/chat/completions');
      expect(JSON.parse(String((chat?.[1] as RequestInit).body))).toMatchObject({ model: 'Ternary-Bonsai-2.5-27B-Q2_0.gguf' });
      expect(browser).not.toHaveBeenCalled();

      served = 'some-other-model.gguf';
      const second = spawn({ caller: { conversationId: 'prime-llamacpp' }, workers: [{ task: 'Again.' }] });
      await vi.waitFor(() => expect(workerInfo('worker-2', second.runId)?.state).toBe('failed'));
      expect(workerInfo('worker-2', second.runId)?.result).toContain('not serving the model this worker was assigned');
    } finally {
      stop();
      dropBrowser();
      vi.unstubAllGlobals();
    }
  });

  it('refuses a llama.cpp worker when no llama.cpp model is chosen', async () => {
    const base = getConfig();
    await saveConfig({ ...base, multiAgent: { ...base.multiAgent, enabled: true, workerRuntime: 'llamacpp',
      experimentalApiWorkers: { enabled: true, provider: 'llamacpp', model: null } } });
    expect(() => spawn({ caller: { conversationId: 'prime-llamacpp-none' }, workers: [{ task: 'x' }] })).toThrow(/no llama.cpp model is chosen/);
    expect(snapshotSwarm()).toBeNull();
  });

  it('runs an OpenRouter worker with the stored key and its frozen model, and refuses one without a model', async () => {
    const { initSecretsPath, setSecret, clearSecret } = await import('../src/main/secrets.js');
    const { resetOpenRouterCatalogForTests } = await import('../src/main/openrouter-client.js');
    initSecretsPath(dir);
    resetOpenRouterCatalogForTests();
    await setSecret('openRouterApiKey', 'or-worker-key');
    const base = getConfig();
    const approved = path.join(dir, 'openrouter-executor');
    await fs.mkdir(approved, { recursive: true });
    await fs.writeFile(path.join(approved, 'note.txt'), 'OPENROUTER TOOL OK\n', 'utf8');
    await saveConfig({
      ...base,
      execution: { orchestrator: 'gpt-chat', worker: 'openrouter' },
      agentRuntime: { ...base.agentRuntime, openrouter: { model: 'stepfun/step-5-preview' } },
      roots: [{ name: 'workspace', path: approved }],
      capabilities: { ...base.capabilities, read: true },
      multiAgent: { ...base.multiAgent, enabled: true }
    });
    setWorkspaceFor('chat:prime-openrouter-executor', { virtual: '/workspace', real: approved });
    const browser = vi.fn();
    const dropBrowser = onExecutorSpawnRequest('gpt-chat', browser);
    let completion = 0;
    const fetch = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      if (String(input) === 'https://openrouter.ai/api/v1/key') return Response.json({ data: { label: 'worker' } });
      if (String(input).endsWith('/models')) {
        return Response.json({ data: [{ id: 'stepfun/step-5-preview', name: 'Step 5', architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' } }] });
      }
      completion += 1;
      if (completion === 1) {
        return Response.json({ choices: [{ message: { content: '', tool_calls: [{
          id: 'read-note',
          type: 'function',
          function: { name: 'read', arguments: JSON.stringify({ paths: ['note.txt'] }) }
        }] } }] });
      }
      return Response.json({ choices: [{ message: { content: 'OPENROUTER_WORKER_OK' } }] });
    });
    vi.stubGlobal('fetch', fetch);
    const stop = startOllamaWorkerExecutor();
    try {
      const started = spawn({ caller: { conversationId: 'prime-openrouter-executor' }, workers: [{ task: 'Return the bounded result.' }] });
      // A Settings change after admission never moves the created worker.
      await saveConfig({ ...getConfig(), agentRuntime: { ...getConfig().agentRuntime, openrouter: { model: 'other/model' } } });
      await vi.waitFor(() => expect(workerInfo('worker-1', started.runId)).toMatchObject({ state: 'finished', result: 'OPENROUTER_WORKER_OK' }));
      expect(browser).not.toHaveBeenCalled();
      expect(offerMessages('prime').map((message) => message.text).join('\n')).toContain('OPENROUTER_WORKER_OK');
      const chats = fetch.mock.calls.filter((call) => String(call[0]) === 'https://openrouter.ai/api/v1/chat/completions');
      expect(chats).toHaveLength(2);
      const init = chats[0]![1] as RequestInit;
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer or-worker-key');
      const keyChecks = fetch.mock.calls.filter((call) => String(call[0]) === 'https://openrouter.ai/api/v1/key');
      expect(keyChecks).toHaveLength(1);
      expect(((keyChecks[0]![1] as RequestInit).headers as Record<string, string>).Authorization).toBe('Bearer or-worker-key');
      expect(fetch.mock.calls.findIndex((call) => String(call[0]).endsWith('/key')))
        .toBeLessThan(fetch.mock.calls.findIndex((call) => String(call[0]).endsWith('/chat/completions')));
      expect(JSON.parse(String(init.body))).toMatchObject({ model: 'stepfun/step-5-preview', stream: false });
      const secondBody = JSON.parse(String((chats[1]![1] as RequestInit).body));
      expect(secondBody.messages).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: 'tool', content: expect.stringContaining('OPENROUTER TOOL OK'), tool_call_id: 'read-note' })
      ]));
      expect(fetch.mock.calls.every((call) => String(call[0]).startsWith('https://openrouter.ai/api/v1/'))).toBe(true);
    } finally {
      stop();
      dropBrowser();
      vi.unstubAllGlobals();
      await clearSecret('openRouterApiKey');
    }

    resetAgentsForTests();
    await saveConfig({ ...getConfig(), agentRuntime: { ...getConfig().agentRuntime, openrouter: { model: '' } } });
    expect(() => spawn({ caller: { conversationId: 'prime-openrouter-missing' }, workers: [{ task: 'must not start' }] }))
      .toThrow(/OpenRouter.*no OpenRouter model is configured.*No run or worker was created/i);
  });

  it('fails an OpenRouter worker in place when its provider call fails and never falls back to GPT', async () => {
    const { initSecretsPath, setSecret, clearSecret } = await import('../src/main/secrets.js');
    const { resetOpenRouterCatalogForTests } = await import('../src/main/openrouter-client.js');
    initSecretsPath(dir);
    resetOpenRouterCatalogForTests();
    await setSecret('openRouterApiKey', 'or-worker-key');
    const base = getConfig();
    await saveConfig({
      ...base,
      execution: { orchestrator: 'gpt-chat', worker: 'openrouter' },
      agentRuntime: { ...base.agentRuntime, openrouter: { model: 'fixture/tool-model' } },
      multiAgent: { ...base.multiAgent, enabled: true }
    });
    const browser = vi.fn();
    const dropBrowser = onExecutorSpawnRequest('gpt-chat', browser);
    const fetch = vi.fn(async (input: string | URL | Request) => String(input) === 'https://openrouter.ai/api/v1/key'
      ? Response.json({ data: { label: 'worker' } })
      : String(input).endsWith('/models')
      ? Response.json({ data: [{ id: 'fixture/tool-model', name: 'Fixture tool model', architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' } }] })
      : new Response('provider down', { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    const stop = startOllamaWorkerExecutor();
    try {
      const started = spawn({ caller: { conversationId: 'prime-openrouter-failure' }, workers: [{ task: 'must fail here' }] });
      await vi.waitFor(() => expect(workerInfo('worker-1', started.runId)).toMatchObject({
        state: 'failed',
        revivable: false,
        result: expect.stringContaining('OPENROUTER_HTTP_ERROR: 503')
      }));
      expect(browser).not.toHaveBeenCalled();
      expect(pendingCount('prime', started.runId)).toBe(1);
      const report = offerMessages('prime').map((message) => message.text).join('\n');
      expect(report).toContain('OpenRouter worker execution failed');
      expect(report).toContain('No fallback backend was used');
      expect(fetch.mock.calls.every((call) => String(call[0]).startsWith('https://openrouter.ai/api/v1/'))).toBe(true);
    } finally {
      stop();
      dropBrowser();
      vi.unstubAllGlobals();
      await clearSecret('openRouterApiKey');
    }
  });

  it('reports an interrupted OpenRouter worker as OpenRouter after restart', async () => {
    const base = getConfig();
    await saveConfig({
      ...base,
      execution: { orchestrator: 'gpt-chat', worker: 'openrouter' },
      agentRuntime: { ...base.agentRuntime, openrouter: { model: 'fixture/tool-model' } },
      multiAgent: { ...base.multiAgent, enabled: true }
    });
    const started = spawn({ caller: { conversationId: 'prime-openrouter-restart' }, workers: [{ task: 'in flight' }] });
    const snapshot = structuredClone(snapshotSwarm()!);
    const run = snapshot.activeRuns?.find((row) => row.runId === started.runId);
    const worker = run?.agents.find((row) => row.info.id === 'worker-1');
    if (!worker) throw new Error('worker snapshot missing');
    worker.backend = 'openrouter';
    worker.info.state = 'active';
    resetAgentsForTests();
    restoreSwarm(snapshot);

    const stop = startOllamaWorkerExecutor();
    try {
      expect(workerInfo('worker-1', started.runId)).toMatchObject({
        state: 'failed',
        revivable: false,
        result: expect.stringMatching(/OpenRouter worker.*cannot be resumed/i)
      });
      expect(pendingCount('prime', started.runId)).toBe(1);
      expect(offerMessages('prime').map((message) => message.text).join('\n'))
        .toMatch(/restart.*OpenRouter worker/i);
    } finally {
      stop();
    }
  });

  it('rejects missing Ollama runtime settings before it creates a run and never falls back', async () => {
    const base = getConfig();
    await saveConfig({
      ...base,
      execution: { orchestrator: 'gpt-chat', worker: 'ollama' },
      agentRuntime: { ollama: { endpoint: '', model: '' } },
      multiAgent: { ...base.multiAgent, enabled: true }
    });
    expect(() => spawn({
      caller: { conversationId: 'prime-missing-ollama' },
      workers: [{ task: 'must not start' }]
    })).toThrow(/Ollama.*no Ollama model is configured.*No run or worker was created/i);
    expect(snapshotSwarm()).toBeNull();
  });
});

afterEach(async () => {
  await flushRecorder();
});

function restoreAsOllamaWorker(): { runId: string } {
  const started = spawn({ caller: { conversationId: 'prime-local' }, workers: [{ task: 'local work' }] });
  const snapshot = structuredClone(snapshotSwarm()!);
  const savedRun = snapshot.activeRuns?.find((run) => run.runId === started.runId);
  const worker = savedRun?.agents.find((row) => row.info.id === 'worker-1');
  if (!worker) throw new Error('worker snapshot missing');
  worker.backend = 'ollama';
  resetAgentsForTests();
  restoreSwarm(snapshot);
  return { runId: started.runId };
}

describe('broker-owned local worker principal', () => {
  it('retires an invited Antigravity task after restart without starting or replaying ACP', async () => {
    const base = getConfig();
    await saveConfig({
      ...base,
      multiAgent: { ...base.multiAgent, enabled: true, workerRuntime: 'antigravity' },
      agentRuntime: { ...base.agentRuntime, antigravity: { executablePath: path.join(dir, 'agy.exe') } }
    });
    const started = spawn({
      caller: { conversationId: 'prime-antigravity-restart' },
      workers: [{ task: 'This external effect must not be replayed after restore.', scope: 'text-only' }]
    });
    const snapshot = structuredClone(snapshotSwarm()!);
    resetAgentsForTests();
    restoreSwarm(snapshot);
    const stop = startAntigravityWorkerExecutor();
    try {
      expect(workerInfo('worker-1', started.runId)).toMatchObject({
        state: 'failed', revivable: false,
        result: 'ANTIGRAVITY_RESTART_REQUIRES_NEW_ASSIGNMENT'
      });
      expect(pendingCount('prime', started.runId)).toBe(1);
      expect(offerMessages('prime').map(message => message.text).join('\n'))
        .toContain('The previous external effect is not replayed');
    } finally {
      stop();
    }
  });

  it('admits Antigravity only from an explicit debug worker selection and reports with its own principal', async () => {
    const base = getConfig();
    await saveConfig({
      ...base,
      execution: { orchestrator: 'gpt-chat', worker: 'gpt-chat' },
      multiAgent: { ...base.multiAgent, enabled: true, workerRuntime: 'antigravity' },
      agentRuntime: { ...base.agentRuntime, antigravity: { executablePath: '' } }
    });
    if (process.platform === 'win32' && process.env.LOCALAPPDATA && path.win32.isAbsolute(process.env.LOCALAPPDATA)) {
      expect(getConfig().agentRuntime.antigravity?.executablePath).toBe(
        path.win32.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe')
      );
    } else {
      expect(() => spawn({
        caller: { conversationId: 'prime-antigravity-no-cli' }, workers: [{ task: 'not accepted' }]
      })).toThrow(/ANTIGRAVITY_CLI_NOT_CONFIGURED/);
    }
    expect(snapshotSwarm()).toBeNull();

    const cli = path.join(dir, 'agy.exe');
    await saveConfig({
      ...getConfig(),
      agentRuntime: { ...getConfig().agentRuntime, antigravity: { executablePath: cli } }
    });
    expect(() => spawn({
      caller: { conversationId: 'prime-antigravity-over-cap' },
      workers: [{ task: 'one' }, { task: 'two' }]
    })).toThrow();
    expect(snapshotSwarm()).toBeNull();
    expect(() => spawn({
      caller: { conversationId: 'prime-antigravity-model-override' },
      workers: [{ task: 'one', model: 'gemini-something' }]
    })).toThrow(/Omit ChatGPT model\/reasoning overrides/);

    const browser = vi.fn();
    const dropBrowser = onExecutorSpawnRequest('gpt-chat', browser);
    try {
      const started = spawn({
        caller: { conversationId: 'prime-antigravity' },
        workers: [{ task: 'Return a bounded answer.', scope: 'text-only' }]
      });
      const worker = workerInfo('worker-1', started.runId);
      expect(worker).toMatchObject({ state: 'invited' });
      expect(snapshotSwarm()?.activeRuns?.find(run => run.runId === started.runId)?.agents
        .find(row => row.info.id === 'worker-1')?.backend).toBe('antigravity');
      const principal = issueWorkerExecutionPrincipal(started.runId, 'worker-1')!;
      expect(principal).toMatchObject({ backend: 'antigravity', agentId: 'worker-1', runId: started.runId });
      expect(activateWorkerExecutionPrincipal(principal)).toBe(true);
      expect(finishAgent({ localPrincipal: principal }, 'ACP_PILOT_OK').info).toMatchObject({
        state: 'finished', revivable: false, result: 'ACP_PILOT_OK'
      });
      expect(pendingCount('prime', started.runId)).toBe(1);
      expect(offerMessages('prime').map(message => message.text).join('\n')).toContain('ACP_PILOT_OK');
      expect(browser).not.toHaveBeenCalled();
    } finally {
      dropBrowser();
    }
  });

  it('refuses a Read & write Gemini worker when Prime has no approved project, before any worker exists', async () => {
    const base = getConfig();
    await saveConfig({
      ...base,
      multiAgent: { ...base.multiAgent, workerRuntime: 'antigravity', workerAccess: 'read-write' },
      agentRuntime: { ...base.agentRuntime, antigravity: { executablePath: path.join(dir, 'agy.exe') } }
    });
    expect(() => spawn({ caller: { conversationId: 'prime-acp-write' }, workers: [{ task: 'Edit a file.' }] }))
      .toThrow(/ANTIGRAVITY_PROJECT_REQUIRED/);
    expect(snapshotSwarm()).toBeNull();
  });

  it('issues only for the exact local worker, activates it, and rotates stale process authority', () => {
    const { runId } = restoreAsOllamaWorker();
    const first = issueWorkerExecutionPrincipal(runId, 'worker-1');
    expect(first).toMatchObject({ kind: 'local-agent', backend: 'ollama', runId, agentId: 'worker-1' });
    expect(issueWorkerExecutionPrincipal(runId, 'worker-9')).toBeNull();
    expect(agentForCaller({ localPrincipal: first })).toBeNull();
    expect(activateWorkerExecutionPrincipal(first!)).toBe(true);
    expect(agentForCaller({ localPrincipal: first })).toBe('worker-1');

    const second = issueWorkerExecutionPrincipal(runId, 'worker-1')!;
    expect(second.runtimeId).not.toBe(first!.runtimeId);
    expect(agentForCaller({ localPrincipal: first })).toBeNull();
    expect(agentForCaller({ localPrincipal: second })).toBe('worker-1');
    expect(agentForCaller({ localPrincipal: { ...second, runId: 'other-run' } })).toBeNull();

    expect(finishAgent({ localPrincipal: second }, 'done').info).toMatchObject({
      state: 'finished',
      revivable: false,
      result: 'done'
    });
    expect(localAgentExecutionPrincipalIssued(second)).toBe(false);
    expect(agentForCaller({ localPrincipal: second })).toBeNull();
  });
});

describe('authorized local Core adapter', () => {
  it('blocks read-only worker writes and permits a separately opted-in worker inside approved roots', async () => {
    const { initDurableStore } = await import('../src/main/durable.js');
    const { restoreNativeDelegations } = await import('../src/main/native-delegation.js');
    initDurableStore(dir);
    await restoreNativeDelegations();
    const approved = path.join(dir, 'worker-file-access');
    await fs.mkdir(approved, { recursive: true });
    const context = {
      roots: [{ name: 'workspace', path: approved }],
      caps: { ...DEFAULT_CAPABILITIES, read: true, search: true, create: true, edit: true, command: true },
      readOnly: false,
      sessionTools: false,
      agentTools: false,
      exposedFinishTool: false
    };
    const attempt = async (runId: string, filename: string) => {
      const principal = issueWorkerExecutionPrincipal(runId, 'worker-1')!;
      expect(activateWorkerExecutionPrincipal(principal)).toBe(true);
      setWorkspaceFor(`agent:${runId}:worker-1`, { virtual: '/workspace', real: approved });
      const write = localAgentCoreTools(() => context, principal).find(tool => tool.name === 'apply_patch');
      expect(write).toBeDefined();
      const patch = ['*** Begin Patch', '*** Add File: /workspace/' + filename, '+worker write', '*** End Patch', ''].join('\n');
      return write!.invoke({ patch }, principal);
    };

    const readonly = restoreAsOllamaWorker();
    const blocked = await attempt(readonly.runId, 'denied.txt');
    expect(blocked).toMatchObject({ isError: true });
    expect(blocked.content).toContain('WORKER_READ_ONLY');
    await expect(fs.stat(path.join(approved, 'denied.txt'))).rejects.toMatchObject({ code: 'ENOENT' });

    const base = getConfig();
    await saveConfig({ ...base, multiAgent: { ...base.multiAgent, workerAccess: 'read-write' } });
    const stillBlocked = await attempt(readonly.runId, 'still-denied.txt');
    expect(stillBlocked).toMatchObject({ isError: true });
    expect(stillBlocked.content).toContain('WORKER_READ_ONLY');
    resetAgentsForTests();
    const writable = restoreAsOllamaWorker();
    expect(workerInfo('worker-1', writable.runId)?.workerAccess).toBe('read-write');
    const result = await attempt(writable.runId, 'allowed.txt');
    expect(result.isError, result.content).not.toBe(true);
    expect(await fs.readFile(path.join(approved, 'allowed.txt'), 'utf8')).toBe('worker write\n');
  });

  it('does not publish connector first-tool evidence for a valid local worker call', async () => {
    const { runId } = restoreAsOllamaWorker();
    const principal = issueWorkerExecutionPrincipal(runId, 'worker-1')!;
    expect(activateWorkerExecutionPrincipal(principal)).toBe(true);

    const approved = path.join(dir, 'local-core-evidence');
    await fs.mkdir(approved, { recursive: true });
    await fs.writeFile(path.join(approved, 'note.txt'), 'LOCAL ONLY\n', 'utf8');
    setWorkspaceFor(`agent:${runId}:worker-1`, { virtual: '/workspace', real: approved });
    const ctx = {
      roots: [{ name: 'workspace', path: approved }],
      caps: { ...DEFAULT_CAPABILITIES, read: true, search: true, command: false },
      readOnly: false,
      sessionTools: false,
      agentTools: false,
      exposedFinishTool: false
    };
    const read = localAgentCoreTools(() => ctx, principal).find((row) => row.name === 'read');
    expect(read).toBeDefined();

    const seen = vi.fn();
    const off = onMcpToolCallSeen(seen);
    try {
      const result = await read!.invoke({ paths: ['note.txt'] }, principal);
      expect(result).toMatchObject({ isError: false });
      expect(lastToolCallAt()).toBeNull();
      expect(lastToolCallAt('core')).toBeNull();
      expect(seen).not.toHaveBeenCalled();
    } finally {
      off();
    }
  });

  it('reuses live Core permissions, run-scoped workspace resolution and normal recording', async () => {
    const { runId } = restoreAsOllamaWorker();
    const principal = issueWorkerExecutionPrincipal(runId, 'worker-1')!;
    expect(activateWorkerExecutionPrincipal(principal)).toBe(true);

    const approved = path.join(dir, 'local-core');
    await fs.mkdir(approved, { recursive: true });
    await fs.writeFile(path.join(approved, 'note.txt'), 'LOCAL CORE OK\n', 'utf8');
    setWorkspaceFor(`agent:${runId}:worker-1`, { virtual: '/workspace', real: approved });

    const ctx = {
      roots: [{ name: 'workspace', path: approved }],
      caps: { ...DEFAULT_CAPABILITIES, read: true, search: true, command: false },
      readOnly: false,
      sessionTools: false,
      agentTools: false,
      exposedFinishTool: false
    };
    const tools = localAgentCoreTools(() => ctx, principal);
    const read = tools.find((row) => row.name === 'read');
    expect(read).toBeDefined();
    expect(tools.some((row) => row.name === 'skills')).toBe(true);
    expect(tools.some((row) => row.name === 'exec_command')).toBe(false);

    const result = await read!.invoke({ paths: ['note.txt'] }, principal);
    expect(result.isError).not.toBe(true);
    expect(result.content).toContain('LOCAL CORE OK');
    await flushRecorder();

    const session = (await listSessions()).find((row) => row.title === 'worker-1 · Ollama');
    expect(session).toBeDefined();
    const event = (await readEvents(session!.id, { kinds: ['tool_call'] }))[0];
    expect(event).toMatchObject({ kind: 'tool_call', agent: 'worker-1' });
    if (!event || event.kind !== 'tool_call') throw new Error('local tool call was not recorded');
    expect(event.call).toMatchObject({ tool: 'read', attribution: 'agent', conversationId: null });

    ctx.caps.read = false;
    ctx.caps.browse = false;
    ctx.caps.metadata = false;
    const denied = await read!.invoke({ paths: ['note.txt'] }, principal);
    expect(denied.isError).toBe(true);
    expect(denied.content).toContain('TOOL_DISABLED');
  });
});

describe('durable Ollama worker settings and readiness fence', () => {
  it('migrates empty settings, round-trips explicit endpoint/model, and never uses reachability as readiness', async () => {
    const configPath = path.join(dir, 'config.json');
    const current = getConfig();
    const legacy = { ...current } as Record<string, unknown>;
    delete legacy.agentRuntime;
    await fs.writeFile(configPath, JSON.stringify(legacy), 'utf8');
    expect((await loadConfig()).agentRuntime.ollama).toEqual({ endpoint: '', model: '', chatDirectTools: true });

    const configured = getConfig();
    await saveConfig({
      ...configured,
      agentRuntime: { ollama: { endpoint: 'http://localhost:11434/v1', model: 'qwen3:8b' } }
    });
    expect((await loadConfig()).agentRuntime.ollama).toEqual({
      endpoint: 'http://localhost:11434/v1', model: 'qwen3:8b', chatDirectTools: true
    });
    expect(ollamaAgentRuntimePrerequisites({
      settings: getConfig().agentRuntime.ollama,
      principal: null,
      tools: []
    })).toMatchObject({ ready: false, reason: 'principal-not-issued' });
  });
});
