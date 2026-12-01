import { afterEach, describe, expect, it } from 'vitest';
import { logModelPickerDebug } from '../src/main/model-picker-debug.js';
import { getLog, resetLoggerForTests } from '../src/main/logger.js';

afterEach(() => resetLoggerForTests());

const diagnostic = {
  stage: 'pre-send-refused', reason: 'model_drift_before_send', model: '5.6', effort: 'high',
  proof: { path: 'picker-selected', version: '6.2', visibleModel: 'gpt-6-2-thinking', visibleEffort: 'medium', matches: false,
    steps: [{ step: 'picker-open', version: '5.6', model: 'gpt-5-6-thinking', effort: 'high' }] },
  prompt: 'private conversation content', apiKey: 'secret API key'
};

describe('local model picker debug evidence', () => {
  it.each(['shipping', 'dev'] as const)('does not log detailed picker evidence in %s builds', flavor => {
    logModelPickerDebug('resume', 'private-id', diagnostic, flavor);
    expect(getLog()).toEqual([]);
  });
  it('records only bounded model metadata, stage, ordered steps and hashed correlation', () => {
    logModelPickerDebug('resume', 'private-id', diagnostic, 'debug');
    const entry = getLog().at(-1)!;
    expect(entry.level).toBe('warn');
    expect(entry.message).toContain('requested=5.6/high observed=gpt-6-2-thinking/medium');
    expect(entry.message).toContain('stage=pre-send-refused reason=model_drift_before_send');
    expect(entry.message).toContain('steps=picker-open/5.6/gpt-5-6-thinking/high/-');
    expect(entry.message).not.toContain('private-id');
    expect(entry.message).not.toContain(diagnostic.prompt);
    expect(entry.message).not.toContain(diagnostic.apiKey);
  });
  it('does not log an unknown event or arbitrary step names', () => {
    logModelPickerDebug('input', 'id', { stage: 'unknown' });
    expect(getLog()).toEqual([]);
    logModelPickerDebug('input', 'id', { ...diagnostic, steps: [{ step: 'private-prompt' }], detail: 'private text with spaces' });
    expect(getLog().at(-1)?.message).toContain('detail=- steps=-');
    expect(getLog().at(-1)?.message).not.toContain('private');
  });
  it('distinguishes a retired native-inherit wake from a failed picker selection', () => {
    logModelPickerDebug('input', 'wake-id', { stage: 'send-authorization', reason: 'restart-already-working',
      selectionMode: 'native-inherit', allowed: false }, 'debug');
    expect(getLog().at(-1)).toMatchObject({ level: 'info',
      message: expect.stringMatching(/^SEND AUTHORIZATION DEBUG .*reason=restart-already-working requested=native-inherit /) });
  });
});
