import { afterEach, describe, expect, it } from 'vitest';
import { logRecorderDebug } from '../src/main/recorder-debug.js';
import { getLog, resetLoggerForTests } from '../src/main/logger.js';

afterEach(() => resetLoggerForTests());

describe('local recorder diagnostics', () => {
  it.each(['shipping', 'dev'] as const)('does not publish recorder diagnostics in %s builds', flavor => {
    expect(logRecorderDebug('private-conversation', { stage: 'scan', rawAssistant: 1 }, flavor)).toBe(false);
    expect(getLog()).toEqual([]);
  });
  it('allows only known stages and bounded integer counters, never transcript or full identifiers', () => {
    expect(logRecorderDebug('private-conversation', { stage: 'scan', rawAssistant: 1, keptAssistant: 0,
      typedConversationRefused: 1, sourceAssistant: 'private prose', helperVersion: -1,
      prompt: 'private prompt', apiKey: 'secret', rawTurns: 100001 }, 'debug')).toBe(true);
    const message = getLog().at(-1)?.message;
    expect(message).toMatch(/^RECORDER DEBUG ref=[0-9a-f]{12} stage=scan /);
    expect(message).toContain('rawAssistant=1');
    expect(message).toContain('keptAssistant=0');
    expect(message).toContain('typedConversationRefused=1');
    expect(message).not.toMatch(/private|secret|sourceAssistant|helperVersion|rawTurns/);
    expect(logRecorderDebug('id', { stage: 'arbitrary text' }, 'debug')).toBe(false);
    expect(getLog()).toHaveLength(1);
    expect(logRecorderDebug('unbound-chat', { stage: 'scan', bound: 0, rawAssistant: 1 }, 'debug')).toBe(true);
    expect(getLog().at(-1)?.message).toContain('bound=0');
  });
});
