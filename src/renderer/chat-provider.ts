/**
 * Composer provider choice. The chat owns its history; this only picks who answers the next turn.
 *
 * ChatGPT keeps its own picker (chat-models.ts). Ollama shows the provider's live model list,
 * labelled honestly: "On this computer" only for a loopback daemon serving a non-cloud model.
 * OpenRouter shows its public catalog; it is always a remote service and uses the key stored in
 * Settings for Goal. A switch that hands earlier turns to a different provider asks first, showing
 * exactly what it would receive; main refuses the send without that confirmation.
 */

import { currentLanguage, onLanguageChange, t, ui } from './i18n.js';
import { $, el, run, toast } from './dom.js';
import { repaintComposerLabel, setComposerLabelOverride } from './chat-models.js';
import { DEFAULT_GEMINI_CHAT_MODEL_ID } from '../shared/gemini-chat-model.js';
import { newChatProviderChoice, readLastChatModel, saveLastChatModel, type RememberedChatModel } from './chat-model-preference.js';
import {
  GEMINI_EFFORT_STEPS,
  type ChatProvider,
  type ChatProviderRoute,
  type GeminiEffort,
  type GeminiModelCatalog,
  type GeminiModelOption,
  type ReasoningEffort,
  type SessionSummary
} from '../shared/session.js';
import type { AppState, Config, OllamaModelPreference } from '../shared/types.js';
import type { CopilotRenewal } from '../main/copilot-client.js';
import type { GeminiSetupStatus } from '../main/gemini-acp-service.js';

export interface GeminiEffortSliderStep {
  effort: GeminiEffort;
  label: string;
  available: boolean;
  lockReason: string | null;
}

const GEMINI_EFFORT_LABELS: Record<GeminiEffort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra'
};

export function geminiEffortLabel(effort: GeminiEffort): string {
  return t(GEMINI_EFFORT_LABELS[effort]);
}

const GEMINI_ERROR_CODES: Readonly<Record<string, string>> = {
  ANTIGRAVITY_CLI_NOT_CONFIGURED: 'Install the official Google Antigravity CLI to load Gemini models.',
  ANTIGRAVITY_CLI_NOT_INSTALLED: 'Install the official Google Antigravity CLI to load Gemini models.',
  ANTIGRAVITY_OFFICIAL_CLI_PATH_REQUIRED: 'Could not verify the official Google Antigravity CLI installation.',
  ANTIGRAVITY_CLI_REPARSE_PATH_UNTRUSTED: 'Could not verify the official Google Antigravity CLI installation.',
  ANTIGRAVITY_GOOGLE_SIGNATURE_NOT_VERIFIED: 'Could not verify the official Google Antigravity CLI installation.',
  ANTIGRAVITY_WINDOWS_TRUST_CHECK_FAILED: 'Could not verify the official Google Antigravity CLI installation.',
  ANTIGRAVITY_WINDOWS_TRUST_CHECK_UNAVAILABLE: 'Could not verify the official Google Antigravity CLI installation.',
  ANTIGRAVITY_SIGNATURE_RESULT_INVALID: 'Could not verify the official Google Antigravity CLI installation.',
  ANTIGRAVITY_MACOS_TRUST_CHECK_FAILED: 'Could not verify the official Google Antigravity CLI installation.',
  ANTIGRAVITY_LINUX_FILE_TRUST_FAILED: 'Could not verify the official Google Antigravity CLI installation.',
  ANTIGRAVITY_CLI_VERSION_UNSUPPORTED_OR_UNKNOWN: 'Update the official Google Antigravity CLI (v1.5.10+) and try again.',
  ANTIGRAVITY_OAUTH_LOGIN_TIMEOUT: 'Google sign-in timed out. Try signing in again.',
  ANTIGRAVITY_OAUTH_LOGIN_INCOMPLETE: 'Google sign-in was not completed. Try signing in again.',
  ANTIGRAVITY_PROCESS_START_FAILED: 'Could not start the official Google Antigravity CLI.',
  ANTIGRAVITY_ABORTED: 'Google Antigravity setup was cancelled.',
  ANTIGRAVITY_OAUTH_AUTH_NOT_ADVERTISED: 'This Antigravity CLI build does not advertise Google sign-in.',
  ANTIGRAVITY_API_KEY_AUTH_NOT_ADVERTISED: 'This Antigravity CLI build does not advertise Gemini API-key authentication.',
  ANTIGRAVITY_PROVIDER_API_KEY_INVALID: 'The Gemini API key was rejected by Google.',
  ANTIGRAVITY_PROVIDER_QUOTA_EXHAUSTED: 'Google Gemini quota or rate limit reached. Try again later.',
  ANTIGRAVITY_PROVIDER_PERMISSION_DENIED: 'Google Gemini denied access for this project or API key.',
  ANTIGRAVITY_PLATFORM_UNSUPPORTED: 'The official Google Antigravity CLI is not supported on this platform.'
};

export function localizeGeminiError(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return t('Could not read Gemini models from the Antigravity CLI.');
  const mapped = Object.hasOwn(GEMINI_ERROR_CODES, trimmed) ? GEMINI_ERROR_CODES[trimmed]! : trimmed;
  return t(mapped);
}

export function geminiEffortSliderSteps(
  model: GeminiModelOption | null,
  accountVerified: boolean
): GeminiEffortSliderStep[] {
  return GEMINI_EFFORT_STEPS.map((effort) => {
    const modelSupports = Boolean(model?.efforts.includes(effort));
    const available = modelSupports && (effort !== 'xhigh' || accountVerified);
    const lockReason = available
      ? null
      : modelSupports && effort === 'xhigh'
        ? 'Sign in with Google to unlock Extra'
        : 'Not available for this model';
    return { effort, label: GEMINI_EFFORT_LABELS[effort], available, lockReason };
  });
}

export function resolveGeminiEffort(
  model: GeminiModelOption | null,
  preferred: ReasoningEffort | null | undefined,
  accountVerified: boolean
): GeminiEffort | null {
  const steps = geminiEffortSliderSteps(model, accountVerified);
  if (preferred && steps.some(step => step.effort === preferred && step.available)) {
    return preferred as GeminiEffort;
  }
  if (model?.defaultEffort && steps.some(step => step.effort === model.defaultEffort && step.available)) {
    return model.defaultEffort;
  }
  if (steps.some(step => step.effort === 'high' && step.available)) return 'high';
  return steps.find(step => step.available)?.effort ?? null;
}

type Route = ChatProviderRoute;
interface OllamaChoice { ollamaEndpoint?: string; id: string; route: Route; cloud?: boolean; installed?: boolean; vision?: boolean }
interface LlamaCppChoice { id: string }
interface RouterChoice { id: string; name: string; vision: boolean; tools: boolean; contextLength: number | null; free: boolean }
interface CopilotChoice { id: string; name: string }
export interface ProviderConsent { to: Route; messages: number; images: number; files: number }

let models: OllamaChoice[] = [];
let llamaCppModels: LlamaCppChoice[] = [];
let llamaCppState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
let llamaCppError = '';
let modelsState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
let modelsError = '';
let configuredEndpoint: string | undefined;
let discoveryGeneration = 0;
let modelDiscovery: Promise<void> | null = null;
let preferenceSave: Promise<void> = Promise.resolve();
let routerModels: RouterChoice[] = [];
let routerState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
let routerError = '';
let routerHasKey = false;
let copilotModels: CopilotChoice[] = [];
let copilotState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
let copilotError = '';
let copilotGatewayState: 'idle' | 'checking' | 'ready' | 'refreshable' | 'reauth-required' | 'sign-in-required' | 'login-window' | 'offline' | 'error' = 'idle';
let copilotGatewayError = '';
let copilotAuthFailure: string | null = null;
let copilotAuthorization: Promise<void> | null = null;
/** The strip above the composer. It shows only when Copilot needs the person, never while all is well. */
let copilotNotice: 'reconnect' | 'reconnecting' | 'reconnected' | 'failed' | 'offline' | null = null;
/** A Send is waiting on the reconnect: afterwards offer Send now. The draft never left the composer. */
let copilotSendWaiting = false;
/** The person dismissed the passive strip; stay quiet until they press Send or the sign-in works again. */
let copilotNoticeDismissed = false;
let copilotRenewal: Promise<CopilotRenewal | 'error'> | null = null;
let copilotProbedAt = 0;
const COPILOT_PROBE_MS = 30_000;
/** Read after an await: the compiler cannot see that a call in between reassigned these. */
const gatewayStateNow = (): typeof copilotGatewayState => copilotGatewayState;
const noticeNow = (): typeof copilotNotice => copilotNotice;
let scope: string | null = null;
/** Per chat (null = New chat): the provider picked for the next turn. */
const choices = new Map<string | null, ChatProvider | null>();
/** Durable exact-model Ollama controls. A missing field preserves that model's own default. */
const modelPreferences = new Map<string, OllamaModelPreference>();
/** Chats whose next send follows an explicit provider/model picker change. */
const explicitSwitchIntent = new Set<string | null>();
let lastOllamaModel: string | null = null;
let lastLlamaCppModel: string | null = null;
let lastRouterModel: string | null = null;
let lastCopilotModel: string | null = null;
let lastGeminiChoice: { model: string; reasoningEffort: GeminiEffort | null } | null = null;
let lastChatModel: RememberedChatModel | undefined;
let composerConfig: Config | undefined;
let primeConversationId: string | null | undefined;
let geminiCatalog: GeminiModelCatalog | null = null;
let geminiCatalogGeneration = 0;
let geminiDiscovery: Promise<void> | null = null;
let geminiStatusInfo: GeminiSetupStatus | null = null;
let geminiState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
let geminiError = '';
let geminiLoginInFlight: Promise<void> | null = null;
/** Local only for the chat being composed: the selected chat's lock, or the choice for a new chat. */
let newChatLocalOnly = false;
let selectedLocalOnly = false;
let modelSearch = '';
/** The OpenRouter catalog is long; render a bounded slice of the filtered list. */
const ROUTER_VISIBLE = 150;
const localOnlyNow = () => scope === null ? newChatLocalOnly : selectedLocalOnly;

