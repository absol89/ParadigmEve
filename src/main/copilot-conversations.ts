/**
 * One durable owner for Microsoft Copilot's upstream conversation identity.
 *
 * The Eve session/conversation ID and the Microsoft conversation ID are never
 * interchangeable. A request with an unknown outcome must not silently start
 * another Microsoft thread on the next turn.
 */
import { durableStoreReady, readDurableStrict, writeDurableNow } from './durable.js';

const STORE = 'copilot-conversations';
const ACCOUNT = /^[a-f0-9]{64}$/;
const MS_CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Entry = {
  sessionId: string;
  eveConversationId: string;
  accountFingerprint: string;
  /** An attempted first send is ambiguous until its response ID is durably saved. */
  state: 'pending' | 'bound';
  upstreamConversationId?: string;
  /** The newest Eve input whose dispatch was attempted: delivered, or ambiguous and never replayed. */
  sentThroughInputId?: string;
};
type Ledger = { version: 1; entries: Entry[] };
let queue: Promise<unknown> = Promise.resolve();

function serialized<T>(work: () => Promise<T>): Promise<T> {
  const current = queue.then(work);
  queue = current.catch(() => undefined);
  return current;
}

function checkScope(sessionId: string, eveConversationId: string, fingerprint: string): void {
  if (!sessionId || sessionId.length > 200 || !eveConversationId || eveConversationId.length > 200 ||
      !ACCOUNT.test(fingerprint)) throw new Error('COPILOT_IDENTITY_UNVERIFIED: missing session or Microsoft account identity.');
  if (!durableStoreReady()) throw new Error('COPILOT_IDENTITY_STORE_UNAVAILABLE: cannot safely retain an upstream chat.');
}

async function ledger(): Promise<Ledger> {
  const raw: unknown = await readDurableStrict(STORE);
  if (raw === null) return { version: 1, entries: [] };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('COPILOT_IDENTITY_LEDGER_INVALID');
  const value = raw as Partial<Ledger>;
  if (value.version !== 1 || !Array.isArray(value.entries) || value.entries.length > 100_000) {
    throw new Error('COPILOT_IDENTITY_LEDGER_INVALID');
  }
  const seen = new Set<string>();
  const owned = new Set<string>();
  for (const item of value.entries) {
    if (!item || typeof item.sessionId !== 'string' || !item.sessionId || item.sessionId.length > 200 ||
        typeof item.eveConversationId !== 'string' || !item.eveConversationId || item.eveConversationId.length > 200 ||
        !ACCOUNT.test(item.accountFingerprint) || !['pending', 'bound'].includes(item.state) ||
        (item.state === 'bound' && (!item.upstreamConversationId || !MS_CONVERSATION.test(item.upstreamConversationId))) ||
        (item.state === 'pending' && item.upstreamConversationId !== undefined) ||
        (item.sentThroughInputId !== undefined && (typeof item.sentThroughInputId !== 'string' || !item.sentThroughInputId || item.sentThroughInputId.length > 200)) ||
        seen.has(item.sessionId)) throw new Error('COPILOT_IDENTITY_LEDGER_INVALID');
    seen.add(item.sessionId);
    if (item.upstreamConversationId) {
      const scope = item.accountFingerprint + ':' + item.upstreamConversationId.toLowerCase();
      if (owned.has(scope)) throw new Error('COPILOT_IDENTITY_LEDGER_INVALID: Microsoft chat has multiple Eve owners.');
      owned.add(scope);
    }
  }
  return { version: 1, entries: value.entries };
}

function findScope(data: Ledger, sessionId: string, eveConversationId: string, fingerprint: string): Entry | undefined {
  const entry = data.entries.find(row => row.sessionId === sessionId);
  if (entry?.accountFingerprint !== undefined && entry.accountFingerprint !== fingerprint) {
    throw new Error('COPILOT_ACCOUNT_OR_SESSION_CHANGED: this Eve chat is bound to the original Microsoft account. No message was sent. Sign back into that account through Eve\'s Copilot Edge sign-in to resume here; start a new Eve chat only if changing accounts intentionally.');
  }
  if (entry && entry.eveConversationId !== eveConversationId) {
    throw new Error('COPILOT_ACCOUNT_OR_SESSION_CHANGED: this Eve session is bound to a different conversation. No message was sent; open its original Eve chat or start a new one.');
  }
  return entry;
}

/**
 * Return what is proven about this chat's Microsoft thread, without staging anything. The durable
 * session owns the thread: when a provider switch or Compact & Resume rebinds that session, both
 * frontends are in its own `chatIds` lineage, so the entry follows it. Anything else stays refused.
 */
