let generation = 0;
let controller = new AbortController();
let changing = false;

export function captureGeminiAuthorization(): { generation: number; signal: AbortSignal } {
  if (changing) throw new Error('ANTIGRAVITY_AUTH_CHANGE_IN_PROGRESS');
  return { generation, signal: controller.signal };
}

export function invalidateGeminiAuthorization(): void {
  generation++;
  controller.abort(new Error('ANTIGRAVITY_AUTH_CHANGED'));
  controller = new AbortController();
}

export function beginGeminiAuthorizationChange(): () => void {
  if (changing) throw new Error('ANTIGRAVITY_AUTH_CHANGE_IN_PROGRESS');
  changing = true;
  invalidateGeminiAuthorization();
  return () => { changing = false; };
}