/** Keep the popover inside the window even when the model menu sits near its right edge. */
function positionModelPopover(): void {
  const menu = $<HTMLDetailsElement>('modelMenu');
  if (!menu.open) return;
  const popover = menu.querySelector<HTMLElement>('.composer-popover');
  if (!popover) return;
  const rect = menu.getBoundingClientRect();
  const width = Math.min(600, Math.max(0, window.innerWidth - 24));
  const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
  const above = rect.top - 12;
  const below = window.innerHeight - rect.bottom - 12;
  popover.style.width = `${width}px`;
  popover.style.left = `${left}px`;
  popover.style.right = 'auto';
  if (above >= below) {
    popover.style.top = 'auto';
    popover.style.bottom = `${window.innerHeight - rect.top + 8}px`;
    popover.style.maxHeight = `${Math.max(0, above - 8)}px`;
  } else {
    popover.style.bottom = 'auto';
    popover.style.top = `${rect.bottom + 8}px`;
    popover.style.maxHeight = `${Math.max(0, below - 8)}px`;
  }
}

/** For a new chat started on Ollama with Local only ticked: the lock goes with its first message. */
export function composerLocalOnlyForNewChat(): boolean {
  return scope === null && newChatLocalOnly;
}

function current(): ChatProvider | null {
  const provider = choices.get(scope) ?? null;
  return provider?.id === 'ollama' ? withModelPreference(provider) : provider;
}

function routeOfProvider(provider: ChatProvider | null | undefined): Route | null {
  if (!provider) return 'chatgpt';
  if (provider.id === 'openrouter') return 'openrouter';
  if (provider.id === 'copilot') return 'copilot';
  if (provider.id === 'gemini') return 'gemini-acp';
  if (provider.id === 'llamacpp') return 'llamacpp-local';
  return models.find(choice => choice.id === provider.model && choice.ollamaEndpoint === provider.ollamaEndpoint)?.route ?? null;
}

const routeLabel = (route: Route | null): string =>
  route === 'ollama-local' ? t("On this computer")
    : route === 'llamacpp-local' ? 'llama.cpp · ' + t("On this computer")
      : route === 'ollama-remote' ? 'Self-hosted Ollama (remote)'
      : route === 'ollama-cloud' ? t("Ollama Cloud")
        : route === 'openrouter' ? t("OpenRouter")
          : route === 'copilot' ? 'Microsoft Copilot'
            : route === 'gemini-acp' ? 'Gemini'
              : '';

/** Friendly UI labels; keep gateway model identifiers unchanged on the wire and in the archive. */
function copilotModelLabel(id: string): string {
  if (id === 'copilot') return 'Auto';
  if (id === 'quick') return 'Quick';
  if (id === 'think-deeper') return 'Think';
  return copilotModels.find(row => row.id === id)?.name ?? id;
}

/** The provider the composer will send the next turn to (null = ChatGPT). */
export function composerProvider(): ChatProvider | null {
  return current();
}

/** A cold/restored picker must resolve the route and pending preference writes before Send. */
export async function prepareComposerProvider(): Promise<ChatProvider | null | false> {
  const selectedScope = scope, selected = choices.get(scope);
  if (selectedScope === null && selected?.id === 'gemini' && composerConfig &&
      !composerConfig.agentRuntime?.antigravity?.executablePath.trim()) {
    toast(t('Choose a provider model, then send again.'));
    return false;
  }
  if (selected?.id === 'gemini' && (!selected.model || selected.model === 'default')) {
    $<HTMLDetailsElement>('modelMenu').open = true;
    positionModelPopover();
    toast(t('Choose a Gemini model, then send again.'));
    return false;
  }
  await preferenceSave;
  if (selected?.id === 'ollama' && routeOfProvider(selected) === null) await loadModels();
  if (selected?.id === 'copilot' && copilotState !== 'ready') await loadCopilotModels();
  if (selected?.id === 'gemini' && (geminiState !== 'ready' || !geminiCatalog)) await loadGeminiModels();
  if (scope !== selectedScope || choices.get(scope) !== selected) return false;
  if (selected?.id === 'ollama' && routeOfProvider(selected) === null) {
    toast(modelsError || t("Choose a provider model, then send again."));
    return false;
  }
  if (selected?.id === 'copilot' && !copilotModels.some((entry) => entry.id === selected.model)) {
    toast(copilotError || t("Choose a provider model, then send again."));
    return false;
  }
  if (selected?.id === 'gemini') {
    const signedIn = geminiAccountVerified();
    if (geminiState !== 'ready' || !geminiCatalog) {
      toast(geminiError ? localizeGeminiError(geminiError) : t('Choose a Gemini model, then send again.'));
      return false;
    }
    if (!geminiStatusInfo?.cliVerified || !signedIn) {
      $<HTMLDetailsElement>('modelMenu').open = true;
      positionModelPopover();
      toast(!geminiStatusInfo?.cliVerified
        ? t('Install the official Antigravity CLI in the Gemini menu before sending. Your draft is still here.')
        : t('Sign in with Google or add a Gemini API key in the Gemini menu before sending. Your draft is still here.'));
      return false;
    }
    const chosen = resolveGeminiModel(geminiCatalog, selected.model);
    const effort = resolveGeminiEffort(chosen, selected.reasoningEffort, signedIn);
    if (!chosen || (selected.reasoningEffort && effort !== selected.reasoningEffort)) {
      $<HTMLDetailsElement>('modelMenu').open = true;
      positionModelPopover();
      toast(geminiError ? localizeGeminiError(geminiError) : t('Choose a Gemini model, then send again.'));
      return false;
    }
    const resolved: ChatProvider = { id: 'gemini', model: chosen.id, ...(effort ? { reasoningEffort: effort } : {}) };
    choices.set(scope, resolved);
    paint();
    return resolved;
  }
  if (selected?.id === 'copilot') {
    // A normal copilot.com login is unrelated. Check *before* the composer is acknowledged/cleared,
    // so whatever reconnecting takes, the draft stays in the box and nothing is sent twice.
    const ready = await copilotReadyToSend();
    if (scope !== selectedScope || choices.get(scope) !== selected) return false;
    if (!ready) return false;
  }
  return current();
}

function setCopilotNotice(notice: typeof copilotNotice): void {
  copilotNotice = notice;
  if (notice !== 'reconnecting' && notice !== 'reconnected') copilotSendWaiting = false;
  paint();
}

/** One silent renewal for however many callers: Microsoft's token endpoint and the headless profile only. */
function renewCopilotSilently(): Promise<CopilotRenewal | 'error'> {
  copilotRenewal ??= (async () => {
    const reply = await window.api.renewCopilotAuth().catch((error: Error) => ({ ok: false as const, error: error.message }));
    if (!reply.ok) copilotGatewayError = reply.error;
    return reply.ok ? reply.data : 'error';
  })().finally(() => { copilotRenewal = null; });
  return copilotRenewal;
}

/** Adopt what a silent renewal ended in. True when Copilot is usable. */
function applyCopilotRenewal(outcome: CopilotRenewal | 'error'): boolean {
  if (outcome === 'ready') {
    copilotGatewayState = 'ready';
    copilotNoticeDismissed = false;
    return true;
  }
  if (outcome === 'offline') {
    copilotGatewayState = 'offline';
  } else if (outcome === 'account_mismatch') {
    copilotGatewayState = 'error';
    copilotGatewayError = t('Eve\u2019s Copilot Edge profile is signed in to a different Microsoft account. Reconnect with the original account to continue this chat.');
  } else if (outcome === 'error') {
    copilotGatewayState = 'error';
  } else {
    copilotGatewayState = outcome === 'sign_in_required' ? 'sign-in-required' : 'reauth-required';
  }
  return false;
}

/** Send was pressed with Copilot selected. Renew silently when Microsoft allows it; otherwise this
 * explicit Send, and nothing in the background, opens the one Edge sign-in. */
