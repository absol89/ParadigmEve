import { describe, expect, it } from 'vitest';
import { armLocalVoiceMicrophone, revokeLocalVoiceMicrophonePermission, takeLocalVoiceMicrophonePermission } from '../src/main/local-voice-mic-permission.js';

describe('single-use local voice microphone permission', () => {
  const audio = { requesterId: 7, mainWindowId: 7, permission: 'media', mediaTypes: ['audio'] };
  it('denies unarmed microphone requests and all unrelated permission types', () => {
    revokeLocalVoiceMicrophonePermission();
    expect(takeLocalVoiceMicrophonePermission(audio, 1000)).toBe(false);
    armLocalVoiceMicrophone(1000);
    expect(takeLocalVoiceMicrophonePermission({ ...audio, permission: 'camera' }, 1001)).toBe(false);
    expect(takeLocalVoiceMicrophonePermission({ ...audio, mediaTypes: ['video'] }, 1002)).toBe(false);
    expect(takeLocalVoiceMicrophonePermission({ ...audio, requesterId: 8 }, 1003)).toBe(false);
    expect(takeLocalVoiceMicrophonePermission(audio, 1004)).toBe(true);
    expect(takeLocalVoiceMicrophonePermission(audio, 1005)).toBe(false);
  });
  it('expires promptly and can be revoked without restarting the app', () => {
    armLocalVoiceMicrophone(1000);
    expect(takeLocalVoiceMicrophonePermission(audio, 6001)).toBe(false);
    armLocalVoiceMicrophone(7000);
    revokeLocalVoiceMicrophonePermission();
    expect(takeLocalVoiceMicrophonePermission(audio, 7001)).toBe(false);
  });
});