export function resolveCopilotConversation(sessionId: string, eveConversationId: string, fingerprint: string,
  chatIds: readonly string[], allowNew = true, verifiedAliases: readonly string[] = []
): Promise<{ upstreamId: string | null; sentThroughInputId: string | null; accountFingerprint: string }> {
  checkScope(sessionId, eveConversationId, fingerprint);
  if (verifiedAliases.length > 4 || verifiedAliases.some(alias => !ACCOUNT.test(alias))) {
    throw new Error('COPILOT_IDENTITY_UNVERIFIED: invalid gateway account aliases.');
  }
  return serialized(async () => {
    const data = await ledger();
    const existing = data.entries.find(row => row.sessionId === sessionId);
    // Only aliases proven by this installation's authenticated gateway can
    // recover the old OAuth-anchor tenant fingerprint. Keep the durable owner
    // unchanged; every later dispatch uses its original scoped fingerprint.
    const effectiveFingerprint = existing && verifiedAliases.includes(existing.accountFingerprint)
      ? existing.accountFingerprint : fingerprint;
    if (existing && existing.accountFingerprint === effectiveFingerprint && existing.eveConversationId !== eveConversationId &&
        chatIds.includes(existing.eveConversationId) && chatIds.includes(eveConversationId)) {
      existing.eveConversationId = eveConversationId;
      await writeDurableNow(STORE, data);
    }
    findScope(data, sessionId, eveConversationId, effectiveFingerprint);
    if (existing?.state === 'pending') {
      throw new Error('COPILOT_UPSTREAM_UNCERTAIN: the first Microsoft request may have created a chat without returning its identity. Start a new Eve Copilot chat; do not replay this request.');
    }
    if (existing?.state === 'bound') {
      return { upstreamId: existing.upstreamConversationId!, sentThroughInputId: existing.sentThroughInputId ?? null,
        accountFingerprint: effectiveFingerprint };
    }
    if (!allowNew) throw new Error(
      'COPILOT_LEGACY_THREAD_ID_LOST: C11 did not save Microsoft conversation IDs. Start a new Eve Copilot chat for C12; the old Microsoft conversations cannot be safely joined.'
    );
    return { upstreamId: null, sentThroughInputId: null, accountFingerprint: effectiveFingerprint };
  });
}

export interface CopilotSendStage { created: boolean; previousInputId: string | undefined; inputId: string }

/** The durable barrier immediately before dispatch: from here this input counts as sent unless proven otherwise. */
export function stageCopilotSend(sessionId: string, eveConversationId: string, fingerprint: string, inputId: string): Promise<CopilotSendStage> {
  checkScope(sessionId, eveConversationId, fingerprint);
  return serialized(async () => {
    const data = await ledger();
    const existing = findScope(data, sessionId, eveConversationId, fingerprint);
    const stage = { created: !existing, previousInputId: existing?.sentThroughInputId, inputId };
    if (existing) existing.sentThroughInputId = inputId;
    else data.entries.push({ sessionId, eveConversationId, accountFingerprint: fingerprint, state: 'pending', sentThroughInputId: inputId });
    await writeDurableNow(STORE, data);
    return stage;
  });
}

/** Undo a stage only on proof the request never went upstream. Ambiguous sends stay fenced. */
export function unstageCopilotSend(sessionId: string, eveConversationId: string, fingerprint: string, stage: CopilotSendStage): Promise<void> {
  checkScope(sessionId, eveConversationId, fingerprint);
  return serialized(async () => {
    const data = await ledger();
    const current = findScope(data, sessionId, eveConversationId, fingerprint);
    if (!current) return;
    // A proven refusal can undo only its own attempt. Never erase a newer
    // boundary even if a future caller bypasses the normal per-session queue.
    if (current.sentThroughInputId !== stage.inputId) {
      throw new Error('COPILOT_DISPATCH_BOUNDARY_CHANGED: another input has been staged; no rollback.');
    }
    if (stage.created) data.entries.splice(data.entries.indexOf(current), 1);
    else if (stage.previousInputId === undefined) delete current.sentThroughInputId;
    else current.sentThroughInputId = stage.previousInputId;
    await writeDurableNow(STORE, data);
  });
}

/** Commit the returned Microsoft id before the local tool loop may execute another call. */
export function bindCopilotConversation(sessionId: string, eveConversationId: string, fingerprint: string,
  requestedId: string | null, returnedId: string): Promise<void> {
  checkScope(sessionId, eveConversationId, fingerprint);
  if (!MS_CONVERSATION.test(returnedId)) throw new Error('COPILOT_UPSTREAM_ID_MISSING: gateway did not return a valid Microsoft conversation id.');
  return serialized(async () => {
    const data = await ledger();
    const current = findScope(data, sessionId, eveConversationId, fingerprint);
    if (!current) throw new Error('COPILOT_UPSTREAM_ID_UNSTAGED: no Eve owner for this Microsoft chat.');
    if (current.state === 'bound') {
      if (requestedId !== current.upstreamConversationId || returnedId !== current.upstreamConversationId) {
        throw new Error('COPILOT_UPSTREAM_ID_CHANGED: gateway replaced an established Microsoft conversation.');
      }
      return;
    }
    if (requestedId !== null) throw new Error('COPILOT_UPSTREAM_ID_CHANGED: unknown Microsoft conversation.');
    const clash = data.entries.some(entry =>
      entry !== current && entry.accountFingerprint === fingerprint &&
      entry.upstreamConversationId?.toLowerCase() === returnedId.toLowerCase());
    if (clash) throw new Error('COPILOT_UPSTREAM_OWNER_CONFLICT: Microsoft chat already belongs to another Eve session.');
    current.state = 'bound';
    current.upstreamConversationId = returnedId;
    await writeDurableNow(STORE, data);
  });
}

/** A failed tool turn must not erase or replace an existing Microsoft identity. */
export function copilotConversationForTests(sessionId: string): Promise<Entry | null> {
  return serialized(async () => (await ledger()).entries.find(row => row.sessionId === sessionId) ?? null);
}