async function copilotReadyToSend(): Promise<boolean> {
  copilotNoticeDismissed = false;
  if (copilotAuthorization) {
    // A second Send while Edge is open joins the same sign-in instead of opening another.
    copilotSendWaiting = true;
    setCopilotNotice('reconnecting');
    return false;
  }
  await checkCopilotGateway();
  if (copilotGatewayState === 'refreshable') {
    copilotSendWaiting = true;
    setCopilotNotice('reconnecting');
    const usable = applyCopilotRenewal(await renewCopilotSilently());
    if (!usable && gatewayStateNow() !== 'reauth-required') {
      setCopilotNotice(gatewayStateNow() === 'offline' ? 'offline' : 'failed');
      return false;
    }
  }
  if (gatewayStateNow() === 'ready') {
    setCopilotNotice(null);
    return true;
  }
  if (gatewayStateNow() === 'reauth-required') {
    void reconnectCopilot(true);
    return false;
  }
  // Nobody has ever signed in here, or the gateway itself is unavailable: the picker explains.
  setCopilotNotice(null);
  $<HTMLDetailsElement>('modelMenu').open = true;
  positionModelPopover();
  toast(t('Authorize the local Copilot gateway before sending. Your draft is still here.'));
  return false;
}

/** The dedicated Edge sign-in, at most one window, reporting into the strip above the composer. */
async function reconnectCopilot(forSend: boolean): Promise<void> {
  if (forSend) copilotSendWaiting = true;
  copilotNotice = 'reconnecting';
  paint();
  await authorizeCopilotFromChat();
  if (copilotGatewayState !== 'ready') {
    setCopilotNotice('failed');
  } else if (copilotSendWaiting) {
    // Never sent on the person's behalf: the message goes once, when they say so.
    copilotNotice = 'reconnected';
    paint();
  } else {
    setCopilotNotice(null);
    toast(t('Microsoft Copilot is reconnected.'));
  }
}

/** Learn whether the next Copilot send will need the person, without starting the gateway or opening
 * anything. Lets someone back from a long break see the reconnect strip before they type. */
async function probeCopilotConnection(force = false): Promise<void> {
  if (current()?.id !== 'copilot' || copilotAuthorization || copilotNotice === 'reconnecting' || copilotNotice === 'reconnected') return;
  if (!force && Date.now() - copilotProbedAt < COPILOT_PROBE_MS) return;
  copilotProbedAt = Date.now();
  const reply = await window.api.peekCopilotGateway().catch(() => null);
  const health = reply?.ok ? reply.data : null;
  if (!health || health.accountType === 'unknown') return; // not running, or never signed in: Send explains
  let usable = health.authenticated;
  if (!usable && health.authState === 'refreshable') usable = applyCopilotRenewal(await renewCopilotSilently());
  else if (!usable) copilotGatewayState = 'reauth-required';
  if (current()?.id !== 'copilot' || copilotAuthorization || noticeNow() === 'reconnecting' || noticeNow() === 'reconnected') return;
  if (usable) {
    copilotGatewayState = 'ready';
    copilotNoticeDismissed = false;
    if (copilotNotice === 'reconnect' || copilotNotice === 'offline') copilotNotice = null;
  } else if (copilotGatewayState === 'reauth-required' && !copilotNoticeDismissed) {
    copilotNotice = 'reconnect';
  }
  paint();
}

/** Called whenever the selected chat changes. Defaults to the provider of the chat's newest turn. */
export function applyComposerProvider(nextScope: string | null, session: SessionSummary | null, resetNewChatChoice = false): void {
  scope = nextScope;
  if (scope === null && resetNewChatChoice) explicitSwitchIntent.delete(null);
  if (scope === null && !explicitSwitchIntent.has(null)) syncNewChatProvider();
  if (!choices.has(scope)) choices.set(scope, session?.provider ? { ...session.provider } : null);
  void probeCopilotConnection();
  const localOnly = session?.localOnly === true;
  selectedLocalOnly = localOnly;
  const row = $('localOnlyRow');
  row.hidden = !session;
  $<HTMLInputElement>('chatLocalOnly').checked = localOnly;
  paint();
}

function withModelPreference(provider: ChatProvider): ChatProvider {
  if (provider.id !== 'ollama') return provider;
  const preference = routeOfProvider(provider) === 'ollama-local' ? modelPreferences.get(provider.model) : undefined;
  const clean = { ...provider };
  delete clean.think;
  delete clean.numCtx;
  return {
    ...clean,
    ...(preference?.think !== undefined ? { think: preference.think } : {}),
    ...(preference?.numCtx !== undefined ? { numCtx: preference.numCtx } : {})
  };
}

/** Main's durable config is the source of truth; renderer caches only make model switching instant. */
export function applyOllamaModelPreferences(config: Config): void {
  const next = config.agentRuntime?.ollama?.endpoint ?? '';
  if (configuredEndpoint !== undefined && configuredEndpoint !== next) {
    discoveryGeneration++;
    models = [];
    modelsState = 'idle';
    modelDiscovery = null;
    lastOllamaModel = null;
    for (const [key, provider] of choices) {
      if (provider?.id === 'ollama') choices.set(key, { id: 'ollama', model: '' });
    }
    void loadModels();
  }
  configuredEndpoint = next;
  modelPreferences.clear();
  for (const [model, preference] of Object.entries(config.ui.ollamaModelPreferences ?? {})) {
    modelPreferences.set(model, { ...preference });
  }
  paint();
}

function syncNewChatProvider(): void {
  const { provider, disabled } = newChatProviderChoice(composerConfig, primeConversationId, lastChatModel);
  if (JSON.stringify(choices.get(null)) === JSON.stringify(provider)) return;
  choices.set(null, provider);
  if (!disabled && provider?.id === 'gemini' && geminiState === 'idle') void loadGeminiModels();
}

export function applyNewChatProviderPreference(config: Config | undefined, primeId: string | null | undefined): void {
  if (config) composerConfig = config;
  if (primeId !== undefined) primeConversationId = primeId;
  if (!explicitSwitchIntent.has(null)) syncNewChatProvider();
  if (scope === null) paint();
}

function rememberChatModel(choice: RememberedChatModel): void {
  lastChatModel = choice;
  saveLastChatModel(choice);
}

export function rememberExplicitChatGptModel(model: string | null, reasoningEffort: ReasoningEffort | null): void {
  rememberChatModel({ kind: 'chatgpt', model, reasoningEffort });
}

function choose(provider: ChatProvider | null, remember = true): void {
  const choice = provider?.id === 'ollama' ? models.find(row => row.id === provider.model) : undefined;
  const chosen = provider && choice?.ollamaEndpoint ? { ...provider, ollamaEndpoint: choice.ollamaEndpoint }
    : provider && choice?.route === 'ollama-local' ? withModelPreference(provider) : provider;
  choices.set(scope, chosen);
  // `choose()` is only called by an explicit provider/model picker action. Do not infer whether
  // that action "really changed" the provider from the renderer's cached choice: while another
  // provider is answering, that cache can lag main. Main's authoritative preview decides whether
  // consent is actually necessary; the user's picker action decides whether to ask it.
  explicitSwitchIntent.add(scope);
  if (remember) {
    if (!chosen) rememberChatModel(lastChatModel?.kind === 'chatgpt' ? lastChatModel : { kind: 'chatgpt' });
    else if (chosen.model && !(chosen.id === 'gemini' && chosen.model === 'default')) {
      rememberChatModel({ kind: 'provider', provider: chosen });
    }
  }
  if (chosen?.id === 'ollama') lastOllamaModel = chosen.model;
  if (provider?.id === 'llamacpp') lastLlamaCppModel = provider.model;
  if (provider?.id === 'openrouter') lastRouterModel = provider.model;
  if (provider?.id === 'copilot') lastCopilotModel = provider.model;
  if (remember && provider?.id === 'gemini' && provider.model && provider.model !== 'default') {
    const effort = provider.reasoningEffort && (GEMINI_EFFORT_STEPS as readonly string[]).includes(provider.reasoningEffort)
      ? provider.reasoningEffort as GeminiEffort
      : null;
    lastGeminiChoice = { model: provider.model, reasoningEffort: effort };
  }
  paint();
}

/**
 * An explicit picker change must be previewed against main's authoritative session state even if
 * the renderer's cached SessionSummary is stale while another provider is still answering.
 */
export function providerSwitchExplicitlyRequested(sessionId: string | null): boolean {
  return explicitSwitchIntent.has(sessionId);
}

/** Clear only after main accepted the authored send; a failed/cancelled attempt remains explicit. */
export function markProviderSwitchAccepted(sessionId: string | null): void {
  explicitSwitchIntent.delete(sessionId);
}

