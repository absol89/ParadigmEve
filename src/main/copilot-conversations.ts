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
  if (entry && (entry.eveConversationId !== eveConversationId || entry.accountFingerprint !== fingerprint)) {
    throw new Error('COPILOT_ACCOUNT_OR_SESSION_CHANGED: this Eve chat belongs to a different Microsoft account or conversation. Start a new Eve chat.');
  }
  return entry;
}

/** Return a proven upstream id. A first send is staged durably before contacting Microsoft. */
export function beginCopilotConversation(sessionId: string, eveConversationId: string, fingerprint: string,
  allowNew = true): Promise<string | null> {
  checkScope(sessionId, eveConversationId, fingerprint);
  return serialized(async () => {
    const data = await ledger();
    const existing = findScope(data, sessionId, eveConversationId, fingerprint);
    if (existing?.state === 'pending') {
      throw new Error('COPILOT_UPSTREAM_UNCERTAIN: the first Microsoft request may have created a chat without returning its identity. Start a new Eve Copilot chat; do not replay this request.');
    }
    if (existing?.state === 'bound') return existing.upstreamConversationId!;
    if (!allowNew) throw new Error(
      'COPILOT_LEGACY_THREAD_ID_LOST: C11 did not save Microsoft conversation IDs. Start a new Eve Copilot chat for C12; the old Microsoft conversations cannot be safely joined.'
    );
    data.entries.push({ sessionId, eveConversationId, accountFingerprint: fingerprint, state: 'pending' });
    await writeDurableNow(STORE, data);
    return null;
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
