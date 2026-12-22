import type { ReasoningEffort, SessionSummary } from './session.js';
import { configuredChatModelRequest, isSolModel, solRetired } from './chat-models.js';

/** ChatGPT-native browser modes that are not API/model reasoning-effort levels. */
export type NativeChatMode = 'think';

/** Normalized image bytes only. No local filesystem path crosses into the renderer. */
export interface InputImage {
  name: string;
  dataUrl: string;
  /** Eve-generated provider catch-up image, not a user-authored attachment. */
  history?: true;
}
/** Upload metadata without a local path. Outbox ids require immutable staging;
 * recorded native-message ids are presentation metadata and grant no file access. */
export interface InputAttachment { id: string; name: string; size: number; mimeType: string; preview?: string; }
export type InputAutomation = 'off' | 'goal' | 'loop';

export function matchesNewChatReceipt(
  receipt: { state: string; deliveredSessionId?: string | null; conversationId?: string | null; deliveredAt?: number;
    messageId?: string; requiresAuthorization?: boolean; sendAuthorizedAt?: number; provider?: string | null; model: string | null },
  session: Pick<SessionSummary, 'id' | 'conversationId' | 'provider'> | undefined
): boolean {
  if (!session || receipt.state !== 'sent' || !receipt.deliveredSessionId || !receipt.conversationId ||
      !Number.isFinite(receipt.deliveredAt) || session.id !== receipt.deliveredSessionId ||
      session.conversationId !== receipt.conversationId) return false;
  if (receipt.provider === 'ollama' || receipt.provider === 'llamacpp' || receipt.provider === 'openrouter' || receipt.provider === 'copilot' || receipt.provider === 'gemini') {
    return session.provider?.id === receipt.provider && session.provider.model === receipt.model;
  }
  return !!receipt.messageId && (receipt.requiresAuthorization !== true || Number.isFinite(receipt.sendAuthorizedAt));
}

/** Finish tasks continue the chat; their old enqueue-time picker is not a new
 * model choice. Apply this projection to legacy queues too, preserving authored
 * fields for idempotent retries and keeping delivery/history on the same rule. */
export function browserInputModel(input: { mode: string; model: string | null; reasoningEffort: ReasoningEffort | null; nativeMode?: NativeChatMode | null }): { model: string | null; reasoningEffort: ReasoningEffort | null; nativeMode: NativeChatMode | null } {
  return input.mode === 'finish'
    ? { model: null, reasoningEffort: null, nativeMode: null }
    : { model: isSolModel(input.model) && solRetired() ? configuredChatModelRequest(input.model) : input.model, reasoningEffort: input.reasoningEffort, nativeMode: input.nativeMode ?? null };
}