function loadModels(): Promise<void> {
  if (modelDiscovery) return modelDiscovery;
  const generation = discoveryGeneration;
  modelDiscovery = (async () => {
    modelsState = 'loading';
    paint();
    const reply = await window.api.listOllamaModels().catch((error: Error) => ({ ok: false as const, error: error.message }));
    if (generation !== discoveryGeneration) return;
    if (reply?.ok && Array.isArray(reply.data)) {
      models = reply.data;
      modelsState = 'ready';
      modelsError = '';
    } else {
      models = [];
      modelsState = 'error';
      modelsError = reply?.ok ? 'Ollama returned an invalid model list.' : reply?.error ?? 'Ollama model discovery failed.';
    }
    paint();
  })().finally(() => { if (generation === discoveryGeneration) modelDiscovery = null; });
  return modelDiscovery;
}

async function loadRouterModels(): Promise<void> {
  if (routerState === 'loading') return;
  routerState = 'loading';
  paint();
  const reply = await window.api.listOpenRouterModels().catch((error: Error) => ({ ok: false as const, error: error.message }));
  if (reply.ok) {
    routerModels = reply.data.models;
    routerHasKey = reply.data.hasKey;
    routerState = 'ready';
    routerError = '';
  } else {
    routerState = 'error';
    routerError = reply.error;
  }
  paint();
}

async function loadLlamaCppModels(): Promise<void> {
  if (llamaCppState === 'loading') return;
  llamaCppState = 'loading';
  paint();
  const reply = await window.api.listLlamaCppModels().catch((error: Error) => ({ ok: false as const, error: error.message }));
  if (reply.ok) {
    llamaCppModels = reply.data;
    llamaCppState = 'ready';
    llamaCppError = '';
  } else {
    llamaCppModels = [];
    llamaCppState = 'error';
    llamaCppError = reply.error;
  }
  paint();
}

async function checkCopilotGateway(): Promise<void> {
  copilotGatewayState = 'checking';
  copilotGatewayError = '';
  paint();
  const reply = await window.api.copilotHealth().catch((error: Error) => ({ ok: false as const, error: error.message }));
  if (!reply.ok || !reply.data) {
    copilotGatewayState = 'error';
    copilotGatewayError = !reply.ok ? reply.error : 'Copilot gateway returned no status.';
  } else if (reply.data.authenticated) {
    copilotAuthFailure = null;
    copilotGatewayState = 'ready';
  } else if (copilotAuthFailure) {
    // A slower model-discovery health check cannot erase a failed login receipt.
    copilotGatewayState = 'error';
    copilotGatewayError = copilotAuthFailure;
  } else if (copilotAuthorization) {
    copilotGatewayState = 'login-window';
  } else if (reply.data.accountType === 'unknown') {
    copilotGatewayState = 'sign-in-required';
  } else if (reply.data.authState === 'reauth_required') {
    // The gateway already tried to renew this sign-in silently, and Microsoft wants the person.
    copilotGatewayState = 'reauth-required';
  } else {
    copilotGatewayState = 'refreshable';
  }
  paint();
}

/** Chat and its existing installations use the same explicit Edge gateway login as setup.
 * The gateway call settles after sign-in completes, not when the window merely opens. */
function authorizeCopilotFromChat(): Promise<void> {
  if (copilotAuthorization) return copilotAuthorization;
  copilotAuthFailure = null;
  copilotGatewayState = 'login-window';
  copilotGatewayError = '';
  paint();
  copilotAuthorization = (async () => {
    const reply = await window.api.authorizeCopilotGateway().catch((error: Error) => ({ ok: false as const, error: error.message }));
    if (!reply.ok) {
      copilotAuthFailure = reply.error;
      copilotGatewayState = 'error';
      copilotGatewayError = reply.error;
      paint();
      return;
    }
    await checkCopilotGateway();
  })().finally(() => {
    copilotAuthorization = null;
    paint();
  });
  return copilotAuthorization;
}

async function loadCopilotModels(): Promise<void> {
  if (copilotState === 'loading') return;
  copilotState = 'loading';
  copilotError = '';
  paint();
  const reply = await window.api.listCopilotModels().catch((error: Error) => ({ ok: false as const, error: error.message }));
  if (reply.ok) {
    copilotModels = reply.data;
    copilotState = 'ready';
    copilotError = '';
  } else {
    copilotModels = [];
    copilotState = 'error';
    copilotError = reply.error;
  }
  paint();
  await checkCopilotGateway();
}

/** Setup shortcut: select the isolated gateway, never open an unrelated browser chat. */
export async function selectCopilotForNewChat(): Promise<CopilotChoice | null> {
  await loadCopilotModels();
  if (copilotState !== 'ready' || !copilotModels.length) return null;
  const selected = copilotModels.find((model) => model.id === lastCopilotModel) ?? copilotModels[0]!;
  choices.set(null, { id: 'copilot', model: selected.id, transport: 'gateway' });
  rememberChatModel({ kind: 'provider', provider: { id: 'copilot', model: selected.id, transport: 'gateway' } });
  lastCopilotModel = selected.id;
  if (scope === null) paint();
  return selected;
}

export function resolveGeminiModel(
  catalog: GeminiModelCatalog | null,
  requestedId: string | null | undefined
): GeminiModelOption | null {
  if (!catalog) return null;
  if (requestedId && requestedId !== 'default') {
    return catalog.models.find(entry => entry.id === requestedId) ?? null;
  }
  return null;
}

function geminiModelById(id: string | null | undefined): GeminiModelOption | null {
  if (!id || !geminiCatalog) return null;
  return geminiCatalog.models.find((entry) => entry.id === id) ?? null;
}

function geminiAccountVerified(): boolean {
  if (geminiStatusInfo) {
    return geminiStatusInfo.authMode === 'oauth-personal'
      ? geminiStatusInfo.oauthSignedIn
      : geminiStatusInfo.hasKey || geminiStatusInfo.oauthSignedIn;
  }
  return Boolean(geminiCatalog?.oauthSignedIn || geminiCatalog?.hasKey);
}

function geminiDisplayLabel(provider: ChatProvider): string {
  if (!provider.model || provider.model === 'default') return t('Select model');
  const model = geminiModelById(provider.model);
  const name = model?.label ?? provider.model;
  const effort = provider.reasoningEffort && (GEMINI_EFFORT_STEPS as readonly string[]).includes(provider.reasoningEffort)
    ? GEMINI_EFFORT_LABELS[provider.reasoningEffort as GeminiEffort]
    : null;
  return effort ? `${name} · ${t(effort)}` : name;
}

function loadGeminiModels(force = false): Promise<void> {
  if (!force && geminiDiscovery) return geminiDiscovery;
  const pending = discoverGeminiModels(force).finally(() => {
    if (geminiDiscovery === pending) geminiDiscovery = null;
  });
  geminiDiscovery = pending;
  return pending;
}

async function discoverGeminiModels(force: boolean): Promise<void> {
  const generation = ++geminiCatalogGeneration;
  geminiState = 'loading';
  geminiError = '';
  paint();
  const statusReply = await window.api.geminiStatus?.().catch((error: Error) => ({ ok: false as const, error: error.message }));
  if (generation !== geminiCatalogGeneration) return;
  geminiStatusInfo = statusReply?.ok ? statusReply.data : null;
  if (geminiStatusInfo && !geminiStatusInfo.cliVerified) {
    geminiCatalog = null;
    geminiState = 'error';
    geminiError = 'Install the official Google Antigravity CLI to load Gemini models.';
    paint();
    return;
  }
  const reply = await window.api.listGeminiModels?.(force).catch((error: Error) => ({ ok: false as const, error: error.message }));
  if (generation !== geminiCatalogGeneration) return;
  if (reply?.ok) {
    geminiCatalog = reply.data;
    geminiState = 'ready';
    geminiError = '';
  } else {
    geminiCatalog = null;
    geminiState = 'error';
    geminiError = reply && !reply.ok ? reply.error : 'Could not read Gemini models from the Antigravity CLI.';
  }
  paint();
}

export async function selectGeminiForNewChat(): Promise<{ model: string; label: string; reasoningEffort: GeminiEffort | null } | null> {
  await loadGeminiModels(true);
  if (geminiState !== 'ready' || !geminiCatalog?.models.length) return null;
  const selected = resolveGeminiModel(geminiCatalog, lastGeminiChoice?.model ?? DEFAULT_GEMINI_CHAT_MODEL_ID);
  if (!selected) return null;
  const effort = resolveGeminiEffort(selected, lastGeminiChoice?.reasoningEffort, geminiAccountVerified());
  if (lastGeminiChoice?.reasoningEffort && effort !== lastGeminiChoice.reasoningEffort) return null;
  choices.set(null, { id: 'gemini', model: selected.id, ...(effort ? { reasoningEffort: effort } : {}) });
  if (scope === null) paint();
  return { model: selected.id, label: selected.label, reasoningEffort: effort };
}

