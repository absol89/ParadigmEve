/**
 * The single ownership join between ChatGPT's page model and an inbound MCP request.
 *
 * ChatGPT puts one opaque request id in both places:
 *   - HTTP `x-request-id` on the MCP request (normalised at ingress), and
 *   - `message.metadata.request_id` on the connector request in the page model.
 *
 * A host's conversation-scoped openai/session plus openai/subject metadata can extend
 * one independently proven native request to subsequent MCP calls. Unknown metadata,
 * tool names, timestamps, and foreground tabs never establish an initial owner.
 *
 * Once that exact join has been proved it is permanent. `request_id` names one ChatGPT
 * workflow, and the MCP side may keep issuing calls after the page that originally exposed the
 * id has been reloaded, compacted or closed. Expiring the join after ten minutes was the live
 * 1.8.1 bug: the same still-running request went from correctly attributed to Unattributed
 * solely because its browser evidence aged out. A proven owner therefore has no time TTL - and
 * no later observation can move or erase it either.
 *
 * A second conversation claiming a proven id is a page that is wrong about itself: a React tree
 * still mounted from the chat before it, a fresh chat whose client-side thread id has not yet
 * become the server's, an id the site reused. The answer to a page that is wrong is to refuse
 * the claimant, not to disown a request whose calls are still arriving. Disowning it was the
 * visible failure: one contradicting sighting nulled the owner for good, and from then on every
 * call under that id waited fifteen seconds for evidence that could no longer be accepted and
 * landed in Unattributed activity. First proof wins, and it keeps winning.
 */

import { readDurable, writeDurableNow, writeDurableSnapshotSoon } from '../durable.js';
import { logInfo, logWarn } from '../logger.js';
import { indexedSessions, readRecentEvents } from './store.js';

export interface RequestCorrelation {
  requestId: string;
  conversationId: string;
  /** Durable local session epoch that owned this request when the page first proved it. */
  sessionId: string;
  messageId: string;
  tool: string;
  observedAt: number;
  /** Hashed provider metadata admitted on a native-proven request. */
  providerSessionKeys?: string[];
  /** Native request anchoring a provider-derived owner, if not directly page-proven. */
  providerSessionAnchor?: string;
  providerSessionKey?: string;
}

const CORRELATIONS_STATE = 'request-correlations';
/**
 * 5 stores owners and nothing else; 6 also records that browser acknowledgements wait for
 * the snapshot, allowing startup to trust it without replaying canonical history.
 *
 * Versions 3 and 4 wrapped each row in a sticky `conflicted` flag, so a row could exist purely
 * to record that its id was unusable. Those rows say nothing this registry can act on any more:
 * read the owner out of the wrapper when one is there, and let a forgotten id be proved again
 * by exact evidence or by the recorded history reconciled below.
 */
const CORRELATIONS_STATE_VERSION = 7;

const byRequest = new Map<string, RequestCorrelation>();
const byProviderSession = new Map<string, string | null>();
const pendingProviderSessions = new Map<string, Set<string>>();
const uncommittedProviderRequests = new Set<string>();
const MAX_PROVIDER_KEYS_PER_REQUEST = 16;
const MAX_PENDING_PROVIDER_REQUESTS = 2_000;
const PROVIDER_KEY = /^[a-f0-9]{64}$/;
const listeners = new Set<(owner: RequestCorrelation) => void>();
const waiters = new Map<string, Set<() => void>>();
/**
 * Evidence grace belongs to the request, not each tool call in its workflow. All callers
 * measure their allowance from its first wait, so sequential and overlapping calls cannot
 * restart the clock. Keep the start rather than a spent flag: the recorder's longer grace
 * must remain available after a shorter identity lookup expires. This is only wait accounting,
 * never a negative ownership verdict; exact evidence always wins, even after every deadline.
 * Process-local and bounded: a restart or eviction may grant fresh grace, never an owner.
 */
const evidenceWindowStarts = new Map<string, number>();
const MAX_EVIDENCE_WINDOWS = 2_000;
let restored = false;
let restoring: Promise<void> | null = null;
let providerAdmission: Promise<unknown> = Promise.resolve();

interface PersistedCorrelations {
  version: number;
  /** Version 6 snapshots crossed the browser acknowledgement durability barrier. */
  complete?: boolean;
  entries: RequestCorrelation[];
}

function wake(requestId: string): void {
  const held = waiters.get(requestId);
  if (!held) return;
  waiters.delete(requestId);
  for (const resolve of held) resolve();
}

