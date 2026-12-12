let authorizedUntil = 0;

export function armLocalVoiceMicrophone(now = Date.now()): void {
  authorizedUntil = now + 5000;
}

export function takeLocalVoiceMicrophonePermission(input: {
  requesterId: number;
  mainWindowId: number | null;
  permission: string;
  mediaTypes?: string[];
}, now = Date.now()): boolean {
  if (input.permission !== 'media' || input.mainWindowId === null || input.requesterId !== input.mainWindowId ||
    input.mediaTypes?.includes('video')) return false;
  if (authorizedUntil === 0 || now > authorizedUntil) return false;
  authorizedUntil = 0;
  return true;
}

export function revokeLocalVoiceMicrophonePermission(): void { authorizedUntil = 0; }