function loginGeminiFromChat(): Promise<void> {
  if (geminiLoginInFlight) return geminiLoginInFlight;
  geminiLoginInFlight = (async () => {
    paint();
    const reply = await window.api.loginGeminiOAuth?.().catch((error: Error) => ({ ok: false as const, error: error.message }));
    if (reply?.ok) {
      ++geminiCatalogGeneration;
      geminiCatalog = reply.data.catalog;
      geminiStatusInfo = reply.data.status;
      geminiState = 'ready';
      geminiError = '';
      toast(t('Google Gemini is signed in and ready.'));
    } else if (reply) {
      geminiError = reply.error;
      toast(localizeGeminiError(reply.error));
    }
  })().finally(() => {
    geminiLoginInFlight = null;
    paint();
  });
  return geminiLoginInFlight;
}

function paintLlamaCpp(provider: ChatProvider | null): HTMLElement[] {
  const status = $('ollamaModelStatus');
  ui(status, 'textContent', () => llamaCppState === 'loading' ? t("Loading models…")
    : llamaCppState === 'error' ? llamaCppError
    : llamaCppState === 'ready' ? t("{0} models", [String(llamaCppModels.length)])
    : t("Not loaded yet"));
  const query = modelSearch.trim().toLowerCase();
  const visible = llamaCppModels.filter((model) => !query || model.id.toLowerCase().includes(query));
  $<HTMLInputElement>('ollamaModelSearch').hidden = llamaCppModels.length <= 10;
  const nodes: HTMLElement[] = visible.map((choice) => {
    const button = el('button', 'btn model-choice') as HTMLButtonElement;
    button.type = 'button';
    button.dataset.keepMenu = 'true';
    button.setAttribute('aria-pressed', provider?.id === 'llamacpp' && provider.model === choice.id ? 'true' : 'false');
    button.append(el('span', '', choice.id), el('span', 'route-badge is-local', () => t("On this computer")));
    button.onclick = (event) => { event.preventDefault(); event.stopPropagation(); choose({ id: 'llamacpp', model: choice.id }); };
    return button;
  });
  if (!nodes.length && llamaCppState === 'ready') nodes.push(el('p', 'muted', () => 'No llama.cpp model is loaded. Start llama-server with a GGUF model.'));
  return nodes;
}

function paintOllama(provider: ChatProvider | null): HTMLElement[] {
  const status = $('ollamaModelStatus');
  ui(status, 'textContent', () => modelsState === 'loading' ? t("Loading models…")
    : modelsState === 'error' ? modelsError || t("Ollama is not reachable")
    : modelsState === 'ready' ? (models.length ? '' : t("No models installed"))
    : t("Not loaded yet"));
  const localOnly = localOnlyNow();
  $<HTMLInputElement>('ollamaLocalOnly').checked = localOnly;
  $<HTMLInputElement>('ollamaModelSearch').hidden = models.length <= 10;
  const query = modelSearch.trim().toLowerCase();
  const visible = models.filter((choice) => (!localOnly || choice.route === 'ollama-local') && (!query || choice.id.toLowerCase().includes(query)));
  const button = (choice: OllamaChoice): HTMLButtonElement => {
    const node = el('button', `btn model-choice${choice.installed === false ? ' is-not-installed' : ''}`) as HTMLButtonElement;
    node.type = 'button';
    node.dataset.keepMenu = 'true';
    node.setAttribute('aria-pressed', provider?.id === 'ollama' && provider.model === choice.id && provider.ollamaEndpoint === choice.ollamaEndpoint ? 'true' : 'false');
    node.append(el('span', '', choice.id), el('span', `route-badge${choice.route === 'ollama-local' ? ' is-local' : ''}`,
      () => choice.installed === false ? t("Cloud · not added yet") : routeLabel(choice.route)));
    if (choice.vision) node.title = t("Can read images");
    node.onclick = (event) => { event.preventDefault(); event.stopPropagation(); choose({ id: 'ollama', model: choice.id }); };
    return node;
  };
  const local = visible.filter((choice) => choice.route === 'ollama-local');
  const remote = visible.filter(choice => choice.route === 'ollama-remote');
  const cloud = visible.filter(choice => choice.route === 'ollama-cloud');
  const groups: HTMLElement[] = [];
  if (local.length) groups.push(el('div', 'ollama-group-title', () => t("On this computer")), ...local.map(button));
  if (remote.length) groups.push(el('div', 'ollama-group-title', 'Self-hosted Ollama - ' + remote[0]!.ollamaEndpoint), ...remote.map(button));
  if (cloud.length) groups.push(el('div', 'ollama-group-title', () => t("Ollama Cloud")), ...cloud.map(button));
  if (!groups.length && modelsState === 'ready') groups.push(el('p', 'muted', () => localOnly ? t("No models on this computer. Pull one with ollama pull, or turn Local only off.") : t("No models match.")));
  return groups;
}

function paintRouter(provider: ChatProvider | null): HTMLElement[] {
  const status = $('ollamaModelStatus');
  ui(status, 'textContent', () => routerState === 'loading' ? t("Loading models…")
    : routerState === 'error' ? routerError || t("OpenRouter is not reachable")
    : routerState === 'ready' ? ''
    : t("Not loaded yet"));
  $<HTMLInputElement>('ollamaModelSearch').hidden = false;
  const query = modelSearch.trim().toLowerCase();
  const matching = routerModels.filter((choice) => !query || choice.id.toLowerCase().includes(query) || choice.name.toLowerCase().includes(query));
  const button = (choice: RouterChoice): HTMLButtonElement => {
    const node = el('button', 'btn model-choice') as HTMLButtonElement;
    node.type = 'button';
    node.dataset.keepMenu = 'true';
    node.setAttribute('aria-pressed', provider?.id === 'openrouter' && provider.model === choice.id ? 'true' : 'false');
    const badges = [choice.free ? t("Free") : '', choice.vision ? t("Images") : '', choice.tools ? '' : t("No tools")].filter(Boolean).join(' · ');
    node.append(el('span', '', choice.id), el('span', 'route-badge', () => badges || t("OpenRouter")));
    node.title = choice.name + (choice.contextLength ? ` · ${choice.contextLength.toLocaleString()} ${t("tokens context")}` : '');
    node.onclick = (event) => { event.preventDefault(); event.stopPropagation(); choose({ id: 'openrouter', model: choice.id }); };
    return node;
  };
  const groups: HTMLElement[] = [];
  if (routerState === 'ready' && !routerHasKey) {
    groups.push(el('p', 'muted', () => t("Add your OpenRouter key in Settings → Agents & automation → API provider to send.")));
  }
  const free = matching.filter((choice) => choice.free);
  const paid = matching.filter((choice) => !choice.free);
  if (free.length) groups.push(el('div', 'ollama-group-title', () => t("Free")), ...free.slice(0, ROUTER_VISIBLE).map(button));
  if (paid.length) groups.push(el('div', 'ollama-group-title', () => t("All models")), ...paid.slice(0, Math.max(0, ROUTER_VISIBLE - free.length)).map(button));
  if (matching.length > ROUTER_VISIBLE) groups.push(el('p', 'muted', () => t("Search to see more of {0} models.", [String(matching.length)])));
  if (!matching.length && routerState === 'ready') groups.push(el('p', 'muted', () => t("No models match.")));
  return groups;
}

function paintCopilot(provider: ChatProvider | null): HTMLElement[] {
  const status = $('ollamaModelStatus');
  ui(status, 'textContent', () => copilotState === 'loading' ? t("Loading models…")
    : copilotState === 'error' ? copilotError || 'Copilot gateway is not reachable'
    : copilotState === 'ready' ? ''
    : t("Not loaded yet"));
  $<HTMLInputElement>('ollamaModelSearch').hidden = copilotModels.length <= 10;
  const query = modelSearch.trim().toLowerCase();
  const visible = copilotModels.filter((choice) => !query || choice.id.toLowerCase().includes(query) || choice.name.toLowerCase().includes(query));
  const nodes: HTMLElement[] = visible.map((choice) => {
    const node = el('button', 'btn model-choice') as HTMLButtonElement;
    node.type = 'button';
    node.dataset.keepMenu = 'true';
    node.setAttribute('aria-pressed', provider?.id === 'copilot' && provider.model === choice.id ? 'true' : 'false');
    node.append(el('span', '', `Copilot - ${copilotModelLabel(choice.id)}`));
    node.onclick = (event) => { event.preventDefault(); event.stopPropagation(); choose({ id: 'copilot', model: choice.id, transport: 'gateway' }); };
    return node;
  });
  if (!nodes.length && copilotState === 'ready') nodes.push(el('p', 'muted', () => t("No models match.")));
  return nodes;
}