/** Called after a request acquires an owner, including async provider-derived proof. */
export function onRequestCorrelation(listener: (owner: RequestCorrelation) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(owner: RequestCorrelation): void {
  for (const listener of listeners) {
    try { listener({ ...owner }); }
    catch (error) { logWarn(`request correlation observer failed: ${error instanceof Error ? error.message : String(error)}`); }
  }
}

function snapshot(): PersistedCorrelations {
  return {
    version: CORRELATIONS_STATE_VERSION,
    complete: true,
    entries: [...byRequest.values()].map((owner) => ({ ...owner,
      ...(owner.providerSessionKeys ? { providerSessionKeys: [...owner.providerSessionKeys] } : {}) }))
  };
}

function persist(): void {
  writeDurableSnapshotSoon(CORRELATIONS_STATE, snapshot);
}

/**
 * Whether a persisted row still carries everything an owner needs to be restored.
 *
 * The bar is exactly what this registry answers with: a request id, the conversation that
 * proved it, the session epoch that owned it, and when. `tool` is a diagnostic label, kept so
 * a stored row can be read by a human; no caller reads it, and the header above says why it
 * could not be evidence even if one did. Demanding a nonempty one here was therefore a bar the
 * registry itself does not have - and it silently deleted the rows that need restoring most.
 *
 * A request id is published on `message.metadata.request_id` before the `api_tool` message
 * naming the tool exists, so the page proves ownership first and names the tool later. Those
 * early sightings are stored with an empty tool on purpose - the join does not use the name,
 * and waiting for it is what used to file the call under Unattributed activity. Every one of
 * them then failed this check on the next launch, so a workflow whose calls were still arriving
 * lost its proven owner to a restart: the same permanence bug the header describes, arriving
 * through the door marked valid.
 */
function validCorrelation(value: unknown): value is RequestCorrelation {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<RequestCorrelation>;
  return (
    typeof item.requestId === 'string' && item.requestId.length > 0 && item.requestId.length <= 200 &&
    typeof item.conversationId === 'string' && item.conversationId.length > 0 && item.conversationId.length <= 200 &&
    typeof item.sessionId === 'string' && /^[0-9a-z-]{8,64}$/i.test(item.sessionId) &&
    typeof item.messageId === 'string' && item.messageId.length > 0 && item.messageId.length <= 300 &&
    typeof item.tool === 'string' && item.tool.length <= 100 &&
    typeof item.observedAt === 'number' && Number.isFinite(item.observedAt) &&
    (item.providerSessionKeys === undefined || Array.isArray(item.providerSessionKeys) &&
      item.providerSessionKeys.length <= MAX_PROVIDER_KEYS_PER_REQUEST &&
      item.providerSessionKeys.every(key => typeof key === 'string' && PROVIDER_KEY.test(key))) &&
    (item.providerSessionAnchor === undefined && item.providerSessionKey === undefined ||
      typeof item.providerSessionAnchor === 'string' && item.providerSessionAnchor.length > 0 &&
      item.providerSessionAnchor.length <= 200 && typeof item.providerSessionKey === 'string' &&
      PROVIDER_KEY.test(item.providerSessionKey) && item.providerSessionKeys === undefined)
  );
}

/**
 * The owner in a persisted row, whatever shape the version that wrote it used.
 *
 * Versions 3 and 4 wrapped it as `{ requestId, value, conflicted }`, where a row with no value
 * was a sticky contradiction. Version 5 stores the owner itself. A wrapper with no usable value
 * carries no owner and is simply dropped, which is all that forgetting an old conflict takes.
 */
function storedOwner(raw: unknown): RequestCorrelation | null {
  if (!raw || typeof raw !== 'object') return null;
  let value = 'value' in (raw as Record<string, unknown>) ? (raw as { value: unknown }).value : raw;
  if (value && typeof value === 'object') {
    const candidate = { ...value } as Partial<RequestCorrelation>;
    // Invalid auxiliary aliases must not destroy otherwise valid native ownership.
    // Invalid derived owners, however, must be rejected rather than promoted to native.
    if (!candidate.providerSessionAnchor && !candidate.providerSessionKey &&
      candidate.providerSessionKeys !== undefined &&
      (!Array.isArray(candidate.providerSessionKeys) ||
        candidate.providerSessionKeys.length > MAX_PROVIDER_KEYS_PER_REQUEST ||
        !candidate.providerSessionKeys.every(key => typeof key === 'string' && PROVIDER_KEY.test(key)))) {
      delete candidate.providerSessionKeys;
    }
    value = candidate;
  }
  return validCorrelation(value) ? { ...value } : null;
}

/**
 * Files one sighting against the permanent owner of its request id.
 *
 * Live ChatGPT gives every connector request in one turn the same request_id. messageId and
 * tool identify individual calls inside that turn, so differences there are expected and change
 * nothing. Only the conversation is ownership, and only the first proof of it counts.
 *
 * The session epoch is first-proof-wins for the same conversation as well. Compact & Resume can
 * leave the old page model mounted while a newer local session epoch exists for that same old
 * conversation id, and re-observing the request from that stale page must not drag an in-flight
 * request into the newer epoch.
 */
function merge(input: RequestCorrelation): 'stored' | 'same' | 'refused' {
  const previous = byRequest.get(input.requestId);
  if (previous?.providerSessionAnchor && !input.providerSessionAnchor) {
    // A later direct page proof always outranks a provider derivation.
    byRequest.set(input.requestId, { ...input, providerSessionKeys:
      [...new Set([...(input.providerSessionKeys ?? []), previous.providerSessionKey!])].slice(0, MAX_PROVIDER_KEYS_PER_REQUEST) });
    evidenceWindowStarts.delete(input.requestId);
    wake(input.requestId);
    return 'stored';
  }
  if (!previous) {
    byRequest.set(input.requestId, { ...input });
    if (!input.providerSessionAnchor) evidenceWindowStarts.delete(input.requestId);
    if (!input.providerSessionAnchor || !uncommittedProviderRequests.has(input.requestId)) wake(input.requestId);
    return 'stored';
  }

  // Refused, and nothing else: the entry does not change and no waiter is woken, because a
  // claim this registry does not believe is not an answer for anybody waiting on the id.
  if (previous.conversationId !== input.conversationId) return 'refused';

  if (input.observedAt > previous.observedAt) {
    previous.observedAt = input.observedAt;
  }
  return 'same';
}

/**
 * Restores request ownership before the bridge starts accepting page/MCP traffic.
 *
 * 1.8.2 persists this index directly. On the first 1.8.2 launch there is no index yet, so
 * rebuild it once from already-recorded request_id-attributed tool calls. Those records are
 * themselves the result of the exact page↔HTTP join, and let an old still-running workflow
 * remain owned across the upgrade even if its original tab is already gone.
 */
export async function restoreRequestCorrelations(): Promise<void> {
  if (restored) return;
  if (restoring) return restoring;
  restoring = restoreRequestCorrelationsOnce();
  try {
    await restoring;
    restored = true;
  } finally {
    restoring = null;
  }
}

async function restoreRequestCorrelationsOnce(): Promise<void> {

  const saved = await readDurable<PersistedCorrelations>(CORRELATIONS_STATE);
  let loaded = false;
  const complete = (saved?.version === 6 || saved?.version === CORRELATIONS_STATE_VERSION) && saved.complete === true &&
    Array.isArray(saved.entries) && saved.entries.every((raw) => storedOwner(raw) !== null);
  if (saved && saved.version >= 3 && saved.version <= CORRELATIONS_STATE_VERSION && Array.isArray(saved.entries)) {
    for (const raw of saved.entries) {
      const owner = storedOwner(raw);
      if (!owner) continue;
      merge(owner);
      loaded = true;
    }
    for (const owner of byRequest.values()) if (!owner.providerSessionAnchor) indexProviderOwner(owner);
  }

  // Version 6 is committed before the browser receives correlation confirmation. It is the
  // complete owner ledger, so replaying every canonical message shard would add no evidence.
  // Older snapshots were debounced and require one migration scan to close their crash window.
  if (complete) return;

  // The durable index is a debounced snapshot, while attributed tool-call JSONL is appended
  // independently. A crash can therefore leave a perfectly valid *nonempty* snapshot that is
  // merely behind the session history. Treat the snapshot as a fast baseline, not as proof that
  // history has nothing newer. Reconcile the durable request-id facts on every restore; merge()
  // is idempotent for the same conversation and still makes contradictions sticky.
  let sessions;
  try {
    sessions = await indexedSessions();
  } catch (error) {
    // A valid direct snapshot can be restored before the session store is initialized (some
    // tests and narrowly scoped consumers do exactly that). In the real app the store is ready
    // before this function runs, so stale-snapshot reconciliation still happens there. With no
    // usable snapshot, however, history is the only recovery source and the initialization
    // error must remain visible rather than silently losing ownership.
    if (loaded) return;
    throw error;
  }
  // Oldest first. History is the one source that can disagree with itself here, because it
  // replays proofs this process did not watch happen, and the owner is whichever proof came
  // first. Sessions arrive newest-first, which would have made it whichever one came last.
  for (const session of sessions.slice(0, 100).reverse()) {
    // The persisted index is the baseline. Reconcile only a bounded newest crash window;
    // parsing every historical JSONL on every launch made startup proportional to years of
    // recorded work and could freeze the main process for a minute before the UI appeared.
    for (const event of await readRecentEvents(session.id, 1024, {
      kinds: ['tool_call'],
      maxBytes: 512 * 1024
    })) {
      if (event.kind !== 'tool_call') continue;
      const call = event.call;
      if (call.attributionMethod !== 'request_id' || call.providerSessionAnchor || !call.requestId || !call.conversationId) continue;
      merge({
        requestId: call.requestId,
        conversationId: call.conversationId,
        sessionId: session.id,
        messageId: `stored:${call.callId}`,
        tool: call.tool,
        observedAt: event.time
      });
    }
  }
  // Also when the snapshot on disk is an older version that held nothing usable: rewriting it
  // is what actually removes its conflict rows, and leaving them there would make every
  // later launch re-read a verdict this registry no longer has.
  // Publish the migration boundary before startup admits browser/MCP traffic. Every later new
  // owner crosses the same barrier in commitRequestCorrelations().
  await writeDurableNow(CORRELATIONS_STATE, snapshot());
}

/**
 * Durable browser-ack boundary for newly proved request owners.
 *
 * The synchronous registry remains immediately readable by in-flight MCP calls, while the
 * browser waits for this exact snapshot before retiring its correlation evidence. This removes
 * the crash window that previously forced every startup to rescan canonical session history.
 */
export async function commitRequestCorrelations(): Promise<void> {
  await writeDurableNow(CORRELATIONS_STATE, snapshot());
}

/**
 * Adds page evidence. `request_id` is a turn/workflow ownership key, not a per-tool-call id:
 * one ChatGPT turn can legitimately report several message ids/tools under the same key.
 * Re-reporting that key from the same conversation is therefore idempotent, and reporting it
 * from a different one is refused: the owner an id already has is the owner it keeps.
 */
export function observeRequestCorrelation(input: RequestCorrelation): 'stored' | 'same' | 'refused' {
  return observeRequestCorrelations([input])[0]!;
}

/**
 * Adds one page evidence batch while snapshotting the durable registry at most once.
 *
 * Fiber commonly reports several connector calls from one turn together. Feeding them through
 * the single-item API one by one cloned the complete retained-owner registry after every new
 * request id, although `writeDurableSoon()` could only keep the newest pending snapshot. Merge
 * the complete synchronous batch first, then queue exactly one snapshot. Individual callers
 * keep the API above, so the durable queue boundary stays synchronous everywhere.
 */
export function observeRequestCorrelations(
  inputs: readonly RequestCorrelation[]
): Array<'stored' | 'same' | 'refused'> {
  let changed = false;
  const results = inputs.map((input) => {
    const previousObservedAt = byRequest.get(input.requestId)?.observedAt;
    const result = merge(input);
    const owner = byRequest.get(input.requestId);
    if (result !== 'refused' && owner && !owner.providerSessionAnchor) {
      if (learnProviderKeys(owner)) changed = true;
      indexProviderOwner(owner);
    }
    // A same-owner observation can still advance the durable diagnostic timestamp. Persist that
    // too; a refusal changes nothing and therefore writes nothing.
    if (result === 'stored' || (result === 'same' && previousObservedAt !== undefined && input.observedAt > previousObservedAt)) {
      changed = true;
    }
    return result;
  });
  if (changed) persist();
  const notified = new Set<string>();
  for (const [index, input] of inputs.entries()) {
    if (results[index] === 'refused' || notified.has(input.requestId)) continue;
    notified.add(input.requestId);
    const owner = byRequest.get(input.requestId);
    if (!owner) continue;
    if (results[index] === 'stored') publish(owner);
    if (!owner.providerSessionAnchor) for (const key of owner.providerSessionKeys ?? []) publishProviderRequests(key);
  }
  return results;
}

/** Look up request ownership; a direct lookup excludes provider-session derivations. */
export function requestCorrelation(
  requestId: string | null | undefined, options: { directOnly?: boolean } = {}
): RequestCorrelation | null {
  if (!requestId) return null;
  const held = byRequest.get(requestId);
  if (held?.providerSessionAnchor) {
    if (options.directOnly || uncommittedProviderRequests.has(requestId)) return null;
    const anchor = byRequest.get(held.providerSessionAnchor);
    const indexed = byProviderSession.get(held.providerSessionKey!);
    const owner = indexed ? byRequest.get(indexed) : null;
    if (!anchor || anchor.providerSessionAnchor || !owner || owner.providerSessionAnchor ||
      anchor.sessionId !== held.sessionId || anchor.conversationId !== held.conversationId ||
      owner.sessionId !== held.sessionId || owner.conversationId !== held.conversationId ||
      !anchor.providerSessionKeys?.includes(held.providerSessionKey!)) return null;
  }
  return held ? { ...held, ...(held.providerSessionKeys ? { providerSessionKeys: [...held.providerSessionKeys] } : {}) } : null;
}

/** A provider alias is useful only while it identifies exactly one native owner. */
function indexProviderOwner(owner: RequestCorrelation): void {
  // Eve retains every proven request indefinitely; never import upstream's
  // 50,000-row eviction cap here, even for the provider alias index.
  for (const key of owner.providerSessionKeys ?? []) {
    const priorRequestId = byProviderSession.get(key);
    if (priorRequestId === null) continue; // Permanent conflict until a fresh setup ledger.
    const prior = priorRequestId ? byRequest.get(priorRequestId) : null;
    if (prior && (prior.conversationId !== owner.conversationId || prior.sessionId !== owner.sessionId)) {
      byProviderSession.set(key, null);
      logWarn(`provider session binding refused: conflicting native owners for ${key.slice(0, 16)}`);
    } else {
      byProviderSession.set(key, owner.requestId);
      if (priorRequestId === undefined) logInfo(`provider session proof bound ${key.slice(0, 16)} to native request ${owner.requestId}`);
    }
  }
}

function learnProviderKeys(owner: RequestCorrelation): boolean {
  const keys = new Set(owner.providerSessionKeys ?? []);
  const before = keys.size;
  for (const key of pendingProviderSessions.get(owner.requestId) ?? []) {
    if (keys.size < MAX_PROVIDER_KEYS_PER_REQUEST) keys.add(key);
  }
  if (keys.size === before) return false;
  owner.providerSessionKeys = [...keys];
  return true;
}

/**
 * Admission is serialized across concurrent connector requests. A native request first
 * teaches us its host metadata; later requests with the same metadata may inherit that
 * exact owner after a durable write. Unknown metadata cannot choose any conversation.
 */
export function observeProviderSessionRequest(requestId: string, providerKey: string): Promise<'known' | 'unbound' | 'refused'> {
  if (!requestId || requestId.length > 200 || !PROVIDER_KEY.test(providerKey)) return Promise.resolve('unbound');
  const direct = byRequest.get(requestId);
  if (direct && !direct.providerSessionAnchor && direct.providerSessionKeys?.includes(providerKey)) return Promise.resolve('known');
  const work = providerAdmission.then(() => observeProviderSessionRequestNow(requestId, providerKey));
  providerAdmission = work.catch(() => undefined);
  return work;
}

async function observeProviderSessionRequestNow(requestId: string, providerKey: string): Promise<'known' | 'unbound' | 'refused'> {
  const candidates = pendingProviderSessions.get(requestId) ?? new Set<string>();
  const alreadyObserved = candidates.has(providerKey);
  if (candidates.size < MAX_PROVIDER_KEYS_PER_REQUEST) candidates.add(providerKey);
  pendingProviderSessions.delete(requestId);
  pendingProviderSessions.set(requestId, candidates);
  while (pendingProviderSessions.size > MAX_PENDING_PROVIDER_REQUESTS) {
    pendingProviderSessions.delete(pendingProviderSessions.keys().next().value!);
  }
  const direct = byRequest.get(requestId);
  if (direct && !direct.providerSessionAnchor) {
    if (learnProviderKeys(direct)) {
      indexProviderOwner(direct);
      await commitRequestCorrelations();
      publishProviderRequests(providerKey);
    }
    return 'known';
  }
  const anchorRequestId = byProviderSession.get(providerKey);
  const anchor = anchorRequestId ? byRequest.get(anchorRequestId) : undefined;
  if (!anchor || anchor.providerSessionAnchor) return anchorRequestId === null ? 'refused' : 'unbound';
  if (direct && (direct.sessionId !== anchor.sessionId || direct.conversationId !== anchor.conversationId)) {
    if (!alreadyObserved) logWarn(`provider session refused for ${requestId}: native request owner disagrees with anchor`);
    return 'refused';
  }
  if (!direct) {
    const { providerSessionKeys: _keys, ...proof } = anchor;
    const derived: RequestCorrelation = { ...proof, requestId, observedAt: Date.now(),
      providerSessionAnchor: anchor.requestId, providerSessionKey: providerKey };
    uncommittedProviderRequests.add(requestId);
    merge(derived);
    const installed = byRequest.get(requestId);
    try {
      await commitRequestCorrelations();
    } catch (error) {
      if (byRequest.get(requestId) === installed) byRequest.delete(requestId);
      persist();
      throw error;
    } finally {
      uncommittedProviderRequests.delete(requestId);
    }
    const current = byRequest.get(requestId);
    const latestAnchorId = byProviderSession.get(providerKey);
    const latestAnchor = latestAnchorId ? byRequest.get(latestAnchorId) : undefined;
    if (!latestAnchor || latestAnchor.sessionId !== anchor.sessionId || latestAnchor.conversationId !== anchor.conversationId) {
      wake(requestId);
      return 'refused';
    }
    if (current !== installed) {
      wake(requestId);
      return current?.sessionId === anchor.sessionId && current?.conversationId === anchor.conversationId ? 'known' : 'refused';
    }
    wake(requestId);
    publish(derived);
    logInfo(`provider session request ${requestId} attributed to ${derived.conversationId} via native request ${anchor.requestId}`);
  }
  return 'known';
}

function publishProviderRequests(providerKey: string): void {
  if (!byProviderSession.get(providerKey)) return;
  for (const [requestId, keys] of pendingProviderSessions) {
    if (!keys.has(providerKey) || byRequest.has(requestId)) continue;
    void observeProviderSessionRequest(requestId, providerKey).catch(error =>
      logWarn(`provider session correlation could not commit: ${error instanceof Error ? error.message : String(error)}`));
  }
}

/**
 * Waits only for this exact id. Late Fiber evidence is allowed; no other request or page
 * state can wake this into a successful ownership decision.
 */
export async function awaitRequestCorrelation(requestId: string | null | undefined, timeoutMs: number,
  options: { directOnly?: boolean } = {}): Promise<RequestCorrelation | null> {
  if (!requestId) return null;
  const immediate = requestCorrelation(requestId, options);
  if (immediate || timeoutMs <= 0) return immediate;

  const now = performance.now();
  const startedAt = evidenceWindowStarts.get(requestId) ?? now;
  if (!evidenceWindowStarts.has(requestId)) {
    evidenceWindowStarts.set(requestId, startedAt);
    if (evidenceWindowStarts.size > MAX_EVIDENCE_WINDOWS) {
      evidenceWindowStarts.delete(evidenceWindowStarts.keys().next().value!);
    }
  }
  const deadline = startedAt + timeoutMs;
  while (true) {
    const remainingMs = deadline - performance.now();
    if (remainingMs <= 0) return null;
    let timer: NodeJS.Timeout | null = null;
    await new Promise<void>((resolve) => {
      const set = waiters.get(requestId) ?? new Set<() => void>();
      set.add(resolve);
      waiters.set(requestId, set);
      timer = setTimeout(() => {
        set.delete(resolve);
        if (set.size === 0 && waiters.get(requestId) === set) waiters.delete(requestId);
        resolve();
      }, remainingMs);
      timer.unref?.();
    });
    if (timer) clearTimeout(timer);
    if (options.directOnly && performance.now() > deadline) return null;
    const proof = requestCorrelation(requestId, options);
    // A provider alias can wake the registry, but a direct-only caller must
    // keep waiting within the original deadline for the very same request.
    if (proof || !options.directOnly) return proof;
  }
}

/** A conversation being closed cannot invalidate an already issued request. */
export function resetCorrelationRegistryForTests(): void {
  byRequest.clear();
  byProviderSession.clear();
  pendingProviderSessions.clear();
  uncommittedProviderRequests.clear();
  providerAdmission = Promise.resolve();
  evidenceWindowStarts.clear();
  restored = false;
  restoring = null;
  for (const requestId of [...waiters.keys()]) wake(requestId);
}
