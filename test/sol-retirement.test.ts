import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserInputModel } from '../src/shared/input.js';
import {
  CHATGPT_SOL_RETIREMENT_AT, configuredChatModelLabel, configuredChatModelRequest, configuredChatSettingsModel
} from '../src/shared/chat-models.js';

const at = (time: number) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(time); };
afterEach(() => vi.useRealTimers());

describe('GPT-5.6 retirement', () => {
  const saved = ['5.6', 'gpt-5-6-thinking', 'GPT-5.6 Sol'];

  it('keeps a saved GPT-5.6 choice until ChatGPT retires the model', () => {
    at(CHATGPT_SOL_RETIREMENT_AT - 1);
    for (const model of saved) {
      expect(configuredChatModelRequest(model)).toBe('5.6');
      expect(browserInputModel({ mode: 'auto', model, reasoningEffort: 'high' }).model).toBe(model);
    }
  });

  it('sends GPT-6 for every saved GPT-5.6 choice afterwards and leaves other models alone', () => {
    at(CHATGPT_SOL_RETIREMENT_AT);
    for (const model of saved) {
      expect(configuredChatModelRequest(model)).toBe('gpt-6');
      expect(configuredChatSettingsModel(model)).toBe('gpt-6');
      expect(browserInputModel({ mode: 'auto', model, reasoningEffort: 'high' })).toMatchObject({ model: 'gpt-6', reasoningEffort: 'high' });
      expect(configuredChatModelLabel(model)).toBe('GPT-5.6 Sol');
    }
    expect(configuredChatModelRequest('gpt-6-2')).toBe('gpt-6-2');
    expect(configuredChatModelRequest(null)).toBeNull();
    expect(browserInputModel({ mode: 'auto', model: null, reasoningEffort: null }).model).toBeNull();
  });
});
