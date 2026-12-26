import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';

const mocks = vi.hoisted(() => ({
  config: { agentRuntime: {} } as Record<string, any>,
  catalog: {} as Record<string, unknown>, oauthMarker: vi.fn(),
  present: vi.fn(), window: vi.fn(), models: vi.fn(), decide: vi.fn(), complete: vi.fn(), capabilities: vi.fn(), native: vi.fn(), stage: vi.fn(), acp: vi.fn(), copilot: vi.fn(), health: vi.fn(), secret: vi.fn(), claude: vi.fn(), router: vi.fn(), routerKey: vi.fn(), routerInfo: vi.fn()
}));
vi.mock('electron', () => ({ app: { getPath: () => 'user-data' } }));
vi.mock('../src/main/config.js', () => ({ getConfig: () => mocks.config }));
vi.mock('../src/main/bridge.js', () => ({ browserPresent: mocks.present }));
vi.mock('../src/main/chat-models.js', () => ({ getChatModels: () => ({ state: 'ready', models: mocks.models(), ...mocks.catalog }) }));
vi.mock('../src/main/setup-assistant.js', () => ({ paradigmeEveBrowserWindowOpen: mocks.window }));
vi.mock('../src/main/goal.js', () => ({ goalRequestTimeoutMs: () => 720_000 }));
vi.mock('../src/main/session/input.js', () => ({ requestBrowserDecision: mocks.decide }));
vi.mock('../src/main/session/provider-history.js', () => ({ providerRoute: ({ model }: { model: string }) => model.endsWith('cloud') ? 'ollama-cloud' : 'ollama-local' }));
vi.mock('../src/main/ollama-client.js', () => ({ resolveOllamaEndpoint: () => 'http://127.0.0.1:11434/v1', ensureOllamaModel: vi.fn(), ollamaModelCapabilities: mocks.capabilities }));
vi.mock('../src/main/ollama-agent-runtime.js', () => ({ createOllamaAgentModelRuntime: (_fetch: unknown, options: unknown) => { mocks.native(options); return { complete: mocks.complete }; } }));
vi.mock('../src/main/llamacpp-client.js', () => ({ LLAMACPP_ENDPOINT: 'http://127.0.0.1:8080/v1', listLlamaCppModels: async () => [{ id: 'loaded' }], createLlamaCppAgentModelRuntime: () => ({ complete: mocks.complete }) }));
vi.mock('../src/main/copilot-gateway.js', () => ({ ensureCopilotGateway: vi.fn() }));
vi.mock('../src/main/copilot-client.js', () => ({ copilotChat: mocks.copilot, copilotHealth: mocks.health, copilotRenewalRefusal: (state: string) => state,
  listCopilotModels: async () => [{ id: 'smart', name: 'Smart' }], renewCopilotAuth: async () => ({ state: 'reauth_required' }) }));
vi.mock('../src/main/antigravity-run.js', () => ({ stageAntigravityRun: mocks.stage }));
vi.mock('../src/main/antigravity-acp.js', () => ({ runAntigravityAcp: async (input: { task: Promise<string> }) => mocks.acp({ ...input, task: await input.task }) }));
vi.mock('../src/main/antigravity-cli-integrity.js', () => ({ verifyOfficialAntigravityExecutable: vi.fn() }));
vi.mock('../src/main/gemini-acp-service.js', () => ({ geminiOAuthVerifiedAt: mocks.oauthMarker }));
vi.mock('../src/main/secrets.js', () => ({ getSecret: mocks.secret }));
vi.mock('../src/main/openrouter-client.js', () => ({ OPENROUTER_API_BASE: 'https://openrouter.ai/api/v1', openRouterKey: mocks.routerKey, openRouterModelInfo: mocks.routerInfo,
  createOpenRouterAgentModelRuntime: (key: string) => { mocks.router(key); return { complete: mocks.complete }; } }));
vi.mock('../src/main/claude-planner.js', () => ({ askClaude: mocks.claude }));

