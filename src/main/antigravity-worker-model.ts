import { GEMINI_EFFORT_STEPS, type GeminiEffort } from '../shared/session.js';

// Prefer Helium, then Neon; use Hydrogen only if neither is advertised.
const WORKER_MODEL_FAMILIES = ['gemini-helium', 'gemini-4-neon', 'gemini-4-hydrogen'] as const;
const WORKER_MODEL_PATTERN = /^([a-z0-9][a-z0-9._-]{0,79}?)(?:-(low|medium|high|xhigh))?$/i;

function parseWorkerModel(value: string) {
  const match = WORKER_MODEL_PATTERN.exec(value);
  return match ? { family: match[1]!, effort: (match[2] as GeminiEffort | undefined) ?? null } : null;
}

function isWorkerEffort(value: string): value is GeminiEffort {
  return (GEMINI_EFFORT_STEPS as readonly string[]).includes(value);
}

export function antigravityWorkerModelRequest(model: string | null | undefined, effort: string | null | undefined) {
  const requestedModel = model?.trim() || null;
  const requestedEffort = effort?.trim() || null;
  const parsed = requestedModel ? parseWorkerModel(requestedModel) : null;
  if (requestedModel && !parsed) throw new Error('ANTIGRAVITY_WORKER_MODEL_NOT_ALLOWED');
  if (requestedEffort && !isWorkerEffort(requestedEffort)) throw new Error('ANTIGRAVITY_EFFORT_UNAVAILABLE');
  if (parsed?.effort && requestedEffort && parsed.effort !== requestedEffort) {
    throw new Error('ANTIGRAVITY_WORKER_MODEL_EFFORT_CONFLICT');
  }
  return { model: requestedModel, reasoningEffort: requestedEffort as GeminiEffort | null };
}

export function selectAntigravityWorkerModel(
  advertised: readonly string[], model: string | null | undefined, effort: string | null | undefined
): { model: string; reasoningEffort: GeminiEffort | null } {
  const request = antigravityWorkerModelRequest(model, effort);
  const explicit = request.model ? parseWorkerModel(request.model) : null;
  const available = new Set(advertised);
  const family = explicit?.family ?? WORKER_MODEL_FAMILIES.find(id =>
    available.has(id) || GEMINI_EFFORT_STEPS.some(level => available.has(`${id}-${level}`)));
  if (!family) throw new Error('ANTIGRAVITY_MODEL_UNAVAILABLE');
  const requiredEffort = explicit?.effort ?? request.reasoningEffort;
  if (requiredEffort && available.has(`${family}-${requiredEffort}`)) {
    return { model: `${family}-${requiredEffort}`, reasoningEffort: null };
  }
  if (available.has(family)) return { model: family, reasoningEffort: requiredEffort };
  if (requiredEffort) {
    const familyOffered = GEMINI_EFFORT_STEPS.some(level => available.has(`${family}-${level}`));
    throw new Error(familyOffered ? 'ANTIGRAVITY_EFFORT_UNAVAILABLE' : 'ANTIGRAVITY_MODEL_UNAVAILABLE');
  }
  const exact = ['high', ...GEMINI_EFFORT_STEPS].find(level => available.has(`${family}-${level}`));
  if (!exact) throw new Error('ANTIGRAVITY_MODEL_UNAVAILABLE');
  return { model: `${family}-${exact}`, reasoningEffort: null };
}
