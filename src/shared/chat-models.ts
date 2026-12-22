import type { ReasoningEffort } from './session.js';

export const CHATGPT_DEFAULT_MODEL_ID = 'chatgpt-default';
// Stable app-facing identity for the GPT-5.6 Sol family. Reasoning level is selected
// independently (Medium/High); do not encode a reasoning lane into the model id.
export const CHATGPT_SOL_MODEL_ID = '5.6';
declare const __TEST_SOL_RETIREMENT_AT__: number | undefined;
export const CHATGPT_SOL_RETIREMENT_AT = typeof __TEST_SOL_RETIREMENT_AT__ === 'number'
  ? __TEST_SOL_RETIREMENT_AT__ : Date.UTC(2026, 11, 22, 23);
export const CHATGPT_SOL_SUCCESSOR_MODEL_ID = 'gpt-6';
export const solRetired = (now = Date.now()): boolean => now >= CHATGPT_SOL_RETIREMENT_AT;
const CHATGPT_SOL_COMPAT_IDS = new Set([
  'gpt-5.6-sol',
  'gpt-5-6',
  'gpt-5-6-instant',
  'gpt-5-6-thinking',
  CHATGPT_SOL_MODEL_ID,
  'gpt-5.6 sol',
  'chatgpt 5.6 sol'
]);
export const isSolModel = (model: string | null | undefined): boolean => CHATGPT_SOL_COMPAT_IDS.has((model ?? '').trim().toLowerCase());
/** GPT-6 Pro is Astra. Compare exact picker names/slugs, never arbitrary substring matches. */
export function isAstraModel(model: string | null | undefined, effort?: ReasoningEffort): boolean {
  const normalized = (model ?? '').trim().toLowerCase().replace(/\s+/g, '-');
  return /^(?:astra|gpt-?6(?:[.-]\d{1,2})?-(?:pro|astra))$/.test(normalized) ||
    (/^(?:gpt-?)?6(?:[.-]\d{1,2})?$/.test(normalized) && effort === 'pro');
}
export type ChatModelOption = { id: string; label: string; efforts: ReasoningEffort[]; aliases?: string[] };

/** Stable app settings choices. Discovery may add browser knowledge, but these do not depend on it. */
export const CHATGPT_SETTINGS_MODELS: readonly ChatModelOption[] = [
  { id: CHATGPT_DEFAULT_MODEL_ID, label: 'ChatGPT default', efforts: [] },
  { id: CHATGPT_SOL_MODEL_ID, label: 'GPT-5.6 Sol', efforts: ['medium', 'high'], aliases: ['gpt-5.6-sol', 'gpt-5-6', 'gpt-5-6-instant', 'gpt-5-6-thinking'] }
];

/** Convert stored/app-facing compatibility ids into the provider request identity. */
export function configuredChatModelRequest(model: string | null | undefined, now = Date.now()): string | null {
  const value = (model ?? '').trim();
  if (!value || value === CHATGPT_DEFAULT_MODEL_ID) return null;
  if (!isSolModel(value)) return value;
  return solRetired(now) ? CHATGPT_SOL_SUCCESSOR_MODEL_ID : CHATGPT_SOL_MODEL_ID;
}

export function pickerModelFamily(value: string | null | undefined): string {
  const normalized = (value ?? '').trim().toLowerCase().replace(/\s+/g, '-').replace(/^(?:chatgpt|gpt)-?/, 'gpt-')
    .replace(/(\d)\.(?=\d)/g, '$1-').replace(/-(?:instant|thinking)$/, '');
  if (/^(?:gpt-)?5-6(?:-sol)?$/.test(normalized)) return 'gpt-5-6';
  return normalized;
}