function paintGeminiControls(provider: ChatProvider | null): void {
  const status = $('ollamaModelStatus');
  ui(status, 'textContent', () => geminiState === 'loading' ? t('Loading models…')
    : geminiState === 'error' ? localizeGeminiError(geminiError)
    : geminiState === 'ready' && geminiCatalog ? `${geminiCatalog.models.length} ${t('models')}`
    : t('Not loaded yet'));
  $<HTMLInputElement>('ollamaModelSearch').hidden = true;

  const info = geminiStatusInfo;
  const cliReady = info ? info.cliVerified : geminiState === 'ready';
  const authMode = info?.authMode ?? geminiCatalog?.authMode ?? 'gemini-api-key';
  const signedIn = info?.oauthSignedIn ?? geminiCatalog?.oauthSignedIn ?? false;
  const hasKey = info?.hasKey ?? geminiCatalog?.hasKey ?? false;
  const accountVerified = geminiAccountVerified();

  $('geminiCliInstallRow').hidden = cliReady;
  if (!cliReady && info) {
    $('geminiCliInstallCmd').textContent = info.installCommand;
    $<HTMLButtonElement>('geminiRunInstallBtn').hidden = !info.canLaunchInstaller;
  }

  const loginActive = geminiLoginInFlight !== null;
  ui($('geminiAuthState'), 'textContent', () => !cliReady
    ? t('Install the official Antigravity CLI, then click Reload.')
    : loginActive
      ? t('Your default browser is opening for Google sign-in…')
      : authMode === 'oauth-personal' && signedIn
        ? t('Signed in with Google (Antigravity ACP). No API key or Cloud billing needed for chat.')
        : authMode === 'gemini-api-key' && hasKey
          ? t('Using the Gemini API key saved in Settings → Agents & automation.')
          : t('Sign in with Google in your default browser (no API key required) or add an API key in Settings.'));

  const signInBtn = $<HTMLButtonElement>('geminiSignInBtn');
  signInBtn.hidden = !cliReady;
  signInBtn.disabled = loginActive;
  ui(signInBtn, 'textContent', () => signedIn ? t('Reconnect Google') : t('Sign in with Google'));

  const switchBtn = $<HTMLButtonElement>('geminiSwitchAuthBtn');
  switchBtn.hidden = !(cliReady && signedIn && hasKey);
  switchBtn.disabled = loginActive;
  ui(switchBtn, 'textContent', () => authMode === 'oauth-personal' ? t('Use API key') : t('Use Google sign-in'));

  const signOutBtn = $<HTMLButtonElement>('geminiSignOutBtn');
  signOutBtn.hidden = !signedIn;
  signOutBtn.disabled = loginActive;

  const select = $<HTMLSelectElement>('geminiModelSelect');
  const modelsList = geminiCatalog?.models ?? [];
  $('geminiModelRow').hidden = !modelsList.length;
  const activeModel = provider?.id === 'gemini' ? resolveGeminiModel(geminiCatalog, provider.model) : null;
  const unavailableId = provider?.id === 'gemini' && provider.model && provider.model !== 'default' && !activeModel
    ? provider.model : null;
  const desiredOptions = modelsList.map((entry) => ({ id: entry.id, label: entry.label, disabled: false }));
  if (unavailableId) desiredOptions.unshift({ id: unavailableId, label: `${unavailableId} · ${t('Not available for this model')}`, disabled: true });
  if (select.options.length !== desiredOptions.length || desiredOptions.some((opt, index) => {
    const existing = select.options[index];
    return !existing || existing.value !== opt.id || existing.text !== opt.label || existing.disabled !== opt.disabled;
  })) {
    select.replaceChildren(...desiredOptions.map((opt) => {
      const node = document.createElement('option');
      node.value = opt.id;
      node.textContent = opt.label;
      node.disabled = opt.disabled;
      return node;
    }));
  }
  select.value = activeModel?.id ?? unavailableId ?? '';

  const powerSection = $('geminiPowerSection');
  const powerChoices = $('geminiPowerChoices');
  powerSection.hidden = !activeModel;
  if (!activeModel) {
    powerChoices.replaceChildren();
    delete powerChoices.dataset.signature;
    return;
  }

  const steps = geminiEffortSliderSteps(activeModel, accountVerified);
  const activeEffort = resolveGeminiEffort(activeModel, provider?.reasoningEffort, accountVerified);
  const currentIndex = Math.max(0, steps.findIndex(step => step.effort === activeEffort));
  const signature = JSON.stringify([currentLanguage(), activeModel.id, activeEffort, steps.map(s => [s.effort, s.available, s.lockReason])]);
  if (powerChoices.dataset.signature === signature) return;
  powerChoices.dataset.signature = signature;
  powerChoices.replaceChildren();

  const title = $('geminiPowerTitle');
  const subtitle = $('geminiPowerModel');
  const track = el('div', 'power-track');
  const dots = el('div', 'power-dots');
  dots.setAttribute('aria-hidden', 'true');
  dots.append(...steps.map((step) => {
    const dot = el('span', `power-dot${step.available ? '' : ' locked'}`);
    if (!step.available && step.lockReason) {
      const lockText = () => `${t(step.label)} · ${t(step.lockReason!)}`;
      ui(dot, 'title', lockText);
      ui(dot, 'aria-label', lockText);
    }
    return dot;
  }));

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = String(steps.length - 1);
  slider.step = '1';
  slider.value = String(currentIndex);
  slider.dataset.keepMenu = 'true';
  ui(slider, 'aria-label', () => t('Gemini thinking effort'));

  const renderStep = (index: number) => {
    const step = steps[index]!;
    ui(title, 'textContent', () => t(step.label));
    subtitle.textContent = activeModel.label;
    ui(slider, 'aria-valuetext', () => step.available
      ? `${activeModel.label} · ${t(step.label)}`
      : `${activeModel.label} · ${t(step.label)} · ${t(step.lockReason ?? 'Locked')}`);
    track.style.setProperty('--power-position', `${steps.length > 1 ? index / (steps.length - 1) * 100 : 100}%`);
    return step;
  };
  renderStep(currentIndex);

  slider.oninput = () => {
    const idx = Number(slider.value);
    const step = steps[idx]!;
    if (!step.available) {
      slider.value = String(currentIndex);
      renderStep(currentIndex);
      return;
    }
    renderStep(idx);
    choose({ id: 'gemini', model: activeModel.id, reasoningEffort: step.effort });
    powerChoices.dataset.signature = JSON.stringify([currentLanguage(), activeModel.id, step.effort, steps.map(s => [s.effort, s.available, s.lockReason])]);
  };
  track.append(dots, slider);
  powerChoices.append(track);
}

function paintGemini(): HTMLElement[] {
  const note = el('p', 'muted', () => t('Gemini chat delegates coding work only when Antigravity workers and a Gemini API key are configured in Settings.'));
  return [note];
}

function paint(): void {
  const provider = current();
  const selectedId = provider?.id ?? 'chatgpt';
  for (const button of $('composerProvider').querySelectorAll<HTMLButtonElement>('[data-provider]')) {
    button.setAttribute('aria-checked', button.dataset.provider === selectedId ? 'true' : 'false');
  }
  $('ollamaModelPanel').hidden = !provider;
  $('chatgptModelPanel').hidden = !!provider;
  const router = provider?.id === 'openrouter';
  const llamaCpp = provider?.id === 'llamacpp';
  const copilot = provider?.id === 'copilot';
  const gemini = provider?.id === 'gemini';
  $('copilotGatewayControls').hidden = !copilot;
  $('geminiComposerControls').hidden = !gemini;
  if (gemini) paintGeminiControls(provider);
  const notice = copilot ? copilotNotice : null;
  $('copilotReconnect').hidden = !notice;
  if (notice) {
    $('copilotReconnect').dataset.state = notice;
    $('copilotReconnectText').textContent = notice === 'reconnecting'
      ? t('Reconnecting Microsoft Copilot\u2026 If Edge asks, finish signing in there. Your draft is still here.')
      : notice === 'reconnected'
        ? t('Microsoft Copilot is reconnected. Your message has not been sent yet.')
        : notice === 'offline'
          ? t('Eve could not reach Microsoft to renew the Copilot sign-in. Nothing was sent; your draft is still here.')
          : notice === 'failed'
            ? copilotGatewayError || t('Microsoft Copilot was not reconnected. Nothing was sent; your draft is still here.')
            : t('Microsoft Copilot needs you to sign in again before your next message.');
    const action = $<HTMLButtonElement>('copilotReconnectAction');
    action.hidden = notice === 'reconnecting';
    action.textContent = notice === 'reconnected' ? t('Send now') : t('Reconnect Copilot');
    $('copilotReconnectRetry').hidden = notice === 'reconnecting' || notice === 'reconnected';
    $('copilotReconnectDismiss').hidden = notice === 'reconnecting';
  }
  if (copilot) {
    $('copilotGatewayState').textContent = copilotGatewayState === 'ready'
      ? t('Microsoft Edge sign-in authorized the local Copilot gateway.')
      : copilotGatewayState === 'refreshable'
        ? t('Known Microsoft account: the gateway can attempt refreshing its expired sign-in.')
        : copilotGatewayState === 'reauth-required'
          ? t('Microsoft needs you to sign in again. Reconnect in Edge; this chat and its Copilot conversation are kept.')
        : copilotGatewayState === 'offline'
          ? t('Eve could not reach Microsoft to renew the Copilot sign-in. Check the connection, then retry.')
        : copilotGatewayState === 'sign-in-required'
          ? t('Sign in through the Copilot Edge window to authorize Eve.')
          : copilotGatewayState === 'login-window'
            ? t('Complete Microsoft sign-in in Edge. Eve will recognize authorization automatically.')
            : copilotGatewayState === 'checking'
              ? t('Checking the local Copilot gateway…')
              : copilotGatewayState === 'error'
                ? copilotGatewayError
                : t('Copilot uses a private Microsoft Edge gateway profile, independent of Eve Browser.');
    const authorize = $<HTMLButtonElement>('copilotGatewayAuthorize');
    authorize.hidden = false;
    authorize.textContent = copilotGatewayState === 'ready' || copilotGatewayState === 'refreshable'
      ? t('Reconnect Microsoft account in Edge')
      : t('Sign in to Copilot in Edge');
    authorize.disabled = copilotAuthorization !== null;
  }
  $('ollamaThinkRow').hidden = provider?.id !== 'ollama' || routeOfProvider(provider) !== 'ollama-local';
  $<HTMLInputElement>('ollamaThink').checked = provider?.think !== false;
  $('ollamaContextRow').hidden = provider?.id !== 'ollama' || routeOfProvider(provider) !== 'ollama-local';
  const contextInput = $<HTMLInputElement>('ollamaNumCtx');
  if (document.activeElement !== contextInput) {
    const value = provider?.numCtx;
    contextInput.value = value ? String(value) : '';
  }
  const title = $('ollamaModelPanel').querySelector('.power-caption strong');
  if (title) ui(title as HTMLElement, 'textContent', () => gemini ? t('Gemini model') : copilot ? 'Microsoft Copilot model' : router ? t("OpenRouter model") : llamaCpp ? 'llama.cpp model' : t("Ollama model"));
  const reload = $('refreshOllamaModels');
  const reloadLabel = () => gemini ? t('Reload Gemini models') : t('Reload Ollama models');
  ui(reload, 'title', reloadLabel);
  ui(reload, 'aria-label', reloadLabel);
  ($('ollamaLocalOnly').closest('label') as HTMLElement | null)?.toggleAttribute('hidden', router || copilot || gemini);
  $('ollamaModelChoices').replaceChildren(...(gemini ? paintGemini() : copilot ? paintCopilot(provider) : router ? paintRouter(provider) : llamaCpp ? paintLlamaCpp(provider) : paintOllama(provider)));
  repaintComposerLabel();
}