const { chatGptWithoutScreenshots, echoPlannerRoute, stopReadyAntigravity, UPLOAD_RETRY_MS, EXTENSION_OPEN_WAIT_MS, EXTENSION_START_WAIT_MS } = await import('../src/main/echo-planner-providers.js');
const { beginGeminiAuthorizationChange } = await import('../src/main/gemini-authorization.js');
const signal = new AbortController().signal;
const image = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#123456' } }).jpeg().toBuffer();
const helper = { helperModel: 'gpt-6-thinking', helperReasoning: 'high' };
const use = (provider: string, model = ''): void => { mocks.config = { agentRuntime: {}, goal: helper, echoPlanner: { provider, model } }; };
beforeEach(() => { vi.clearAllMocks(); mocks.secret.mockReset().mockResolvedValue('key'); mocks.config = { agentRuntime: {}, goal: helper }; mocks.catalog = {};
  mocks.present.mockReset().mockReturnValue(true); mocks.window.mockReset().mockResolvedValue(true); mocks.models.mockReset().mockReturnValue([{ id: 'gpt-6-thinking' }]); mocks.decide.mockReset(); });
afterEach(() => stopReadyAntigravity());

describe('Echo planner providers', () => {
  it('plans with ChatGPT by default, in a Temporary Chat with the saved helper model', async () => {
    mocks.decide.mockResolvedValue('{}');
    const route = await echoPlannerRoute(signal);
    expect(route).toMatchObject({ provider: 'chatgpt', images: true, timeoutMs: 300_000 });
    await route.ask({ system: 'S', text: 'T', images: [image] }, signal);
    expect(mocks.decide).toHaveBeenCalledWith('S\n\nT', signal, { lifetime: 'temporary-planner', model: 'gpt-6-thinking', reasoningEffort: 'high',
      images: [{ name: 'screen-1.webp', dataUrl: expect.stringMatching(/^data:image\/webp;base64,/) }] });
  });

  it('repeats what ChatGPT said when it refuses', async () => {
    mocks.decide.mockRejectedValue(new Error('goal_browser_send_failed', { cause: 'You have reached your limit.' }));
    await expect((await echoPlannerRoute(signal)).ask({ system: '', text: 'T', images: [] }, signal)).rejects.toThrow('You have reached your limit.');
  });

  it.each([{ state: 'pending' }, { state: 'unavailable', error: 'paid_picker_unreadable' }])('never drops a chosen model or reasoning because the model catalog is %j', async catalog => {
    mocks.models.mockReturnValue([]);
    mocks.catalog = catalog;
    mocks.decide.mockResolvedValue('{}');
    const route = await echoPlannerRoute(signal);
    await route.ask({ system: '', text: 'T', images: [] }, signal);
    expect(mocks.decide.mock.calls[0]![2]).toMatchObject({ model: 'gpt-6-thinking', reasoningEffort: 'high' });
    expect(chatGptWithoutScreenshots()).toBeNull();
  });

  it('uses the native default only when that is the user choice, with a confirmed default-only catalog', async () => {
    mocks.config.goal = { helperModel: null, helperReasoning: null };
    mocks.models.mockReturnValue([]);
    mocks.catalog = { nativeDefault: true };
    mocks.decide.mockResolvedValue('{}');
    const route = await echoPlannerRoute(signal);
    await route.ask({ system: '', text: 'T', images: [] }, signal);
    expect(mocks.decide.mock.calls[0]![2]).toMatchObject({ model: null, reasoningEffort: null });
    expect(route.images).toBe(false);
    expect(chatGptWithoutScreenshots()).toBe('free');
  });

  it('works without screenshots for an hour after ChatGPT did not take one, and only then', async () => {
    const ask = async () => (await echoPlannerRoute(signal)).ask({ system: '', text: 'T', images: [image] }, signal);
    mocks.decide.mockRejectedValue(new Error('goal_browser_send_failed', { cause: 'You have reached your limit.' }));
    await expect(ask()).rejects.toMatchObject({ code: 'provider_failed' });
    expect((await echoPlannerRoute(signal)).images).toBe(true);
    mocks.decide.mockRejectedValue(new Error('goal_browser_send_failed', { cause: 'Attachment upload was not confirmed (uploads-unavailable). Check the unsent draft' }));
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      await expect(ask()).rejects.toMatchObject({ status: 409, code: 'text_mode_required' });
      expect((await echoPlannerRoute(signal)).images).toBe(false);
      expect(chatGptWithoutScreenshots()).toBe('upload-failed');
      now.mockReturnValue(1_000_000 + UPLOAD_RETRY_MS);
      expect((await echoPlannerRoute(signal)).images).toBe(true);
    } finally { now.mockRestore(); }
  });

  describe('without a connected browser extension', () => {
    beforeEach(() => { vi.useFakeTimers(); mocks.present.mockReturnValue(false); });
    afterEach(() => { vi.useRealTimers(); });
    const ask = async (active = signal) => (await echoPlannerRoute(signal)).ask({ system: '', text: 'T', images: [] }, active);
    const untilAborted = () => mocks.decide.mockImplementation((_text: string, active: AbortSignal) => new Promise((_resolve, reject) => {
      active.addEventListener('abort', () => reject(new Error('goal_browser_cancelled')));
    }));

    it('opens no tab and says what to reload when the browser is already open', async () => {
      const failed = expect(ask()).rejects.toMatchObject({ code: 'not_ready', message: expect.stringContaining('chrome://extensions') });
      await vi.advanceTimersByTimeAsync(EXTENSION_OPEN_WAIT_MS + 1000);
      await failed;
      expect(mocks.decide).not.toHaveBeenCalled();
    });

    it('plans once the extension connects', async () => {
      mocks.decide.mockResolvedValue('{}');
      const answer = ask();
      await vi.advanceTimersByTimeAsync(3000);
      mocks.present.mockReturnValue(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await answer).toBe('{}');
    });

    it.each([false, null])('opens a closed browser, then stops waiting when the extension stays away (%s)', async window => {
      mocks.window.mockResolvedValue(window);
      untilAborted();
      const failed = expect(ask()).rejects.toMatchObject({ code: 'not_ready' });
      await vi.advanceTimersByTimeAsync(EXTENSION_START_WAIT_MS + 1000);
      await failed;
      expect(mocks.decide).toHaveBeenCalledOnce();
    });

    it('keeps a cancelled request cancelled', async () => {
      mocks.window.mockResolvedValue(false);
      untilAborted();
      const cancel = new AbortController();
      const failed = expect(ask(cancel.signal)).rejects.toThrow('goal_browser_cancelled');
      await vi.advanceTimersByTimeAsync(1000);
      cancel.abort();
      await failed;
    });
  });

  it('plans with Claude only with a stored key, and sends it screenshots', async () => {
    use('claude');
    mocks.secret.mockResolvedValue(null);
    await expect(echoPlannerRoute(signal)).rejects.toMatchObject({ code: 'not_ready', message: expect.stringContaining('API key') });
    mocks.secret.mockResolvedValue(' key ');
    mocks.claude.mockResolvedValue('{}');
    const route = await echoPlannerRoute(signal);
    expect(route).toMatchObject({ provider: 'claude', label: 'Claude Sonnet 5.6', images: true });
    const prompt = { system: 'S', text: 'T', images: [image] };
    expect(await route.ask(prompt, signal)).toBe('{}');
    expect(mocks.secret).toHaveBeenCalledWith('anthropicApiKey');
    expect(mocks.claude).toHaveBeenCalledWith('key', prompt, signal, expect.any(Function));
  });

  it('plans through OpenRouter only with the saved key and a chosen model', async () => {
    use('openrouter');
    await expect(echoPlannerRoute(signal)).rejects.toThrow('Choose an OpenRouter model');
    use('openrouter', 'anthropic/claude-sonnet-5.6');
    mocks.routerKey.mockResolvedValue(null);
    await expect(echoPlannerRoute(signal)).rejects.toMatchObject({ code: 'not_ready', message: expect.stringContaining('API provider') });
    mocks.routerKey.mockResolvedValue('router-key');
    mocks.routerInfo.mockResolvedValueOnce({ vision: true });
    mocks.complete.mockResolvedValue({ type: 'final', content: '{}' });
    const claude = await echoPlannerRoute(signal);
    expect(claude).toMatchObject({ label: 'OpenRouter anthropic/claude-sonnet-5.6', images: true });
    await claude.ask({ system: 'S', text: 'T', images: [image] }, signal);
    expect(mocks.router).toHaveBeenCalledWith('router-key');
    expect(mocks.complete.mock.calls[0]![0]).toMatchObject({ endpoint: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-5.6', tools: [],
      messages: [{ role: 'system', content: [{ type: 'text', text: 'S', cache_control: { type: 'ephemeral' } }] }, { role: 'user' }] });
    use('openrouter', 'other/words');
    mocks.routerInfo.mockResolvedValueOnce(null);
    const words = await echoPlannerRoute(signal);
    expect(words.images).toBe(false);
    await words.ask({ system: 'S', text: 'T', images: [] }, signal);
    expect(mocks.complete.mock.calls[1]![0].messages[0]).toEqual({ role: 'system', content: 'S' });
  });

  it('follows the choice between screenshots and a text description, but never sends a picture to a model that cannot see', async () => {
    const choose = (provider: string, model: string, screen?: string): void => { mocks.config = { agentRuntime: {}, echoPlanner: { provider, model, ...(screen ? { screen } : {}) } }; };
    const images = async (): Promise<boolean> => (await echoPlannerRoute(signal)).images;
    mocks.routerKey.mockResolvedValue('router-key');
    mocks.routerInfo.mockResolvedValue({ vision: true });
    choose('openrouter', 'a/b', 'text');
    expect(await images()).toBe(false);
    choose('openrouter', 'a/b', 'screenshots');
    expect(await images()).toBe(true);
    mocks.routerInfo.mockResolvedValue({ vision: false });
    expect(await images()).toBe(false);
    mocks.secret.mockResolvedValue('claude-key');
    choose('claude', '');
    expect(await images()).toBe(true);
    choose('claude', '', 'text');
    expect(await images()).toBe(false);
    mocks.models.mockReturnValue([]);
    mocks.catalog = { nativeDefault: true };
    choose('chatgpt', '');
    expect(await images()).toBe(false);
    choose('chatgpt', '', 'screenshots');
    expect(await images()).toBe(true);
    mocks.models.mockReturnValue([{ id: 'gpt' }]);
    choose('chatgpt', '', 'text');
    expect(await images()).toBe(false);
  });

  it('hands a long request to every provider whole', async () => {
    const prompt = { system: 'S'.repeat(20_000), text: `first ${'x'.repeat(59_000)} last`, images: [] };
    mocks.decide.mockResolvedValue('{}'); mocks.claude.mockResolvedValue('{}'); mocks.copilot.mockResolvedValue('{}');
    mocks.complete.mockResolvedValue({ type: 'final', content: '{}' }); mocks.acp.mockResolvedValue({ final: '{}' });
    mocks.capabilities.mockResolvedValue(['completion']); mocks.routerKey.mockResolvedValue('router-key'); mocks.routerInfo.mockResolvedValue(null);
    mocks.health.mockResolvedValue({ authenticated: true, accountType: 'work' });
    mocks.stage.mockResolvedValue({ launch: {}, remove: async () => {} });
    const sent = { chatgpt: mocks.decide, claude: mocks.claude, openrouter: mocks.complete, ollama: mocks.complete, llamacpp: mocks.complete, antigravity: mocks.acp,
      ...(process.platform === 'win32' ? { copilot: mocks.copilot } : {}) };
    for (const [provider, call] of Object.entries(sent)) {
      use(provider, { openrouter: 'a/b', ollama: 'words', llamacpp: 'loaded', copilot: 'smart' }[provider] ?? '');
      mocks.config.agentRuntime = { antigravity: { executablePath: 'agy', authMode: 'gemini-api-key' } };
      await (await echoPlannerRoute(signal)).ask(prompt, signal);
      const request = JSON.stringify(call.mock.calls.at(-1));
      expect(request, provider).toContain(prompt.system);
      expect(request, provider).toContain(prompt.text);
    }
  });

  it('sends screenshots to Ollama only for a model that can see', async () => {
    mocks.complete.mockResolvedValue({ type: 'final', content: '{}' });
    use('ollama', 'eyes');
    mocks.capabilities.mockResolvedValueOnce(['completion', 'vision']);
    const seeing = await echoPlannerRoute(signal);
    expect(seeing.images).toBe(true);
    await seeing.ask({ system: 'S', text: 'T', images: [image] }, signal);
    expect(mocks.complete.mock.calls[0]![0].messages[1].content[0].image_url.url).toMatch(/^data:image\/jpeg/);
    expect(mocks.native).toHaveBeenLastCalledWith({ native: true });
    for (const unsure of [['completion'], null]) {
      mocks.capabilities.mockResolvedValueOnce(unsure);
      expect((await echoPlannerRoute(signal)).images).toBe(false);
    }
  });

  it('keeps llama.cpp, Copilot and Antigravity on text', async () => {
    use('llamacpp', 'loaded');
    expect((await echoPlannerRoute(signal)).images).toBe(false);
    use('llamacpp', 'other');
    await expect(echoPlannerRoute(signal)).rejects.toThrow('not loaded in llama.cpp');
    use('antigravity');
    await expect(echoPlannerRoute(signal)).rejects.toThrow('Antigravity is not set up');
    mocks.config.agentRuntime = { antigravity: { executablePath: 'agy', authMode: 'gemini-api-key' } };
    const remove = vi.fn(async () => {});
    mocks.stage.mockResolvedValue({ launch: {}, remove });
    mocks.acp.mockRejectedValue(new Error('ANTIGRAVITY_ACP_ERROR_429'));
    const route = await echoPlannerRoute(signal);
    expect(route.images).toBe(false);
    await expect(route.ask({ system: 'S', text: 'T', images: [] }, signal)).rejects.toThrow('ANTIGRAVITY_ACP_ERROR_429');
    expect(mocks.stage.mock.calls[0]![0].projectReal).toBeNull();
    expect(mocks.acp.mock.calls[0]![0].decidePermission).toBeUndefined();
    expect(remove).toHaveBeenCalledOnce();
  });

  it('reuses the waiting process only with the same OAuth authorization, and refuses after revocation', async () => {
    use('antigravity', 'neon');
    mocks.config.agentRuntime = { antigravity: { executablePath: 'agy', authMode: 'oauth-personal' } };
    mocks.stage.mockResolvedValue({ launch: {}, remove: async () => {} });
    mocks.acp.mockResolvedValue({ final: 'ok' });
    mocks.oauthMarker.mockResolvedValue(100);
    const prompt = { system: 'S', text: 'T', images: [] };
    const old = await echoPlannerRoute(signal);
    expect(await old.ask(prompt, signal)).toBe('ok');
    expect(mocks.stage).toHaveBeenCalledTimes(2);
    const waiting = mocks.stage.mock.calls[1]![0].signal as AbortSignal;
    expect(await (await echoPlannerRoute(signal)).ask(prompt, signal)).toBe('ok');
    expect(mocks.stage).toHaveBeenCalledTimes(3);
    expect(mocks.acp.mock.calls.map(([r]) => r.model)).toEqual(['neon', 'neon']);
    const lastWaiting = mocks.stage.mock.calls[2]![0].signal as AbortSignal;
    const finish = beginGeminiAuthorizationChange();
    try {
      expect(waiting.aborted && lastWaiting.aborted).toBe(true);
      await expect(old.ask(prompt, signal)).rejects.toMatchObject({ code: 'not_ready' });
      await expect(echoPlannerRoute(signal)).rejects.toThrow('ANTIGRAVITY_AUTH_CHANGE_IN_PROGRESS');
      mocks.oauthMarker.mockResolvedValue(null);
    } finally { finish(); }
    await expect((await echoPlannerRoute(signal)).ask(prompt, signal)).rejects.toThrow('Sign in to Antigravity');
    expect(mocks.acp).toHaveBeenCalledTimes(2);
    mocks.oauthMarker.mockResolvedValue(200);
    expect(await (await echoPlannerRoute(signal)).ask(prompt, signal)).toBe('ok');
    expect(mocks.stage).toHaveBeenCalledTimes(5);
  });

  it('uses Copilot only on Windows and only when signed in', async () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    use('copilot', 'smart');
    await expect(echoPlannerRoute(signal)).rejects.toThrow('only on Windows');
    platform.mockReturnValue('win32');
    mocks.health.mockResolvedValueOnce({ authenticated: false, accountType: 'unknown' });
    await expect(echoPlannerRoute(signal)).rejects.toThrow('not signed in');
    mocks.health.mockResolvedValueOnce({ authenticated: false, accountType: 'consumer' });
    await expect(echoPlannerRoute(signal)).rejects.toThrow('reauth_required');
    mocks.health.mockResolvedValue({ authenticated: true, accountType: 'consumer' });
    mocks.copilot.mockResolvedValue('{}');
    const route = await echoPlannerRoute(signal);
    expect(route.images).toBe(false);
    expect(await route.ask({ system: 'S', text: 'T', images: [] }, signal)).toBe('{}');
    platform.mockRestore();
  });

  it('asks for a model instead of picking one', async () => {
    for (const provider of ['ollama', 'copilot', 'llamacpp']) {
      use(provider);
      await expect(echoPlannerRoute(signal)).rejects.toThrow('Choose a');
    }
  });
});