export function validExplicitPickerProof(request: { model: string | null; reasoningEffort: ReasoningEffort | null },
    fresh: boolean, raw: unknown, now = Date.now()): boolean {
  if (!request.model && !request.reasoningEffort) return true;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const p = raw as Record<string, unknown>;
  if (p.path !== 'picker-selected' || p.matches !== true ||
      typeof p.visibleModel !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(p.visibleModel) ||
      typeof p.visibleEffort !== 'string' || !['none','minimal','low','medium','high','xhigh','max','ultra','pro'].includes(p.visibleEffort) ||
      typeof p.version !== 'string' || !p.version.trim() || p.version.length > 80 ||
      typeof p.initialVersion !== 'string' || !p.initialVersion.trim() || p.initialVersion.length > 80 ||
      typeof p.initialModel !== 'string' || !/^[a-zA-Z0-9._-]{1,80}$/.test(p.initialModel) ||
      (request.reasoningEffort !== null && request.reasoningEffort !== p.visibleEffort) ||
      !Array.isArray(p.steps) || p.steps.length < 8 || p.steps.length > 64) return false;
  const family = pickerModelFamily(p.visibleModel);
  const retired = solRetired(now);
  const preselected = retired && fresh && pickerModelFamily(request.model) === 'gpt-5-6';
  if (retired && family === 'gpt-5-6') return false;
  if (preselected) {
    if (p.policy !== 'provider-preselected' || p.initialVersion !== p.version ||
        pickerModelFamily(p.initialModel) !== family) return false;
  } else {
    if (p.policy !== 'explicit' ||
        (request.model ? pickerModelFamily(request.model) !== family : pickerModelFamily(p.initialModel) !== family)) return false;
  }
  const steps = p.steps as Array<Record<string, unknown>>;
  if (steps.some(s => !s || typeof s !== 'object' || Array.isArray(s))) return false;
  const open = steps[0], list = steps[1], click = steps[2], version = steps[3];
  const effort = steps.at(-3), close = steps.at(-2), confirmed = steps.at(-1);
  const actions = steps.slice(4, -3);
  const exact = (s: Record<string, unknown> | undefined, name: string) =>
    s?.step === name && s.version === p.version && s.model === p.visibleModel && s.effort === p.visibleEffort;
  return open?.step === 'picker-open' && open.version === p.initialVersion && open.model === p.initialModel &&
    list?.step === 'version-list' && click?.step === 'version-click' && click.target === p.version &&
    version?.step === 'version-confirmed' && version.version === p.version &&
    actions.length > 0 && actions.every(s => (s.step === 'effort-click' || s.step === 'effort-reselect-step') && s.version === p.version) &&
    actions.at(-1)?.step === 'effort-click' && actions.at(-1)?.target === p.visibleEffort &&
    exact(effort, 'effort-confirmed') && close?.step === 'picker-closed' && exact(confirmed, 'closed-confirmed');
}

export function configuredChatSettingsModel(model: string | null | undefined): string {
  return configuredChatModelRequest(model) ?? CHATGPT_DEFAULT_MODEL_ID;
}

export function configuredChatModelLabel(model: string | null | undefined): string {
  if (isSolModel(model)) return 'GPT-5.6 Sol';
  return configuredChatModelRequest(model) ?? 'ChatGPT default';
}
/** Pro silence policy follows the selected provider identity, including the older generation. */
export function isProModel(model: string | null | undefined, effort?: ReasoningEffort): boolean {
  const normalized = (model ?? '').trim().toLowerCase().replace(/\s+/g, '-');
  return effort === 'pro' || isAstraModel(model, effort) || /^gpt-?\d+(?:[.-]\d+)?-pro$/.test(normalized);
}
/** Keep the selected generation intact; Pro is already a complete model label. */
export function chatModelDisplayLabel(label: string, effort: ReasoningEffort, effortLabel: string): string {
  if (effort === 'pro') return /\bpro$/i.test(label) ? label : `${label.replace(/\s+Sol$/i, '')} Pro`;
  return `${label} · ${effortLabel}`;
}
export type ChatModelCatalog = {
  state: 'unknown' | 'pending' | 'ready' | 'unavailable';
  requestedAt: number | null;
  observedAt: number | null;
  models: ChatModelOption[];
  /** ChatGPT exposes no selectable model picker on this account surface.
   * Sends must leave model and reasoning unset so the provider can use its native default. */
  nativeDefault?: boolean;
  error?: string;
};

export function catalogDeniesUnlisted(catalog: ChatModelCatalog): boolean {
  return catalog.state === 'ready' && !catalog.error && catalog.models.length > 0;
}