/** Whether this turn might hand history to a provider other than the chat's newest turn's. */
export function providerSwitchPossible(session: SessionSummary | null | undefined, provider: ChatProvider | null): boolean {
  if (!session) return false;
  if (provider?.id === 'ollama' && provider.ollamaEndpoint !== session.provider?.ollamaEndpoint) return true;
  const from = routeOfProvider(session.provider);
  const to = routeOfProvider(provider);
  // Consent is about crossing a privacy/provider route, not about changing model ids inside the
  // same route. Main remains the final authority and re-checks the exact archive scope on send.
  return from !== null && to !== null && from !== to && !session.providerAuthorizations?.includes(to);
}

/** Logs one renderer-side step of a provider-switch trace into app.log. Never awaited, never throws. */
export function markProviderSwitch(traceId: string | undefined, step: string, startedAt: number): void {
  if (!traceId) return;
  try { void window.api.providerSwitchMark?.(traceId, step, performance.now() - startedAt)?.catch(() => undefined); } catch { /* diagnostics only */ }
}

/**
 * Asks before a turn would hand this chat's earlier history to a different provider.
 * Returns the confirmed scope, undefined when no confirmation is needed, or false to cancel.
 */
export async function confirmProviderSwitch(sessionId: string, provider: ChatProvider | null, traceId?: string): Promise<ProviderConsent | undefined | false> {
  // Main enforces the same rule on send; without a preview, let it decide and explain.
  const previewStartedAt = performance.now();
  // Consent previews accept exact provider identity, not per-turn inference settings.
  const previewProvider = provider ? { id: provider.id, model: provider.model,
    ...(provider.ollamaEndpoint ? { ollamaEndpoint: provider.ollamaEndpoint } : {}) } : null;
  const reply = await window.api.providerPreview?.(sessionId, previewProvider, traceId).catch(() => null);
  markProviderSwitch(traceId, 'preview-ipc', previewStartedAt);
  if (!reply?.ok) return undefined;
  const preview = reply.data;
  const target = () => preview.remote
    ? t(preview.unencryptedRemote ? '{0} via {1} (unencrypted remote)' : '{0} via {1}', [t(preview.toName), preview.remote])
    : t(preview.toLabel);
  if (preview.blockedByLocalOnly) {
    toast(t("This chat is local only. {0} cannot read it; pick a model on this computer or turn local only off.", [target()]));
    return false;
  }
  if (!preview.switching) return undefined;
  const dialog = $<HTMLDialogElement>('providerSwitchDialog');
  ui($('providerSwitchText'), 'textContent', () => t(
    "This chat last used {0}. Sending to {1} gives it {2} earlier message(s), {3} image(s) and {4} file(s) it has not seen, so it can follow the conversation.",
    [t(preview.fromLabel ?? 'ChatGPT (OpenAI)'), target(), String(preview.messages), String(preview.images), String(preview.files)]
  ));
  return new Promise((resolve) => {
    const consentStartedAt = performance.now();
    const finish = (value: ProviderConsent | false) => {
      $('providerSwitchConfirm').onclick = null;
      $('providerSwitchCancel').onclick = null;
      dialog.onclose = null;
      if (dialog.open) dialog.close();
      markProviderSwitch(traceId, value === false ? 'consent-declined' : 'consent-given', consentStartedAt);
      resolve(value);
    };
    $('providerSwitchConfirm').onclick = () => finish({ to: preview.to, messages: preview.messages, images: preview.images, files: preview.files });
    $('providerSwitchCancel').onclick = () => finish(false);
    dialog.onclose = () => finish(false);
    // Never open it inside an inactive (display:none) panel: the dialog would be invisible while
    // still making the window modal, which looks exactly like a frozen app.
    if (dialog.closest('.panel')) document.body.append(dialog);
    dialog.showModal();
  });
}

