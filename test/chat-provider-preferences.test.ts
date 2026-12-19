import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';
import type { AppState, Config } from '../src/shared/types.js';
import type { SessionSummary } from '../src/shared/session.js';
import { DEFAULT_GEMINI_CHAT_MODEL_ID } from '../src/shared/gemini-chat-model.js';

vi.mock('../src/renderer/chat-models.js', () => ({ repaintComposerLabel: () => {}, setComposerLabelOverride: () => {} }));
let dom: JSDOM;
afterEach(() => { dom?.window.close(); vi.unstubAllGlobals(); vi.resetModules(); });

it('retains the last exact Gemini model in New Chat and after renderer restart without reviving an unavailable route', async () => {
  dom = new JSDOM(await readFile('src/renderer/index.html', 'utf8'), { url: 'https://local.test/' });
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  const config = {
    onboarding: { complete: true, provider: 'gemini', model: 'gemini-4-neon' },
    agentRuntime: { antigravity: { executablePath: '/official/agy' } }, ui: {}
  } as unknown as Config;
  const chatGptPrime = '20e11a54-034c-476e-9af0-2126a951f808';
  const listGeminiModels = vi.fn(async () => ({
    ok: true, data: { defaultModelId: 'gemini-4-neon', defaultEffort: 'high', hasKey: true,
      models: [{ id: 'gemini-4-neon', label: 'Neon', efforts: ['high'], defaultEffort: 'high' },
        { id: DEFAULT_GEMINI_CHAT_MODEL_ID, label: 'Orchestrator', efforts: ['high'], defaultEffort: 'high' }] }
  }));
  Object.defineProperty(dom.window, 'api', { value: {
    geminiStatus: async () => ({ ok: true, data: { cliVerified: true, hasKey: true } }),
    listGeminiModels
  } });
  let picker = await import('../src/renderer/chat-provider.js');
  picker.initChatProvider();
  picker.applyNewChatProviderPreference(config, chatGptPrime);
  expect(picker.composerProvider()).toBeNull();
  picker.applyComposerProvider('existing-chat', { provider: { id: 'gemini', model: DEFAULT_GEMINI_CHAT_MODEL_ID } } as SessionSummary);
  dom.window.document.querySelector<HTMLButtonElement>('[data-provider="gemini"]')!.click();
  const select = dom.window.document.querySelector<HTMLSelectElement>('#geminiModelSelect')!;
  await vi.waitFor(() => expect(select.querySelector('option[value="gemini-4-neon"]')).not.toBeNull());
  select.value = 'gemini-4-neon';
  select.dispatchEvent(new dom.window.Event('change'));
  picker.applyComposerProvider(null, null);
  expect(picker.composerProvider()).toMatchObject({ id: 'gemini', model: 'gemini-4-neon' });
  expect(await picker.prepareComposerProvider()).toMatchObject({ id: 'gemini', model: 'gemini-4-neon' });
  vi.resetModules();
  const catalog = await listGeminiModels();
  const count = listGeminiModels.mock.calls.length;
  let release!: () => void;
  listGeminiModels.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(catalog); }));
  picker = await import('../src/renderer/chat-provider.js');
  picker.initChatProvider();
  picker.applyNewChatProviderPreference(config, chatGptPrime);
  expect(picker.composerProvider()).toMatchObject({ id: 'gemini', model: 'gemini-4-neon' });
  await vi.waitFor(() => expect(listGeminiModels).toHaveBeenCalledTimes(count + 1));
  const pendingSend = picker.prepareComposerProvider();
  await new Promise(resolve => setTimeout(resolve, 0));
  release();
  expect(await pendingSend).toMatchObject({ id: 'gemini', model: 'gemini-4-neon', reasoningEffort: 'high' });
  expect(listGeminiModels).toHaveBeenCalledTimes(count + 1);
  picker.applyNewChatProviderPreference({ ...config, agentRuntime: {
    ...config.agentRuntime, antigravity: { ...config.agentRuntime.antigravity!, executablePath: '' }
  } }, chatGptPrime);
  expect(picker.composerProvider()).toMatchObject({ id: 'gemini', model: 'gemini-4-neon' });
  expect(await picker.prepareComposerProvider()).toBe(false);
  picker.applyNewChatProviderPreference(config, chatGptPrime);
  expect(picker.composerProvider()).toMatchObject({ id: 'gemini', model: 'gemini-4-neon' });
});

it('pins Orchestrator only for Gemini-only setup and never infers a saved Copilot configuration or CLI default', async () => {
  const { newChatProviderChoice } = await import('../src/renderer/chat-model-preference.js');
  const gemini = { onboarding: { complete: true, provider: 'gemini', model: 'cli-default' },
    agentRuntime: { antigravity: { executablePath: '/official/agy' } }, ui: {} } as unknown as Config;
  const copilot = { ...gemini, onboarding: { complete: true, provider: 'copilot' as const, model: 'copilot' } };
  const disabled = { ...gemini, agentRuntime: { ...gemini.agentRuntime,
    antigravity: { ...gemini.agentRuntime.antigravity!, executablePath: '' } } };
  expect(newChatProviderChoice(gemini, null, undefined).provider?.model).toBe(DEFAULT_GEMINI_CHAT_MODEL_ID);
  expect(newChatProviderChoice(gemini, undefined, undefined).provider).toBeNull();
  expect(newChatProviderChoice(gemini, '20e11a54-034c-476e-9af0-2126a951f808', undefined).provider).toBeNull();
  expect(newChatProviderChoice(gemini, null, { kind: 'chatgpt' }).provider).toBeNull();
  expect(newChatProviderChoice(disabled, null, undefined).provider).toBeNull();
  expect(newChatProviderChoice({ ...copilot, onboarding: { ...copilot.onboarding, complete: false } }, null, undefined).provider).toBeNull();
  expect(newChatProviderChoice(copilot, '20e11a54-034c-476e-9af0-2126a951f808', undefined).provider).toBeNull();
  expect(newChatProviderChoice(copilot, null, { kind: 'chatgpt' }).provider).toBeNull();
  expect(newChatProviderChoice(copilot, null, undefined).provider).toEqual({ id: 'copilot', model: 'copilot', transport: 'gateway' });
});

