import { REASONING_EFFORTS } from '../src/shared/session.js';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { getChatModels, requestChatModels, pendingChatModelRequest, observeChatModels, resetChatModelsForTests, configureChatModelDiscovery, startChatModelDiscovery, restoreChatModels } from '../src/main/chat-models.js';
import {
  CHATGPT_DEFAULT_MODEL_ID,
  CHATGPT_SETTINGS_MODELS,
  CHATGPT_SOL_MODEL_ID,
  configuredChatModelLabel,
  configuredChatModelRequest,
  configuredChatSettingsModel,
  catalogDeniesUnlisted,
  isAstraModel,
  isProModel
} from '../src/shared/chat-models.js';
import { DEFAULT_USAGE_FORMULA, usageModel, usageRate } from '../src/shared/usage.js';
const saved = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('../src/main/durable.js', () => ({ readDurable: async () => saved.value, writeDurableSoon: (_name: string, value: unknown) => { saved.value = structuredClone(value); } }));
const models = [{ id: 'gpt-example', label: 'GPT Example', efforts: ['none', 'medium', 'high', 'xhigh'] }];
beforeEach(() => { resetChatModelsForTests(); saved.value = null; vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());
describe('durable observed ChatGPT model catalog', () => {
  it('restores successful choices after restart without restoring browser opening authority', async () => {
    requestChatModels(); observeChatModels({ nonce: pendingChatModelRequest()!.nonce, models });
    resetChatModelsForTests(); await restoreChatModels();
    expect(getChatModels()).toMatchObject({ state: 'ready', models });
    expect(pendingChatModelRequest()).toBeNull();
    const wake = vi.fn(async () => {}); configureChatModelDiscovery({ wake, changed: () => {} });
    await startChatModelDiscovery(false);
    expect(wake).not.toHaveBeenCalled();
  });
  it('keeps usable choices through refresh and a failed refresh', () => {
    requestChatModels(); observeChatModels({ nonce: pendingChatModelRequest()!.nonce, models });
    requestChatModels();
    expect(getChatModels()).toMatchObject({ state: 'pending', models });
    observeChatModels({ nonce: pendingChatModelRequest()!.nonce, models: null });
    expect(getChatModels()).toMatchObject({ state: 'ready', models, error: expect.any(String) });
  });
  it('publishes a partial catalog as partial when a picker version could not be read', () => {
    requestChatModels();
    expect(observeChatModels({ nonce: pendingChatModelRequest()!.nonce, models, error: 'versions_skipped' })).toBe(true);
    expect(getChatModels()).toMatchObject({ state: 'ready', models, error: expect.stringContaining('may be incomplete') });
  });
  it('explains a missing native picker without claiming sign-in failure or inventing models', () => {
    requestChatModels();
    observeChatModels({ nonce: pendingChatModelRequest()!.nonce, models: null, error: 'picker_unavailable' });
    expect(getChatModels()).toMatchObject({ state: 'unavailable', models: [], error: expect.stringContaining('native model picker') });
  });
  it('accepts only an explicit native-default observation as ready without model choices', () => {
    requestChatModels();
    const nonce = pendingChatModelRequest()!.nonce;
    expect(observeChatModels({ nonce, models: null, nativeDefault: true })).toBe(true);
    expect(getChatModels()).toMatchObject({ state: 'ready', models: [], nativeDefault: true, error: undefined });
    resetChatModelsForTests(); requestChatModels();
    const invalid = pendingChatModelRequest()!.nonce;
    expect(observeChatModels({ nonce: invalid, models: null, nativeDefault: true, error: 'picker_unavailable' })).toBe(false);
    expect(getChatModels().state).toBe('pending');
  });
  it('rechecks browser startup when an unfinished discovery is explicitly opened again', async () => {
    const wake = vi.fn(async () => {}); configureChatModelDiscovery({ wake, changed: () => {} });
    await startChatModelDiscovery();
    const pending = pendingChatModelRequest()!;
    // The browser may have exited since the completed OS handoff. The shared
    // browser startup owner, not the catalog nonce, decides whether it is absent.
    await startChatModelDiscovery();
    expect(pendingChatModelRequest()).toEqual(pending);
    expect(wake.mock.calls).toEqual([[pending.nonce, true], [pending.nonce, true]]);
  });
  it('promotes a pending passive observation once when the user explicitly refreshes', async () => {
    const wake = vi.fn(async () => {}); configureChatModelDiscovery({ wake, changed: () => {} });
    await startChatModelDiscovery(false);
    const passive = pendingChatModelRequest()!;
    await Promise.all([startChatModelDiscovery(), startChatModelDiscovery()]);
    expect(pendingChatModelRequest()).toEqual({ ...passive, allowOpen: true });
    expect(wake.mock.calls).toEqual([[passive.nonce, false], [passive.nonce, true]]);
  });
  it('serializes explicit promotion behind an in-flight passive wake without duplicate opening', async () => {
    let release!: () => void;
    const wake = vi.fn((_nonce: string, _allowOpen: boolean) => new Promise<void>(resolve => { release = resolve; }));
    configureChatModelDiscovery({ wake, changed: () => {} });
    const passive = startChatModelDiscovery(false);
    const nonce = pendingChatModelRequest()!.nonce;
    const first = startChatModelDiscovery(), second = startChatModelDiscovery();
    expect(wake).toHaveBeenCalledTimes(1);
    release(); await passive;
    expect(wake.mock.calls).toEqual([[nonce, false], [nonce, true]]);
    release(); await Promise.all([first, second]);
    expect(pendingChatModelRequest()).toMatchObject({ nonce, allowOpen: true });
  });
  it('observes existing tabs once on window show without opening Chrome or invalidating ready models', async () => {
    const wake = vi.fn(async () => {}); configureChatModelDiscovery({ wake, changed: () => {} });
    await startChatModelDiscovery(false);
    const request = pendingChatModelRequest()!;
    expect(request.allowOpen).toBe(false);
    expect(wake).toHaveBeenCalledWith(request.nonce, false);
    observeChatModels({ nonce: request.nonce, models });
    await startChatModelDiscovery(false); await startChatModelDiscovery(false);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(getChatModels()).toMatchObject({ state: 'ready', models });
  });
  it('passively refreshes a recently mistaken native-default catalog without browser opening authority', async () => {
    requestChatModels();
    expect(observeChatModels({ nonce: pendingChatModelRequest()!.nonce, models: null, nativeDefault: true })).toBe(true);
    const wake = vi.fn(async () => {}); configureChatModelDiscovery({ wake, changed: () => {} });
    // Normal passive startup must not replace known account state.
    await startChatModelDiscovery(false);
    expect(wake).not.toHaveBeenCalled();
    await startChatModelDiscovery(false, true);
    const pending = pendingChatModelRequest()!;
    expect(pending.allowOpen).toBe(false);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith(pending.nonce, false);
    expect(getChatModels().state).toBe('pending');
    expect(observeChatModels({ nonce: pending.nonce, models: [
      { id: 'gpt-6', label: 'GPT-6', efforts: ['none', 'medium', 'high'] }
    ] })).toBe(true);
    expect(getChatModels()).toMatchObject({ state: 'ready', nativeDefault: false, models: [
      { id: 'gpt-6', efforts: ['none', 'medium', 'high'] }
    ] });
  });
  it('coalesces passive refresh with an existing request without promoting it to browser-open authority', async () => {
    const wake = vi.fn(async (_nonce: string, _allowOpen: boolean) => {}); configureChatModelDiscovery({ wake, changed: () => {} });
    await startChatModelDiscovery(false, true);
    const pending = pendingChatModelRequest()!;
    await startChatModelDiscovery(false, true);
    expect(pendingChatModelRequest()).toEqual(pending);
    expect(wake.mock.calls.every(([, allowOpen]) => allowOpen === false)).toBe(true);
  });
  it('never re-dispatches browser-open authority when passive settings observes a pending explicit refresh', async () => {
    const wake = vi.fn(async (_nonce: string, _allowOpen: boolean) => {});
    configureChatModelDiscovery({ wake, changed: () => {} });
    await startChatModelDiscovery();
    const active = pendingChatModelRequest()!;
    expect(wake.mock.calls).toEqual([[active.nonce, true]]);
    await startChatModelDiscovery(false, true);
    expect(pendingChatModelRequest()).toEqual(active);
    expect(wake.mock.calls).toEqual([[active.nonce, true]]);
    // Explicit retry can still repeat its authorized browser-startup handoff.
    await startChatModelDiscovery();
    expect(wake.mock.calls).toEqual([[active.nonce, true], [active.nonce, true]]);
  });
  it('does not initiate an undispatched active request through passive settings refresh', async () => {
    const wake = vi.fn(async (_nonce: string, _allowOpen: boolean) => {});
    configureChatModelDiscovery({ wake, changed: () => {} });
    requestChatModels(true);
    await startChatModelDiscovery(false, true);
    expect(wake).not.toHaveBeenCalled();
    expect(pendingChatModelRequest()!.allowOpen).toBe(true);
  });
  it('does not schedule another active wake while an explicit wake remains in flight', async () => {
    let finishWake!: () => void;
    const wake = vi.fn((_nonce: string, _allowOpen: boolean) => new Promise<void>(resolve => { finishWake = resolve; }));
    configureChatModelDiscovery({ wake, changed: () => {} });
    const active = startChatModelDiscovery();
    const pending = pendingChatModelRequest()!;
    await startChatModelDiscovery(false, true);
    expect(wake.mock.calls).toEqual([[pending.nonce, true]]);
    finishWake(); await active;
    expect(wake.mock.calls).toEqual([[pending.nonce, true]]);
  });
  it('shares explicit browser startup and publishes a bounded expiry without polling', async () => {
    let release!: () => void;
    const wake = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const changed = vi.fn(); configureChatModelDiscovery({ wake, changed });
    const first = startChatModelDiscovery(), second = startChatModelDiscovery();
    expect(wake).toHaveBeenCalledTimes(1);
    release(); await Promise.all([first, second]);
    vi.advanceTimersByTime(120000);
    expect(changed).toHaveBeenCalled();
    expect(getChatModels()).toMatchObject({ state: 'unavailable', error: expect.stringMatching(/timed out/) });
  });
  it('turns browser launch failure into visible retry state without inventing choices', async () => {
    configureChatModelDiscovery({ wake: async () => { throw new Error('Chrome not found'); }, changed: () => {} });
    expect(await startChatModelDiscovery()).toMatchObject({ state: 'unavailable', models: [], error: expect.stringMatching(/Chrome not found/) });
    expect(pendingChatModelRequest()).toBeNull();
  });
  it('reuses a pending request, accepts only its nonce, and detaches all public views', () => {
    expect(getChatModels().state).toBe('unknown');
    expect(requestChatModels().state).toBe('pending');
    const request = pendingChatModelRequest()!;
    requestChatModels(); expect(pendingChatModelRequest()).toEqual(request);
    expect(observeChatModels({ nonce: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', models })).toBe(false);
    expect(observeChatModels({ nonce: request.nonce, models })).toBe(true);
    const view = getChatModels(); expect(view.state).toBe('ready');
    view.models[0]!.label = 'mutated';
    expect(getChatModels().models[0]!.label).toBe('GPT Example');
    expect(observeChatModels({ nonce: request.nonce, models })).toBe(false);
  });
  it('expires requests but retains observed choices for this startup until explicit refresh', () => {
    requestChatModels(); const stale = pendingChatModelRequest()!;
    vi.advanceTimersByTime(120000);
    expect(observeChatModels({ nonce: stale.nonce, models })).toBe(false);
    expect(getChatModels().state).toBe('unavailable');
    requestChatModels(); observeChatModels({ nonce: pendingChatModelRequest()!.nonce, models });
    vi.advanceTimersByTime(300000);
    expect(getChatModels()).toMatchObject({ state: 'ready', models });
    expect(requestChatModels()).toMatchObject({ state: 'pending', models });
  });
  it('bounds observations, excludes arbitrary metadata and refuses duplicate or invented efforts', () => {
    requestChatModels(); const nonce = pendingChatModelRequest()!.nonce;
    for (const invalid of [
      { nonce, models, accountId: 'private' },
      { nonce, models: Array(21).fill(models[0]) },
      { nonce, models: [models[0], models[0]] },
      { nonce, models: [{ ...models[0], efforts: ['invented'] }] },
      { nonce, models: [{ ...models[0], efforts: ['high', 'high'] }] },
      { nonce, models: [{ ...models[0], label: 'x'.repeat(81) }] }
    ]) expect(observeChatModels(invalid)).toBe(false);
    expect(observeChatModels({ nonce, models: null })).toBe(true);
    expect(getChatModels()).toMatchObject({ state: 'unavailable', models: [] });
    resetChatModelsForTests(); expect(pendingChatModelRequest()).toBeNull();
  });
});


it('publishes exactly all canonical observed efforts without dropping Low or imposing the retired five-level cap', () => {
  requestChatModels();
  const observed = [{ id: 'actual-sol', label: 'GPT-5.6 Sol', efforts: [...REASONING_EFFORTS] }];
  expect(observeChatModels({ nonce: pendingChatModelRequest()!.nonce, models: observed })).toBe(true);
  expect(getChatModels()).toMatchObject({ state: 'ready', models: observed });
});

describe('stable ChatGPT settings identities', () => {
  it('ships exactly the two core settings choices independently of discovery', () => {
    expect(CHATGPT_SETTINGS_MODELS).toEqual([
      { id: CHATGPT_DEFAULT_MODEL_ID, label: 'ChatGPT default', efforts: [] },
      { id: CHATGPT_SOL_MODEL_ID, label: 'GPT-5.6 Sol', efforts: ['medium', 'high'], aliases: ['gpt-5.6-sol', 'gpt-5-6', 'gpt-5-6-instant', 'gpt-5-6-thinking'] }
    ]);
  });

  it.each([undefined, null, '', '   ', CHATGPT_DEFAULT_MODEL_ID])(
    'projects provider-native setting %s to a null browser request',
    saved => {
      expect(configuredChatModelRequest(saved)).toBeNull();
      expect(configuredChatSettingsModel(saved)).toBe(CHATGPT_DEFAULT_MODEL_ID);
      expect(configuredChatModelLabel(saved)).toBe('ChatGPT default');
    }
  );

  it.each([
    'gpt-5.6-sol',
    '5.6',
    CHATGPT_SOL_MODEL_ID,
    'GPT-5.6 Sol',
    'ChatGPT 5.6 Sol',
    '  GPT-5.6 SOL  '
  ])('canonicalizes proven Sol compatibility identity %s', saved => {
    expect(configuredChatModelRequest(saved)).toBe(CHATGPT_SOL_MODEL_ID);
    expect(configuredChatSettingsModel(saved)).toBe(CHATGPT_SOL_MODEL_ID);
    expect(configuredChatModelLabel(saved)).toBe('GPT-5.6 Sol');
  });

  it('preserves arbitrary unknown model ids instead of guessing aliases', () => {
    expect(configuredChatModelRequest('gpt-5.6')).toBe('gpt-5.6');
    expect(configuredChatSettingsModel('future-provider-model')).toBe('future-provider-model');
    expect(configuredChatModelLabel('future-provider-model')).toBe('future-provider-model');
  });
});

describe('Astra model identity', () => {
  it.each(['astra', 'gpt-6-pro', 'gpt-6.0-pro', 'gpt-6-astra', 'gpt-6.3-astra', 'gpt-6-3-astra', 'GPT 6.3 Astra', 'gpt-6.3-pro', 'gpt-6.2-astra'])(
    'recognizes %s as Astra', model => {
      expect(isAstraModel(model)).toBe(true);
      expect(isProModel(model)).toBe(true);
    });
  it('treats a bare 6.x generation as Astra only with Pro effort', () => {
    expect(isAstraModel('gpt-6.3')).toBe(false);
    expect(isAstraModel('gpt-6.3', 'pro')).toBe(true);
    expect(isAstraModel('6-3', 'pro')).toBe(true);
  });
  it.each(['gpt-6.3-astra-mini', 'my-gpt-6.3-astra', 'gpt-5.6-sol', 'gpt-63-astra', 'gpt-6.333-astra'])('does not match %s', model => {
    expect(isAstraModel(model)).toBe(false);
  });
  it('prices GPT-6.3 Astra aliases at its own rate, not the GPT-6 rate', () => {
    for (const alias of ['6.3', 'gpt-6.3', 'gpt-6-3', 'gpt-6-3-astra', 'gpt-6.3-astra']) {
      expect(usageModel(alias)).toBe('gpt-6.3-astra');
      expect(usageRate(alias, DEFAULT_USAGE_FORMULA)).toBe(0.4);
    }
    expect(usageRate('gpt-6-pro', DEFAULT_USAGE_FORMULA)).toBe(1);
  });
});
describe('retained catalog choices (upstream #2251)', () => {
  it('lets only a fresh successful catalog refuse an unlisted model', () => {
    requestChatModels(); observeChatModels({ nonce: pendingChatModelRequest()!.nonce, models });
    expect(catalogDeniesUnlisted(getChatModels())).toBe(true);
    requestChatModels();
    expect(getChatModels().models).toEqual(models);
    expect(catalogDeniesUnlisted(getChatModels())).toBe(false);
    observeChatModels({ nonce: pendingChatModelRequest()!.nonce, models: null });
    expect(getChatModels()).toMatchObject({ state: 'ready', models, error: expect.any(String) });
    expect(catalogDeniesUnlisted(getChatModels())).toBe(false);
  });
});