export function initChatProvider(applyState?: (state: AppState) => void): void {
  lastChatModel = readLastChatModel();
  const remembered = lastChatModel?.kind === 'provider' ? lastChatModel.provider : null;
  if (remembered?.id === 'ollama') lastOllamaModel = remembered.model;
  if (remembered?.id === 'llamacpp') lastLlamaCppModel = remembered.model;
  if (remembered?.id === 'openrouter') lastRouterModel = remembered.model;
  if (remembered?.id === 'copilot') lastCopilotModel = remembered.model;
  if (remembered?.id === 'gemini') {
    const effort = remembered.reasoningEffort;
    lastGeminiChoice = { model: remembered.model, reasoningEffort: effort && (GEMINI_EFFORT_STEPS as readonly string[]).includes(effort)
      ? effort as GeminiEffort : null };
  }
  syncNewChatProvider();
  const saved = (state: AppState | null) => {
    if (state) {
      applyOllamaModelPreferences(state.config);
      applyState?.(state);
    } else paint();
  };
  const persist = (write: () => Promise<{ ok: true; data: AppState } | { ok: false; error: string }>, failed?: () => void) => {
    preferenceSave = preferenceSave.then(async () => {
      try {
        const state = await run(write());
        saved(state);
        if (!state) failed?.();
      } catch (error) { toast((error as Error).message); failed?.(); }
      paint();
    });
  };
  $('modelMenu').addEventListener('toggle', positionModelPopover);
  window.addEventListener('resize', positionModelPopover);
  setComposerLabelOverride(() => {
    const provider = current();
    if (!provider) return null;
    if (provider.id === 'copilot') return `Copilot - ${copilotModelLabel(provider.model)}`;
    if (provider.id === 'gemini') return geminiDisplayLabel(provider);
    const route = routeLabel(routeOfProvider(provider));
    return route ? `${provider.model} · ${route}` : provider.model;
  });
  for (const button of $('composerProvider').querySelectorAll<HTMLButtonElement>('[data-provider]')) {
    button.addEventListener('click', () => {
      if (button.dataset.provider === 'ollama') {
        const model = current()?.id === 'ollama' ? current()!.model : lastOllamaModel ?? '';
        choose({ id: 'ollama', model });
        if (modelsState !== 'ready') void loadModels();
      } else if (button.dataset.provider === 'llamacpp') {
        const model = current()?.id === 'llamacpp' ? current()!.model : lastLlamaCppModel ?? '';
        choose({ id: 'llamacpp', model });
        if (llamaCppState !== 'ready') void loadLlamaCppModels();
      } else if (button.dataset.provider === 'openrouter') {
        // OpenRouter is never on this computer; a chat locked to it cannot use it.
        if (localOnlyNow()) {
          toast(t("This chat is local only. {0} cannot read it; pick a model on this computer or turn local only off.", [t("OpenRouter")]));
          return;
        }
        const model = current()?.id === 'openrouter' ? current()!.model : lastRouterModel ?? '';
        choose({ id: 'openrouter', model });
        if (routerState !== 'ready') void loadRouterModels();
      } else if (button.dataset.provider === 'gemini') {
        if (localOnlyNow()) {
          toast(t("This chat is local only. {0} cannot read it; pick a model on this computer or turn local only off.", ['Google Gemini']));
          return;
        }
        const existing = current();
        const computed = newChatProviderChoice(composerConfig, primeConversationId, undefined).provider;
        const model = existing?.id === 'gemini' ? existing.model :
          lastGeminiChoice?.model ?? (computed?.id === 'gemini' ? computed.model : '');
        const reasoningEffort = existing?.id === 'gemini' ? existing.reasoningEffort : lastGeminiChoice?.reasoningEffort;
        choose({ id: 'gemini', model, ...(reasoningEffort ? { reasoningEffort } : {}) }, Boolean(lastGeminiChoice));
        if (geminiState !== 'ready') void loadGeminiModels();
      } else if (button.dataset.provider === 'copilot') {
        if (localOnlyNow()) {
          toast(t("This chat is local only. {0} cannot read it; pick a model on this computer or turn local only off.", ['Microsoft Copilot']));
          return;
        }
        const model = current()?.id === 'copilot' ? current()!.model : lastCopilotModel ?? 'copilot';
        choose({ id: 'copilot', model, transport: 'gateway' }, Boolean(lastCopilotModel || current()?.id === 'copilot'));
        // Provider selection and model discovery are passive. Only the
        // dedicated Sign in/Reconnect button may open the private Edge profile.
        void checkCopilotGateway();
        if (copilotState !== 'ready') void loadCopilotModels();
      } else choose(null);
    });
  }
  $('refreshOllamaModels').addEventListener('click', () => {
    if (current()?.id === 'gemini') void loadGeminiModels(true);
    else if (current()?.id === 'copilot') void loadCopilotModels();
    else if (current()?.id === 'openrouter') void loadRouterModels();
    else if (current()?.id === 'llamacpp') void loadLlamaCppModels();
    else void loadModels();
  });
  $<HTMLSelectElement>('geminiModelSelect').addEventListener('change', () => {
    const modelId = $<HTMLSelectElement>('geminiModelSelect').value;
    const model = geminiModelById(modelId);
    if (!model) return;
    const effort = resolveGeminiEffort(model, current()?.reasoningEffort ?? lastGeminiChoice?.reasoningEffort, geminiAccountVerified());
    choose({ id: 'gemini', model: model.id, ...(effort ? { reasoningEffort: effort } : {}) });
  });
  $<HTMLButtonElement>('geminiSignInBtn').addEventListener('click', () => void loginGeminiFromChat());
  $<HTMLButtonElement>('geminiSwitchAuthBtn').addEventListener('click', () => void (async () => {
    const currentMode = geminiStatusInfo?.authMode ?? geminiCatalog?.authMode ?? 'gemini-api-key';
    const nextMode = currentMode === 'oauth-personal' ? 'gemini-api-key' : 'oauth-personal';
    const reply = await window.api.setGeminiAuthMode?.(nextMode).catch((error: Error) => ({ ok: false as const, error: error.message }));
    if (reply?.ok) {
      geminiStatusInfo = reply.data;
      await loadGeminiModels(true);
    } else if (reply) {
      toast(localizeGeminiError(reply.error));
    }
  })());
  $<HTMLButtonElement>('geminiSignOutBtn').addEventListener('click', () => void (async () => {
    const reply = await window.api.logoutGeminiOAuth?.().catch((error: Error) => ({ ok: false as const, error: error.message }));
    if (reply?.ok) {
      geminiStatusInfo = reply.data;
      await loadGeminiModels(true);
      toast(t('Signed out of Google Gemini in ParadigmEve.'));
    } else if (reply) {
      toast(localizeGeminiError(reply.error));
    }
  })());
  $<HTMLButtonElement>('geminiRunInstallBtn').addEventListener('click', () => void (async () => {
    const reply = await window.api.installGeminiCli().catch((error: Error) => ({ ok: false as const, error: error.message }));
    if (reply.ok && reply.data) toast(t('PowerShell opened with the official Antigravity CLI installer. Click Reload once it finishes.'));
    else if (!reply.ok) toast(localizeGeminiError(reply.error));
  })());
  $<HTMLButtonElement>('geminiCopyInstallBtn').addEventListener('click', () => void run(window.api.writeClipboard($('geminiCliInstallCmd').textContent ?? '')).then((ok) => {
    if (ok) toast(t('Install command copied.'));
  }));
  $('copilotGatewayCheck').addEventListener('click', () => {
    copilotAuthFailure = null;
    void checkCopilotGateway();
  });
  $<HTMLButtonElement>('copilotGatewayAuthorize').addEventListener('click', () => void authorizeCopilotFromChat());
  $('copilotReconnectAction').addEventListener('click', () => {
    if (copilotNotice !== 'reconnected') return void reconnectCopilot(false);
    // The ordinary Send path, so the usual checks run and the message goes exactly once.
    setCopilotNotice(null);
    $<HTMLFormElement>('composer').requestSubmit();
  });
  $('copilotReconnectRetry').addEventListener('click', () => void (async () => {
    const waiting = copilotSendWaiting;
    copilotAuthFailure = null;
    await checkCopilotGateway();
    if (copilotGatewayState === 'refreshable') applyCopilotRenewal(await renewCopilotSilently());
    if (copilotGatewayState !== 'ready') return setCopilotNotice(copilotGatewayState === 'offline' ? 'offline' : copilotGatewayState === 'error' ? 'failed' : 'reconnect');
    copilotNoticeDismissed = false;
    copilotSendWaiting = waiting;
    if (waiting) { copilotNotice = 'reconnected'; paint(); } else { setCopilotNotice(null); toast(t('Microsoft Copilot is reconnected.')); }
  })());
  $('copilotReconnectDismiss').addEventListener('click', () => {
    copilotNoticeDismissed = true;
    setCopilotNotice(null);
  });
  // Coming back to the window, for example after the computer slept, is when a sign-in has most likely lapsed.
  window.addEventListener('focus', () => void probeCopilotConnection());
  $<HTMLInputElement>('ollamaModelSearch').addEventListener('input', () => {
    modelSearch = $<HTMLInputElement>('ollamaModelSearch').value;
    paint();
  });
  $<HTMLInputElement>('ollamaThink').addEventListener('change', () => {
    const provider = current();
    if (provider?.id !== 'ollama' || routeOfProvider(provider) !== 'ollama-local') return;
    const think = $<HTMLInputElement>('ollamaThink').checked;
    persist(() => window.api.setOllamaModelPreference(provider.model, { think }));
    // Changing Ollama thinking does not switch providers or authorize a new privacy route.
    paint();
  });
  $<HTMLInputElement>('ollamaNumCtx').addEventListener('change', () => {
    const provider = current();
    if (provider?.id !== 'ollama' || routeOfProvider(provider) !== 'ollama-local') return;
    const input = $<HTMLInputElement>('ollamaNumCtx');
    const raw = input.value.trim();
    const value = raw ? Number(raw) : null;
    if (value !== null && (!Number.isSafeInteger(value) || value < 2048 || value > 1_048_576)) {
      input.value = modelPreferences.get(provider.model)?.numCtx ? String(modelPreferences.get(provider.model)!.numCtx) : '';
      toast(t("Context must be a whole number from 2,048 to 1,048,576 tokens."));
      return;
    }
    persist(() => window.api.setOllamaModelPreference(provider.model, { numCtx: value }), () => {
      // Restore a rejected value even while focused, but never overwrite a newer draft/model.
      if (current()?.model === provider.model && input.value.trim() === raw) {
        input.value = current()?.numCtx ? String(current()!.numCtx) : '';
      }
    });
    paint();
  });
  $<HTMLInputElement>('ollamaLocalOnly').addEventListener('change', async () => {
    const box = $<HTMLInputElement>('ollamaLocalOnly');
    if (scope === null) {
      newChatLocalOnly = box.checked;
    } else {
      const updated = await run(window.api.setSessionLocalOnly(scope, box.checked));
      if (!updated) { box.checked = !box.checked; return; }
      selectedLocalOnly = box.checked;
      $<HTMLInputElement>('chatLocalOnly').checked = box.checked;
    }
    // A cloud model cannot stay selected in a local-only chat.
    const current = choices.get(scope);
    if (box.checked && current && !['ollama-local', 'llamacpp-local'].includes(routeOfProvider(current) ?? '')) choices.set(scope, { id: 'ollama', model: '' });
    paint();
  });
  $<HTMLInputElement>('chatLocalOnly').addEventListener('change', async () => {
    const box = $<HTMLInputElement>('chatLocalOnly');
    if (!scope) { box.checked = false; return; }
    const updated = await run(window.api.setSessionLocalOnly(scope, box.checked));
    if (!updated) box.checked = !box.checked;
    else selectedLocalOnly = box.checked;
    if (updated) paint();
    if (updated) toast(box.checked ? t("This chat is now local only") : t("Local only is off for this chat"));
  });
  onLanguageChange(() => paint());
  paint();
}
