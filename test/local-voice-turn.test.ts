import { describe, expect, it } from 'vitest';
import { LocalVoiceTurnGate } from '../src/shared/local-voice-turn.js';

describe('local voice turn gate', () => {
  it('waits for speech, resets silence on speech and emits one finish', () => {
    const gate = new LocalVoiceTurnGate();
    expect(gate.frame(0.01, 0)).toBe('none');
    expect(gate.frame(0.1, 100)).toBe('start');
    expect(gate.frame(0.01, 1700)).toBe('none');
    expect(gate.frame(0.1, 1800)).toBe('none');
    expect(gate.frame(0, 3599)).toBe('none');
    expect(gate.frame(0, 3600)).toBe('finish');
    expect(gate.frame(0, 3700)).toBe('none');
  });
  it('supports explicit push to talk and cancellation', () => {
    const gate = new LocalVoiceTurnGate();
    expect(gate.press(0)).toBe('start');
    expect(gate.frame(0, 3000)).toBe('none');
    expect(gate.release(3100)).toBe('finish');
    expect(gate.release(3200)).toBe('none');
    expect(gate.press(3300)).toBe('start');
    expect(gate.cancel()).toBe('discard');
    expect(gate.cancel()).toBe('none');
  });
  it('does not trigger on assistant playback unless explicitly pressed', () => {
    const gate = new LocalVoiceTurnGate();
    expect(gate.frame(0.8, 0, true)).toBe('none');
    expect(gate.frame(0.1, 1)).toBe('start');
    expect(gate.frame(0.8, 2, true)).toBe('discard');
    expect(gate.press(3)).toBe('start');
    expect(gate.frame(0.8, 4, true)).toBe('none');
    expect(gate.release(5)).toBe('finish');
  });
  it('bounds a continuous recording and rejects invalid input', () => {
    const gate = new LocalVoiceTurnGate();
    expect(gate.press(0)).toBe('start');
    expect(gate.frame(0.2, 60000)).toBe('finish');
    expect(() => gate.frame(0, 1)).toThrow('VOICE_GATE_CLOCK_INVALID');
    expect(() => gate.frame(NaN, 60001)).toThrow('VOICE_GATE_LEVEL_INVALID');
  });
});
