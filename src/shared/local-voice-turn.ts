export interface VoiceGateOptions {
  threshold: number;
  silenceMs: number;
  preRollMs: number;
  maxTurnMs: number;
}

export type VoiceGateEvent = 'none' | 'start' | 'finish' | 'discard';

export const DEFAULT_VOICE_GATE: VoiceGateOptions = {
  threshold: 0.025, silenceMs: 1800, preRollMs: 300, maxTurnMs: 60000
};

export class LocalVoiceTurnGate {
  private startedAt: number | null = null;
  private lastSpeechAt = 0;
  private lastFrameAt = -Infinity;
  private manual = false;

  constructor(readonly options: VoiceGateOptions = DEFAULT_VOICE_GATE) {
    if (!Number.isFinite(options.threshold) || options.threshold <= 0 || options.threshold > 1 ||
      !Number.isFinite(options.silenceMs) || options.silenceMs <= 0 ||
      !Number.isFinite(options.preRollMs) || options.preRollMs < 0 ||
      !Number.isFinite(options.maxTurnMs) || options.maxTurnMs <= options.silenceMs ||
      options.preRollMs >= options.maxTurnMs) throw new Error('VOICE_GATE_INVALID');
  }

  private tick(now: number): void {
    if (!Number.isFinite(now) || now < this.lastFrameAt) throw new Error('VOICE_GATE_CLOCK_INVALID');
    this.lastFrameAt = now;
  }

  private finish(event: VoiceGateEvent): VoiceGateEvent {
    this.startedAt = null;
    this.manual = false;
    return event;
  }

  frame(rms: number, now: number, playbackActive = false): VoiceGateEvent {
    this.tick(now);
    if (!Number.isFinite(rms) || rms < 0 || rms > 1) throw new Error('VOICE_GATE_LEVEL_INVALID');
    if (playbackActive && !this.manual) return this.startedAt === null ? 'none' : this.finish('discard');
    if (this.startedAt === null) {
      if (rms < this.options.threshold) return 'none';
      this.startedAt = this.lastSpeechAt = now;
      return 'start';
    }
    if (now - this.startedAt >= this.options.maxTurnMs) return this.finish('finish');
    if (rms >= this.options.threshold) this.lastSpeechAt = now;
    if (!this.manual && now - this.lastSpeechAt >= this.options.silenceMs) return this.finish('finish');
    return 'none';
  }

  press(now: number): VoiceGateEvent {
    this.tick(now);
    this.manual = true;
    if (this.startedAt !== null) return 'none';
    this.startedAt = this.lastSpeechAt = now;
    return 'start';
  }

  release(now: number): VoiceGateEvent {
    this.tick(now);
    return this.manual && this.startedAt !== null ? this.finish('finish') : 'none';
  }

  cancel(): VoiceGateEvent {
    return this.startedAt === null ? 'none' : this.finish('discard');
  }
}