it('uses one exact-model preference for displayed controls and sends across chats, reloads and Auto resets', async () => {
  dom = new JSDOM(await readFile('src/renderer/index.html', 'utf8'), { url: 'https://local.test/' });
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  let config = { ui: { ollamaModelPreferences: { local: { think: false, numCtx: 24576 } } } } as unknown as Config;
  let fail = false;
  const setPreference = vi.fn(async (model: string, patch: { think?: boolean; numCtx?: number | null }) => {
    if (fail) return { ok: false, error: 'Not saved' };
    const prefs = structuredClone(config.ui.ollamaModelPreferences!);
    prefs[model] = { ...prefs[model], ...(patch.think !== undefined ? { think: patch.think } : {}) };
    if (patch.numCtx === null) delete prefs[model]!.numCtx;
    else if (patch.numCtx !== undefined) prefs[model]!.numCtx = patch.numCtx;
    config = { ...config, ui: { ...config.ui, ollamaModelPreferences: prefs } };
    return { ok: true, data: { config } };
  });
  Object.defineProperty(dom.window, 'api', { value: {
    listOllamaModels: async () => ({ ok: true, data: [{ id: 'local', route: 'ollama-local' }, { id: 'cloud', route: 'ollama-cloud' }, { id: 'gpu', route: 'ollama-remote', ollamaEndpoint: 'http://100.77.88.99:11434/v1' }] }),
    setOllamaModelPreference: setPreference
  } });
  const picker = await import('../src/renderer/chat-provider.js');
  const applyState = vi.fn((state: AppState) => picker.applyOllamaModelPreferences(state.config));
  picker.initChatProvider(applyState);
  picker.applyOllamaModelPreferences(config);
  const old = { provider: { id: 'ollama', model: 'local', think: true, numCtx: 8192 } } as SessionSummary;
  picker.applyComposerProvider('chat-a', old);
  // Send immediately after restore, before opening/refreshing the picker.
  expect(await picker.prepareComposerProvider()).toEqual({ id: 'ollama', model: 'local', think: false, numCtx: 24576 });
  picker.applyComposerProvider('chat-b', old);
  const think = dom.window.document.getElementById('ollamaThink') as HTMLInputElement;
  const ctx = dom.window.document.getElementById('ollamaNumCtx') as HTMLInputElement;
  expect(think.checked).toBe(false);
  expect(ctx.value).toBe('24576');
  think.checked = true;
  think.dispatchEvent(new dom.window.Event('change'));
  await vi.waitFor(() => expect(applyState).toHaveBeenCalledTimes(1));
  ctx.value = '';
  ctx.dispatchEvent(new dom.window.Event('change'));
  // Send also waits for an in-flight preference save instead of sending the old count.
  expect(await picker.prepareComposerProvider()).toEqual({ id: 'ollama', model: 'local', think: true });
  expect(applyState).toHaveBeenCalledTimes(2);
  picker.applyComposerProvider('chat-a', old);
  expect(picker.composerProvider()).toEqual({ id: 'ollama', model: 'local', think: true });
  expect(ctx.value).toBe('');
  expect(think.checked).toBe(true);
  // A restored chat cannot reintroduce its historical per-turn context override.
  picker.applyComposerProvider('chat-restored', old);
  expect(picker.composerProvider()).toEqual({ id: 'ollama', model: 'local', think: true });
  fail = true;
  ctx.value = '32768';
  ctx.dispatchEvent(new dom.window.Event('change'));
  await vi.waitFor(() => expect(ctx.value).toBe(''));
  expect(picker.composerProvider()).not.toHaveProperty('numCtx');
  picker.applyComposerProvider('remote', { provider: { id: 'ollama', model: 'cloud', think: false, numCtx: 8192 } } as SessionSummary);
  expect(picker.composerProvider()).toEqual({ id: 'ollama', model: 'cloud' });
  const gpu = Array.from(dom.window.document.querySelectorAll<HTMLButtonElement>('#ollamaModelChoices button'))
    .find(button => button.textContent?.includes('gpu'));
  expect(gpu?.textContent).toContain('Self-hosted');
  gpu!.click();
  const selected = { id: 'ollama' as const, model: 'gpu', ollamaEndpoint: 'http://100.77.88.99:11434/v1' };
  expect(await picker.prepareComposerProvider()).toEqual(selected);
  picker.applyComposerProvider('gpu-restored', { provider: selected } as SessionSummary);
  expect(await picker.prepareComposerProvider()).toEqual(selected);
  expect(picker.providerSwitchPossible({ provider: selected } as SessionSummary, {
    ...selected, ollamaEndpoint: 'https://other.example.org/v1'
  })).toBe(true);
});
