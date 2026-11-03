import { beforeEach, expect, it, vi } from 'vitest';

// Ported from Chat On Steroids 2.1.17: Goal and Loop keep working when the saved helper model is gone.
const state = vi.hoisted(() => ({
  catalogState: 'ready' as string,
  models: [] as Array<{ id: string; label: string; efforts: string[]; aliases?: string[] }>,
  goal: { helperModel: 'gpt-5-5-thinking', helperReasoning: 'high' } as Record<string, unknown>
}));
vi.mock('../src/main/chat-models.js', async original => ({ ...(await original<object>()), getChatModels: () => ({ state: state.catalogState, models: state.models }) }));
vi.mock('../src/main/config.js', async original => {
  const real = await original<typeof import('../src/main/config.js')>();
  return { ...real, getConfig: () => ({ ...real.defaultConfig(), goal: { ...real.defaultConfig().goal, ...state.goal } }) };
});

const { goalHelperSelection, goalProgressFor, goalRequestTimeoutMs } = await import('../src/main/goal.js');

beforeEach(() => {
  state.models = [
    { id: 'gpt-5-6-thinking', label: '5.6', efforts: ['medium', 'high', 'xhigh'], aliases: ['gpt-5.6-sol'] },
    { id: 'gpt-5-5-thinking', label: '5.5', efforts: ['medium', 'high'] }
  ];
  state.goal = { helperModel: 'gpt-5-5-thinking', helperReasoning: 'high' };
  state.catalogState = 'ready';
});

// Ported from Chat On Steroids 2.1.34 (70d45280, #1282).
it("uses ChatGPT's current selection when the account shows no readable model picker", () => {
  // Free plan: discovery ends 'unavailable' with no models, and an exact helper model can never be
  // confirmed, so every Goal follow-up failed with "Requested model or reasoning could not be confirmed".
  state.models = [];
  state.catalogState = 'unavailable';
  expect(goalHelperSelection()).toEqual({ model: null, reasoningEffort: null });
  state.goal = { helperModel: 'gpt-5.6-sol', helperReasoning: 'high' };
  expect(goalHelperSelection()).toEqual({ model: null, reasoningEffort: null });
  // Before discovery has answered, the saved helper settings still apply.
  state.goal = { helperModel: 'gpt-5-5-thinking', helperReasoning: 'high' };
  for (const pending of ['unknown', 'pending']) {
    state.catalogState = pending;
    expect(goalHelperSelection()).toEqual({ model: 'gpt-5-5-thinking', reasoningEffort: 'high' });
  }
});

it('keeps a saved helper model and reasoning the account offers', () => {
  expect(goalHelperSelection()).toEqual({ model: 'gpt-5-5-thinking', reasoningEffort: 'high' });
});

it("falls back to ChatGPT's current selection for a saved model the account no longer offers", () => {
  state.goal = { helperModel: 'gpt-retired-slug', helperReasoning: 'pro' };
  expect(goalHelperSelection()).toEqual({ model: null, reasoningEffort: null });
});

it('keeps an offered model but drops a reasoning level it does not have', () => {
  state.goal = { helperModel: 'gpt-5-5-thinking', helperReasoning: 'xhigh' };
  expect(goalHelperSelection()).toEqual({ model: 'gpt-5-5-thinking', reasoningEffort: null });
});

it('keeps the shipped GPT-5.6 Sol handle, which the native picker confirms', () => {
  state.models = [{ id: 'gpt-5-5-thinking', label: '5.5', efforts: ['medium', 'high'] }];
  state.goal = { helperModel: 'gpt-5.6-sol', helperReasoning: 'high' };
  expect(goalHelperSelection()).toEqual({ model: '5.6', reasoningEffort: 'high' });
});

it('changes nothing before the catalog has been observed', () => {
  state.models = []; state.goal = { helperModel: 'gpt-retired-slug', helperReasoning: 'pro' };
  expect(goalHelperSelection()).toEqual({ model: 'gpt-retired-slug', reasoningEffort: 'pro' });
});

it('names the model the helper will actually use in progress, not the unusable saved one', () => {
  state.goal = { helperModel: 'gpt-retired-slug', helperReasoning: 'pro' };
  expect(goalProgressFor('goal').model).toBe('ChatGPT default');
  state.goal = { helperModel: 'gpt-5-5-thinking', helperReasoning: 'high' };
  expect(goalProgressFor('goal').model).toBe('gpt-5-5-thinking');
});

it('gives deliberate ChatGPT reasoning more time without widening API deadlines', () => {
  expect(goalRequestTimeoutMs('api', { model: null, reasoningEffort: 'pro' })).toBe(3 * 60_000);
  expect(goalRequestTimeoutMs('chatgpt', { model: '5.6', reasoningEffort: 'medium' })).toBe(3 * 60_000);
  expect(goalRequestTimeoutMs('chatgpt', { model: '5.6', reasoningEffort: 'high' })).toBe(5 * 60_000);
  expect(goalRequestTimeoutMs('chatgpt', { model: '5.6', reasoningEffort: 'xhigh' })).toBe(12 * 60_000);
  expect(goalRequestTimeoutMs('chatgpt', { model: '5.6', reasoningEffort: 'pro' })).toBe(20 * 60_000);
});
