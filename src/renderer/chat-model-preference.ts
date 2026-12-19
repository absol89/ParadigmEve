import { DEFAULT_GEMINI_CHAT_MODEL_ID } from '../shared/gemini-chat-model.js';
import type { ChatProvider, ReasoningEffort } from '../shared/session.js';
import type { Config } from '../shared/types.js';

const STORAGE_KEY = 'eve.last-explicit-chat-model.v1';
const PROVIDERS = new Set(['ollama', 'llamacpp', 'openrouter', 'copilot', 'gemini']);
const EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'pro']);

export type RememberedChatModel =
  | { kind: 'chatgpt'; model?: string | null; reasoningEffort?: ReasoningEffort | null }
  | { kind: 'provider'; provider: ChatProvider };

export function readLastChatModel(): RememberedChatModel | undefined {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return undefined;
    const choice = parsed as Record<string, unknown>;
    if (choice.kind === 'chatgpt') {
      if (choice.model === undefined) return { kind: 'chatgpt' };
      if (choice.model === null) return { kind: 'chatgpt', model: null, reasoningEffort: null };
      if (typeof choice.model === 'string' && choice.model && typeof choice.reasoningEffort === 'string' &&
          EFFORTS.has(choice.reasoningEffort)) {
        return { kind: 'chatgpt', model: choice.model, reasoningEffort: choice.reasoningEffort as ReasoningEffort };
      }
    }
    if (choice.kind === 'provider' && choice.provider && typeof choice.provider === 'object') {
      const { id, model, reasoningEffort, transport, ollamaEndpoint } = choice.provider as ChatProvider;
      if (typeof id !== 'string' || !PROVIDERS.has(id) || typeof model !== 'string' || !model.trim() ||
          (id === 'gemini' && model === 'default')) return undefined;
      return { kind: 'provider', provider: { id, model,
        ...(typeof reasoningEffort === 'string' && EFFORTS.has(reasoningEffort) ? { reasoningEffort } : {}),
        ...(id === 'copilot' && (transport === 'gateway' || transport === 'browser') ? { transport } : {}),
        ...(id === 'ollama' && typeof ollamaEndpoint === 'string' ? { ollamaEndpoint } : {})
      } };
    }
  } catch { return undefined; }
  return undefined;
}

export function saveLastChatModel(choice: RememberedChatModel): void {
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(choice)); }
  catch { return; }
}

export function newChatProviderChoice(
  config: Pick<Config, 'onboarding' | 'agentRuntime' | 'ui'> | undefined,
  primeConversationId: string | null | undefined,
  remembered: RememberedChatModel | undefined
): { provider: ChatProvider | null; disabled: boolean } {
  const setup = config?.onboarding;
  const knownChatGptPrime = typeof primeConversationId === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(primeConversationId);
  const chatGptExplicit = config?.ui?.chatModel !== undefined || config?.ui?.chatReasoning !== undefined;
  const geminiSetup = setup?.complete === true && setup.provider === 'gemini';
  const geminiEnabled = Boolean(config?.agentRuntime?.antigravity?.executablePath.trim());
  if (remembered?.kind === 'provider') {
    return {
      provider: { ...remembered.provider },
      disabled: config !== undefined && remembered.provider.id === 'gemini' && !geminiEnabled
    };
  }
  if (remembered?.kind === 'chatgpt') {
    return { provider: null, disabled: false };
  }
  if (knownChatGptPrime) return { provider: null, disabled: false };
  if (setup?.complete === true && setup.model) {
    if (setup.provider === 'openrouter') return { provider: { id: 'openrouter', model: setup.model }, disabled: false };
    if (setup.provider === 'copilot') return { provider: { id: 'copilot', model: setup.model, transport: 'gateway' }, disabled: false };
  }
  if (!chatGptExplicit && geminiSetup && geminiEnabled && primeConversationId !== undefined) {
    return { provider: { id: 'gemini', model: DEFAULT_GEMINI_CHAT_MODEL_ID }, disabled: false };
  }
  return { provider: null, disabled: false };
}
