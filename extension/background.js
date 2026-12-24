/**
 * Service worker: the only part of the extension that talks to the app.
 *
 * The pairing token lives here and in chrome.storage.local, never in a content
 * script and never in the page. A content script that were somehow compromised can
 * ask this worker to post observations about the page it is already reading; it
 * cannot read the token, cannot reach the app on its own (the app refuses a
 * https://chatgpt.com origin), and there is no message that makes the app touch a
 * file, run a command or change a permission.
 *
 * Discovery is a scan of five fixed loopback ports for a /hello that identifies the
 * app. Nothing is broadcast and nothing listens.
 *
 * This worker also owns the observation journal. A content script lives only as long as
 * its page: a reload, a navigation or a crash takes its memory with it, and ChatGPT
 * virtualises old turns, so what is gone is often gone for good. So a content script
 * hands an observation over immediately and the durable copy lives here, in
 * chrome.storage.session — which survives this worker being shut down (Chrome does that
 * after seconds of idling) and dies with the browser, which is the right lifetime for a
 * record the app has not accepted yet.
 */

const PORTS = [18765, 18766, 18767, 18768, 18769];
const HELLO_TIMEOUT_MS = 1200;
const REQUEST_TIMEOUT_MS = 10_000;
/** Short page-owned failure codes, never arbitrary prompt, card or provider text. */
const INPUT_FAILURE_DETAIL = /^[a-z][a-z0-9 _-]{0,79}$/;
/**
 * The deadline for the one route that waits on a model rather than on the app's own state.
 *
 * Every other request this worker makes is answered from something the app already has, so the
 * ordinary ten seconds is a generous ceiling for it. `/goal/open` is different: it holds the
 * connection open for a whole OpenRouter completion, which the app itself allows 180s for. A
 * shorter deadline here does not cancel that work — the app keeps going and the account is
 * still billed for the answer — it only guarantees nobody is left to receive it.
 *
 * So this sits above the app's own timeout on purpose. Whichever way the request ends, the
 * app's error handling is the half that gets to say why.
 */
const MODEL_REQUEST_TIMEOUT_MS = 190_000;

/** The reason a deadline aborts with, so it is a fact the caller can act on rather than prose. */
const TIMED_OUT = 'the app took too long to answer';
/** Bumped only when the request/response shape changes; the app compares it. */
const BRIDGE_PROTOCOL = 15;
const BRIDGE_PRODUCT = 'paradigmeve';

/**
 * Journal caps. The byte figure is what actually matters — chrome.storage.session has a
 * ten-megabyte budget for the whole extension — and the count keeps a pathological run
 * of tiny events from making every write expensive.
 */
const MAX_JOURNAL = 4000;
const MAX_JOURNAL_BYTES = 4 * 1024 * 1024;
const BATCH = 100;
const RETRY_ALARM = 'clf-bridge-drain';
/**
 * How long the worker sleeps between maintenance passes, in minutes.
 *
 * Thirty seconds, because thirty seconds is the floor. Chrome fires an alarm at most twice a
 * minute and clamps anything shorter in a packed extension — an unpacked development copy is
 * exempt, which is the trap: 0.25 works on this machine and silently becomes 0.5 for everybody
 * who installs a release.
 *
 * So this is a sleeping-service-worker fallback with an honest bound, not a fast path. The app
 * arms a repair fifteen to sixty seconds into an unattributed incident, depending on how many
 * chats are still suspect; the browser sees it on the next pass, which is up to thirty seconds
 * later. Anything better would need a keepalive, an offscreen document or a second timer
 * framework to beat a browser API floor, and a broken turn is not worth that.
 *
 * That floor is also why one pass collects *every* repair now due rather than one: the app can
 * decide three at the same instant, and handing them out one per pass would spread three
 * reloads across a minute and a half for no reason anybody chose.
 *
 * A one-shot re-armed at the end of every pass, rather than `periodInMinutes`: a period may not
 * go below a minute at all, and that periodic form was why a repair armed at T+20 could wait
 * until T+75.
 */
const RETRY_PERIOD_MIN = 0.5;
let retryAlarmScheduled = false;

let port = null;
let token = null;
let loaded = false;
/**
 * The one `load()` in flight, shared by everything that has to wait for it.
 *
 * `loaded` alone is not a guard, because it is only set after two awaited storage reads.
 * Chrome stops this worker after seconds of idling, so the cold path is the normal path:
 * two tabs report at the same moment, both see `loaded === false`, and both walk the whole
 * of load(). The first finishes, its handler enqueues an observation and persists it — and
 * then the second finishes and assigns the journal it read *before* that write straight
 * over the global. The entry the first handler already answered `ok` for is gone, and
 * nothing anywhere reports a loss, because as far as both halves are concerned each did
 * its job. Serialising initialisation is the whole fix: after this, the second caller
 * awaits the same promise and never re-reads.
 */
let loading = null;

/**
 * Set when the user disconnected on purpose, and cleared only when they connect again.
 *
 * Without it, "Disconnect" cleared the token and the very next `/hello` handed this
 * browser a new one — a button whose effect lasted until the next poll, roughly two
 * seconds. Auto-provisioning is right for a browser that has never connected and wrong
 * for one that was told to stop, and only this flag can tell those two apart.
 */
let disconnected = false;
/**
 * Monotonic user connection intent for this worker lifetime.
 *
 * `/pair` is an async mint. A user can press Disconnect after that request has left but
 * before its response arrives; without an intent fence the old response writes its token and
 * clears `disconnected`, undoing the newer click. Worker restart needs no persisted generation
 * because an in-flight fetch cannot survive it; the persisted `disconnected` flag is the
 * cross-worker authority.
 */
let connectionEpoch = 0;

/**
 * The `/pair` in flight, shared by everything that wants a token.
 *
 * Several tabs coming back at once all find no token and all call `/pair`. Each call
 * mints a fresh credential and invalidates the one before it, so the tabs rotate each
 * other's tokens: every request 401s, drops its token, and provisions again. One promise
 * means one credential no matter how many callers arrive together.
 */
let pairing = null;
let pairingEpoch = -1;
let pairingReconnect = false;
/** Most recent pairing failure, for the popup. Process-local and never a credential. */
let pairingError = null;

/**
 * When the app was last confirmed to be on `port`, and how long that is believed for.
 *
 * `discover()` used to run a `/hello` before every authenticated request, which doubled
 * the bridge traffic of an already-chatty poll and, with several tabs open, could spend
 * the 900/min budget on nothing but asking whether the app was still there. A failed
 * request re-checks immediately, so nothing is lost by believing a recent answer.
 */
let portCheckedAt = 0;
let portCompatible = null;
let appVersion = null;
let appProtocol = null;
const PORT_TRUST_MS = 30_000;

/**
 * Observations accepted from content scripts but not yet accepted by the app.
 *
 * Each entry carries the conversation it was observed in, captured at that moment.
 * Flushing groups by that field rather than labelling a whole batch with whatever
 * conversation happens to be current — a tab that moves from chat A to chat B while the
 * app is unreachable would otherwise file A's messages into B's history.
 */
let journal = [];
/** Two transport slots, with one in-flight batch per conversation. The journal owns custody. */
const JOURNAL_CONCURRENCY = 2;
const journalWorkers = new Set();
const journalInFlight = new Map();
const journalFailed = new Set();
const journalServed = new Set();
const journalPreferences = new Set();

/**
 * What the last /events delivery did, kept only so the popup can show it.
 *
 * Nothing in the transport reads this. It exists because "is my chat actually reaching
 * the app?" was previously answerable only by reading the app's log, and a popup that
 * cannot answer it is a popup that gets replaced by guesswork.
 */
let delivery = { at: 0, ok: null, events: 0, total: 0, conversationId: null, status: 0, error: null };
/** Idempotent conversation-close deliveries awaiting an app ACK. */
let closeOutbox = [];
let closing = false;
/**
 * Command acknowledgements accepted from a content script but not yet accepted by the app.
 *
 * A fresh ChatGPT page is allowed to disappear immediately after it tells this worker that
 * its bootstrap was sent. Keeping that result only in the page, or only in the request that
 * happens to be in flight, creates a classic lost-final-ACK window: the app may commit the
 * command and the HTTP response may still be lost, after which the page is gone and nobody
 * retries. This outbox is worker-owned and storage.session-backed for exactly the same reason
 * as the observation journal. The wire payload is intentionally the existing /commands/ack
 * body unchanged; durability is a transport concern, not a protocol fork.
 */
let commandAckOutbox = [];
let ackingCommands = false;

/**
 * Which ChatGPT conversation each browser tab currently represents.
 *
 * Conversation lifetime is a browser-level fact, not a document-level one. A content
 * script dies on reload and `pagehide` fires even though the tab and conversation are
 * still alive; with two tabs on one chat, either document can disappear while the other
 * remains. Keeping this in the service worker lets a tab reload without closing the
 * app-side session and lets `/closed` mean the last live tab really left.
 *
 * Persisted in storage.session because Chrome routinely stops this worker while tabs stay
 * open. `chrome.tabs.onRemoved` wakes it again and can then retire the right conversation.
 */
let tabConversations = {};
/** Browser-supplied document owner for each tab, plus bounded retired owners. */
let tabDocuments = {};
/**
 * Documents that registered with this exact service-worker generation.
 *
 * `tabDocuments` is intentionally storage.session-backed so ordinary worker sleep does not lose
 * browser ownership. Reinstall recovery needs the opposite property: persisted ownership from a
 * worker that Chrome has not actually replaced must never prove that the newly installed
 * Companion is live. This map is therefore process-local only. A worker restart clears it and a
 * live content document has to cross `register_document` again before recovery can be declared.
 */
const currentWorkerDocuments = new Map();
/**
 * Exact tabs this worker has already force-reloaded because neither its old recorder nor a fresh
 * script injection could run. One reload per worker generation is enough: a successful new
 * document registration clears the latch, while repeated maintenance passes cannot reload-loop a
 * page that Windows/Chrome still refuses to materialize with the display off.
 */
const recoveryReloadedTabs = new Set();
/** Stable bridge reconnect offers this worker generation has already completed in-place. */
const attributionReconnectTokens = new Set();
const ATTRIBUTION_RECONNECT_MEMORY = 200;
/** Highest same-document SPA navigation generation accepted for each tab. */
let tabEpochs = {};
let retiredDocuments = {};
/** Durable terminal lease; cleared only when a different browser document speaks. */
let terminalDocuments = {};

/**
 * Command ids this browser has already delivered.
 *
 * Fresh worker/resume commands are app-opened; revivals are routed here after a fresh tab scan.
 * This latch stays because a marked page that reloads must not type the same bootstrap into a
 * second conversation.
 */
let settled = [];
/**
 * Existing-chat revivals that a content document saw while the target chat was not yet safe for
 * another user message. Marker + conversation only: the prime's actual text stays exclusively in
 * the app-side durable command/broker state until a submit-ready page redeems it.
 *
 * Unlike the observation journal this lives in storage.local. A browser restart clears
 * storage.session, and "browser closed while the worker's final answer is still settling" is a
 * normal wait, not permission to lose the wake request. Stale markers are harmless because the
 * bridge redeem is still the authority fence and rejects commands that no longer exist.
 */
let deferredRevivals = [];
// Opening custody is durable independently of a page receipt. Only the app's next outbox
// publication retires an input id; navigation, user-close and MV3 suspension do not.
let inputOpenings = {};
// Stop uses the existing command's absolute lifetime, including across browser restart.
// An elected/loading/user-closed tab never gives that command another opening attempt.
let stopOpenings = {};
/** One in-flight same-tab offer per deferred command in this MV3 worker lifetime. */
const deferredRevivalOffers = new Map();
/** App says an active agent/recovery episode still needs the maintenance cadence. */
let recoveryMonitoring = false;
/** Tabs whose normal auto-discard policy this extension changed for a live agent conversation. */
let discardProtectedTabs = {};

function load() {
  if (loaded) return Promise.resolve();
  if (!loading) {
    loading = loadOnce().finally(() => {
      // Only ever cleared after loadOnce() has run to completion or thrown. A throw leaves
      // `loaded` false, so the next caller genuinely retries rather than proceeding on
      // half-initialised globals.
      loading = null;
    });
  }
  return loading;
}

async function loadOnce() {
  const stored = await chrome.storage.local.get(['port', 'token', 'disconnected', 'deferredRevivals', 'commandAckOutbox', 'inputOpenings', 'desktopInputTabs', 'stopOpenings']);
  const cachedPort = stored.port;
  port = PORTS.includes(cachedPort) ? cachedPort : null;
  token = typeof stored.token === 'string' ? stored.token : null;
  // Deliberately in `local` rather than `session`: a choice to disconnect that a browser
  // restart undoes is not a choice, it is a delay.
  disconnected = stored.disconnected === true;
  if (cachedPort !== undefined && cachedPort !== null && port === null) {
    await chrome.storage.local.set({ port: null });
  }
  deferredRevivals = Array.isArray(stored.deferredRevivals) ? stored.deferredRevivals.slice(-100) : [];
  stored.inputOpenings = { ...(stored.desktopInputTabs || {}), ...(stored.inputOpenings || {}) };
  inputOpenings = stored.inputOpenings && typeof stored.inputOpenings === 'object' && !Array.isArray(stored.inputOpenings)
    ? Object.fromEntries(Object.entries(stored.inputOpenings).filter(([id, row]) => /^[a-f0-9-]{36}$/i.test(id) && row && (row.tab === null || Number.isInteger(row.tab))).slice(-1000)) : {};
  if (stored.desktopInputTabs !== undefined) {
    try {
      await chrome.storage.local.set({ inputOpenings });
      await chrome.storage.local.remove('desktopInputTabs');
    } catch { /* next start merges the old key again; custody is never lost */ }
  }
  stopOpenings = stored.stopOpenings && typeof stored.stopOpenings === 'object' && !Array.isArray(stored.stopOpenings)
    ? Object.fromEntries(Object.entries(stored.stopOpenings).filter(([id, row]) => commandMarkerId(id) && row &&
      (row.tab === null || Number.isInteger(row.tab)) && cleanConversationId(row.conversationId) &&
      typeof row.turnId === 'string' && row.turnId.length > 0 && row.turnId.length <= 256 &&
      Number.isFinite(row.expiresAt) && row.expiresAt > Date.now()).slice(-1000)) : {};
  const live = await chrome.storage.session.get([
    'settled',
    'journal',
    'tabConversations',
    'tabDocuments',
    'tabEpochs',
    'retiredDocuments',
    'terminalDocuments',
    'closeOutbox',
    'commandAckOutbox',
    'recoveryMonitoring',
    'discardProtectedTabs',
    'delivery'
  ]);
  settled = Array.isArray(live.settled) ? live.settled : [];
  journal = Array.isArray(live.journal) ? live.journal : [];
  tabConversations =
    live.tabConversations && typeof live.tabConversations === 'object' && !Array.isArray(live.tabConversations)
      ? { ...live.tabConversations }
      : {};
  tabDocuments = live.tabDocuments && typeof live.tabDocuments === 'object' ? { ...live.tabDocuments } : {};
  tabEpochs = live.tabEpochs && typeof live.tabEpochs === 'object' ? { ...live.tabEpochs } : {};
  retiredDocuments =
    live.retiredDocuments && typeof live.retiredDocuments === 'object' ? { ...live.retiredDocuments } : {};
  terminalDocuments =
    live.terminalDocuments && typeof live.terminalDocuments === 'object' ? { ...live.terminalDocuments } : {};
  closeOutbox = Array.isArray(live.closeOutbox) ? live.closeOutbox.slice(-200) : [];
  // Browser-close durability: a send already accepted by ChatGPT is irreversible. Its final ACK
  // therefore has to survive storage.session being cleared on browser restart. Prefer the local
  // copy, while still accepting the old session copy as an upgrade migration path.
  commandAckOutbox = Array.isArray(stored.commandAckOutbox)
    ? stored.commandAckOutbox.slice(-200)
    : Array.isArray(live.commandAckOutbox)
      ? live.commandAckOutbox.slice(-200)
      : [];
  recoveryMonitoring = live.recoveryMonitoring === true;
  const savedDiscardProtection =
    live.discardProtectedTabs && typeof live.discardProtectedTabs === 'object' && !Array.isArray(live.discardProtectedTabs)
      ? live.discardProtectedTabs
      : {};
  discardProtectedTabs = Object.fromEntries(
    Object.entries(savedDiscardProtection).filter(([id, owned]) => /^\d+$/.test(id) && owned === true)
  );
  if (live.delivery && typeof live.delivery === 'object' && !Array.isArray(live.delivery)) {
    delivery = { ...delivery, ...live.delivery };
  }
  loaded = true;
}

async function persist() {
  await chrome.storage.local.set({ port, token, disconnected });
}

let liveWriteQueue = Promise.resolve();

function persistLive() {
  const write = liveWriteQueue.then(() =>
    Promise.all([
      chrome.storage.session.set({
        settled: settled.slice(-40),
        tabConversations,
        tabDocuments,
        tabEpochs,
        retiredDocuments,
        terminalDocuments,
        closeOutbox: closeOutbox.slice(-200),
        commandAckOutbox: commandAckOutbox.slice(-200),
        recoveryMonitoring,
        discardProtectedTabs,
        delivery
      }),
      // Only small command-control metadata crosses browser restarts. No transcript and no
      // revival text is duplicated into extension storage.
      chrome.storage.local.set({
        commandAckOutbox: commandAckOutbox.slice(-200),
        inputOpenings,
        stopOpenings,
        deferredRevivals: deferredRevivals.slice(-100)
      })
    ])
  );
  liveWriteQueue = write.then(
    () => undefined,
    () => undefined
  );
  return write;
}

/**
 * Writes the journal where it will survive this worker being shut down.
 *
 * Chrome stops the service worker after seconds of idling, so an in-memory journal is
 * not a journal at all. If the write is refused the size estimate was optimistic, so
 * compact harder and try once more; only if *that* fails is durability genuinely lost,
 * and then the journal says so in place rather than pretending it is safe.
 */
let durabilityGap = false;
let journalWriteQueue = Promise.resolve();

async function persistJournalNow() {
  try {
    await chrome.storage.session.set({ journal });
    durabilityGap = false;
    return true;
  } catch {
    makeRoom(true);
    try {
      await chrome.storage.session.set({ journal });
      durabilityGap = false;
      return true;
    } catch (err) {
      if (!durabilityGap) {
        durabilityGap = true;
        journal.push(
          gapEntry(
            journal.length > 0 ? journal[journal.length - 1] : null,
            'chat_error',
            '⚠ The browser refused to store this extension’s pending observations. Until the app accepts them they exist only in memory, so closing the browser or reloading the extension would lose them.'
          )
        );
      }
      return false;
    }
  }
}

/** The write queued behind the one in flight; it has not taken its snapshot yet. */
let queuedJournalWrite = null;

function persistJournal() {
  // storage.session.set is asynchronous and whole-snapshot writes may complete out of order.
  // Serialize them so an older snapshot can never land after a newer one while both callers
  // were already told their observations were durable.
  //
  // Each write stores the whole journal (up to 4 MiB), and the snapshot is taken when the write
  // starts. Callers arriving while one write is in flight therefore share the next one: it holds
  // all of their observations. One write per message cost a slow Windows machine ~29 s of service
  // worker time in seven minutes and made pages wait up to ~100 s (#1648).
  if (queuedJournalWrite) return queuedJournalWrite;
  const write = journalWriteQueue.then(() => {
    queuedJournalWrite = null;
    return persistJournalNow();
  });
  queuedJournalWrite = write;
  journalWriteQueue = write.then(
    () => undefined,
    () => undefined
  );
  return write;
}

// --------------------------------------------------------------------- journal

/**
 * Events that are dropped only when there is genuinely nothing else to give up.
 *
 * Progress lines are not among them: they are dense, repetitive, and their outline can
 * be inferred from what surrounds them. A user message cannot be inferred from anything.
 */
const ESSENTIAL = new Set(['user_message', 'assistant_message', 'chat_error', 'turn_start', 'turn_end']);

/**
 * Cached per-entry serialised size, kept out-of-band so measuring an entry does not
 * mutate the thing we later write to chrome.storage.session.
 *
 * The old cache lived as `entry.b`. That made every measured entry several bytes larger
 * after it had been measured, so the journal could report itself under the 4 MiB cap
 * while the actual JSON written to Chrome was already over it.
 */
const sizeCache = new WeakMap();
const utf8 = new TextEncoder();

function sizeOf(entry) {
  const cached = sizeCache.get(entry);
  if (typeof cached === 'number') return cached;
  let bytes = 500;
  try {
    // Chrome limits storage by bytes. JS string length counts UTF-16 code units, so German
    // text, CJK and especially emoji could make the journal several times larger than this
    // guard believed and turn an acknowledged observation back into volatile RAM.
    bytes = utf8.encode(JSON.stringify(entry)).byteLength;
  } catch {
    // A malformed observation will be rejected by the app later; keep its pressure
    // estimate conservative here so it cannot bypass the browser journal cap.
  }
  sizeCache.set(entry, bytes);
  return bytes;
}

/** Exact JSON-array size for the journal itself, including commas and brackets. */
function totalBytes() {
  if (journal.length === 0) return 2;
  let sum = 2 + journal.length - 1;
  for (const entry of journal) sum += sizeOf(entry);
  return sum;
}

/**
 * Copies the identity that decides where one queued observation may be delivered.
 *
 * A fresh chat has no conversation id yet, so `provisional` is just as important as the
 * eventual id. Worker provenance also has to stay on the exact row that carried it: combining
 * an agent label from one row with another row's command id would manufacture authority.
 */
function routeOf(entry) {
  return {
    conversationId: entry && typeof entry.conversationId === 'string' ? entry.conversationId : null,
    provisional: entry && typeof entry.provisional === 'string' ? entry.provisional : null,
    agent: entry && typeof entry.agent === 'string' ? entry.agent : null,
    agentCommandId: entry && typeof entry.agentCommandId === 'string' ? entry.agentCommandId : null
  };
}

function routeKey(entry) {
  const route = routeOf(entry);
  return JSON.stringify([route.conversationId, route.provisional, route.agent, route.agentCommandId]);
}

function gapEntry(source, kind, text) {
  return { ...routeOf(source), gap: true, event: { kind, time: Date.now(), text } };
}

/**
 * Brings the journal back inside both budgets — count *and* bytes.
 *
 * Both matter and for different reasons: the count keeps a run of tiny events from
 * making every write expensive, and the byte figure is the one Chrome enforces. Being
 * under one while over the other is what quietly turned this journal back into plain
 * RAM, because chrome.storage.session then refused the write.
 *
 * Progress lines go first, oldest first. Essentials are given up only when dropping
 * every last progress line still leaves the journal over budget — and when that
 * happens it is stated in the record, in place, rather than closed over. A history with
 * an acknowledged hole is usable; one with an invisible hole is not.
 *
 * `tighten` compacts to roughly three quarters of the budget instead of exactly to it,
 * used when Chrome has already refused a write and the estimate is evidently optimistic.
 */
function makeRoom(tighten = false) {
  const countCap = tighten ? Math.floor(MAX_JOURNAL * 0.75) : MAX_JOURNAL;
  const byteCap = tighten ? Math.floor(MAX_JOURNAL_BYTES * 0.75) : MAX_JOURNAL_BYTES;
  // Measure once. sizeOf() is cached, but summing all 4,000 retained entries on every
  // discarded row still made quota compaction quadratic under a long outage.
  let bytes = totalBytes();
  const fits = () => journal.length <= countCap && bytes <= byteCap;
  if (fits()) return;

  const removeAt = (index) => {
    const before = journal.length;
    const [entry] = journal.splice(index, 1);
    if (!entry) return null;
    bytes -= sizeOf(entry) + (before > 1 ? 1 : 0);
    return entry;
  };
  const insertAt = (index, entry) => {
    const comma = journal.length > 0 ? 1 : 0;
    journal.splice(Math.min(index, journal.length), 0, entry);
    bytes += sizeOf(entry) + comma;
  };
  /** Updates a gap and keeps the running exact serialised size in sync. */
  const setGapText = (gap, text) => {
    const before = sizeOf(gap);
    gap.event.text = text;
    sizeCache.delete(gap);
    bytes += sizeOf(gap) - before;
  };

  // Pass one: progress and other non-essential lines, oldest first. The gap marker is
  // inserted on the first removal and counts against the limits while we keep trimming,
  // so pressure can never make the algorithm delete its own evidence of what was lost.
  const progressGaps = new Map();
  let progressAt = 0;
  while (!fits()) {
    while (
      progressAt < journal.length &&
      (journal[progressAt].gap || ESSENTIAL.has(journal[progressAt].event.kind))
    ) {
      progressAt++;
    }
    if (progressAt >= journal.length) break;
    const index = progressAt;
    const entry = removeAt(index);
    if (!entry) break;
    const key = routeKey(entry);
    let bucket = progressGaps.get(key);
    if (!bucket) {
      bucket = { gap: gapEntry(entry, 'progress', ''), dropped: 0 };
      progressGaps.set(key, bucket);
      insertAt(index, bucket.gap);
      progressAt = index + 1;
    }
    bucket.dropped++;
    setGapText(
      bucket.gap,
      `⚠ ${bucket.dropped} progress line(s) observed here were dropped in the browser before the app accepted them. The app was unreachable and the local queue was full.`
    );
  }
  if (fits()) return;

  // Pass two: essentials themselves have to go. This is real loss, so keep one durable
  // marker naming exactly what kinds disappeared. As above, the marker is present while
  // trimming, which guarantees the final journal is genuinely inside both caps.
  const lossGaps = new Map();
  let lossAt = 0;
  while (!fits()) {
    while (lossAt < journal.length && journal[lossAt].gap) lossAt++;
    if (lossAt >= journal.length) break;
    const index = lossAt;
    const entry = removeAt(index);
    if (!entry) break;
    const key = routeKey(entry);
    let bucket = lossGaps.get(key);
    if (!bucket) {
      bucket = { gap: gapEntry(entry, 'chat_error', ''), lost: 0, counts: {} };
      lossGaps.set(key, bucket);
      insertAt(index, bucket.gap);
      lossAt = index + 1;
    }
    bucket.lost++;
    bucket.counts[entry.event.kind] = (bucket.counts[entry.event.kind] || 0) + 1;
    const detail = Object.entries(bucket.counts)
      .map(([kind, count]) => `${count} ${kind}`)
      .join(', ');
    setGapText(
      bucket.gap,
      `⚠ ${bucket.lost} observation(s) (${detail}) were lost in the browser before the app accepted them: the local journal hit its storage limit while the app was unreachable. This part of the history is incomplete.`
    );
  }
}

function enqueue(entries) {
  for (const entry of entries) {
    if (!entry || !entry.event || typeof entry.event.kind !== 'string') continue;
    // A streaming assistant message arrives as a full snapshot per revision, rendered HTML
    // included, and the app keeps only the newest one. The page queue already replaces an
    // unsent older snapshot; this journal did not, so during an outage one long answer (a
    // Compact & Resume brief) filled the 4 MB budget with its own drafts and evicted real
    // messages (live 2026-09-27). Drop the superseded unsent snapshot of the same message.
    const messageId = entry.event.kind === 'assistant_message' && typeof entry.event.messageId === 'string'
      ? entry.event.messageId : '';
    if (messageId) {
      const route = routeKey(entry);
      const prior = journal.findIndex((held) =>
        !held.gap && held.event.kind === 'assistant_message' && held.event.messageId === messageId && routeKey(held) === route);
      if (prior >= 0) journal.splice(prior, 1);
    }
    journal.push({
      conversationId: typeof entry.conversationId === 'string' ? entry.conversationId : null,
      // Observations made before ChatGPT has assigned a conversation id are held under
      // the tab that saw them; bindProvisional() renames them once the id exists.
      provisional: typeof entry.provisional === 'string' ? entry.provisional : null,
      agent: typeof entry.agent === 'string' ? entry.agent : null,
      agentCommandId: typeof entry.agentCommandId === 'string' ? entry.agentCommandId : null,
      // The native ChatGPT Project the observing tab was in when this was journalled; see events().
      project: typeof entry.project === 'string' ? entry.project : null,
      event: entry.event
    });
  }
  makeRoom();
}

/**
 * Gives a real conversation id to everything a tab observed before one existed.
 *
 * A brand new chat has no id until ChatGPT accepts the first message, and that is
 * exactly when the first user message is observed. Those entries are journalled here
 * immediately under the tab's key, so a reload in that window does not take them with
 * it, and this renames them the moment the id turns up.
 *
 * Only entries observed in the last ten minutes are bound. A tab that sat on an empty
 * composer this morning and is used for a different chat this afternoon must not have
 * the morning's observations filed into the afternoon's conversation.
 */
const PROVISIONAL_TTL_MS = 10 * 60 * 1000;

function bindProvisional(provisional, conversationId) {
  if (!provisional || !conversationId) return 0;
  const cutoff = Date.now() - PROVISIONAL_TTL_MS;
  let bound = 0;
  for (const entry of journal) {
    if (entry.provisional !== provisional || entry.conversationId) continue;
    if (typeof entry.event.time === 'number' && entry.event.time < cutoff) continue;
    entry.conversationId = conversationId;
    entry.provisional = null;
    sizeCache.delete(entry);
    bound++;
  }
  return bound;
}

/**
 * Promotes a fresh command's durable ACK gate once ChatGPT finally assigns /c/<id>.
 *
 * A command may report `sent` before the fresh route exists. Its observations are still
 * journalled under this document's provisional key, so if the ACK itself is waiting on a
 * transient bridge failure we must carry that same identity forward when `bind` happens.
 * Otherwise the newly named observations could overtake the still-pending command result.
 */
function bindCommandAckProvisional(provisional, conversationId) {
  if (!provisional || !conversationId) return 0;
  let bound = 0;
  for (const entry of commandAckOutbox) {
    if (!entry || entry.conversationId || entry.provisional !== provisional) continue;
    entry.conversationId = conversationId;
    bound++;
  }
  return bound;
}

/**
 * Delivers what the app has not accepted yet, FIFO within each conversation.
 *
 * Nothing leaves the journal until the app answers 200 for that batch. A 413 is the one
 * case where retrying unchanged is pointless, so the batch is halved instead.
 */
/** Records one /events attempt for the popup's diagnostics. Never affects delivery. */
function noteDelivery(result, count, conversationId) {
  delivery = {
    at: Date.now(),
    ok: result.ok === true,
    events: count,
    total: delivery.total + (result.ok === true ? count : 0),
    conversationId: conversationId || null,
    status: result.status || 0,
    error: result.ok === true ? null : String(result.error || `HTTP ${result.status || 0}`)
  };
}

/** Finds the next deliverable conversation and its first batch in one journal pass. */
function nextJournalBatch(preferredConversationId = null, excluded = []) {
  const blocked = new Set(excluded);
  for (const ack of commandAckOutbox) {
    if (ack && ack.conversationId) blocked.add(ack.conversationId);
  }
  const preferred = cleanConversationId(preferredConversationId);
  let conversationId =
    preferred && !blocked.has(preferred) && journal.some((entry) => entry.conversationId === preferred)
      ? preferred
      : null;
  let agent;
  let agentCommandId;
  let project = null;
  const mine = [];
  for (const entry of journal) {
    if (!conversationId) {
      if (!entry.conversationId || blocked.has(entry.conversationId)) continue;
      conversationId = entry.conversationId;
    }
    if (entry.conversationId !== conversationId || mine.length >= BATCH) continue;
    mine.push(entry);
    // Recovery provenance must come from the same journal entry. Older entries can have an
    // agent label but no command id; keep delivering them, but never upgrade that label into
    // worker-binding authority by combining it with another row's command id.
    if (!agent && entry.agent && entry.agentCommandId) {
      agent = entry.agent;
      agentCommandId = entry.agentCommandId;
    }
    // A chat can be moved into a Project while open; the newest sighting in the batch wins.
    if (entry.project) project = entry.project;
    if (mine.length >= BATCH) break;
  }
  return conversationId ? { conversationId, mine, agent, agentCommandId, project } : null;
}

async function deliverJournalBatch(batch) {
  const { conversationId, mine, agent, agentCommandId, project } = batch;
  const result = await call('/events', {
    method: 'POST',
    body: JSON.stringify({
      conversationId,
      agent,
      agentCommandId,
      ...(project ? { project } : {}),
      events: mine.map((entry) => entry.event)
    })
  });
  noteDelivery(result, mine.length, conversationId);
  if (result.status === 413 && mine.length > 1) {
    // Too big for the app to accept. Send half; the remainder stays queued.
    const half = mine.slice(0, Math.floor(mine.length / 2));
    const retry = await call('/events', {
      method: 'POST',
      body: JSON.stringify({ conversationId, agent, agentCommandId, ...(project ? { project } : {}), events: half.map((entry) => entry.event) })
    });
    noteDelivery(retry, half.length, conversationId);
    if (!retry.ok) return false;
    const sent = new Set(half);
    journal = journal.filter((entry) => !sent.has(entry));
    return true;
  }
  if (result.status === 413 && mine.length === 1) {
    const rejected = mine[0];
    journal = journal.filter((entry) => entry !== rejected);
    journal.unshift(
      gapEntry(
        rejected,
        'chat_error',
        '⚠ One browser observation was too large for the local bridge and was replaced by this explicit gap.'
      )
    );
    return true;
  }
  if (!result.ok) {
    // A permanently malformed/authenticated item must not hold every later
    // conversation hostage. Replace it with an explicit gap and continue; transport,
    // auth, throttling and server failures remain retryable.
    if (result.status >= 400 && result.status < 500 && ![401, 408, 409, 426, 429].includes(result.status)) {
      const rejected = mine[0];
      journal = journal.filter((entry) => entry !== rejected);
      if (!rejected.gap) {
        journal.unshift(
          gapEntry(
            rejected,
            'chat_error',
            `⚠ One browser observation was rejected by the local bridge (HTTP ${result.status}) and was replaced by this explicit gap.`
          )
        );
      }
      return true;
    }
    scheduleRetry();
    return false;
  }
  const sent = new Set(mine);
  journal = journal.filter((entry) => !sent.has(entry));
  return true;
}

function selectJournalBatch() {
  const excluded = new Set([...journalInFlight.keys(), ...journalFailed]);
  for (const preference of journalPreferences) {
    const batch = nextJournalBatch(preference.conversationId, excluded);
    if (batch?.conversationId === preference.conversationId) return batch;
  }
  // A hot conversation must yield to another ready conversation between batches.
  let batch = nextJournalBatch(null, [...excluded, ...journalServed]);
  if (!batch) {
    batch = nextJournalBatch(null, excluded);
    if (batch) journalServed.clear();
  }
  return batch;
}

async function runJournalWorker(batch) {
  try {
    for (let attempt = 0; batch && attempt < 20; attempt++) {
      const id = batch.conversationId;
      journalServed.add(id);
      const work = deliverJournalBatch(batch);
      journalInFlight.set(id, work);
      try {
        if (!(await work)) journalFailed.add(id);
      } catch {
        journalFailed.add(id);
      } finally {
        if (journalInFlight.get(id) === work) journalInFlight.delete(id);
      }
      batch = selectJournalBatch();
    }
  } finally {
    // Retain the original drain-level storage cadence. App ACKs permit removal;
    // suspension before this snapshot may replay accepted rows, never lose pending ones.
    await persistJournal();
  }
}

function startJournalWorkers() {
  if (!token) return [];
  if (journalWorkers.size === 0) {
    journalFailed.clear();
    journalServed.clear();
  }
  const started = [];
  while (journalWorkers.size < JOURNAL_CONCURRENCY) {
    const batch = selectJournalBatch();
    if (!batch) break;
    const work = runJournalWorker(batch).finally(() => {
      journalWorkers.delete(work);
      if (journal.length > 0) scheduleRetry();
      else clearRetryIfIdle();
    });
    journalWorkers.add(work);
    started.push(work);
  }
  if (journal.length > 0) scheduleRetry();
  return started;
}

/** Normal callers acknowledge journal custody without joining another chat's transport. */
async function drain() {
  await load();
  const alreadyRunning = journalWorkers.size > 0;
  const started = startJournalWorkers();
  if (!alreadyRunning) await Promise.all(started);
  return { ok: true, pending: journal.length };
}

function journalCountForConversation(conversationId) {
  return journal.reduce((count, entry) => count + (entry.conversationId === conversationId ? 1 : 0), 0);
}

/** Goal joins its own batches; another conversation's slow request is not its read barrier. */
async function deliverConversationJournal(conversationId) {
  const preference = { conversationId };
  journalPreferences.add(preference);
  try {
    // Covers the bounded 4,000-row journal, including slot handoffs and split batches.
    for (let attempt = 0; attempt < 120; attempt++) {
      if (journalCountForConversation(conversationId) === 0) {
        if (attempt > 0) await persistJournal();
        return true;
      }
      startJournalWorkers();
      if (journalFailed.has(conversationId)) return false;
      const own = journalInFlight.get(conversationId);
      if (own) {
        if (!(await own)) return false;
      } else {
        // A pending command receipt forbids transcript delivery even if a slot is free.
        if (commandAckOutbox.some(ack => ack?.conversationId === conversationId)) return false;
        if (journalWorkers.size === 0) return false;
        // A slot may be finishing its storage snapshot after the last HTTP batch. Its
        // completion also frees capacity; waiting only on the other HTTP slot would stall.
        await Promise.race([...journalInFlight.values(), ...journalWorkers]);
      }
    }
    return journalCountForConversation(conversationId) === 0;
  } finally {
    journalPreferences.delete(preference);
  }
}

// -------------------------------------------------------------------- transport

async function fetchBounded(url, init = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const external = init.signal;
  const abort = () => controller.abort();
  if (external && external.aborted) controller.abort();
  else if (external && typeof external.addEventListener === 'function') external.addEventListener('abort', abort, { once: true });
  // Aborted with a reason on purpose. An abort with none rejects as the platform's opaque
  // "signal is aborted without reason", which is exactly what this worker's own deadline
  // used to put on screen in place of anything a reader could act on.
  const timer = setTimeout(() => controller.abort(new Error(TIMED_OUT)), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (external && typeof external.removeEventListener === 'function') external.removeEventListener('abort', abort);
  }
}

/**
 * Whether the periodic alarm still has something to do.
 *
 * Undelivered records are the obvious half. Open ChatGPT tabs are the other: while this
 * browser is holding chats, the app may need one of them reloaded — see maintain() — and this
 * alarm is the only thing that wakes a stopped service worker to ask. Both halves are work
 * this worker owes somebody, so they share the one alarm rather than growing a second.
 *
 * It is also what ends the cadence: the pass that finds nothing left to do arms nothing, and
 * the worker goes back to sleep until a page or the browser wakes it.
 */
function retryWanted() {
  // Paired at all is reason enough. The app hands out reopen/reload work only when this worker
  // asks for it, and after a browser restart this worker holds no tabs and no queues — which is
  // exactly when a Loop chat the user closed is waiting to be opened again. On 2026-09-02 a Loop
  // prime sat unopened for good because nothing here thought it had a reason to ask.
  return (
    // A browser restart may wake this service worker before the app is ready, or after an app
    // reinstall invalidated the old bearer token. A never-disconnected Companion must therefore
    // keep one low-frequency recovery wake alive even while it has no token yet. Without this,
    // `maintain()` knows how to self-pair but Chrome never schedules the alarm that would call it.
    (token === null && !disconnected) ||
    token !== null ||
    journal.length > 0 ||
    closeOutbox.length > 0 ||
    commandAckOutbox.length > 0 ||
    deferredRevivals.length > 0 ||
    Object.keys(tabConversations).length > 0 ||
    Object.keys(discardProtectedTabs).length > 0 ||
    recoveryMonitoring
  );
}

function scheduleRetry() {
  if (!retryWanted()) return;
  if (retryAlarmScheduled) return;
  try {
    if (chrome.alarms && typeof chrome.alarms.create === 'function') {
      chrome.alarms.create(RETRY_ALARM, { delayInMinutes: RETRY_PERIOD_MIN });
      retryAlarmScheduled = true;
    }
  } catch {
    // A later content-script message or browser lifecycle wake still retries.
  }
}

function clearRetryIfIdle() {
  if (retryWanted()) return;
  try {
    if (chrome.alarms && typeof chrome.alarms.clear === 'function') void chrome.alarms.clear(RETRY_ALARM);
    retryAlarmScheduled = false;
  } catch {
    // No alarms API in narrow test harnesses.
  }
}

async function hello(candidate) {
  if (!PORTS.includes(candidate)) return null;
  try {
    const response = await fetchBounded(`http://127.0.0.1:${candidate}/hello`, {
      cache: 'no-store',
      headers: versionHeaders()
    }, HELLO_TIMEOUT_MS);
    if (!response.ok) return null;
    const body = await response.json();
    if (!body || body.app !== 'chat-on-steroids' || body.product !== BRIDGE_PRODUCT) return null;
    return body;
  } catch {
    return null;
  }
}

/**
 * Runs the Companion build the app installed instead of the one Chrome happened to load.
 *
 * Chrome keeps executing unpacked extension code it loaded before an update replaced the files,
 * and every debug build of one version reports the same `version` and protocol. The app stamps
 * each materialized manifest's `version_name` and names that build in `/status`; the loaded
 * manifest is what this generation actually runs. A reload cuts off whatever the pages and the
 * bridge are doing, so it waits for a pass in which the app runs no tool call, no bridge command
 * is in flight and every ChatGPT page answers that it is idle. A page that cannot answer has
 * nothing running here; one that answers without `busy` runs older page code that cannot say,
 * and counts as busy. A mismatch reloads once per named build (a reload of a folder that still
 * differs must not loop), and `runtime.onInstalled` then re-injects the current page code into
 * the already-open ChatGPT documents. Returns true when this worker is about to be replaced.
 */
async function reloadForCompanionBuild(status) {
  const wanted = status && status.companionBuild;
  if (typeof wanted !== 'string' || !wanted) return false;
  let loaded = null;
  try { loaded = chrome.runtime.getManifest().version_name || null; } catch { return false; }
  if (loaded === wanted) return false;
  if (status.companionBusy !== false || (Number.isInteger(status.commands) && status.commands > 0)) return false;
  try {
    const stored = await chrome.storage.local.get('companionBuildReload');
    if (stored.companionBuildReload === wanted) return false;
    for (const tab of await chrome.tabs.query({ url: CHATGPT_TAB_URLS })) {
      if (!Number.isInteger(tab.id) || tab.discarded === true) continue;
      const ping = await tabReply(tab.id, { type: 'clf-recorder-ping' });
      if (ping && ping.busy !== false) return false;
    }
    await chrome.storage.local.set({ companionBuildReload: wanted });
  } catch {
    return false;
  }
  chrome.runtime.reload();
  return true;
}

/** Lets the app say plainly when the two halves are out of step. */
function versionHeaders() {
  let version = '0';
  try {
    version = chrome.runtime.getManifest().version;
  } catch {
    // Not worth failing a request over.
  }
  return { 'x-extension-version': version, 'x-extension-protocol': String(BRIDGE_PROTOCOL) };
}

/**
 * Finds the app, preferring the port that worked last time.
 *
 * A recent confirmation is believed rather than re-checked. The alternative was a
 * `/hello` in front of every authenticated request, which doubled the traffic of a poll
 * that already runs every two seconds in every open tab. Nothing is lost by it: a request
 * to a port the app has left fails, and a failure re-checks immediately.
 */
async function discover(force = false) {
  await load();
  if (port !== null && PORTS.includes(port) && !force) {
    if (Date.now() - portCheckedAt < PORT_TRUST_MS) return { port, paired: token !== null, compatible: portCompatible !== false, version: appVersion, bridge: appProtocol };
    const body = await hello(port);
    if (body) {
      if (body.disconnected === true) await latchAppDisconnect();
      portCheckedAt = Date.now();
      portCompatible = body.compatible !== false && body.bridge === BRIDGE_PROTOCOL;
      appVersion = typeof body.version === 'string' ? body.version : null;
      appProtocol = Number.isFinite(Number(body.bridge)) ? Number(body.bridge) : null;
      return { port, paired: body.paired === true, compatible: portCompatible, version: appVersion, bridge: appProtocol };
    }
  }
  for (const candidate of PORTS) {
    const body = await hello(candidate);
    if (body) {
      if (body.disconnected === true) await latchAppDisconnect();
      port = candidate;
      portCheckedAt = Date.now();
      portCompatible = body.compatible !== false && body.bridge === BRIDGE_PROTOCOL;
      appVersion = typeof body.version === 'string' ? body.version : null;
      appProtocol = Number.isFinite(Number(body.bridge)) ? Number(body.bridge) : null;
      await persist();
      return { port: candidate, paired: body.paired === true, compatible: portCompatible, version: appVersion, bridge: appProtocol };
    }
  }
  port = null;
  portCheckedAt = 0;
  portCompatible = null;
  appVersion = null;
  appProtocol = null;
  await persist();
  return null;
}

/** Forgets that the app was ever confirmed, so the next call really looks. */
function forgetPort() {
  portCheckedAt = 0;
  portCompatible = null;
}

/**
 * Mirrors an explicit app-side Disconnect into this browser's own durable latch.
 *
 * `false` from the app is deliberately not authoritative here: this browser may itself have
 * been disconnected from the popup, and merely observing an app that is willing to pair is
 * not user intent to reconnect. Only an explicit successful pair clears the local latch.
 */
async function latchAppDisconnect() {
  closeWakeSocket();
  token = null;
  disconnected = true;
  await persist();
}

/** One authenticated request. Returns { ok, status, data } and never throws. */
async function call(path, init = {}, retried = false) {
  await load();
  const found = await discover();
  if (!found) return { ok: false, status: 0, error: 'app_not_found' };
  if (found.compatible === false) return { ok: false, status: 426, error: 'incompatible_extension' };
  if (!token) {
    // Somebody disconnected this browser on purpose. Quietly getting a new token here is
    // how "Disconnect" came to mean "disconnect until the next poll".
    if (disconnected) return { ok: false, status: 401, error: 'disconnected' };
    // First use. Ask the app for a token instead of asking the user for one — see
    // provision() for why that is not a downgrade.
    const got = await provision();
    if (!got.ok) return { ok: false, status: 401, error: got.error || 'not_paired' };
  }
  const { timeoutMs = REQUEST_TIMEOUT_MS, ...rest } = init;
  try {
    const response = await fetchBounded(
      `http://127.0.0.1:${found.port}${path}`,
      {
        ...rest,
        cache: 'no-store',
        headers: {
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...versionHeaders(),
          authorization: `Bearer ${token}`
        }
      },
      timeoutMs
    );
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      if (data && data.error === 'browser_disconnected') {
        await latchAppDisconnect();
        return { ok: false, status: 401, error: 'disconnected', data };
      }
      // Our token no longer matches the app's — it was reset, or the app's storage was
      // rebuilt. Drop ours and provision a new one once, rather than retrying forever
      // with a credential that will never work again or making the user do it by hand.
      token = null;
      await persist();
      if (retried) return { ok: false, status: 401, error: 'not_paired' };
      return call(path, init, true);
    }
    // Any authenticated HTTP success proves the bridge is back. Reattach its wake
    // channel here, rather than making queued work wait for the 30-second alarm
    // to reach maintain(). The server sends current work immediately on auth.
    if (response.ok) {
      try { connectWakeSocket(); } catch { /* Wake availability cannot invalidate an HTTP delivery receipt. */ }
    }
    return { ok: response.ok, status: response.status, data };
  } catch (err) {
    const detail = String(err && err.message ? err.message : err);
    // A deadline disproves nothing about where the app is. It answered on this port, and the
    // request simply outlived the wait — so keep the port, and say so in a way the caller can
    // act on. Dropping it here made every slow answer cost a rediscovery as well.
    if (detail === TIMED_OUT) return { ok: false, status: 0, error: detail, retryable: true };
    // Anything else never reached anything, so the belief that the app is on this port is
    // exactly what has just been disproved. Next call looks properly.
    forgetPort();
    return { ok: false, status: 0, error: detail };
  }
}

/**
 * Gets this browser a bearer token, with nothing for the user to type.
 *
 * There used to be a six-digit code shown in the app and entered in the extension popup.
 * It bought nothing: the only callers that can reach the app at all are already on this
 * machine's loopback interface — the app refuses any web origin outright — so the code
 * was asking the user to prove something the network had already proved. What it did cost
 * was the first-run path, which failed until somebody found the popup.
 *
 * The token itself stays: it is what keeps a second local program from driving the bridge
 * by accident, and it is why the marker in a chat URL is harmless on its own.
 */
function provision(reconnect = false) {
  // Singleflight. Everything that wants a token waits on the same request: `/pair` mints
  // a fresh credential and invalidates the one before it, so two concurrent callers do
  // not get two tokens, they get one working token and one that has already been revoked.
  // A pairing from an *older* connection intent is deliberately not shared: Disconnect may
  // have happened while it was in flight, and a later explicit Connect must be able to mint
  // under the new intent without waiting for/accepting that stale result.
  const intent = connectionEpoch;
  if (pairing && pairingEpoch === intent && pairingReconnect === reconnect) return pairing;
  const work = pairOnce(intent, reconnect).then((result) => {
    pairingError = result && result.ok
      ? null
      : {
          error: result && result.error ? String(result.error) : 'pair_failed',
          message: result && result.message ? String(result.message) : ''
        };
    return result;
  });
  const tracked = work.finally(() => {
    if (pairing === tracked) {
      pairing = null;
      pairingEpoch = -1;
      pairingReconnect = false;
    }
  });
  pairing = tracked;
  pairingEpoch = intent;
  pairingReconnect = reconnect;
  return tracked;
}

async function pairOnce(intent = connectionEpoch, reconnect = false) {
  const found = await discover(true);
  if (!found) return { ok: false, error: 'app_not_found' };
  if (found.compatible === false) return { ok: false, error: 'incompatible_extension' };
  try {
    const response = await fetchBounded(`http://127.0.0.1:${found.port}/pair`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', ...versionHeaders() },
      body: JSON.stringify(reconnect ? { reconnect: true } : {})
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || typeof data.token !== 'string') {
      if (data && data.error === 'browser_disconnected') {
        await latchAppDisconnect();
        return { ok: false, error: 'disconnected', message: data.message };
      }
      return { ok: false, error: data.error || `HTTP ${response.status}`, message: data.message };
    }
    // The response belongs to the connection state that launched it. A newer Disconnect is
    // authoritative and must not be undone just because the network answered out of order.
    if (intent !== connectionEpoch) return { ok: false, error: 'disconnected' };
    token = data.token;
    // Connecting is the counterpart of disconnecting, and the only thing that clears it.
    disconnected = false;
    await persist();
    scheduleRetry();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

// -------------------------------------------------------------------- commands

/**
 * Fetches the one command a marked page was opened for.
 *
 * Redeeming by id is what replaced the single global "pending bootstrap" slot. That slot
 * was consumed by whichever fresh tab asked first, so a tab that came up before the slot
 * was filled got nothing and never asked again, while a later unrelated tab could take a
 * bootstrap meant for something else. An id in the URL cannot be taken by the wrong page,
 * survives the tab being reloaded, and can be asked for as many times as it takes.
 *
 * The app answers 404 for a command that has been cancelled, superseded, or already
 * sent, so a stale marker types nothing.
 */
async function redeemCommand(id, client, conversationId = null, projectEntry = false) {
  await load();
  if (!id || settled.includes(id)) return { ok: true, command: null };
  const body = { id, client };
  if (projectEntry === true) body.projectEntry = true;
  if (typeof conversationId === 'string' && conversationId) body.conversationId = conversationId;
  const result = await call('/commands/redeem', { method: 'POST', body: JSON.stringify(body) });
  if (result.status === 404) return { ok: true, command: null, gone: true };
  // Another page already owns this command. Not an error to report: this page simply is not
  // the one the app is talking to, and it must type nothing.
  if (result.status === 409) return { ok: true, command: null, gone: true };
  if (!result.ok) return { ok: false, error: result.error || `HTTP ${result.status}` };
  const command = result.data && result.data.command ? result.data.command : null;
  return { ok: true, command };
}

function commandAckPayload(id, status, error, conversationId, agent, client, turnId) {
  return {
    id,
    status,
    error: error || undefined,
    conversationId: conversationId || undefined,
    agent: agent || undefined,
    client: client || undefined,
    ...(typeof turnId === 'string' && turnId.length <= 256 ? { turnId } : {})
  };
}

/**
 * Retries command ACKs independently of command redemption or page lifetime.
 *
 * 404/409 are terminal ownership answers from the current bridge contract: the command no
 * longer exists or another document owns it, so replaying the same result can never apply it.
 * Transport failures, throttling, auth repair and 426 incompatibility remain queued. A later
 * compatible app/extension pair can therefore finish an ACK that was already durable here.
 */
async function drainCommandAcks(targetId = null) {
  await load();
  if (ackingCommands || commandAckOutbox.length === 0 || !token) {
    return { ok: true, pending: commandAckOutbox.length, queued: commandAckOutbox.length > 0 };
  }
  ackingCommands = true;
  let targetResult = null;
  let changed = false;
  try {
    for (const entry of [...commandAckOutbox]) {
      if (!entry || typeof entry.id !== 'string' || !entry.id) {
        commandAckOutbox = commandAckOutbox.filter((candidate) => candidate !== entry);
        changed = true;
        continue;
      }
      const inputReceipt = entry.kind === 'input';
      const payload = inputReceipt ? { id: entry.id, owner: entry.owner, conversationId: entry.conversationId, messageId: entry.messageId } : commandAckPayload(
        entry.id,
        entry.status === 'failed' ? 'failed' : 'sent',
        entry.error,
        entry.conversationId,
        entry.agent,
        entry.client,
        entry.turnId
      );
      const result = await call(inputReceipt ? '/input/ack' : '/commands/ack', { method: 'POST', body: JSON.stringify(payload) });
      if (entry.id === targetId) targetResult = result;

      // HTTP 200 with { ok:false } is an application-level refusal, not a durable
      // input receipt. Keep that exact ACK in the journal for later reconciliation;
      // never use it as permission to resend the authored text.
      if ((result.ok && (!inputReceipt || result.data?.ok === true)) || result.status === 404 || result.status === 409) {
        if (!inputReceipt && result.ok && result.data?.outcome === 'terminal-failure' && payload.status === 'failed' && !payload.conversationId && entry.source) {
          await retireFailedCommandTab(entry);
        }
        commandAckOutbox = commandAckOutbox.filter((candidate) => candidate !== entry);
        changed = true;
        if (!inputReceipt && result.ok && result.data?.committed !== false && payload.status === 'sent' && !payload.agent) {
          // The app is authoritative. Settling before its ACK made a transient rejection
          // blacklist a valid superseding resume command for the rest of the browser session.
          settled = [...new Set([...settled, payload.id])].slice(-40);
        }
        continue;
      }

      // A normalized current payload should not get a permanent 4xx other than the ownership
      // answers above. Do not spin forever if the bridge explicitly rejects one, but preserve
      // the statuses that can become valid after auth/version/backoff recovery.
      if (result.status >= 400 && result.status < 500 && ![401, 408, 426, 429].includes(result.status)) {
        commandAckOutbox = commandAckOutbox.filter((candidate) => candidate !== entry);
        changed = true;
        continue;
      }
      scheduleRetry();
      break;
    }
    if (changed) await persistLive();
    if (commandAckOutbox.length > 0) scheduleRetry();
    else clearRetryIfIdle();
    if (targetResult) return { ...targetResult, pending: commandAckOutbox.length };
    return { ok: true, pending: commandAckOutbox.length, queued: commandAckOutbox.length > 0 };
  } finally {
    ackingCommands = false;
  }
}

async function ackCommand(id, status, error, conversationId, agent, client, source = null, turnId) {
  await load();
  if (!id) return { ok: false, status: 400, error: 'bad_command_id' };
  const payload = commandAckPayload(id, status, error, conversationId, agent, client, turnId);
  const queued = {
    ...payload,
    provisional: payload.conversationId ? null : tabKey(source),
    ...(status === 'failed' && !payload.conversationId && ownsDocument(source) ? { source: { tab: source.tab, documentId: source.documentId, navigationEpoch: source.navigationEpoch } } : {}),
    queuedAt: Date.now()
  };
  // One command has one terminal page result. Replace an earlier replay copy rather than
  // allowing duplicate storage entries to race each other after a worker restart.
  const retained = commandAckOutbox.filter((entry) => entry && (entry.kind === 'input' || entry.id !== id));
  if (retained.length >= 200) return { ok: false, error: 'receipt_journal_full' };
  commandAckOutbox = [...retained, queued];
  // Durability is established before any network attempt. If storage itself fails the message
  // handler rejects and the page is told truthfully that this worker did not take custody.
  await persistLive();
  scheduleRetry();
  return drainCommandAcks(id);
}

/** Terminal failure owns this exact pre-send document, even though no conversation
 * was created. Reuse the ACK journal's durable custody and ordinary close proof. */
async function retireFailedCommandTab(entry) {
  const source = entry.source;
  if (!ownsDocument(source)) return;
  try {
    const tab = await chrome.tabs.get(source.tab);
    if (!tab || tab.pinned || tab.pendingUrl || !ownsDocument(source)) return;
    // The only chat a failed command's tab may show is the source the app opened to follow its
    // Project link (?clf=<id>&clf_project=1); a failed Project entry left that tab open every time.
    // Ported from Chat On Steroids 2.1.34 (16859e6e).
    const conversation = conversationFromUrl(tab.url) || null;
    const marked = new URL(tab.url);
    if (conversation && !(marked.searchParams.get('clf') === entry.id && marked.searchParams.get('clf_project') === '1')) return;
    const url = tab.url;
    const proof = await tabReply(source.tab, { type: 'clf-tab-close-check', conversationId: conversation,
      failedCommand: { id: entry.id, client: entry.client } }, { documentId: source.documentId });
    const latest = await chrome.tabs.get(source.tab);
    if (proof?.safe === true && proof.conversationId === conversation && proof.navigationEpoch === source.navigationEpoch &&
        latest && !latest.pinned && !latest.pendingUrl && latest.url === url && ownsDocument(source)) await closeTabLogged(source.tab, latest, 'failed-command-tab', 'ack-journal custody');
  } catch { /* A busy, edited, replaced or unreadable page stays open. */ }
}

/** A proven browser send hands only its receipt to the existing durable ACK journal.
 * Replays never read the current tab or send text: the captured owner and conversation
 * remain authoritative after navigation, MV3 suspension and browser/app restart. */
async function ackDesktopInput(id, owner, conversationId, messageId) {
  await load();
  if (!conversationId || typeof messageId !== 'string' || !messageId || messageId.length > 256) return { ok: false, error: 'missing_send_receipt' };
  const previous = commandAckOutbox.find(entry => entry.kind === 'input' && entry.id === id);
  if (previous && (previous.owner !== owner || previous.conversationId !== conversationId || previous.messageId !== messageId)) return { ok: false, error: 'conflicting_send_receipt' };
  if (!previous) {
    if (commandAckOutbox.length >= 200) return { ok: false, error: 'receipt_journal_full' };
    commandAckOutbox.push({ kind: 'input', id, owner, conversationId, messageId, queuedAt: Date.now() });
  }
  await persistLive();
  scheduleRetry();
  const result = await drainCommandAcks(id);
  if (result.ok && result.data?.ok === false) return result;
  if (!result.ok && !commandAckOutbox.some(entry => entry.kind === 'input' && entry.id === id)) return result;
  // Custody, not a network response, is the page's completion boundary.
  return { ok: true, data: { ok: true }, queued: commandAckOutbox.some(entry => entry.kind === 'input' && entry.id === id) };
}

/**
 * Bounded app command identity, shared by every marker this worker handles.
 *
 * Inert on its own: a command id names a row in the app's queue and proves nothing. Redeeming
 * it still requires the pairing bearer token, which is why a marker may travel in a URL.
 */
function commandMarkerId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  return id && id.length <= 128 ? id : null;
}

/** The inert `clf` command marker carried by one ChatGPT tab URL. */
function commandMarkerFromUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (!isChatGptUrl(url.href)) return null;
    const query = commandMarkerId(url.searchParams.get('clf'));
    if (query) return query;
    const hash = new URLSearchParams(url.hash.startsWith('#') ? url.hash.slice(1) : url.hash);
    return commandMarkerId(hash.get('clf'));
  } catch {
    return null;
  }
}

/**
 * Fresh successor placement has one browser-owned gap before the content script redeems the
 * command. Keep a tiny in-memory rendezvous for that gap so a successfully-created tab cannot
 * sit blank until the app's 90-second command deadline merely because ChatGPT never reached the
 * document-idle Companion script. This is not command ownership; `/commands/redeem` remains the
 * durable authority. It only proves that the exact marked page reached the Companion at all.
 */
const successorRedeemSeen = new Set();
const successorRedeemWaiters = new Map();
const SUCCESSOR_REDEEM_WAIT_MS = 15_000;

function noteSuccessorRedeem(value) {
  const id = commandMarkerId(value);
  if (!id) return;
  successorRedeemSeen.add(id);
  const waiter = successorRedeemWaiters.get(id);
  if (waiter) {
    successorRedeemWaiters.delete(id);
    waiter(true);
  }
}

function waitForSuccessorRedeem(id) {
  if (successorRedeemSeen.has(id)) return Promise.resolve(true);
  return new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      if (successorRedeemWaiters.get(id) === finish) successorRedeemWaiters.delete(id);
      resolve(value);
    };
    successorRedeemWaiters.set(id, finish);
    setTimeout(() => finish(successorRedeemSeen.has(id)), SUCCESSOR_REDEEM_WAIT_MS);
  });
}

function forgetSuccessorRedeem(id) {
  successorRedeemSeen.delete(id);
  successorRedeemWaiters.delete(id);
}

/**
 * Requested ChatGPT model slug for a worker's fresh chat, or null for the account default.
 *
 * Same vocabulary the app enforces: anything shaped like a slug passes through to the open
 * URL, anything else is dropped here rather than typed into a URL. An unknown slug is
 * ChatGPT's to ignore — the chat then opens with the default.
 */
function commandModelSlug(value) {
  const model = typeof value === 'string' ? value.trim() : '';
  return model && /^[A-Za-z0-9._-]{1,80}$/.test(model) ? model : null;
}

/**
 * Requested reasoning level for a worker's fresh chat, or null to inherit.
 *
 * Canonical vocabulary; the app's broker is the authority and this mirrors its list.
 * Anything outside it is dropped here rather than typed into a URL. Forwarded
 * independently of model: a level never selects or changes the model.
 */
const COMMAND_REASONING_EFFORTS = ['pro', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

function commandReasoningEffort(value) {
  const effort = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return effort && COMMAND_REASONING_EFFORTS.includes(effort) ? effort : null;
}

function deferredRevivalId(value) {
  return commandMarkerId(value);
}

async function rememberDeferredRevival(idValue, conversationValue, openingSpent = false) {
  await load();
  const id = deferredRevivalId(idValue);
  const conversationId = cleanConversationId(conversationValue);
  if (!id || !conversationId) return false;
  const existing = deferredRevivals.find((entry) => entry?.id === id && cleanConversationId(entry.conversationId) === conversationId);
  if (existing) {
    if (openingSpent) existing.openingSpent = true;
    await persistLive();
    return true;
  }
  // There can only be one not-yet-redeemed wake for one existing conversation. Seeing a newer
  // marker for the same chat is app-side proof that an older extension-only recovery marker is
  // obsolete. Keeping both is worse than redundant: recoverDeferredRevivals() can put the old
  // marker into the exact document's pre-redeem wait and make the current wake bounce off `busy`.
  const retiredIds = deferredRevivals
    .filter((entry) => entry && entry.id !== id && cleanConversationId(entry.conversationId) === conversationId)
    .map((entry) => deferredRevivalId(entry.id))
    .filter(Boolean);
  for (const retiredId of retiredIds) {
    deferredRevivalOffers.delete(retiredId);
  }
  deferredRevivals = [
    ...deferredRevivals.filter(
      (entry) =>
        entry &&
        entry.id !== id &&
        cleanConversationId(entry.conversationId) !== conversationId
    ),
    { id, conversationId, queuedAt: Date.now(), openingSpent }
  ].slice(-100);
  await persistLive();
  return true;
}

async function forgetDeferredRevival(idValue) {
  await load();
  const id = deferredRevivalId(idValue);
  if (!id) return false;
  const before = deferredRevivals.length;
  deferredRevivals = deferredRevivals.filter((entry) => entry && entry.id !== id);
  deferredRevivalOffers.delete(id);
  if (deferredRevivals.length !== before) await persistLive();
  return deferredRevivals.length !== before;
}

/**
 * A stable key for the tab an observation came from.
 *
 * The tab id, not the page: it survives a reload, which is exactly the window where an
 * un-bound observation would otherwise be lost. Falls back to a per-worker constant if
 * Chrome does not name the sender, which only costs precision when several fresh chats
 * are opened at once and never misfiles anything that already has a conversation id.
 */
function tabKey(source) {
  return source && Number.isInteger(source.tab) && source.documentId
    ? `tab-${source.tab}:${source.documentId}`
    : 'tab-unknown';
}

function reloadProvisionalKey(tab) {
  return Number.isInteger(tab) ? `reload-tab-${tab}` : null;
}

async function carryFreshReloadProvisional(tab, documentId) {
  if (!Number.isInteger(tab) || !documentId) return 0;
  const from = `tab-${tab}:${documentId}`;
  const to = reloadProvisionalKey(tab);
  if (!to) return 0;
  let moved = 0;
  for (const entry of journal) {
    if (!entry || entry.conversationId || entry.provisional !== from) continue;
    entry.provisional = to;
    sizeCache.delete(entry);
    moved++;
  }
  let ackMoved = 0;
  for (const entry of commandAckOutbox) {
    if (!entry || entry.conversationId || entry.provisional !== from) continue;
    entry.provisional = to;
    ackMoved++;
  }
  if (moved > 0) await persistJournal();
  if (ackMoved > 0) await persistLive();
  return moved + ackMoved;
}

async function adoptFreshReloadProvisional(tab, documentId) {
  if (!Number.isInteger(tab) || !documentId) return 0;
  const from = reloadProvisionalKey(tab);
  if (!from) return 0;
  const to = `tab-${tab}:${documentId}`;
  let moved = 0;
  for (const entry of journal) {
    if (!entry || entry.conversationId || entry.provisional !== from) continue;
    entry.provisional = to;
    sizeCache.delete(entry);
    moved++;
  }
  let ackMoved = 0;
  for (const entry of commandAckOutbox) {
    if (!entry || entry.conversationId || entry.provisional !== from) continue;
    entry.provisional = to;
    ackMoved++;
  }
  if (moved > 0) await persistJournal();
  if (ackMoved > 0) await persistLive();
  return moved + ackMoved;
}

function tabId(sender) {
  return sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
}

function senderDocument(sender) {
  if (!sender || (sender.frameId !== undefined && sender.frameId !== 0)) return null;
  return typeof sender.documentId === 'string' && sender.documentId.length > 0 ? sender.documentId : null;
}

function messageEpoch(message) {
  const value = Number(message && message.navigationEpoch);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/**
 * Whether a terminal lease was a wrong prediction about a document that is still running.
 *
 * `markTerminal` is speculative by construction: it fires from `chrome.tabs.onUpdated`
 * the moment Chrome says a navigation is *starting*, and stamps whichever document the tab
 * currently holds. The design then assumed a replacement document would always arrive and
 * clear the stamp. When one does not — an aborted navigation, a redirect that reports a
 * second `loading` after the replacement has already registered, a soft route change, a
 * prerender that never commits — the stamp lands on the tab's own live document, and from
 * then on `authorizeDocument` answers `tab_closed` to every message it sends while
 * `registerDocument` answers `tab_closed` to its attempt to re-register. Nothing in the
 * browser could clear it, so the tab kept reading ChatGPT perfectly and delivered none of
 * it until the user happened to reload. That is the 2026-08-21 blackout: a live tab whose
 * request-id evidence never reached the app, so `agents action=spawn` was refused with
 * UNIDENTIFIED_CALLER while the popup showed the request id it had already read.
 *
 * A message arriving here is itself the disproof. Chrome does not deliver `runtime.sendMessage`
 * from a document that no longer exists, so an inbound message from the tab's *current*
 * document means that document is alive; a tab that really went away fails `tabs.get`, and a
 * document that really was replaced is barred by `retiredDocuments`, which this never touches.
 * Only the speculative half of the lease is given up.
 */
async function terminalPredictionWrong(id, key, documentId) {
  if (!Object.prototype.hasOwnProperty.call(terminalDocuments, key)) return false;
  if (typeof tabDocuments[key] !== 'string' || tabDocuments[key] !== documentId) return false;
  let tab = null;
  try {
    tab = await chrome.tabs.get(id);
  } catch {
    return false;
  }
  if (!tab || !isChatGptUrl(tab.url)) return false;
  // A document can still send extension IPC during the overlap between navigation starting
  // and Chrome replacing that document. In that window tabs.get() may already describe the
  // destination ChatGPT URL, so the message proves only that the old document is *dying*, not
  // that the loading event was a false terminal prediction. Reopen the lease only after
  // Chrome itself says the tab is settled and has no destination still pending.
  if (tab.status === 'loading') return false;
  if (typeof tab.pendingUrl === 'string' && tab.pendingUrl !== '') return false;
  return true;
}

/**
 * Establishes one current browser document per tab from Chrome's MessageSender authority.
 *
 * A body field would be page-controlled and is not accepted. A different document can take
 * over a live tab (reload/update) and retires the old id permanently. A terminal lease still
 * rejects delayed IPC from a dying document and a document that was actually superseded;
 * what it no longer does is outlive the live document it was wrongly stamped on — see
 * `terminalPredictionWrong`.
 */
async function authorizeDocument(sender, message) {
  await load();
  const id = tabId(sender);
  const documentId = senderDocument(sender);
  if (id === null || !documentId) return { ok: false, error: 'document_identity_missing' };
  const key = String(id);
  const retired = Array.isArray(retiredDocuments[key]) ? retiredDocuments[key] : [];
  if (retired.includes(documentId)) return { ok: false, error: 'stale_document' };
  const current = typeof tabDocuments[key] === 'string' ? tabDocuments[key] : null;
  const requestedEpoch = messageEpoch(message);
  const currentEpoch = Number.isSafeInteger(tabEpochs[key]) ? tabEpochs[key] : 0;
  let terminal = Object.prototype.hasOwnProperty.call(terminalDocuments, key);
  if (terminal && (await terminalPredictionWrong(id, key, documentId))) {
    delete terminalDocuments[key];
    terminal = false;
    await persistLive();
  }
  if (terminal) {
    return { ok: false, error: !current || current === documentId ? 'tab_closed' : 'document_unregistered' };
  }
  if (current === documentId && !terminal) {
    if (requestedEpoch < currentEpoch) return { ok: false, error: 'stale_navigation' };
    if (requestedEpoch > currentEpoch) {
      tabEpochs[key] = requestedEpoch;
      await persistLive();
    }
    return { ok: true, tab: id, documentId, navigationEpoch: requestedEpoch };
  }
  if (current && current !== documentId) {
    retiredDocuments[key] = [...new Set([...retired, current])].slice(-8);
  }
  tabDocuments[key] = documentId;
  tabEpochs[key] = requestedEpoch;
  delete terminalDocuments[key];
  await persistLive();
  return { ok: true, tab: id, documentId, navigationEpoch: requestedEpoch };
}

async function registerDocument(sender, message) {
  await load();
  const id = tabId(sender);
  const documentId = senderDocument(sender);
  if (id === null || !documentId) return { ok: false, error: 'document_identity_missing' };
  const key = String(id);
  const retired = Array.isArray(retiredDocuments[key]) ? retiredDocuments[key] : [];
  if (retired.includes(documentId)) return { ok: false, error: 'stale_document' };
  const current = typeof tabDocuments[key] === 'string' ? tabDocuments[key] : null;
  const requestedEpoch = messageEpoch(message);
  const terminal = Object.prototype.hasOwnProperty.call(terminalDocuments, key);
  // Same rule as authorizeDocument, and it matters more here: this is the one message type
  // that bypasses authorization, so it is the only way a live document that was wrongly
  // retired can ever come back. Refusing it on the lease alone is what made the blackout
  // permanent — content.js re-sends `register_document` on every failure and simply got the
  // same `tab_closed` forever.
  if (terminal && current === documentId && !(await terminalPredictionWrong(id, key, documentId))) {
    return { ok: false, error: 'tab_closed' };
  }
  if (current && current !== documentId) await adoptFreshReloadProvisional(id, documentId);
  if (current && current !== documentId) retiredDocuments[key] = [...new Set([...retired, current])].slice(-8);
  tabDocuments[key] = documentId;
  tabEpochs[key] = requestedEpoch;
  delete terminalDocuments[key];
  await persistLive();
  currentWorkerDocuments.set(id, documentId);
  recoveryReloadedTabs.delete(id);
  return { ok: true, tab: id, documentId, navigationEpoch: requestedEpoch };
}

function ownsDocument(source) {
  if (!source || !Number.isInteger(source.tab) || !source.documentId) return false;
  const key = String(source.tab);
  return (
    tabDocuments[key] === source.documentId &&
    (!Number.isSafeInteger(source.navigationEpoch) || tabEpochs[key] === source.navigationEpoch) &&
    !Object.prototype.hasOwnProperty.call(terminalDocuments, key) &&
    !(Array.isArray(retiredDocuments[key]) && retiredDocuments[key].includes(source.documentId))
  );
}

async function markTerminal(id) {
  await load();
  const key = String(id);
  const documentId = typeof tabDocuments[key] === 'string' ? tabDocuments[key] : null;
  terminalDocuments[key] = documentId;
  // Do not purge provisional fresh-chat observations here. A full ChatGPT reload is a document
  // boundary too, and onUpdated deliberately calls markTerminal() before it knows whether the
  // replacement document is the same chat. releaseTab() owns the destructive purge because it
  // runs only after the tab actually closes or concretely leaves ChatGPT.
  await persistLive();
  return documentId;
}

function cleanConversationId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  return /^[0-9a-f-]{8,64}$/i.test(id) ? id : null;
}

/**
 * The mode a goal was written under, as a body fragment or nothing at all.
 *
 * Two words are legal and everything else is silently absent rather than passed on, because
 * the app pins whatever arrives here as a durable per-chat switch. Absent is a real answer:
 * it means "this page named no mode", which leaves the standing switch deciding exactly as
 * it did before the two buttons existed.
 */
function goalMode(message) {
  const mode = message && typeof message.mode === 'string' ? message.mode : '';
  return mode === 'goal' || mode === 'loop' ? { mode } : {};
}

/** Records a tab's current conversation without writing storage on every poll. */
async function noteTabConversation(source, value) {
  const id = source && Number.isInteger(source.tab) ? source.tab : null;
  const conversationId = cleanConversationId(value);
  if (id === null || !conversationId) return false;
  if (!ownsDocument(source)) return false;
  const key = String(id);
  if (tabConversations[key] === conversationId) return false;
  const previous = cleanConversationId(tabConversations[key]);
  tabConversations[key] = conversationId;
  await persistLive();
  scheduleRetry();
  if (!ownsDocument(source)) return false;
  // A same-tab full navigation is not a close until the replacement document proves it is
  // a different conversation. This keeps ordinary reloads alive while still retiring A
  // when the new document eventually binds B.
  if (previous && previous !== conversationId && !conversationStillOpen(previous)) {
    await drain();
    await enqueueClose(previous);
    await drainCloses();
  }
  return true;
}

/**
 * Asks the app whether one of the chats this browser is holding needs putting back together.
 *
 * The app can prove that a chat's local tool calls have stopped being attributable to it —
 * usually that document's own reporting died mid-turn — but it cannot do anything about it:
 * the page it would instruct is the page that stopped listening, and opening the url would
 * make a second tab of a chat that is still on screen. This worker can, because the tab
 * registry here is the authority on which tab that chat is in, so the app hands out the
 * conversation id and nothing else and this decides whether there is a tab to reload.
 *
 * A match reloads, and never more than one tab of a chat exists afterwards: several copies are
 * resolved to the one this registry binds, not left alone. None opens the exact conversation.
 * The scan
 * happens immediately before the action; the content-script registry alone is too stale to
 * prevent duplicates. Only a browser action that actually happened is reported, because only
 * that is worth placing behind the app's per-chat cooldown.
 */
let backgroundWindowFlight = null;
let backgroundWindowBounds = { width: 800, height: 600 };
// The existing local agent identity, not recency or the foreground Chrome tab, elects the
// one Eve Browser window that background helpers should join.
let chatHostPrimeConversationId = null;
/** One serialized owner for window adoption, consolidation and new tab placement. */
function inBackgroundWindow(work) {
  const flight = (backgroundWindowFlight || Promise.resolve()).catch(() => undefined).then(work);
  backgroundWindowFlight = flight;
  return flight.finally(() => { if (backgroundWindowFlight === flight) backgroundWindowFlight = null; });
}
/**
 * The app's Background chats window. Session storage loses it whenever the extension reloads,
 * which every self-update does, so it is mirrored to local storage. Window ids are only valid
 * for one browser session: onStartup drops the mirror. Tab-placement custody is separate
 * from permission to minimize: an adopted human window is never an app-created window.
 */
const BACKGROUND_WINDOW_MIRROR = 'chatBackgroundWindowMirror';
const APP_CREATED_WINDOW = 'chatBackgroundCreatedWindow';
async function rememberBackgroundWindow(id, created = false) {
  const existing = (await chrome.storage.session.get(APP_CREATED_WINDOW))[APP_CREATED_WINDOW];
  await chrome.storage.session.set({
    chatBackgroundWindow: id,
    [APP_CREATED_WINDOW]: created || existing === id ? id : null
  });
  await chrome.storage.local.set({ [BACKGROUND_WINDOW_MIRROR]: id });
}
async function forgetBackgroundWindow() {
  await chrome.storage.session.remove('chatBackgroundWindow');
  await chrome.storage.session.remove(APP_CREATED_WINDOW);
  await chrome.storage.local.remove(BACKGROUND_WINDOW_MIRROR);
}
async function appCreatedBackgroundWindow(id) {
  return Number.isInteger(id) &&
    (await chrome.storage.session.get(APP_CREATED_WINDOW))[APP_CREATED_WINDOW] === id;
}
async function storedBackgroundWindow() {
  const { chatBackgroundWindow: current } = await chrome.storage.session.get('chatBackgroundWindow');
  const mirrored = Number.isInteger(current) ? null : (await chrome.storage.local.get(BACKGROUND_WINDOW_MIRROR))[BACKGROUND_WINDOW_MIRROR];
  const id = Number.isInteger(current) ? current : mirrored;
  if (!Number.isInteger(id)) return null;
  try {
    const window = await chrome.windows.get(id, { populate: !Number.isInteger(current) });
    if (!Number.isInteger(current)) {
      const tabs = Array.isArray(window?.tabs) ? window.tabs : [];
      if (window?.type !== 'normal' || !tabs.length || tabs.some(tab => !isChatGptUrl(tab.pendingUrl || tab.url || ''))) {
        await chrome.storage.local.remove(BACKGROUND_WINDOW_MIRROR);
        return null;
      }
      await chrome.storage.session.set({ chatBackgroundWindow: id });
    }
    return window;
  }
  catch { await forgetBackgroundWindow(); return null; }
}
/** Prefer the exact Prime's existing Chrome window; never relocate or activate Prime itself. */
async function primeChatWindow(tabs) {
  if (!chatHostPrimeConversationId) return null;
  const prime = tabs.find(tab => !tab.pendingUrl && Number.isInteger(tab.windowId) &&
    conversationForTab(tab) === chatHostPrimeConversationId);
  if (!prime) return null;
  try {
    const window = await chrome.windows.get(prime.windowId);
    return Number.isInteger(window?.id) && (window.type === 'normal' || !window.type) ? window : null;
  } catch { return null; }
}
/** Choose an already-open Eve Browser window before ever creating another one. */
async function existingChatWindow(tabs) {
  const prime = await primeChatWindow(tabs);
  if (prime) return prime;
  const saved = await storedBackgroundWindow();
  if (Number.isInteger(saved?.id)) return saved;
  const chat = tabs.find(tab => !tab.pendingUrl && Number.isInteger(tab.windowId) &&
    isChatGptUrl(tab.url || ''));
  if (chat) {
    try {
      const window = await chrome.windows.get(chat.windowId);
      if (Number.isInteger(window?.id)) return window;
    } catch { /* The tab closed. */ }
  }
  // An already-open dedicated Chrome window may currently show only Extensions/setup.
  // Adding an inactive tab there is safer than manufacturing another Chrome window.
  try {
    const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
    return windows.length === 1 && Number.isInteger(windows[0]?.id) ? windows[0] : null;
  } catch { return null; }
}
/** Reconstruct ownership from the app's existing tab policy after extension reload or
 * OS browser startup. A cached window id alone never survives a browser restart. */
async function reconcileBackgroundWindow(policy) {
  chatHostPrimeConversationId = cleanConversationId(policy.primeConversationId);
  if (policy.background !== true) return;
  const managed = new Set((Array.isArray(policy.managedConversations) ? policy.managedConversations : []).map(cleanConversationId).filter(Boolean));
  const inputIds = new Set((Array.isArray(policy.inputs) ? policy.inputs : []).map(input => input?.id).filter(id => typeof id === 'string'));
  const owns = tab => {
    if (managed.has(conversationForTab(tab))) return true;
    try {
      const url = new URL(tab.pendingUrl || tab.url || '');
      if (url.origin !== 'https://chatgpt.com') return false;
      const inputId = url.searchParams.get('eve-input') || new URLSearchParams(url.hash.slice(1)).get('eve-input');
      // Catalog markers retain ownership across browser restart so the warm empty
      // document can be handed to the first authored input without another window.
      const catalogHelper = url.pathname === '/' && /^[a-f0-9-]{36}$/i.test(url.searchParams.get('cos-model-catalog') || '');
      return (inputId && inputIds.has(inputId)) || catalogHelper;
    } catch { return false; }
  };
  return inBackgroundWindow(async () => {
    const tabs = await chrome.tabs.query({});
    let window = await existingChatWindow(tabs);
    // A pinned tab is the user's placement; moving it into the background window unpins nothing
    // and loses it from their own window (upstream chat-on-steroids 5f051ad).
    const owned = tabs.filter(tab => Number.isInteger(tab.id) && Number.isInteger(tab.windowId) && !tab.pinned && owns(tab));
    if (!window) {
      // Only adopt a window made entirely of app-owned tabs. A personal window
      // containing one managed conversation is not authority over its other tabs.
      const ids = [...new Set(owned.map(tab => tab.windowId))].sort((a, b) => a - b);
      for (const id of ids) {
        if (tabs.some(tab => tab.windowId === id && !owns(tab))) continue;
        try { window = await chrome.windows.get(id); } catch { continue; }
        await rememberBackgroundWindow(id);
        break;
      }
    }
    if (!window || !Number.isInteger(window.id)) return false;
    // The elected window can change after Compact & Resume. Keep the one stored owner in
    // sync; a stale minimized helper must never outrank the live Prime window.
    await rememberBackgroundWindow(window.id);
    for (const tab of owned) {
      if (tab.windowId === window.id) continue;
      // The app's policy is conversation/command scoped; re-read after every
      // async boundary so navigation cannot move an unrelated replacement tab.
      try {
        const current = await chrome.tabs.get(tab.id);
        if (current.pinned || current.active || current.audible || current.pendingUrl ||
            !owns(current) || current.windowId === window.id ||
            conversationForTab(current) === chatHostPrimeConversationId) continue;
        // Cross-window moves can disturb a live renderer. Require the existing exact idle-page
        // proof, and keep unknown/stale documents in their current window.
        const source = { tab: current.id, documentId: tabDocuments[String(current.id)],
          navigationEpoch: tabEpochs[String(current.id)] };
        if (!source.documentId || !ownsDocument(source)) continue;
        const conversationId = conversationForTab(current);
        const proof = await tabReply(current.id, { type: 'clf-tab-close-check', conversationId },
          { documentId: source.documentId });
        if (proof?.safe !== true || proof.conversationId !== conversationId ||
            proof.navigationEpoch !== source.navigationEpoch || !ownsDocument(source)) continue;
        const latest = await chrome.tabs.get(current.id);
        if (latest.pinned || latest.active || latest.audible || latest.pendingUrl ||
            latest.windowId !== current.windowId || latest.url !== current.url ||
            !owns(latest) || !ownsDocument(source)) continue;
        await chrome.tabs.move(current.id, { windowId: window.id, index: -1 });
      } catch { /* A closing/navigating tab is reconsidered by the next ordinary status pass. */ }
    }
    return true;
  });
}
/** Only app-owned windows are sized; no tab placement changes window focus/state. */
async function createChatTab(url, background = false, active = !background) {
  if (!background) return chrome.tabs.create({ url, active });
  return inBackgroundWindow(async () => {
    const tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
    const existing = await existingChatWindow(tabs);
    if (existing && existing.focused !== true) {
      await rememberBackgroundWindow(existing.id);
      return chrome.tabs.create({ url, windowId: existing.id, active });
    }
    if (existing?.focused === true) {
      const saved = await storedBackgroundWindow();
      if (Number.isInteger(saved?.id) && saved.id !== existing.id && saved.focused !== true) {
        await rememberBackgroundWindow(saved.id);
        return chrome.tabs.create({ url, windowId: saved.id, active });
      }
    }
    // Chrome forbids geometry together with minimized state. Establish a small,
    // unfocused restore size first, then minimize only this newly owned window.
    const window = await chrome.windows.create({ url, type: 'normal', ...backgroundWindowBounds, focused: false });
    if (!Number.isInteger(window?.id) || !window.tabs?.[0]) throw new Error('background_window_not_ready');
    await rememberBackgroundWindow(window.id, true);
    await chrome.windows.update(window.id, { state: 'minimized', focused: false });
    return window.tabs[0];
  });
}

/**
 * Every tab this extension closes or reuses is reported to the app log with why, which tab and
 * chat, its app marker and the proof that authorized it. On 2026-10-05 Eve's own tab disappeared and
 * nothing said which path had taken it (2.3.6 c8). Reporting never blocks or gates the action.
 */
function tabMarkers(tab) {
  try {
    const url = new URL(tab?.url || tab?.pendingUrl || '');
    return ['eve-input', 'cos-model-catalog', 'clf', 'cos-plugin-refresh', 'temporary-chat']
      .filter(key => url.searchParams.has(key) || url.hash.includes(`${key}=`)).join(',');
  } catch { return ''; }
}
function reportTabEvent(action, reason, tab, extra = {}) {
  // Only once paired: a report never starts discovery or provisioning on its own, and it is sent
  // after the current step so it never delays or reorders the tab action it describes.
  if (!token || disconnected) return;
  const body = { action, reason, tabId: typeof tab?.id === 'number' ? tab.id : null,
    conversationId: conversationForTab(tab) || null, markers: tabMarkers(tab), ...extra };
  setTimeout(() => {
    try { void call('/tab-event', { method: 'POST', body: JSON.stringify(body) }).catch(() => undefined); } catch { /* diagnostics only */ }
  }, 0);
}
/** `tab` is the tab state the caller just checked; it is only read for the report. */
async function closeTabLogged(tabId, tab, reason, proof = '') {
  reportTabEvent('close', reason, { ...tab, id: tabId }, proof ? { proof } : {});
  await chrome.tabs.remove(tabId);
}

/** Bound waiting for a page; a missing reply never grants action or replay authority. */
async function tabReply(tabId, message, options, timeoutMs = 3000) {
  let timer;
  try {
    return await Promise.race([
      chrome.tabs.sendMessage(tabId, message, options),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); })
    ]);
  } catch { return null; } finally { clearTimeout(timer); }
}

function inputReuseProbe(tabId, documentId) {
  return tabReply(tabId, { type: 'clf-input-reuse-state' }, { documentId });
}

function prepareDesktopInputReceipt(tabId, id, documentId) {
  // The content-side maximum is 13s: sidebar, New Chat, then Work -> Chat.
  // Timeout keeps `preparing` custody; it never authorizes another tab or Send.
  return tabReply(tabId, { type: 'clf-prepare-desktop-input', id }, { documentId }, 15000);
}

function desktopInputMarker(tab) {
  try {
    const url = new URL(tab?.pendingUrl || tab?.url || '');
    if (url.origin !== 'https://chatgpt.com' || url.pathname !== '/') return null;
    const query = url.searchParams.get('eve-input');
    const hash = new URLSearchParams(url.hash.slice(1)).get('eve-input');
    if (!query || query !== hash || !/^[a-f0-9-]{36}$/i.test(query)) return null;
    return query;
  } catch { return null; }
}
/** Recognize a fresh, marked Project entry only for the exact Project source elected
 * for this input. Terminal-marker cleanup deliberately keeps using the stricter
 * root-only desktopInputMarker above, and must never retire a normal /c/ tab. */
function freshDesktopInputMarker(tab, projectEntry) {
  if (!projectEntry) return desktopInputMarker(tab);
  try {
    const url = new URL(tab?.pendingUrl || tab?.url || '');
    const source = cleanConversationId(projectEntry.sourceConversationId);
    if (!source || url.origin !== 'https://chatgpt.com' ||
        url.pathname !== `/c/${source}`) return null;
    const query = url.searchParams.get('eve-input');
    const hash = new URLSearchParams(url.hash.slice(1)).get('eve-input');
    return query && query === hash && /^[a-f0-9-]{36}$/i.test(query) ? query : null;
  } catch { return null; }
}

/**
 * Retire an inert browser-start marker only when both durable sides agree it was ours.
 *
 * The app says the input is terminal; storage.local says this Companion previously spent opening
 * authority for that exact id; and the live document says it is still an empty reusable page.
 * A browser restart may assign a new tab id, so that last case is accepted only for a window made
 * entirely of retired app-opening markers. A copied marker in a personal/mixed window is inert and
 * left alone. Failed proof, pinning, navigation or a draft also leaves the page alone.
 */
async function retireTerminalInputMarkers(activeIds, retiredIds, closingIds = []) {
  if (!Array.isArray(activeIds)) return;
  const active = new Set([...activeIds, ...closingIds]);
  // A mixed-version app can publish the old complete active-id set without terminal marker ids.
  // Preserve the previous retirement contract in that case; the richer close handshake begins
  // only when both sides speak the new projection.
  if (!Array.isArray(retiredIds)) {
    for (const id of Object.keys(inputOpenings)) if (!active.has(id)) delete inputOpenings[id];
    await persistLive();
    return;
  }
  const retired = new Set(retiredIds);
  const stale = Object.entries(inputOpenings).filter(([id]) => !active.has(id));
  if (!stale.length) {
    await persistLive();
    return;
  }
  const tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
  let changed = false;
  for (const [id, opening] of stale) {
    if (!retired.has(id)) {
      delete inputOpenings[id];
      changed = true;
      continue;
    }
    const candidates = tabs.filter(tab => desktopInputMarker(tab) === id);
    if (!candidates.length) {
      delete inputOpenings[id];
      changed = true;
      continue;
    }
    if (candidates.length !== 1) continue;
    const tab = candidates[0];
    if (!Number.isInteger(tab.id) || tab.pinned || tab.pendingUrl) continue;
    const sameElectedTab = opening?.tab === tab.id;
    const peers = Number.isInteger(tab.windowId) ? tabs.filter(row => row.windowId === tab.windowId) : [];
    const isolatedRetiredWindow = peers.length > 0 && peers.every(peer => {
      const marker = desktopInputMarker(peer);
      return marker && retired.has(marker) && Object.prototype.hasOwnProperty.call(inputOpenings, marker);
    });
    if (!sameElectedTab && !isolatedRetiredWindow) continue;
    const key = String(tab.id);
    const source = { tab: tab.id, documentId: tabDocuments[key], navigationEpoch: tabEpochs[key] };
    if (!source.documentId || !ownsDocument(source)) continue;
    const proof = await inputReuseProbe(tab.id, source.documentId);
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (proof?.safe !== true || proof.navigationEpoch !== source.navigationEpoch || !ownsDocument(source) ||
        !current || current.pinned || current.pendingUrl || desktopInputMarker(current) !== id) continue;
    await closeTabLogged(tab.id, current, 'terminal-input-marker', 'page close check + same marker');
    delete inputOpenings[id];
    changed = true;
  }
  // Keep the old publication barrier too: an app status carrying the complete active-id set is
  // the durable retirement decision even when this pass had no stale row to remove.
  if (changed || Array.isArray(activeIds)) await persistLive();
}

function offerDesktopInput(tabId, message, options) {
  // The reply is not a delivery receipt: the content script synchronously owns
  // one desktopInputBusy slot, then the app's durable browser claim and one-time
  // sendAuthorizedAt fence every later offer. Waiting here only starves repairs.
  const offer = options ? chrome.tabs.sendMessage(tabId, message, options) : chrome.tabs.sendMessage(tabId, message);
  void offer.catch(() => undefined);
}

/**
 * Make the exact elected app-input document render-capable before offering work.
 *
 * Selecting a tab does not take OS focus, but a minimized app-owned background
 * window can remain renderer-throttled even while its service worker is awake.
 * Restore only the window this profile has durably claimed for background chats;
 * never raise an unrelated Chrome window and never create a replacement tab here.
 */
async function desktopInputTargetProtected(tab, conversationId = null) {
  if (!tab || !Number.isInteger(tab.id)) return false;
  const documentId = typeof tabDocuments[String(tab.id)] === 'string'
    ? tabDocuments[String(tab.id)]
    : null;
  const reply = await tabReply(
    tab.id,
    { type: 'clf-browser-repair-state', conversationId: conversationId || '' },
    documentId ? { documentId } : undefined,
    750
  );
  // Focus is a destructive browser mutation from the user's point of view. If the exact page
  // cannot prove that it is safe, preserve it rather than guessing that a silent/unreachable
  // recorder has no draft or active voice/typing state.
  if (reply?.ok !== true) return true;
  if (reply.protect !== true) return false;
  // Existing conversations treat any live preservation signal as authoritative. A fresh
  // app-owned bootstrap may legitimately replace ChatGPT's stale autosaved home draft, but a
  // trusted human edit always wins and makes Eve wait for as long as that authored draft remains.
  if (conversationId) return true;
  return reply.reason !== 'stale_draft';
}

/**
 * Refuse a browser tab selection that would replace the tab the human is currently looking at.
 *
 * `chrome.tabs.update(..., { active: true })` does not raise Chrome, but inside a focused Chrome
 * window it still steals the visible page and its keyboard focus. That is just as disruptive as
 * an OS-level focus change when the user is typing. App-owned background windows remain usable:
 * selecting a tab there is transport scaffolding and cannot replace the human's foreground tab.
 *
 * When the target window is focused, only the already-active tab may proceed. This deliberately
 * fails closed for non-ChatGPT/personal foreground tabs too; the Companion has no authority to
 * decide that replacing an unrelated page is harmless merely because it cannot inspect its input.
 */
async function foregroundTabAllowsSelection(tab) {
  // Real chrome.tabs.Tab objects always carry windowId. Keep synthetic/legacy harness rows that
  // predate that field on their old path; live Chrome still takes the focused-window gate below.
  if (!tab || !Number.isInteger(tab.id)) return false;
  if (!Number.isInteger(tab.windowId)) return true;
  const window = await chrome.windows.get(tab.windowId);
  if (!window?.focused) return true;
  const active = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  const foreground = active.find(candidate => candidate && Number.isInteger(candidate.id));
  return foreground?.id === tab.id;
}

async function prepareDesktopInputTarget(tab, conversationId = null) {
  if (!tab || !Number.isInteger(tab.id)) return false;
  try {
    const current = await chrome.tabs.get(tab.id);
    if (!current || current.pendingUrl) return false;
    if (await desktopInputTargetProtected(current, conversationId)) return false;
    if (!await foregroundTabAllowsSelection(current)) return false;
    await chrome.tabs.update(current.id, { active: true });
    if (Number.isInteger(current.windowId)) {
      const owned = await storedBackgroundWindow();
      if (owned?.id === current.windowId && owned.state === 'minimized' &&
          await appCreatedBackgroundWindow(owned.id)) {
        // The canonical window may now be Prime's real window, minimized by its human.
        // A background input must not restore that window merely to hydrate its editor.
        const tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
        const holdsPrime = !!chatHostPrimeConversationId && tabs.some(tab =>
          !tab.pendingUrl && tab.windowId === current.windowId &&
          conversationForTab(tab) === chatHostPrimeConversationId);
        if (!holdsPrime) await chrome.windows.update(current.windowId, { state: 'normal', focused: false });
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Chrome registration, a matching /c URL, and a connected service worker only
 * prove transport. The *registered current document* must report that its
 * recorder has restored the turn and ChatGPT has hydrated a usable native
 * composer before a restart wake may even select the tab. A false/missing
 * response is transient: the app-owned outbox stays queued for the 30s retry
 * alarm or a later document registration. This never claims or sends input.
 */
const restartWakeReadinessWatches = new Map();
async function provenRestartWakeDocument(tab, input) {
  const target = cleanConversationId(input?.conversationId);
  if (!tab || !Number.isInteger(tab.id) || !target || tab.pendingUrl) return null;
  const key = String(tab.id);
  const source = { tab: tab.id, documentId: tabDocuments[key], navigationEpoch: tabEpochs[key] };
  if (!ownsDocument(source)) return null;
  const before = await chrome.tabs.get(tab.id).catch(() => null);
  if (!before || before.pendingUrl || before.url !== tab.url || conversationForTab(before) !== target) return null;
  const reply = await tabReply(tab.id,
    { type: 'clf-restart-wake-readiness', conversationId: target,
      ...(input.recoveryTurnId ? { recoveryTurnId: input.recoveryTurnId } : {}) },
    { documentId: source.documentId }, 1000);
  const after = await chrome.tabs.get(tab.id).catch(() => null);
  if (reply?.ok === true && reply.ready === false && ownsDocument(source) &&
      after && !after.pendingUrl && after.url === before.url && conversationForTab(after) === target) {
    // Install a one-shot readiness notification in this exact owned document.
    // It only schedules a fresh /status check; the document cannot authorize Send.
    if (restartWakeReadinessWatches.size >= 100) restartWakeReadinessWatches.clear();
    restartWakeReadinessWatches.set(input.id, { ...source, conversationId: target });
    await tabReply(tab.id, { type: 'clf-watch-restart-wake-readiness', id: input.id,
      conversationId: target, ...(input.recoveryTurnId ? { recoveryTurnId: input.recoveryTurnId } : {}) },
    { documentId: source.documentId }, 1000);
  }
  if (reply?.ready === true) restartWakeReadinessWatches.delete(input.id);
  return reply?.ok === true && reply.ready === true && reply.conversationId === target &&
    reply.navigationEpoch === source.navigationEpoch && ownsDocument(source) &&
    after && !after.pendingUrl && after.url === before.url && conversationForTab(after) === target
    ? source : null;
}

/**
 * A newly-created fresh ChatGPT tab used to stop at the eve-input marker and depend on the next
 * maintenance sweep to offer its already-durable input. If that sweep was delayed or the service
 * worker briefly slept, the user was left looking at an inert blank ChatGPT home forever.
 *
 * Wait only for this exact elected tab to finish navigation and register one owned content
 * document. This spends no new opening authority and performs no claim/send itself; the ordinary
 * content-side durable claim remains the one delivery fence. Failure simply leaves the row queued
 * for the normal later sweep.
 */
async function waitFreshDesktopInputTarget(tabId, inputId, timeoutMs = 15000, projectEntry = null) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || tab.pinned) return null;
    if (freshDesktopInputMarker(tab, projectEntry) !== inputId) {
      // Chrome can initially return about:blank for a tab we *just created*,
      // before the elected marked navigation is observable. A premature return
      // used to strand the first fresh-chat message until a later maintenance
      // sweep. Wait briefly ONLY in that unowned bootstrap state; an actual
      // document or any nonblank unrelated URL immediately ends this election.
      const transient = !tab.pendingUrl && (!tab.url || tab.url === 'about:blank') &&
        !tabDocuments[String(tabId)] && inputOpenings[inputId]?.tab === tabId;
      if (!transient) return null;
      await new Promise(resolve => setTimeout(resolve, 100));
      continue;
    }
    const documentId = tabDocuments[String(tabId)];
    const source = { tab: tabId, documentId, navigationEpoch: tabEpochs[String(tabId)] };
    if (!tab.pendingUrl && documentId && ownsDocument(source)) return tab;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return null;
}

/**
 * Put an acknowledged scheduled run back into the same hidden background posture as worker work.
 *
 * Generic browser inputs briefly select their tab and restore the app-owned background window so
 * ChatGPT's renderer is allowed to mount the composer and witness native Send. That visibility is
 * transport scaffolding, not user intent. A Schedule run has nobody watching that window, and
 * leaving it normal after Send makes it unlike the worker lane for the whole generation.
 *
 * The caller invokes this only after ackDesktopInput() has durably captured the exact native user
 * message receipt, so minimizing can never turn an uncertain click into permission to resend.
 * Never minimize a window the user has focused, and re-prove the exact document/window after every
 * await so a navigation or ownership change fails closed.
 */
async function returnScheduledInputToBackground(source) {
  if (!source || !ownsDocument(source)) return false;
  try {
    const tab = await chrome.tabs.get(source.tab);
    const owned = await storedBackgroundWindow();
    if (!tab || !owned || tab.windowId !== owned.id || owned.focused === true ||
        !ownsDocument(source) || !await appCreatedBackgroundWindow(owned.id)) return false;
    // An app-created Schedule tab does not own any neighbor in a shared browser window.
    // Minimize only when it is the sole tab; this protects Prime, unrelated human tabs,
    // pinned tabs, and other background work even when the human is not focused there.
    const tabs = await chrome.tabs.query({ windowId: owned.id });
    if (tabs.length !== 1 || tabs[0]?.id !== source.tab ||
        (chatHostPrimeConversationId && conversationForTab(tab) === chatHostPrimeConversationId)) return false;
    const latestTab = await chrome.tabs.get(source.tab);
    const latestWindow = await chrome.windows.get(owned.id);
    if (!latestTab || latestTab.windowId !== owned.id || latestTab.pinned || latestTab.pendingUrl ||
        latestTab.url !== tab.url || latestWindow?.focused === true || !ownsDocument(source)) return false;
    const finalTabs = await chrome.tabs.query({ windowId: owned.id });
    if (finalTabs.length !== 1 || finalTabs[0]?.id !== source.tab) return false;
    if (latestWindow?.state !== 'minimized') {
      await chrome.windows.update(owned.id, { state: 'minimized', focused: false });
    }
    return true;
  } catch {
    return false;
  }
}

function temporaryChatRoute(address) {
  try {
    const url = new URL(address || '');
    return url.searchParams.get('temporary-chat') === 'true' && /^\/c\/[0-9a-f-]{36}$/i.test(url.pathname) ? url.pathname : null;
  } catch { return null; }
}
async function rememberPlannerRoute(tabId, address) {
  const route = temporaryChatRoute(address);
  if (!route) return;
  await load();
  const opening = Object.values(inputOpenings).find(row => row.tab === tabId && row.planner === true && !row.route);
  if (!opening) return;
  opening.route = route;
  await persistLive();
}

async function keepBrowserOpen(windowId) {
  const others = await chrome.windows.getAll({ windowTypes: ['normal'] }).catch(() => []);
  if (!others.some(row => row.id !== windowId && row.incognito !== true)) await chrome.tabs.create({ windowId, active: false });
}

async function deliverDesktopInputs(inputs, background, reusableConversations = [], activeIds) {
  if (!Array.isArray(inputs)) return false;
  if (!inputs.length) return false;
  let browserPrioritySpent = false;
  let tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
  const elections = inputOpenings;
  const elect = async (id, record) => {
    browserPrioritySpent = true;
    // A linked Project's id is part of the *same* opening custody across preparing/ready
    // transitions. The exact tab and Project must both match a later missing-Project verdict.
    const planner = inputs.some(input => input?.id === id && input.lifetime === 'temporary-planner');
    elections[id] = { ...record, ...(record.project ? {} : elections[id]?.project ? { project: elections[id].project } : {}),
      ...(planner ? { planner: true } : {}) };
    await persistLive();
  };
  // A fresh chat of a linked Eve project opens inside that exact native ChatGPT Project. A cold
  // Project address errors in ChatGPT's loader, so the tab opens one known chat inside it and
  // content.js follows that chat's native Project link (the Compact & Resume entry) before typing.
  const projectEntryOf = input => {
    const entry = input?.projectEntry;
    return entry && typeof entry === 'object' && typeof entry.id === 'string' && /^g-p-[0-9a-f]{32}$/.test(entry.id) &&
      cleanConversationId(entry.sourceConversationId) ? { id: entry.id, sourceConversationId: entry.sourceConversationId } : null;
  };
  const matchesInput = (input, tab) => {
    if (!input || !/^[a-f0-9-]{36}$/i.test(input.id)) return false;
    const target = cleanConversationId(input.conversationId);
    if (target) return conversationForTab(tab) === target;
    try {
      const url = new URL(tab.pendingUrl || tab.url || '');
      return url.searchParams.get('eve-input') === input.id || new URLSearchParams(url.hash.slice(1)).get('eve-input') === input.id;
    } catch { return false; }
  };
  const closing = inputs.filter(input => input?.close === true && Object.prototype.hasOwnProperty.call(elections, input.id));
  for (const input of [...inputs.filter(input => input?.close !== true).slice(0, 50), ...closing]) {
    if (!input || !/^[a-f0-9-]{36}$/i.test(input.id)) continue;
    const target = cleanConversationId(input.conversationId);
    const marker = `eve-input=${encodeURIComponent(input.id)}`;
    const candidates = tabs.filter(tab => matchesInput(input, tab));
    // Multiple tabs can show the same conversation after Resume/Open-in-Eva.
    // Route new durable input to the tab the user is actually using; the lowest tab id can hand old queued work to a stale duplicate while the active tab carries the live turn.
    let tab = candidates.sort((a, b) => Number(b.active === true) - Number(a.active === true) || a.id - b.id)[0];
    let elected = elections[input.id];
    let recoveredReuse = null;
    // A queued checkpoint follows the app's durable session rebind. Transfer only
    // to an already-existing successor tab, never reopen a closed elected target.
    if (target && cleanConversationId(input.supersededConversationId) &&
        input.supersededConversationId !== target && elected && elected.conversationId !== target && tab) {
      await elect(input.id, { tab: tab.id, stage: 'ready', conversationId: target });
      elected = elections[input.id];
    }
    if (elected?.tab != null) tab = candidates.find(candidate => candidate.id === elected.tab);
    // Browser session restore can report zero tabs while Chrome is still booting.
    // A Prime restart wake has exactly one recorded conversation: never invent a
    // second chat tab during that gap. The same durable row is reconsidered on
    // each maintenance wake when its exact restored conversation becomes visible.
    if (input.restartWake === true && !tab) continue;
    // A prepare receipt can be lost after its exact document changes nothing. Do
    // not replay from elapsed time: only the still-elected, still-owned document
    // can prove that it is idle again and therefore no old preparation is live.
    if (!tab && !target && elected?.stage === 'preparing' && Number.isInteger(elected.tab)) {
      const candidate = tabs.find(row => row.id === elected.tab);
      const reusable = new Set(reusableConversations);
      // A completed conversation registry entry can survive New Chat and an
      // extension reload. Only a concrete current/pending /c URL may protect a
      // different conversation here; an unmarked home must reach the exact
      // document/epoch/idle probe instead of deadlocking on stale metadata.
      const concreteConversation = conversationFromUrl(candidate?.url) || conversationFromUrl(candidate?.pendingUrl);
      if (candidate) {
        if (candidate.pinned || candidate.pendingUrl || modelCatalogTarget?.tab === candidate.id ||
            (concreteConversation && !reusable.has(concreteConversation))) continue;
        const source = { tab: candidate.id, documentId: tabDocuments[String(candidate.id)], navigationEpoch: tabEpochs[String(candidate.id)] };
        if (!ownsDocument(source)) continue;
        const proof = await inputReuseProbe(candidate.id, source.documentId);
        const current = await chrome.tabs.get(candidate.id).catch(() => null);
        if (proof?.safe !== true || proof.navigationEpoch !== source.navigationEpoch || !ownsDocument(source) ||
            !current || current.pinned || current.pendingUrl || current.url !== candidate.url) continue;
        // Logically clear this pass for one same-tab retry while the durable row
        // remains custody if the document changes before preparation begins.
        elected = null;
        recoveredReuse = source;
      }
    }
    if (input.close === true && input.lifetime === 'temporary-planner') {
      tab = elected?.tab != null ? tabs.find(candidate => candidate.id === elected.tab) : null;
      if (!tab) {
        delete elections[input.id];
        await persistLive();
        continue;
      }
      if (tab.pinned) continue;
      // Preserve the warm planner until newer app work has an actual browser tab.
      // Terminal input metadata is the lifecycle authority, including after restart;
      // unrelated personal/catalog tabs are not a replacement for this handoff.
      const replacements = Array.isArray(input.replacements) ? input.replacements : [];
      const replacement = tabs.find(candidate => candidate.id !== tab.id && replacements.some(next => matchesInput(next, candidate)));
      if (!replacement && input.retire !== true) continue;
      const documentId = tabDocuments[String(tab.id)];
      const source = { tab: tab.id, documentId, navigationEpoch: tabEpochs[String(tab.id)] };
      try {
        browserPrioritySpent = true;
        const proof = await tabReply(tab.id, { type: 'clf-close-temporary-planner', id: input.id, owner: input.owner,
          ...(elected.route ? { route: elected.route } : {}) }, { documentId });
        const current = await chrome.tabs.get(tab.id);
        const successor = replacement ? await chrome.tabs.get(replacement.id) : null;
        const currentUrl = new URL(current.url || 'about:blank');
        const helperUrl = String(current.url || '').includes(marker) ||
          temporaryChatRoute(current.url) !== null;
        const neighbours = Number.isInteger(current.windowId)
          ? (await chrome.tabs.query({ windowId: current.windowId })).filter(row => row.windowId === current.windowId && row.id !== current.id) : null;
        if (proof?.safe === true && ownsDocument(source) && !current.pinned && !current.pendingUrl && helperUrl &&
            (input.retire === true || (successor && replacements.some(next => matchesInput(next, successor))))) {
          if (neighbours?.length === 0) await keepBrowserOpen(current.windowId);
          await closeTabLogged(tab.id, current, 'decision-helper', 'own opening record + page close check');
          delete elections[input.id];
          await persistLive();
        }
      } catch { /* only the exact still-owned temporary document may close */ }
      continue;
    }
    // An existing target spends the same opening authority as a newly created tab.
    // A later user-close or duplicate document cannot transfer that election.
    if (tab && !elected) await elect(input.id, { tab: tab.id, stage: 'ready', conversationId: target });
    if (!tab) {
      // Handout is opening authority, not a missing delivery receipt. A closed or
      // unresponsive elected document never grants another opening attempt.
      if (elections[input.id] && !recoveredReuse) {
        if (!target && !input.lifetime && Number.isInteger(elected?.tab) && ['ready', 'preparing'].includes(elected.stage)) {
          const currentTabs = await chrome.tabs.query({}).catch(() => null);
          if (Array.isArray(currentTabs) && !currentTabs.some(row => row.id === elected.tab || matchesInput(input, row))) {
            void call('/input/opening-unavailable', { method: 'POST', body: JSON.stringify({ id: input.id, tab: elected.tab, stage: elected.stage }) })
              .then(async reply => {
                if (reply?.ok && reply.data?.reopen === true && inputOpenings[input.id]?.tab === elected.tab) {
                  delete inputOpenings[input.id];
                  await persistLive();
                }
              }).catch(() => undefined);
          }
        }
        continue;
      }
      if (Object.keys(elections).length >= 1000) continue;
      const projectEntry = projectEntryOf(input);
      const url = target ? `https://chatgpt.com/c/${encodeURIComponent(target)}`
        : projectEntry ? `https://chatgpt.com/c/${encodeURIComponent(projectEntry.sourceConversationId)}?${marker}#${marker}`
        : `https://chatgpt.com/?${input.lifetime === 'temporary-planner' ? 'temporary-chat=true&' : ''}${marker}#${marker}`;
      if (!target && input.lifetime !== 'temporary-planner') {
        const reusable = new Set(reusableConversations);
        // A tab carrying an app command marker belongs to that command (a Compact & Resume successor
        // or worker bootstrap) and is never elected for another input; see content.js inputReuseSafe.
        const choices = tabs.filter(candidate => !candidate.pinned && !candidate.pendingUrl && modelCatalogTarget?.tab !== candidate.id &&
          !commandMarkerFromUrl(candidate.url) &&
          (recoveredReuse ? candidate.id === recoveredReuse.tab :
            (!conversationForTab(candidate) || reusable.has(conversationForTab(candidate)))))
          .sort((a, b) => Number(!!conversationForTab(a)) - Number(!!conversationForTab(b)) || a.id - b.id);
        for (const candidate of choices) {
          const source = { tab: candidate.id, documentId: tabDocuments[String(candidate.id)], navigationEpoch: tabEpochs[String(candidate.id)] };
          if (!ownsDocument(source)) continue;
          const proof = recoveredReuse?.tab === source.tab && recoveredReuse.documentId === source.documentId && recoveredReuse.navigationEpoch === source.navigationEpoch
            ? { safe: true, navigationEpoch: source.navigationEpoch }
            : await inputReuseProbe(candidate.id, source.documentId);
          const current = await chrome.tabs.get(candidate.id).catch(() => null);
          if (proof?.safe !== true || proof.navigationEpoch !== source.navigationEpoch || !ownsDocument(source) ||
              !current || current.pinned || current.pendingUrl || current.url !== candidate.url) continue;
          const nativeProject = projectEntryOf(input)?.id;
          await elect(input.id, { tab: candidate.id, stage: 'preparing',
            ...(nativeProject ? { project: nativeProject } : {}) });
          const owner = (await chrome.storage.session.get('modelCatalogOwner')).modelCatalogOwner;
          if (owner?.tab === candidate.id) await chrome.storage.session.set({ modelCatalogOwner: { ...owner, handedToInput: input.id } });
          // A completed conversation is reusable, but its React document is not a safe New Chat
          // boundary. ChatGPT can briefly paint an empty route/new composer while the old
          // conversation state still owns Send, which let a fresh Plans review append to the
          // previous %plans chat. Reuse the same Eve-owned tab through a top-level navigation so
          // the next content document starts directly on this exact input marker.
          // The in-page New Chat control always lands at the site root, never inside a Project,
          // so a Project destination is likewise reached by top-level navigation to its entry chat.
          if (conversationFromUrl(current.url) || projectEntry) {
            reportTabEvent('reuse', 'fresh-input', current, { inputId: input.id, proof: 'app reusable list + input reuse probe' });
            try { await chrome.tabs.update(candidate.id, { url }); } catch { /* preparing custody retries only this exact elected tab */ }
            break;
          }
          const prepared = await prepareDesktopInputReceipt(candidate.id, input.id, source.documentId);
          const latest = await chrome.tabs.get(candidate.id).catch(() => null);
          if (!latest || latest.pendingUrl || tabDocuments[String(candidate.id)] !== source.documentId) break;
          if (prepared?.ready === true && matchesInput(input, latest)) {
            await elect(input.id, { tab: candidate.id, stage: 'ready' });
            tab = latest;
            if (!await prepareDesktopInputTarget(tab, null)) continue;
            offerDesktopInput(tab.id, { type: 'clf-desktop-input', id: input.id, conversationId: null,
              ...(input.recoveryTurnId ? { recoveryTurnId: input.recoveryTurnId } : {}) });
          } else if (prepared?.fallback === true && prepared.preSend === true) {
            // Explicit native transition failure, before claim/insertion/send, owns
            // exactly one replacement. Persist that expenditure before Chrome awaits.
            await elect(input.id, { tab: null, stage: 'opening', fallbackUsed: true });
            tab = await createChatTab(url, background);
            await elect(input.id, { tab: tab.id, stage: 'ready', fallbackUsed: true });
            tabs.push(tab);
          }
          break;
        }
        if (elections[input.id]) continue;
      }
      const nativeProject = projectEntryOf(input)?.id;
      await elect(input.id, { tab: null, stage: 'opening', conversationId: target,
        ...(nativeProject ? { project: nativeProject } : {}) });
      tab = await createChatTab(url, background);
      await elect(input.id, { tab: tab.id, stage: 'ready', conversationId: target });
      tabs.push(tab);
      if (!target) {
        // Detached: the wait for this tab's load must not hold the maintenance flight (other inputs,
        // pruning and the next wake). The content-side durable claim stays the one delivery fence.
        const createdId = tab.id;
        void (async () => {
          const ready = await waitFreshDesktopInputTarget(createdId, input.id, 15000, projectEntry);
          if (!ready || !await prepareDesktopInputTarget(ready, null)) return;
          offerDesktopInput(ready.id, { type: 'clf-desktop-input', id: input.id, conversationId: null,
            ...(projectEntryOf(input) ? { projectEntry: projectEntryOf(input) } : {}),
            ...(input.directTurn ? { directTurn: input.directTurn } : {}),
            ...(input.recoveryTurnId ? { recoveryTurnId: input.recoveryTurnId } : {}),
            ...(input.lifetime ? { lifetime: input.lifetime } : {}) });
        })().catch(() => undefined);
      }
      continue;
    }
    if (!target && elected?.stage === 'preparing' && !tab.pendingUrl && matchesInput(input, tab)) {
      await elect(input.id, { ...elected, tab: tab.id, stage: 'ready' });
      elected = elections[input.id];
    }
    const wakeDocument = input.restartWake === true ? await provenRestartWakeDocument(tab, input) : null;
    if (input.restartWake === true && !wakeDocument) continue;
    browserPrioritySpent = true;
    if (!await prepareDesktopInputTarget(tab, target)) continue;
    // Selecting an owned background tab can wake React and replace its editor.
    // Re-prove the *same* document before offering. The content script rechecks
    // again before the claim and native Send, so an intervening navigation or
    // human action cannot inherit this authorization.
    if (wakeDocument) {
      const again = await provenRestartWakeDocument(tab, input);
      if (!again || again.documentId !== wakeDocument.documentId || again.navigationEpoch !== wakeDocument.navigationEpoch) continue;
    }
    offerDesktopInput(tab.id, { type: 'clf-desktop-input', id: input.id, conversationId: target,
      ...(input.restartWake === true ? { restartWake: true } : {}),
      ...(!target && projectEntryOf(input) ? { projectEntry: projectEntryOf(input) } : {}),
      ...(input.directTurn ? { directTurn: input.directTurn } : {}),
      ...(input.recoveryTurnId ? { recoveryTurnId: input.recoveryTurnId } : {}),
      ...(input.lifetime ? { lifetime: input.lifetime } : {}) },
      wakeDocument ? { documentId: wakeDocument.documentId } : undefined);
  }
  return browserPrioritySpent;
}

// A read-only catalog inspection must never hold the recovery maintenance flight.
const stopOffers = new Set();
async function offerStopTurns(requests, background = false) {
  if (!Array.isArray(requests)) return;
  await load();
  for (const [id, row] of Object.entries(stopOpenings)) if (row.expiresAt <= Date.now()) delete stopOpenings[id];
  const offers = [];
  for (const request of requests.slice(0, 40)) {
    if (!request || !commandMarkerId(request.id) || !cleanConversationId(request.conversationId) ||
        typeof request.turnId !== 'string' || !request.turnId || request.turnId.length > 256 || stopOffers.has(request.id)) continue;
    stopOffers.add(request.id);
    offers.push((async () => {
      const current = () => !Number.isFinite(request.expiresAt) || request.expiresAt > Date.now();
      if (!current()) return;
      const tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
      if (!current()) return;
      let election = stopOpenings[request.id];
      if (election && (election.conversationId !== request.conversationId || election.turnId !== request.turnId)) return;
      const matches = tab => conversationFromUrl(tab.pendingUrl || tab.url) === request.conversationId;
      let tab = election ? tabs.find(candidate => candidate.id === election.tab && matches(candidate)) : tabs.find(matches);
      if (!election) {
        // Old app versions may offer an existing document without an absolute lifetime.
        // They cannot authorize an opening that would outlive the owning Stop command.
        if (!Number.isFinite(request.expiresAt)) {
          if (!tab) return;
        } else {
          if (Object.keys(stopOpenings).length >= 1000) return;
          election = { tab: tab?.id ?? null, conversationId: request.conversationId, turnId: request.turnId, expiresAt: request.expiresAt };
          stopOpenings[request.id] = election;
          await persistLive();
          if (!current()) return;
          if (!tab) {
            // Spend before Chrome awaits; a lost creation reply must not open another tab.
            const opened = await createChatTab(`https://chatgpt.com/c/${encodeURIComponent(request.conversationId)}`, background);
            election.tab = opened.id;
            await persistLive();
            return; // the new document must register and adopt its exact native turn first
          }
        }
      }
      if (!tab) return;
      const key = String(tab.id), documentId = tabDocuments[key], navigationEpoch = tabEpochs[key];
      if (!documentId || tabConversations[key] !== request.conversationId) return;
      const source = { tab: tab.id, documentId, navigationEpoch };
      const latest = await chrome.tabs.get(tab.id);
      if (!current() || !ownsDocument(source) || latest.pendingUrl || conversationFromUrl(latest.url) !== request.conversationId) return;
      await chrome.tabs.sendMessage(tab.id, { type: 'clf-stop-turn', id: request.id,
        conversationId: request.conversationId, turnId: request.turnId }, { documentId });
    })().catch(() => undefined).finally(() => stopOffers.delete(request.id)));
  }
  await Promise.all(offers);
}

let modelCatalogFlight = null;
let modelCatalogTarget = null;
const MODEL_CATALOG_TARGET_KEY = 'modelCatalogTarget';

function validModelCatalogTarget(value) {
  return Boolean(value) &&
    typeof value === 'object' &&
    /^[a-f0-9-]{36}$/i.test(value.nonce || '') &&
    Number.isInteger(value.tab) &&
    typeof value.url === 'string' && value.url.length > 0 && value.url.length <= 4096 &&
    (value.documentId === undefined || (typeof value.documentId === 'string' && value.documentId.length > 0)) &&
    (value.navigationEpoch === undefined || (Number.isSafeInteger(value.navigationEpoch) && value.navigationEpoch >= 0));
}

async function holdModelCatalogTarget(target) {
  modelCatalogTarget = target;
  try {
    await chrome.storage.session.set({ [MODEL_CATALOG_TARGET_KEY]: target });
  } catch {
    // The live worker still has exact custody. A failed session write must not turn a
    // usable observation into a different browser-opening decision.
  }
}

async function currentModelCatalogTarget(nonce) {
  if (modelCatalogTarget) return modelCatalogTarget.nonce === nonce ? modelCatalogTarget : null;
  try {
    const stored = (await chrome.storage.session.get(MODEL_CATALOG_TARGET_KEY))[MODEL_CATALOG_TARGET_KEY];
    if (!validModelCatalogTarget(stored) || stored.nonce !== nonce) return null;
    modelCatalogTarget = stored;
    return stored;
  } catch {
    return null;
  }
}

async function releaseModelCatalogTarget(nonce) {
  if (modelCatalogTarget?.nonce === nonce) modelCatalogTarget = null;
  try {
    const stored = (await chrome.storage.session.get(MODEL_CATALOG_TARGET_KEY))[MODEL_CATALOG_TARGET_KEY];
    if (validModelCatalogTarget(stored) && stored.nonce === nonce) await chrome.storage.session.remove(MODEL_CATALOG_TARGET_KEY);
  } catch {
    // A later request overwrites stale custody; the app-side nonce still rejects it.
  }
}

/**
 * Automatic Guided setup (src/main/setup-automation.ts). The app publishes one step at a time on
 * the status poll; this runs that step's fixed script in the right page and posts the result back
 * over the authenticated local bridge. The browser stays an ordinary browser: no automation mode,
 * nothing a sign-in page can tell apart from a person using an extension. Sign-in is never scripted.
 */
let setupAutomationFlight = null;
const setupAutomationFinished = new Set();
const SETUP_STEP_PAGES = {
  tunnel: 'https://platform.openai.com/settings/organization/tunnels',
  'api-key': 'https://platform.openai.com/settings/organization/api-keys',
  'chatgpt-app': 'https://chatgpt.com/plugins'
};

/** The step's page in this browser, opened in the foreground so the person can watch it happen. */
async function setupStepTab(step) {
  const target = new URL(SETUP_STEP_PAGES[step]);
  const tabs = await chrome.tabs.query({ url: `${target.origin}/*` });
  let tab = tabs.find(candidate => {
    try { return new URL(candidate.url || '').pathname === target.pathname; } catch { return false; }
  });
  if (tab) await chrome.tabs.update(tab.id, { active: true });
  else tab = await chrome.tabs.create({ url: target.href, active: true });
  const deadline = Date.now() + 30000;
  for (;;) {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (!current) throw new Error('The setup tab was closed.');
    let url = null;
    try { url = new URL(current.url || current.pendingUrl || ''); } catch { /* still loading */ }
    if (current.status === 'complete' && url) {
      if (url.origin === target.origin && url.pathname === target.pathname) return current.id;
      // Sign-in is the person's: a login page means this browser is not signed in there yet.
      if (/(^|\.)auth\.openai\.com$/.test(url.hostname) || /\/(log-?in|auth)/.test(url.pathname)) {
        throw new Error(`Sign in at ${target.hostname} in this browser first, then try again.`);
      }
    }
    if (Date.now() >= deadline) throw new Error(`${target.hostname} did not finish loading.`);
    await new Promise(resolve => setTimeout(resolve, 400));
  }
}

/**
 * One setup step, run inside the provider page. Self-contained: it is serialized into the page by
 * chrome.scripting, so it may only use its arguments and the page's DOM. Element choices are the
 * ones read from the live pages on 2026-10-13 (visible labels, ARIA names and native ids; their CSS
 * class names are generated and change between deployments).
 */
async function setupPageStep(step, params) {
  const run = async () => {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const waitFor = async (read, ms, what) => {
    const deadline = Date.now() + ms;
    for (;;) {
      const value = read();
      if (value) return value;
      if (Date.now() >= deadline) throw new Error(`${what} did not appear.`);
      await sleep(200);
    }
  };
  const text = node => (node?.innerText || node?.textContent || '').replace(/\s+/g, ' ').trim();
  const visible = node => !!node && node.getClientRects().length > 0 && !node.closest('[hidden],[aria-hidden="true"],[inert]');
  const button = (root, label) => [...root.querySelectorAll('button,[role="button"]')].find(node => visible(node) && text(node) === label) || null;
  const dialogWith = title => [...document.querySelectorAll('[role="dialog"]')].reverse().find(node => visible(node) && text(node).startsWith(title)) || null;
  const press = node => {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      node.dispatchEvent(new (type.startsWith('pointer') ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
    }
    node.click();
  };
  const setValue = (node, value) => {
    const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : node instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(node, value);
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const enter = node => {
    node.focus();
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  };

  if (step === 'tunnel') {
    const create = await waitFor(() => button(document, 'Create tunnel'), 20000, 'The Create tunnel button');
    const tunnelOfRow = row => (text(row).match(/tunnel_[0-9a-f]{32}/) || [])[0] || null;
    const nameOfRow = row => {
      const cell = row.cells?.[0];
      const leaf = cell && [...cell.querySelectorAll('*')].find(node => !node.children.length && text(node));
      return leaf ? text(leaf) : text(cell);
    };
    const rows = () => [...document.querySelectorAll('main table tbody tr')];
    // A tunnel this setup already made (a retry, or a re-run) is reused instead of duplicated.
    const existing = rows().find(row => nameOfRow(row) === params.name && tunnelOfRow(row));
    if (existing) return { tunnelId: tunnelOfRow(existing), reused: true };
    const before = new Set(rows().map(tunnelOfRow).filter(Boolean));
    press(create);
    const dialog = await waitFor(() => dialogWith('Create tunnel'), 8000, 'The Create tunnel form');
    const name = [...dialog.querySelectorAll('input[type="text"]')].find(node => !/search/i.test(node.getAttribute('placeholder') || ''));
    const description = dialog.querySelector('textarea');
    if (!name || !description) throw new Error('The Create tunnel form changed.');
    setValue(name, params.name);
    setValue(description, params.description);
    const workspace = dialog.querySelector('input[placeholder^="Search workspaces"]') ||
      [...dialog.querySelectorAll('input[role="combobox"]')].pop();
    if (!workspace) throw new Error('The ChatGPT workspace field is missing.');
    press(workspace);
    workspace.focus();
    const options = await waitFor(() => {
      const found = [...document.querySelectorAll('[role="option"][id^="select-option-"]')].filter(visible);
      return found.length ? found : null;
    }, 6000, 'The ChatGPT workspace list');
    // More than one workspace is the person's choice; one is the only answer.
    if (options.length !== 1) throw new Error('Choose the ChatGPT workspace for this tunnel yourself, then continue in the guide.');
    press(options[0]);
    await sleep(400);
    const submit = button(dialog, 'Create');
    if (!submit || submit.disabled) throw new Error('The tunnel could not be created with these details.');
    press(submit);
    const row = await waitFor(() => rows().find(candidate => {
      const id = tunnelOfRow(candidate);
      return id && !before.has(id) && nameOfRow(candidate) === params.name;
    }), 20000, 'The new tunnel');
    return { tunnelId: tunnelOfRow(row), reused: false };
  }

  if (step === 'api-key') {
    const create = await waitFor(() => button(document, 'Create new secret key'), 20000, 'The Create new secret key button');
    press(create);
    const dialog = await waitFor(() => dialogWith('Create new secret key'), 8000, 'The Create new secret key form');
    const radio = label => [...dialog.querySelectorAll('[role="radio"]')].find(node => text(node) === label);
    const owner = radio('You');
    if (owner && owner.getAttribute('aria-checked') !== 'true') press(owner);
    const name = dialog.querySelector('input[placeholder="My Test Key"]') || dialog.querySelector('input[type="text"]');
    if (!name) throw new Error('The API key name field is missing.');
    setValue(name, params.name);
    const restricted = radio('Restricted');
    if (!restricted) throw new Error('The Restricted permission option is missing.');
    press(restricted);
    // Restricted must leave exactly Tunnels' two permissions (Read and Use), on the default project.
    // Rendered text separates a row's label and value; plain text content may not, so allow both.
    await waitFor(() => /Tunnels\s*All selected/.test(text(dialog)) && /(?:^|\D)2 selected permissions/.test(text(dialog)), 6000,
      'The Tunnels permission');
    if (!/\bDefault project\b/.test(text(dialog))) throw new Error('Choose the API key project yourself, then continue in the guide.');
    const submit = [...dialog.querySelectorAll('button[type="submit"]')].find(node => text(node) === 'Create secret key');
    if (!submit || submit.disabled) throw new Error('The API key could not be created with these settings.');
    press(submit);
    // OpenAI shows the new key once. It goes straight back to the app, never into the page or a log.
    const key = await waitFor(() => {
      for (const node of document.querySelectorAll('[role="dialog"] input, [role="dialog"] textarea, [role="dialog"] code, [role="dialog"] pre, [role="dialog"] span, [role="dialog"] div')) {
        const value = node.value || (node.children.length ? '' : node.textContent || '');
        const match = String(value).trim().match(/^sk-[A-Za-z0-9_-]{20,}$/);
        if (match) return match[0];
      }
      return null;
    }, 20000, 'The new API key');
    const done = [...document.querySelectorAll('[role="dialog"] button')].find(node => /^(done|close)$/i.test(text(node)));
    if (done) press(done);
    return { apiKey: key };
  }

  if (step === 'chatgpt-app') {
    const add = await waitFor(() => [...document.querySelectorAll('button[aria-label="Add"][aria-haspopup="menu"]')].find(visible), 20000, 'The Plugins Add button');
    enter(add);
    const item = await waitFor(() => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find(node => text(node) === 'Add custom MCP server'), 6000,
      'Add custom MCP server');
    enter(item);
    item.click();
    const dialog = await waitFor(() => dialogWith('Add custom MCP server'), 8000, 'The Add custom MCP server form');
    if (params.iconBase64) {
      const input = dialog.querySelector('input[type="file"][name="app-icon"]');
      if (input) {
        const bytes = Uint8Array.from(atob(params.iconBase64), char => char.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([bytes], 'icon.png', { type: 'image/png' }));
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    const name = dialog.querySelector('input[placeholder="Custom Tool"]');
    const description = dialog.querySelector('textarea');
    if (!name || !description) throw new Error('The Add custom MCP server form changed.');
    setValue(name, params.name);
    setValue(description, params.description);
    const connection = dialog.querySelector('[role="group"][aria-label="Connection"]');
    const tunnel = connection && [...connection.querySelectorAll('button')].find(node => text(node) === 'Tunnel');
    if (!tunnel) throw new Error('The Tunnel connection option is missing.');
    press(tunnel);
    const tunnelId = await waitFor(() => dialog.querySelector('input[aria-label="Tunnel ID"]'), 5000, 'The Tunnel ID field');
    setValue(tunnelId, params.tunnelId);
    const auth = dialog.querySelector('select');
    if (!auth || ![...auth.options].some(option => option.value === 'NONE')) throw new Error('The No authentication option is missing.');
    setValue(auth, 'NONE');
    // "I understand and want to continue": the person opted in to setting up their own ParadigmEve server.
    const understand = dialog.querySelector('[role="checkbox"]');
    if (!understand) throw new Error('The confirmation checkbox is missing.');
    if (understand.getAttribute('aria-checked') !== 'true') press(understand);
    await waitFor(() => understand.getAttribute('aria-checked') === 'true', 3000, 'The confirmation');
    const submit = [...dialog.querySelectorAll('button[type="submit"]')].find(node => text(node) === 'Create as a plugin');
    if (!submit) throw new Error('The Create as a plugin button is missing.');
    await waitFor(() => !submit.disabled, 5000, 'An enabled Create as a plugin button');
    press(submit);
    await waitFor(() => !dialog.isConnected || !visible(dialog), 30000, 'The saved plugin');
    const appId = (location.pathname.match(/plugin_(asdk_app_[a-zA-Z0-9_-]+)/) || [])[1] || null;
    return { appId };
  }
  throw new Error('Unknown setup step.');
  };
  try { return { ok: true, result: await run() }; }
  catch (error) { return { ok: false, error: String((error && error.message) || error).slice(0, 300) }; }
}

function runSetupAutomation(request) {
  if (setupAutomationFlight || !request || typeof request.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(request.id) ||
      !Object.hasOwn(SETUP_STEP_PAGES, request.step) || setupAutomationFinished.has(request.id)) return setupAutomationFlight;
  setupAutomationFlight = (async () => {
    let body;
    try {
      const tabId = await setupStepTab(request.step);
      const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func: setupPageStep, args: [request.step, request.params || {}] });
      const answer = injection && injection.result;
      if (!answer || typeof answer !== 'object') throw new Error('The setup page did not answer.');
      body = answer.ok === true ? { id: request.id, ok: true, result: answer.result } : { id: request.id, ok: false, error: String(answer.error || 'The setup step failed.') };
    } catch (error) {
      body = { id: request.id, ok: false, error: String(error?.message || error).slice(0, 300) };
    }
    setupAutomationFinished.add(request.id);
    await call('/setup-automation', { method: 'POST', body: JSON.stringify(body) }).catch(() => undefined);
  })().finally(() => { setupAutomationFlight = null; });
  return setupAutomationFlight;
}

let pluginRefreshFlight = null;
const PLUGIN_REFRESH_MARKER = 'eve-plugin-refresh';
const LEGACY_PLUGIN_REFRESH_MARKER = 'cos-plugin-refresh';
/**
 * ChatGPT's Plugins settings, under every route. The older shell kept them in a hash
 * (`/#settings/Plugins/plugin_<app>`); the newer one redirects that to a real path
 * (`/settings/plugins-settings/plugin_<app>`), keeping our query, and shows the installed plugin
 * itself at `/plugins/plugin_<app>`. Reading only the old form made every helper tab
 * unrecognisable once it landed, so each extension restart opened another one and none was ever
 * reused or closed (ported from upstream chat-on-steroids 534d3ae).
 */
function pluginSettingsRoute(url) {
  return url.origin === 'https://chatgpt.com' && (
    (url.pathname === '/' && /^#settings\/Plugins(?:\/plugin_asdk_app_[a-zA-Z0-9_-]+)?$/.test(url.hash)) ||
    /^\/(?:settings\/plugins-settings(?:\/plugin_asdk_app_[a-zA-Z0-9_-]+)?|plugins\/plugin_asdk_app_[a-zA-Z0-9_-]+)$/.test(url.pathname));
}
function exactPluginPath(pathname, appId) {
  return pathname === `/plugins/plugin_${appId}` || pathname === `/settings/plugins-settings/plugin_${appId}`;
}
function exactPluginRoute(url, appId) {
  return exactPluginPath(url.pathname, appId) ||
    (url.pathname === '/' && url.hash === `#settings/Plugins/plugin_${appId}`);
}
/** Only a generic index is safe to advance to the elected installed app. */
function genericPluginSettingsIndex(url) {
  return (url.pathname === '/settings/plugins-settings' && !url.hash) ||
    (url.pathname === '/' && url.hash === '#settings/Plugins');
}
function pluginRefreshMarker(tab) {
  try {
    const url = new URL(tab?.pendingUrl || tab?.url || '');
    return pluginSettingsRoute(url)
      ? (url.searchParams.get(PLUGIN_REFRESH_MARKER) || url.searchParams.get(LEGACY_PLUGIN_REFRESH_MARKER))
      : null;
  } catch { return null; }
}
function pluginRefreshPageUrl(request) {
  const marker = `${PLUGIN_REFRESH_MARKER}=${encodeURIComponent(request.id)}`;
  // An enrolled post-click observation must re-establish exact native installed-app
  // identity from the provider list before opening the app page. A mutating refresh
  // may use its already-enrolled exact App Id directly.
  if (request.observeOnly === true && request.appId) {
    return `https://chatgpt.com/settings/plugins-settings?${marker}`;
  }
  return typeof request.appId === 'string' && /^asdk_app_[a-zA-Z0-9_-]+$/.test(request.appId)
    ? `https://chatgpt.com/settings/plugins-settings/plugin_${request.appId}?${marker}`
    : `https://chatgpt.com/settings/plugins-settings?${marker}`;
}
function inspectRequestedPluginRefresh(publications, background, browserOnly = false) {
  if (pluginRefreshFlight || !Array.isArray(publications) || !publications.length) return pluginRefreshFlight;
  pluginRefreshFlight = (async () => {
    const pending = await call('/plugin-refresh', { method: 'POST', body: JSON.stringify({ action: 'pending' }) });
    if (!pending.ok || !Array.isArray(pending.data?.requests)) return;
    const requests = pending.data.requests.slice(0, 2);
    const tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
    const saved = (await chrome.storage.session.get('pluginRefreshOwner')).pluginRefreshOwner;
    const owner = saved && typeof saved.id === 'string' && Number.isInteger(saved.tab) ? saved : null;
    // A provider SPA transition strips our query. The operation still owns the same
    // tab: preserve that identity across MV3 suspension before inspecting its URL.
    if (owner && requests.some(request => request.id === owner.id)) {
      const current = await chrome.tabs.get(owner.tab).catch(() => null);
      if (!current) return; // A user-closed helper is not permission to reopen it every poll.
      // A pinned tab is human-owned, and pending navigation may already be taking it somewhere
      // else. A stale MV3 owner record must never retarget either one just to restore a marker.
      if (current.pinned || current.pendingUrl) return;
      const request = requests.find(candidate => candidate.id === owner.id);
      const url = new URL(current.pendingUrl || current.url || '');
      if (!pluginSettingsRoute(url)) return;
      const appId = request?.appId || null;
      // A user may have navigated this formerly-owned tab to a *different* app.
      // A stale marker/owner record cannot reclaim it by retargeting to our app.
      if (appId && !exactPluginRoute(url, appId) &&
          !genericPluginSettingsIndex(url)) return;
      if (pluginRefreshMarker(current) !== owner.id ||
          (appId && request?.observeOnly !== true && !exactPluginRoute(url, appId))) {
        if (appId && request?.observeOnly !== true && !exactPluginRoute(url, appId)) {
          url.pathname = `/settings/plugins-settings/plugin_${appId}`; url.hash = '';
        }
        url.searchParams.delete(LEGACY_PLUGIN_REFRESH_MARKER);
        url.searchParams.set(PLUGIN_REFRESH_MARKER, owner.id);
        if (request?.verifyOnly === true && owner.verifyOnly !== true) {
          await chrome.storage.session.set({ pluginRefreshOwner: { id: owner.id, tab: owner.tab, verifyOnly: true } });
        }
        await chrome.tabs.update(current.id, { url: url.href });
        return;
      }
    }
    for (const tab of tabs) {
      const id = pluginRefreshMarker(tab);
      if (!id || tab.pinned || requests.some(request => request.id === id)) continue;
      let timer;
      const proof = await Promise.race([chrome.tabs.sendMessage(tab.id, { type: 'clf-plugin-refresh-state', id }).catch(() => null), new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000); })]).finally(() => clearTimeout(timer));
      if (proof?.safe !== true) return;
      const current = await chrome.tabs.get(tab.id).catch(() => null);
      if (current && !current.pinned && !current.pendingUrl && pluginRefreshMarker(current) === id) await closeTabLogged(tab.id, current, 'plugin-refresh-helper', 'plugin refresh marker');
    }
    if (!requests.length) return;
    let held = tabs.find(tab => requests.some(request => request.id === pluginRefreshMarker(tab)));
    const request = requests.find(request => request.id === pluginRefreshMarker(held)) || requests[0];
    if (!held) {
      if (browserOnly) return;
      try {
        // A connector refresh is maintenance, not a user navigation: join Prime's Eve
        // Browser window as an inactive tab regardless of the Background chats toggle.
        const tab = await createChatTab(pluginRefreshPageUrl(request), true, false);
        // A newly-created helper is already a fresh provider document. Verification-only
        // recovery can inspect it directly without another navigation.
        await chrome.storage.session.set({ pluginRefreshOwner: { id: request.id, tab: tab.id, ...(request.verifyOnly === true ? { verifyOnly: true } : {}) } });
      }
      catch {
        // Preserve the pre-claim obligation and expose the failed browser boundary.
        // Swallowing this error made a due request look as if its wake never arrived.
        await call('/plugin-refresh', { method: 'POST', body: JSON.stringify({ action: 'fail', id: request.id, error: 'The background plugin refresh tab could not be created' }) });
      }
      return;
    }
    // The query snapshot can be stale. Before migrating, reloading or dispatching to a
    // discovered helper without a durable owner record, recheck its live custody. A
    // pinned or navigating tab may now belong to the human, even with an old marker.
    const liveHeld = await chrome.tabs.get(held.id).catch(() => null);
    if (!liveHeld || liveHeld.pinned || liveHeld.pendingUrl || pluginRefreshMarker(liveHeld) !== request.id) return;
    held = liveHeld;
    // A marker does not let a read-only observation reclaim a tab that the user
    // subsequently navigated to some other installed app. This also applies to
    // observeOnly operations, which intentionally do not auto-retarget the list.
    if (request.appId) {
      const liveUrl = new URL(held.url);
      if (!exactPluginRoute(liveUrl, request.appId) && !genericPluginSettingsIndex(liveUrl)) return;
    }
    // An active operation from an older Companion may still own a legacy cos-plugin-refresh URL.
    // Preserve the tab, but migrate its marker in place before handing the request to a document.
    // Otherwise every later wake keeps resurrecting an obsolete product identity even though all
    // newly-created work correctly uses eve-plugin-refresh.
    try {
      const heldUrl = new URL(held.pendingUrl || held.url || '');
      if (heldUrl.searchParams.get(LEGACY_PLUGIN_REFRESH_MARKER) === request.id &&
          heldUrl.searchParams.get(PLUGIN_REFRESH_MARKER) !== request.id) {
        heldUrl.searchParams.delete(LEGACY_PLUGIN_REFRESH_MARKER);
        heldUrl.searchParams.set(PLUGIN_REFRESH_MARKER, request.id);
        // This navigation itself gives post-click verification a fresh provider document.
        await chrome.storage.session.set({ pluginRefreshOwner: { id: request.id, tab: held.id, ...(request.verifyOnly === true ? { verifyOnly: true } : {}) } });
        await chrome.tabs.update(held.id, { url: heldUrl.href });
        return;
      }
    } catch { /* A malformed held URL cannot authorize a navigation; leave it untouched. */ }
    // Older helpers can retain the generic settings index (or legacy hash redirect) even when
    // the exact installed app ID is durable. Retarget ONLY that previously elected helper, never
    // an ordinary ChatGPT tab. This navigation preserves the one-click verifyOnly fence.
    if (request.appId && request.observeOnly !== true) {
      const current = await chrome.tabs.get(held.id).catch(() => null);
      if (!current || current.pinned || current.pendingUrl || pluginRefreshMarker(current) !== request.id) return;
      const currentUrl = new URL(current.url);
      if (!exactPluginPath(currentUrl.pathname, request.appId) || currentUrl.hash) {
        if (!exactPluginRoute(currentUrl, request.appId) && !genericPluginSettingsIndex(currentUrl)) return;
        await chrome.storage.session.set({ pluginRefreshOwner: { id: request.id, tab: held.id, ...(request.verifyOnly === true ? { verifyOnly: true } : {}) } });
        await chrome.tabs.update(held.id, { url: pluginRefreshPageUrl(request) });
        return;
      }
    }
    // The provider's React settings tree can remain stale after a successful Refresh click.
    // Once the durable row says that click was already claimed, reload only this helper once
    // per extension session before verifying it. `verifyOnly` then prevents the fresh document
    // from ever turning that reload into permission for a second click.
    if (request.verifyOnly === true && !(owner?.id === request.id && owner?.tab === held.id && owner?.verifyOnly === true)) {
      const heldUrl = new URL(held.pendingUrl || held.url || '');
      if (!pluginSettingsRoute(heldUrl) || pluginRefreshMarker(held) !== request.id) return;
      await chrome.storage.session.set({ pluginRefreshOwner: { id: request.id, tab: held.id, verifyOnly: true } });
      await chrome.tabs.update(held.id, { url: heldUrl.href });
      return;
    }
    await chrome.storage.session.set({ pluginRefreshOwner: { id: request.id, tab: held.id, ...(request.verifyOnly === true ? { verifyOnly: true } : {}) } });
    let timer;
    try {
      await Promise.race([chrome.tabs.sendMessage(held.id, { type: 'clf-plugin-refresh', request }), new Promise(resolve => { timer = setTimeout(resolve, 25000); })]);
    } catch {
      const restored = await restoreChatgptTab(held.id, { allowReload: false });
      await call('/plugin-refresh', { method: 'POST', body: JSON.stringify({ action: 'fail', id: request.id,
        error: `The open plugin page did not answer (${restored ? 'reconnected, trying again' : 'could not reconnect'})` }) });
    } finally { clearTimeout(timer); }
  })().catch(() => undefined).finally(() => { pluginRefreshFlight = null; });
  return pluginRefreshFlight;
}
async function catalogProbe(tabId, nonce) {
  let timer;
  try {
    return await Promise.race([chrome.tabs.sendMessage(tabId, { type: 'clf-model-catalog-state', nonce }), new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000); })]);
  } catch { return null; } finally { clearTimeout(timer); }
}
function catalogTabNonce(tab) {
  try {
    const url = new URL(tab?.pendingUrl || tab?.url || '');
    const nonce = url.searchParams.get('cos-model-catalog');
    return url.origin === 'https://chatgpt.com' && url.pathname === '/' && /^[a-f0-9-]{36}$/i.test(nonce || '') ? nonce : null;
  } catch { return null; }
}
function inspectRequestedModels(request) {
  if (modelCatalogFlight) return modelCatalogFlight;
  const wanted = request && /^[a-f0-9-]{36}$/i.test(request.nonce) && Number.isFinite(request.expiresAt) && Date.now() < request.expiresAt ? request : null;
  let targetNonce = null;
  modelCatalogFlight = (async () => {
    // A worker or Compact & Resume tab is command-owned from the moment it opens, before it has a
    // provider conversation. A catalog refresh in the same maintenance pass used to elect its
    // empty, still-loading composer and open the model picker under the bootstrap typing there.
    // Command-marked openings are never a discovery surface (upstream chat-on-steroids cfb62e3).
    const observed = (await chrome.tabs.query({ url: CHATGPT_TAB_URLS }))
      .filter(tab => !commandMarkerFromUrl(tab.pendingUrl || tab.url));
    const owner = (await chrome.storage.session.get('modelCatalogOwner')).modelCatalogOwner;
    if (wanted && owner?.nonce === wanted.nonce && owner.opening) return;
    // One request retains its elected tab through MV3 suspension. A missing or
    // navigated-away tab is an unfinished request, never another create instruction.
    if (owner?.nonce === wanted?.nonce && Number.isInteger(owner?.tab) &&
        (owner.handedToInput || !observed.some(tab => tab.id === owner.tab))) return;
    const tabs = wanted ? observed : observed.filter(tab => catalogTabNonce(tab));
    if (!wanted && !tabs.length) return;
    // Reuse a loaded idle document without navigation. A dedicated helper marker
    // identifies cleanup ownership if its prior request ended before safe retirement.
    tabs.sort((a, b) => Number(!!catalogTabNonce(b)) - Number(!!catalogTabNonce(a)) || a.id - b.id);
    const proofs = await Promise.all(tabs.map(candidate => catalogProbe(candidate.id, catalogTabNonce(candidate))));
    let tab = tabs.find((candidate, index) => proofs[index]?.ready === true &&
      (!owner || owner.nonce !== wanted?.nonce || candidate.id === owner.tab));
    if (wanted && Date.now() >= wanted.expiresAt) return;
    if (!wanted && !tab) return;
    if (!tab) {
      // An existing helper may be temporarily busy. Retain it and wait. Ordinary chats that all
      // answered busy (generating, a draft, input in flight) are a different case: with Eve always
      // working, discovery waited on them forever and expired on every request, so the app never
      // learned the account's models (2026-10-12; Chat On Steroids `bypassBusy`). An explicit
      // request then opens one background helper. A silent or hydrating page grants nothing.
      const blocked = ['generating', 'input_busy', 'draft', 'attachments', 'composer_hidden'];
      const bypassBusy = wanted.allowOpen === true && tabs.length > 0 &&
        tabs.every((candidate, index) => !catalogTabNonce(candidate) && proofs[index]?.ready === false &&
          blocked.includes(proofs[index]?.reason));
      if (wanted.allowOpen === false || owner?.nonce === wanted.nonce || (tabs.length && !bypassBusy)) return;
      await chrome.storage.session.set({ modelCatalogOwner: { nonce: wanted.nonce, opening: true } });
      tab = await createChatTab(`https://chatgpt.com/?cos-model-catalog=${wanted.nonce}`, true);
      await chrome.storage.session.set({ modelCatalogOwner: { nonce: wanted.nonce, tab: tab.id } });
      await chrome.tabs.update(tab.id, { autoDiscardable: false });
      return;
    }
    // Keep the elected warm document for another discovery or the first authored
    // input. Only redundant empty helpers retire; borrowed user documents never do.
    const retireCatalogTabs = async () => {
      for (const candidate of tabs) {
        if (candidate.id === tab.id || candidate.pinned || !catalogTabNonce(candidate) || candidate.pendingUrl) continue;
        const source = { tab: candidate.id, documentId: tabDocuments[String(candidate.id)], navigationEpoch: tabEpochs[String(candidate.id)] };
        if (!ownsDocument(source)) continue;
        try {
          let timer;
          const proof = await Promise.race([
            chrome.tabs.sendMessage(candidate.id, { type: 'clf-tab-close-check', conversationId: null }, { documentId: source.documentId }),
            new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000); })
          ]).finally(() => clearTimeout(timer));
          const latest = await chrome.tabs.get(candidate.id);
          if (proof?.safe !== true || proof.conversationId !== null || proof.navigationEpoch !== source.navigationEpoch || !ownsDocument(source) ||
            latest.pinned || latest.pendingUrl || latest.url !== candidate.url) continue;
          await closeTabLogged(candidate.id, latest, 'model-catalog-helper', 'empty catalog helper page');
        } catch { /* Busy, drafting or changed documents keep their tab for ordinary maintenance. */ }
      }
    };
    if (!wanted) { await retireCatalogTabs(); return; }
    const held = { ...(owner?.nonce === wanted.nonce ? owner : {}), nonce: wanted.nonce, tab: tab.id };
    await chrome.storage.session.set({ modelCatalogOwner: held });
    const send = async (message, documentId) => {
      let timer;
      try {
        return await Promise.race([
          documentId ? chrome.tabs.sendMessage(tab.id, message, { documentId }) : chrome.tabs.sendMessage(tab.id, message),
          new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, Math.min(35000, wanted.expiresAt - Date.now()))); })
        ]);
      } finally { clearTimeout(timer); }
    };
    targetNonce = wanted.nonce;
    const key = String(tab.id);
    await holdModelCatalogTarget({
      tab: tab.id,
      nonce: wanted.nonce,
      url: tab.url || tab.pendingUrl,
      ...(typeof tabDocuments[key] === 'string' ? { documentId: tabDocuments[key] } : {}),
      ...(Number.isSafeInteger(tabEpochs[key]) ? { navigationEpoch: tabEpochs[key] } : {})
    });
    const inspected = await send({ type: 'clf-model-catalog', nonce: wanted.nonce, expiresAt: wanted.expiresAt });
    // Work->Chat is an in-document transition owned by the content script.
    // Failure never grants navigation to New Chat or a replacement helper tab.
    if (inspected === true || inspected?.ok === true) await retireCatalogTabs();
  })().catch(() => undefined).finally(async () => {
    if (targetNonce) await releaseModelCatalogTarget(targetNonce);
    modelCatalogFlight = null;
  });
  return modelCatalogFlight;
}

let maintenanceFlight = null;
let maintenanceAgain = false;
let maintenanceAuxiliaryDue = false;
let wakeSocket = null;
function closeWakeSocket() {
  const previous = wakeSocket; wakeSocket = null;
  if (previous) previous.close();
}
function connectWakeSocket() {
  if (!token || disconnected || !PORTS.includes(port) || typeof WebSocket === 'undefined') return;
  const url = `ws://127.0.0.1:${port}/wake`;
  if (wakeSocket?.url === url && wakeSocket.readyState <= 1) return;
  closeWakeSocket();
  const connection = new WebSocket(url);
  wakeSocket = connection;
  connection.onopen = () => {
    if (wakeSocket !== connection || !token || disconnected) { connection.close(); return; }
    // Pairing credentials never enter a URL, content script or page.
    connection.send(token);
  };
  connection.onmessage = (event) => {
    if (wakeSocket !== connection) return;
    if (event.data === 'ping') connection.send('pong');
    else if (event.data === 'wake') void maintain(true).catch(() => undefined);
    else if (event.data === 'wake-input') void maintain(true, true).catch(() => undefined);
  };
  connection.onerror = () => connection.close();
  connection.onclose = () => { if (wakeSocket === connection) wakeSocket = null; };
  // Existing startup/maintenance reconnects after app/browser restart. No retry timer.
}
async function applyRequestedBrowserPreferences(request) {
  if (!request || !/^[a-f0-9-]{36}$/i.test(request.nonce) || !Number.isFinite(request.expiresAt) ||
      request.expiresAt <= Date.now() || request.expiresAt > Date.now() + 70000 || !request.patch ||
      Object.keys(request.patch).some(key => !['overwrite', 'durations'].includes(key) || typeof request.patch[key] !== 'boolean')) return;
  const key = 'browserPreferenceReceipt';
  const stored = await chrome.storage.session.get(key);
  let receipt = stored[key];
  if (!receipt || receipt.nonce !== request.nonce) {
    // Reserve before the write: a worker crash must not replay an ambiguous change
    // over a newer popup choice. Report uncertainty through this same request.
    receipt = { nonce: request.nonce, values: null, error: 'The previous preference write was not confirmed. Refresh before changing it again.' };
    await chrome.storage.session.set({ [key]: receipt });
    try {
      const patch = {};
      if (typeof request.patch.overwrite === 'boolean') patch.renderStreamEnabled = request.patch.overwrite;
      if (typeof request.patch.durations === 'boolean') patch.showStreamTimes = request.patch.durations;
      if (Object.keys(patch).length) await chrome.storage.local.set(patch);
      const actual = await chrome.storage.local.get(['renderStreamEnabled', 'showStreamTimes']);
      receipt = { nonce: request.nonce, values: { overwrite: actual.renderStreamEnabled !== false, durations: actual.showStreamTimes === true } };
      await chrome.storage.session.set({ [key]: receipt });
      if (request.patch.overwrite === true) await HANDLERS.overwriteNow();
    } catch {
      receipt = { nonce: request.nonce, values: null, error: 'The extension could not confirm its saved preferences. Refresh before retrying.' };
      await chrome.storage.session.set({ [key]: receipt });
    }
  }
  await call('/browser/preferences', { method: 'POST', body: JSON.stringify(receipt) });
}

async function clearRestartDrafts(offer, tabs) {
  if (!offer || !Number.isSafeInteger(offer.since) || !Array.isArray(offer.conversations)) return;
  await Promise.all(offer.conversations.map(cleanConversationId).filter(Boolean).map(async conversationId => {
    const report = body => call('/restart-draft', { method: 'POST', body: JSON.stringify({ conversationId, ...body }) });
    const shown = tabs.filter(tab => Number.isInteger(tab.id) && !tab.pendingUrl && conversationFromUrl(tab.url) === conversationId);
    let settled = shown.length > 0, cleared = 0;
    for (const tab of shown) {
      const ask = extra => tabReply(tab.id, { type: 'clf-restart-draft', conversationId, since: offer.since, ...extra });
      const found = await ask();
      if (found?.state === 'draft') {
        const kept = await report({ text: found.text });
        if (kept.ok && (await ask({ clear: found.text }))?.state === 'cleared') cleared += found.text.length;
        else settled = false;
      } else if (found?.state !== 'none' && found?.state !== 'keep') settled = false;
    }
    if (settled) await report({ cleared });
  }));
}

/** Retire idle app-owned documents and redundant copies, preserving exact unsent drafts. */
async function pruneManagedTabs(tabs, policy, protectedChats, closable) {
  const retired = new Set((Array.isArray(policy.retiredConversations) ? policy.retiredConversations : []).map(cleanConversationId).filter(Boolean));
  const managed = new Set((Array.isArray(policy.managedConversations) ? policy.managedConversations : []).map(cleanConversationId).filter(Boolean));
  for (const id of closable) managed.add(id);
  const owned = tab => managed.has(conversationForTab(tab));
  // A copy is a tab whose URL shows the chat now. conversationForTab() also remembers the chat a
  // tab last showed; a tab since moved to ChatGPT's home or new-chat page must never be elected
  // keeper, or the one tab really showing the chat is closed as its "duplicate" (Eva, 2026-10-20).
  const showing = (tab, conversationId) => !tab.pendingUrl && conversationFromUrl(tab.url) === conversationId;
  // Keep the selected/recent copy. The oldest surplus goes first, independent of query order.
  const ordered = [...tabs].sort((a, b) => Number(b.active === true) - Number(a.active === true) || (b.lastAccessed || 0) - (a.lastAccessed || 0) || a.id - b.id);
  const keeper = new Map();
  for (const tab of ordered) if (owned(tab) && showing(tab, conversationForTab(tab)) && !keeper.has(conversationForTab(tab))) keeper.set(conversationForTab(tab), tab.id);
  const activity = policy.conversationActivityAt || {};
  // Evict by model work/turn completion, never by which browser tab was selected.
  const candidates = ordered.filter(owned).sort((a, b) =>
    Number(keeper.get(conversationForTab(b)) !== b.id) - Number(keeper.get(conversationForTab(a)) !== a.id) ||
    (activity[conversationForTab(a)] || 0) - (activity[conversationForTab(b)] || 0) || a.id - b.id);
  let remaining = [...tabs];
  for (const tab of candidates) {
    const conversationId = conversationForTab(tab);
    if (!Number.isInteger(tab.id) || tab.pinned) continue;
    const duplicate = keeper.has(conversationId) && keeper.get(conversationId) !== tab.id &&
      remaining.some(other => other.id === keeper.get(conversationId) && showing(other, conversationId));
    // A pending/recovery input protects the conversation's elected page, not every redundant
    // Chrome-restore copy of that same conversation. Let an exact duplicate reach the page-side
    // close proof; that proof still refuses human drafts, live work and ambiguous documents.
    if (protectedChats.has(conversationId) && !duplicate) continue;
    // App policy can release an idle page without retiring its durable worker/chat.
    // Keep the selected page for reading; terminal/duplicate cleanup keeps its own rules.
    if (!duplicate && !retired.has(conversationId) && !closable.has(conversationId)) continue;
    const idlePage = !duplicate && !retired.has(conversationId);
    if (idlePage && tab.active) continue;
    const source = { tab: tab.id, documentId: tabDocuments[String(tab.id)], navigationEpoch: tabEpochs[String(tab.id)] };
    if (!ownsDocument(source) || journalCountForConversation(conversationId) > 0) continue;
    const cancelledClaims = (Array.isArray(policy.cancelledDecisionClaims) ? policy.cancelledDecisionClaims : [])
      .filter(claim => claim.conversationId === conversationId);
    const cancelledDecisions = cancelledClaims.filter(claim => claim.owner === `${source.tab}:${source.documentId}:${source.navigationEpoch}`);
    // Cancellation names a document, not every future tab that happens to reopen its chat.
    if (cancelledClaims.length && !cancelledDecisions.length) continue;
    try {
      const current = await chrome.tabs.get(tab.id);
      if (current.pinned || (idlePage && current.active) || conversationFromUrl(current.url) !== conversationId || current.pendingUrl) continue;

      const proof = await tabReply(tab.id, { type: 'clf-tab-close-check', conversationId,
        ...(duplicate ? { discardInternalDraft: true } : {}),
        ...(cancelledDecisions.length ? { cancelledDecisions } : {}) }, { documentId: source.documentId });
      if (proof?.safe !== true || proof.conversationId !== conversationId || proof.navigationEpoch !== source.navigationEpoch || !ownsDocument(source)) continue;
      const latest = await chrome.tabs.get(tab.id);
      if (latest.pinned || (idlePage && latest.active) || latest.pendingUrl || conversationFromUrl(latest.url) !== conversationId || !ownsDocument(source) || journalCountForConversation(conversationId) > 0) continue;
      // A copy closes only while another tab still shows this exact chat right now: the census
      // above can be seconds old, and the kept tab may have navigated or closed meanwhile.
      if (duplicate && !retired.has(conversationId) &&
          !(await chrome.tabs.query({ url: CHATGPT_TAB_URLS })).some(other => other.id !== tab.id && showing(other, conversationId))) continue;

      await closeTabLogged(tab.id, latest, idlePage ? 'idle-managed-tab' : 'retired-managed-tab', 'app tab policy + page close check');
      remaining = remaining.filter(other => other.id !== tab.id);
      // A superseded source gets one close. Report the census without it at once, so the app
      // spends that close before the user can reopen the chat for review and see it closed again.
      if (retired.has(conversationId) && !remaining.some(other => conversationForTab(other) === conversationId)) {
        await call('/status', { method: 'POST', body: JSON.stringify({
          openConversations: [...new Set(remaining.map(conversationForTab).filter(Boolean))],
          documents: [],
          openChatTabs: remaining.length
        }) });
      }
    } catch { /* Missing document, navigation or unreadable draft state is not close permission. */ }
  }
  return remaining;
}

function maintain(woken = false, inputOnly = false) {
  // Alarm, observation-drain and startup can arrive while tabs.create is awaiting Chrome.
  // Share the whole scan/create pass so one outbox UUID cannot acquire two tabs before ACK.
  if (maintenanceFlight) {
    maintenanceAgain ||= woken;
    maintenanceAuxiliaryDue ||= !inputOnly;
    return maintenanceFlight;
  }
  maintenanceAuxiliaryDue = !inputOnly;
  maintenanceFlight = (async () => {
    do {
      maintenanceAgain = false;
      const includeAuxiliary = maintenanceAuxiliaryDue;
      maintenanceAuxiliaryDue = false;
      await maintainOnce(includeAuxiliary);
    } while (maintenanceAgain);
  })().finally(() => { maintenanceFlight = null; });
  return maintenanceFlight;
}

let usagePolicyUntil = 0;
let recorderDebugUntil = 0;
async function maintainOnce(includeAuxiliary = true) {
  // The app decides whether there is recovery work; a worker holding no tabs is not a worker
  // with nothing to do, it is the one that has to open the chat the app is owed.
  // A browser/service-worker restart can also leave this worker with no usable token while the
  // user still expects the Companion to be connected. Do not wait for a popup or content-script
  // request to happen to provision it: the maintenance alarm is the one wake-up we can rely on.
  // An explicit Disconnect remains authoritative across restarts, so never mint through that
  // durable latch. `provision()` discovers the app afresh and will pair only with a bridge whose
  // `/hello` carries ParadigmEve's product id and the compatible bridge protocol.
  if (token === null) {
    if (disconnected) return;
    const paired = await provision();
    if (!paired?.ok || token === null) return;
  }
  let observedTabs = [];
  let openChatTabs;
  try {
    observedTabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
    openChatTabs = observedTabs.length;
  } catch {
    // A failed browser census is unknown, not proof that zero ChatGPT tabs are open.
    // Status/recovery can still run, but absence must never be manufactured from a query error.
  }
  const openConversations = [...new Set(observedTabs.map(conversationForTab).filter(Boolean))];
  const documents = observedTabs.flatMap((tab) => {
    if (!tab || !Number.isInteger(tab.id)) return [];
    const key = String(tab.id);
    const documentId = currentWorkerDocuments.get(tab.id);
    if (!documentId || tabDocuments[key] !== documentId || Object.prototype.hasOwnProperty.call(terminalDocuments, key)) return [];
    if (Array.isArray(retiredDocuments[key]) && retiredDocuments[key].includes(documentId)) return [];
    return [{ tab: tab.id, documentId }];
  });
  const reply = await call('/status', { method: 'POST', body: JSON.stringify({
    openConversations,
    documents,
    ...(openChatTabs === undefined ? {} : { openChatTabs })
  }) });
  usagePolicyUntil = reply.ok && reply.data?.usageStatsEnabled === true ? Date.now() + 60_000 : 0;
  recorderDebugUntil = reply.ok && reply.data?.recorderDiagnostics === true ? Date.now() + 60_000 : 0;
  if (!reply.ok || !reply.data) return;
  if (!includeAuxiliary) {
    // LAN knowledge is an input offer, not permission to refresh connectors, reload the
    // Companion, repair a chat, consolidate windows or launch a helper. Only offer it to
    // an already-present exact Prime tab; the ordinary maintenance alarm handles the rest.
    connectWakeSocket();
    const prime = cleanConversationId(reply.data.primeConversationId);
    chatHostPrimeConversationId = prime;
    if (!prime || !observedTabs.some(tab => !tab.pendingUrl && conversationForTab(tab) === prime)) return;
    const inputs = Array.isArray(reply.data.inputs) ? reply.data.inputs.filter(input =>
      !input.close && !input.restartWake && cleanConversationId(input.conversationId) === prime) : [];
    if (inputs.length) await deliverDesktopInputs(inputs, reply.data.background === true,
      reply.data.reusableConversations, reply.data.inputOpeningIds);
    return;
  }
  // Before this pass starts any page or input work of its own; the durable app rows are offered
  // again to the reloaded worker.
  if (await reloadForCompanionBuild(reply.data)) return;
  if (reply.data.companionRecoveryDocumentRequired === true) {
    // `tabDocuments` survives service-worker suspension, but installer recovery intentionally
    // requires proof from this exact worker generation. Ask every current page that did not make
    // this pass's document census to re-register using Chrome's MessageSender.documentId. If the
    // isolated-world recorder is absent, repair it in place; never reload the ChatGPT tab merely
    // to manufacture recovery evidence. Successful registration schedules the next maintenance
    // pass through register_document, where /status can satisfy the app-side recovery fence.
    const documentedTabs = new Set(documents.map(entry => entry.tab));
    for (const tab of observedTabs) {
      if (!tab || !Number.isInteger(tab.id) || tab.discarded === true || documentedTabs.has(tab.id)) continue;
      let registered = false;
      try {
        const proof = await tabReply(tab.id, { type: 'clf-recovery-document-ping' });
        registered = proof?.ok === true && proof.registered === true;
      } catch { /* A missing receiver falls through to safe in-place recorder restoration. */ }
      if (!registered) await restoreChatgptTab(tab.id, { allowReload: false });
    }
  }
  connectWakeSocket();
  // Quoted back exactly as they arrived. A token names the handout being answered, so that a
  // receipt this pass sends late cannot close a repair the app has since raised for a different
  // turn. An entry missing either half is not actionable and is dropped rather than guessed at.
  const repairs = (Array.isArray(reply.data.repairs) ? reply.data.repairs : [])
    .map((entry) => ({
      conversationId: cleanConversationId(entry && entry.conversationId),
      token: entry && typeof entry.token === 'string' ? entry.token : '',
      reason: entry && typeof entry.reason === 'string' && entry.reason.length <= 32 ? entry.reason : '',
      focus: Boolean(entry && entry.focus === true)
    }))
    .filter((entry) => entry.conversationId && entry.token);
  const attributionReconnects = (Array.isArray(reply.data.attributionReconnects) ? reply.data.attributionReconnects : [])
    .map((entry) => ({
      conversationId: cleanConversationId(entry && entry.conversationId),
      token: entry && typeof entry.token === 'string' && entry.token.length <= 64 ? entry.token : ''
    }))
    .filter((entry) => entry.conversationId && entry.token);
  // A verified app-owned restart wake is a request to resume one specific Prime,
  // not generic Chrome housekeeping. Offer it to its *already restored* exact
  // tab before potentially slow unrelated attribution/window/repair operations.
  // This does not grant Send: the page must prove idle/draft/Voice safety and the
  // app still spends its sole durable claim + native authorization. If the tab
  // is absent/loading or itself needs repair, defer to the regular maintenance
  // path; do not invent a second tab or skip the required repair.
  await clearRestartDrafts(reply.data.restartDrafts, observedTabs);
  const priorityWakeIds = new Set();
  let priorityWakeSpent = false;
  const repairTargets = new Set([...repairs, ...attributionReconnects].map(entry => entry.conversationId));
  if (Array.isArray(reply.data.inputs)) {
    const readyWakes = reply.data.inputs.filter(input => {
      const target = cleanConversationId(input?.conversationId);
      if (input?.restartWake !== true || !target || repairTargets.has(target) ||
          !/^[a-f0-9-]{36}$/i.test(input.id)) return false;
      return observedTabs.some(tab => !tab.pendingUrl && conversationForTab(tab) === target);
    });
    if (readyWakes.length) {
      for (const input of readyWakes) priorityWakeIds.add(input.id);
      priorityWakeSpent = await deliverDesktopInputs(readyWakes, reply.data.background === true,
        reply.data.reusableConversations, reply.data.inputOpeningIds);
    }
  }
  // Missing request attribution is first a recorder/Fiber transport problem. Ask the exact
  // existing page to reconnect and flush correlation evidence before any due browser repair can
  // mutate the provider response. This path never reloads, reopens or creates a ChatGPT tab.
  await performAttributionReconnects(attributionReconnects, observedTabs);
  // Fulfilling a due repair must not wait behind window layout, input preparation
  // or serial idle-tab probes. Keep the same single maintenance owner and receipt.
  await performBrowserRepairs(repairs, reply.data);
  await applyRequestedBrowserPreferences(reply.data.browserPreferenceRequest);
  void offerStopTurns(reply.data.stopTurns, reply.data.background === true);
  const bounds = reply.data.browserWindowBounds;
  if (bounds && Number.isInteger(bounds.width) && bounds.width > 0 && bounds.width <= 800 &&
      Number.isInteger(bounds.height) && bounds.height > 0 && bounds.height <= 600) {
    backgroundWindowBounds = { width: bounds.width, height: bounds.height,
      ...(Number.isInteger(bounds.left) && Number.isInteger(bounds.top) ? { left: bounds.left, top: bounds.top } : {}) };
  }
  const backgroundReady = await reconcileBackgroundWindow(reply.data);
  if (reply.data.placement) await placeSuccessorChat(reply.data.placement, null);
  await retireTerminalInputMarkers(reply.data.inputOpeningIds, reply.data.retiredInputOpeningIds,
    (Array.isArray(reply.data.inputs) ? reply.data.inputs : []).filter(input => input?.close === true).map(input => input.id));
  const repairConversations = new Set(repairs.map(entry => entry.conversationId));
  // Reloading the same document races its final input offer. Repair it now; the
  // still-durable app row is offered on the next status pass after the reload.
  const inputs = Array.isArray(reply.data.inputs)
    ? reply.data.inputs.filter(input => !priorityWakeIds.has(input?.id) &&
      !repairConversations.has(cleanConversationId(input?.conversationId)))
    : reply.data.inputs;
  // Automatic Guided setup runs only while the person's setup run asked for a step.
  void runSetupAutomation(reply.data.setupAutomation);
  const inputBrowserPrioritySpent = await deliverDesktopInputs(inputs, reply.data.background === true, reply.data.reusableConversations, reply.data.inputOpeningIds);
  // Authored/recovery input owns browser-opening priority for this maintenance pass. Model catalog
  // discovery and Plugins schema refresh are auxiliary maintenance and may themselves create a
  // helper tab/window. Starting either while an exact Prime wake or other durable input is still
  // being placed is how restart recovery briefly produced multiple Eve Chrome windows and a new
  // Plugins tab beside the restored session. Defer only when this pass actually spent browser
  // placement authority. A durable input whose elected document is gone can remain listed until
  // its owner resolves that debt; it must not starve an unrelated schema refresh forever.
  if (!priorityWakeSpent && !inputBrowserPrioritySpent) {
    inspectRequestedModels(reply.data.modelCatalogRequest);
    inspectRequestedPluginRefresh(reply.data.pluginRefreshRequests, reply.data.background === true, reply.data.browserOnly === true);
  }
  if (!backgroundReady) await reconcileBackgroundWindow(reply.data);
  const monitoring = reply.data.recoveryMonitoring === true;
  if (monitoring !== recoveryMonitoring) {
    recoveryMonitoring = monitoring;
    await persistLive().catch(() => undefined);
  }
  if (await acceptBrowserRevival(reply.data.revival)) await recoverDeferredRevivals();
  const nonDiscardable = new Set(
    (Array.isArray(reply.data.nonDiscardableConversations) ? reply.data.nonDiscardableConversations : [])
      .map(cleanConversationId)
      .filter(Boolean)
  );
  const protectionWork = nonDiscardable.size > 0 || Object.keys(discardProtectedTabs).length > 0;
  // Chats the app has finished with: compacted source chats and stopped worker chats beyond
  // the ones the prime is likely to come back to. Their tabs are memory and nothing else.
  const closable = new Set(
    (Array.isArray(reply.data.closableConversations) ? reply.data.closableConversations : [])
      .map(cleanConversationId)
      .filter((conversationId) => conversationId && !nonDiscardable.has(conversationId))
  );
  const managedWork = Array.isArray(reply.data.managedConversations) && reply.data.managedConversations.length > 0;
  if (!protectionWork && !managedWork && closable.size === 0 && repairs.length === 0) return clearRetryIfIdle();
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
  } catch {
    return;
  }
  tabs = await pruneManagedTabs(tabs, reply.data, nonDiscardable, closable);
  if (protectionWork) {
    let changed = false;
    for (const tab of tabs) {
      if (!Number.isInteger(tab && tab.id)) continue;
      const key = String(tab.id);
      const ours = discardProtectedTabs[key] === true;
      const conversation = conversationForTab(tab);
      const opening = ours && !conversation && /[?&#]clf=/.test(tab.pendingUrl || tab.url || '');
      const protect = opening || nonDiscardable.has(conversation);
      if (protect && tab.autoDiscardable !== false) {
        try {
          await chrome.tabs.update(tab.id, { autoDiscardable: false });
          if (!ours) {
            discardProtectedTabs[key] = true;
            changed = true;
          }
        } catch {
          // The tab changed after the scan. Its lifecycle event or the next pass reconciles it.
        }
      } else if (!protect && ours) {
        try {
          await chrome.tabs.update(tab.id, { autoDiscardable: true });
          delete discardProtectedTabs[key];
          changed = true;
        } catch {
          // Keep ownership so a transient failure cannot leave the tab protected forever.
        }
      }
    }
    if (changed) await persistLive().catch(() => undefined);
  }
  if (repairs.length === 0) return clearRetryIfIdle();
}

function rememberAttributionReconnect(token) {
  attributionReconnectTokens.delete(token);
  attributionReconnectTokens.add(token);
  for (const oldest of attributionReconnectTokens) {
    if (attributionReconnectTokens.size <= ATTRIBUTION_RECONNECT_MEMORY) break;
    attributionReconnectTokens.delete(oldest);
  }
}

/**
 * Repairs the observation path for one exact existing conversation without touching its page.
 *
 * A healthy content recorder performs an immediate Fiber scan + request-id read-back + journal
 * flush. If the isolated world was lost, reuse the extension-update recovery path to inject the
 * recorder and MAIN-world Fiber helper into the same document, with its native reload fallback
 * explicitly disabled. Failure simply leaves the stable bridge offer pending for a later pass;
 * the bridge owns the separate last-resort reload deadline.
 */
async function performAttributionReconnects(reconnects, observedTabs) {
  for (const { conversationId, token } of reconnects) {
    if (attributionReconnectTokens.has(token)) continue;
    const candidates = observedTabs.filter((tab) => tab && Number.isInteger(tab.id) && conversationForTab(tab) === conversationId);
    const owned = candidates.filter((tab) => tabConversations[String(tab.id)] === conversationId);
    const [target] = (owned.length > 0 ? owned : candidates).sort((a, b) => a.id - b.id);
    if (!target) continue;

    const reconnect = async () => {
      let timer;
      try {
        // A stalled recorder used to hold the entire maintenance flight forever, ahead of
        // durable user input and restart wakes. A timeout is NOT missing-receiver evidence:
        // do not inject, reload or change this tab while its callback may still finish.
        return await Promise.race([
          chrome.tabs.sendMessage(target.id, { type: 'clf-recorder-reconnect', conversationId })
            .then(reply => ({ kind: 'reply', reply }), () => ({ kind: 'unavailable' })),
          new Promise(resolve => { timer = setTimeout(() => resolve({ kind: 'timeout' }), 3000); })
        ]);
      } finally { clearTimeout(timer); }
    };
    let outcome = await reconnect();
    if (outcome.kind === 'timeout') continue;
    let reply = outcome.kind === 'reply' ? outcome.reply : null;
    const retryable = () => reply?.retryable === true && cleanConversationId(reply.conversationId) === conversationId;
    // A live recorder can be healthy while its fresh Resume/worker journal is intentionally
    // closed. That is a bounded "not yet", not evidence that the recorder is missing: leave the
    // stable bridge token unconsumed so the next maintenance pass retries after the rebind.
    if (retryable()) continue;
    if (reply?.ok !== true || reply?.replayed !== true || cleanConversationId(reply.conversationId) !== conversationId) {
      const restored = await restoreChatgptTab(target.id, { allowReload: false });
      if (!restored) continue;
      outcome = await reconnect();
      if (outcome.kind === 'timeout') continue;
      reply = outcome.kind === 'reply' ? outcome.reply : null;
    }
    if (retryable()) continue;
    if (reply?.ok === true && reply?.replayed === true && cleanConversationId(reply.conversationId) === conversationId) {
      rememberAttributionReconnect(token);
    }
  }
}

async function browserRepairProtected(target, conversationId) {
  return (await browserRepairHold(target, conversationId)) !== null;
}

/**
 * Why the exact document must not be touched by a repair right now, or null when nothing holds it.
 *
 * Every reason is a hold for the human (or an app-owned composer transaction), never evidence that
 * the page is gone, so the app keeps the repair queued and says what it waits for.
 */
async function browserRepairHold(target, conversationId) {
  if (!target || !Number.isInteger(target.id)) return 'status-unknown';
  const documentId = typeof tabDocuments[String(target.id)] === 'string'
    ? tabDocuments[String(target.id)]
    : null;
  let timer;
  try {
    const outcome = await Promise.race([
      chrome.tabs.sendMessage(
        target.id,
        { type: 'clf-browser-repair-state', conversationId },
        documentId ? { documentId } : undefined
      ).then(reply => ({ kind: 'reply', reply }), () => ({ kind: 'missing' })),
      new Promise(resolve => { timer = setTimeout(() => resolve({ kind: 'timeout' }), 1000); })
    ]);
    // A slow/frozen content script may be sitting on a human draft that it has not had enough CPU
    // to describe yet. Treat that ambiguity as preservation and leave the repair token unclaimed.
    // An immediate sendMessage rejection proves only that the Companion cannot currently inspect
    // the page. It does not prove that the human has no live voice session or unsent draft there.
    // Browser repair therefore also fails closed on a missing receiver.
    if (outcome?.kind !== 'reply' || outcome.reply?.ok !== true) return 'status-unknown';
    if (outcome.reply.protect === true) {
      const reason = typeof outcome.reply.reason === 'string' ? outcome.reply.reason.replace(/_/g, '-') : '';
      return /^[a-z-]{1,24}$/.test(reason) ? reason : 'status-unknown';
    }
    return outcome.reply.approvalWaiting === true ? 'approval-waiting' : null;
  } finally {
    clearTimeout(timer);
  }
}

async function wakeSilentChatTab(target, conversationId) {
  let tab;
  try { tab = await chrome.tabs.get(target.id); } catch { return 'tab-gone'; }
  if (tab.pendingUrl || tab.status === 'loading' || conversationForTab(tab) !== conversationId) return 'tab-loading';
  if (tab.discarded === true) return 'tab-unloaded';
  try {
    if (tab.frozen === true) {
      if (!(await foregroundTabAllowsSelection(tab))) return 'tab-frozen';
      await chrome.tabs.update(tab.id, { active: true });
      return 'tab-frozen';
    }
    await Promise.race([
      restoreChatgptTab(tab.id, { allowReload: false }),
      new Promise(resolve => setTimeout(resolve, 3000))
    ]);
  } catch { return 'tab-gone'; }
  return 'tab-silent';
}

async function performBrowserRepairs(repairs, policy) {
  for (const { conversationId, token, reason, focus } of repairs) {
    // Re-scanned per repair rather than reused from above. Earlier entries in this same batch
    // may have created a tab, and the scan has to be the state immediately before the action or
    // the duplicate rule below is deciding on a tab list that no longer exists.
    let live = [];
    try {
      live = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
    } catch {
      return;
    }
    const candidates = live.filter((tab) => conversationForTab(tab) === conversationId);
    // One chat is one tab. Bailing out on two copies left the chat broken *and* left the
    // duplicate sitting there, so the ambiguity is resolved instead: reload the copy this
    // worker's registry already binds to the conversation, falling back to the lowest tab id so
    // two passes never pick differently. A tab is only ever created when the chat has none.
    const owned = candidates.filter((tab) => tabConversations[tab.id] === conversationId);
    const [target] = (owned.length > 0 ? owned : candidates).sort((a, b) => a.id - b.id);
    const repairAction = target ? 'reloaded' : 'reopened';
    if (reason === 'prime-restart' && target) {
      // Native session restore won the race. The Prime tab is the result; this
      // recovery never reloads or even probes its live page.
      await call(`/status?repaired=${encodeURIComponent(token)}&repairAction=preserved`);
      continue;
    }
    if (!target && policy.browserOnly === true) continue;
    // A repair is recovery authority, not permission to destroy live user work. Ask the exact
    // current document before selecting or reloading it. Human typing/drafts/attachments and
    // app-owned composer transactions defer this pass without claiming the repair token; the
    // normal maintenance cadence can retry once the page is free.
    // Chrome's audible bit is a fail-safe for a live Voice call the page could not describe in
    // time: a reload would end the call. Leave the repair unclaimed for a later pass.
    // No repair reason makes a selected human ChatGPT tab safe to destroy. In c4 an unattributed
    // request reloaded the selected Prime tab and interrupted its provider turn; silence, error,
    // Goal, compaction and identity recovery have the same destructive edge. Wait for the user to
    // leave this tab rather than claim/reload it as a repair side effect.
    // Every hold is answered, never skipped in silence: on installed 2.4.6 c2 (2026-10-30) the
    // failed chat was the selected tab, ten silent skips read as ten unclaimed offers, and the app
    // stopped recovering that chat for good while the page sat right there.
    // A selected tab is not by itself a human hold. Installs and reboots leave Prime as the tab the
    // human opened by hand, on a machine nobody is watching, and on installed 2.4.7 c34/c35
    // (2026-11-12) every recovery of that chat waited for a tab switch nobody would make. The exact
    // page decides instead: a draft, typing, attachment, Voice, approval card or app-owned composer
    // work holds it. Outside compaction (which asks for the turn to be stopped) a selected tab also
    // needs the page to answer that nothing is running, so a live provider turn is never cut off
    // (c4 reloaded a selected Prime mid-turn). The reload gate repeats both checks last.
    let hold = !target ? null
      : target.audible === true ? 'voice-active'
        : await browserRepairHold(target, conversationId);
    if (reason === 'identity-probe' && hold === 'status-unknown') {
      const state = await wakeSilentChatTab(target, conversationId);
      if (state === 'tab-unloaded') {
        const claim = await call('/browser-repair/claim', {
          method: 'POST',
          body: JSON.stringify({ conversationId, token })
        });
        if (!claim.ok || claim.data?.ok !== true) continue;
        let reloaded = false;
        try {
          const latest = await chrome.tabs.get(target.id);
          if (latest.discarded === true && !latest.pendingUrl && conversationForTab(latest) === conversationId) {
            await chrome.tabs.reload(target.id);
            reloaded = true;
          }
        } catch { reloaded = false; }
        await call(`/status?${reloaded ? 'repaired' : 'repairFailed'}=${encodeURIComponent(token)}&repairAction=reloaded`);
        continue;
      }
      if (state === 'tab-frozen' || state === 'tab-silent') {
        for (let attempt = 0; attempt < 3 && hold === 'status-unknown'; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 400));
          hold = await browserRepairHold(target, conversationId);
        }
        if (hold === null) {
          try { target.active = (await chrome.tabs.get(target.id)).active === true; } catch { hold = 'status-unknown'; }
        }
      }
      if (hold === 'status-unknown') await call(`/status?repairSilent=${encodeURIComponent(token)}&why=${state}`);
    }
    if (!hold && target?.active === true && reason !== 'compaction' &&
        !(await selectedTabQuiet(target, conversationId))) hold = 'tab-active';
    // A page that cannot answer, or that shows another chat, is not a human hold: it stays an
    // unanswered handout, which is what the app's unclaimed-offer stop exists to bound.
    if (hold === 'status-unknown' || hold === 'conversation-changed') continue;
    if (hold) {
      if (reason === 'assistant-error') {
        // Reading the page is not a mutation. Waiting on a chat ChatGPT cannot load would promise a
        // reload that only makes it worse, so that verdict is reported instead of a hold.
        // A failure ChatGPT has already recovered from on its
        // own retires here without waiting for the human to leave the tab; anything still broken
        // keeps waiting, and no Stop or Continue is pressed on a page the human holds.
        const documentId = typeof tabDocuments[String(target.id)] === 'string' ? tabDocuments[String(target.id)] : null;
        const status = await tabReply(target.id, { type: 'clf-page-status' }, documentId ? { documentId } : undefined);
        if (status?.ok === true && status.conversationId === conversationId && status.assistantErrorKind === 'conversation-unavailable') {
          await call(`/status?repaired=${encodeURIComponent(token)}&repairAction=blocked&why=conversation-unavailable`);
          continue;
        }
        if (status?.ok === true && status.conversationId === conversationId && status.streaming !== true &&
            status.assistantError === false && status.assistantErrorKind !== 'conversation-unavailable') {
          const why = typeof status.assistantErrorWhy === 'string' ? status.assistantErrorWhy.slice(0, 24) : '';
          await call(`/status?repaired=${encodeURIComponent(token)}&repairAction=preserved${why ? `&why=${encodeURIComponent(why)}` : ''}`);
          continue;
        }
      }
      await call(`/status?repairFailed=${encodeURIComponent(token)}&repairAction=held&why=${hold}`);
      continue;
    }
    // `/status` only hands the repair out. The tab scan above can take long enough for the user
    // to Block/Stop the chat, or for its durable source identity to be superseded. Claim this
    // exact token after deciding the concrete browser action and immediately before the first
    // mutation. A rejected/stale claim touches no tab; an unconfirmed handout remains retryable.
    const claim = await call('/browser-repair/claim', {
      method: 'POST',
      body: JSON.stringify({ conversationId, token })
    });
    if (!claim.ok || claim.data?.ok !== true) continue;
    try {
      if (reason === 'prime-restart') {
        // A status handout is not a tab census. Repeat Chrome's native census
        // *after* the exact durable action claim and keep every restored page
        // untouched. Loading/unknown documents are not evidence of absence.
        const latest = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
        if (latest.some(tab => conversationForTab(tab) === conversationId)) {
          await call(`/status?repaired=${encodeURIComponent(token)}&repairAction=preserved`);
          continue;
        }
        if (latest.some(tab => !conversationForTab(tab) &&
            (tab.pendingUrl || tab.status === 'loading'))) {
          await call(`/status?repairFailed=${encodeURIComponent(token)}&repairAction=preserved`);
          continue;
        }
        // Only a window in this extension's dedicated Chrome profile may own
        // the tab. A missing window belongs to native browser-startup recovery,
        // not to Chrome's implicit new-window fallback.
        const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
        const window = windows.find(row => latest.some(tab => tab.windowId === row.id)) ||
          windows.find(row => Number.isInteger(row.id));
        if (!window) {
          await call(`/status?repairFailed=${encodeURIComponent(token)}&repairAction=preserved`);
          continue;
        }
        const finalTabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
        if (finalTabs.some(tab => conversationForTab(tab) === conversationId)) {
          await call(`/status?repaired=${encodeURIComponent(token)}&repairAction=preserved`);
          continue;
        }
        if (finalTabs.some(tab => !conversationForTab(tab) &&
            (tab.pendingUrl || tab.status === 'loading'))) {
          await call(`/status?repairFailed=${encodeURIComponent(token)}&repairAction=preserved`);
          continue;
        }
        await chrome.tabs.create({
          url: `https://chatgpt.com/c/${encodeURIComponent(conversationId)}`,
          windowId: window.id, active: false
        });
        await call(`/status?repaired=${encodeURIComponent(token)}&repairAction=reopened`);
        continue;
      }
      if (target && (reason === 'unattributed' || reason === 'identity-probe' || reason === 'assistant-error')) {
        // An attribution refresh exists to make a live page report again, not to rescue a broken
        // one, and a reload mid-stream ends that stream ("Resume stream unavailable", or "could not
        // be loaded"), losing the turn. A page that answers that it is streaming is alive, and its
        // request ids now reach the app through the stream itself. Stand down and report it so the
        // incident's next pass decides (upstream chat-on-steroids #433). Silence and error recovery
        // exist for pages that look busy and are not, and keep reloading.
        // Interrupted-response recovery has the same destructive edge once ChatGPT has already
        // recovered on its own: keep a resumed stream queued for another pass, and retire the
        // episode without navigation once its transport error has disappeared. A still-visible
        // error keeps the reload (upstream chat-on-steroids 8b01399, a231d58, c8721d1).
        const documentId = typeof tabDocuments[String(target.id)] === 'string' ? tabDocuments[String(target.id)] : null;
        const status = await tabReply(target.id, { type: 'clf-page-status' }, documentId ? { documentId } : undefined);
        if (reason === 'unattributed' || reason === 'identity-probe') {
          // Missing request attribution is an observation failure, not proof that navigation is
          // safe. Require the exact current page to answer positively; unknown/stale evidence is
          // preserved and retried instead of being turned into a destructive recovery side effect.
          if (status?.ok !== true || status.conversationId !== conversationId || status.streaming === true) {
            await call(`/status?repairFailed=${encodeURIComponent(token)}&repairAction=preserved`);
            continue;
          }
        }
        if (status?.ok === true && status.streaming === true &&
            (reason !== 'assistant-error' || status.assistantError === false)) {
          // Nothing was reloaded: say so, so the app does not report a failed reload.
          await call(`/status?repairFailed=${encodeURIComponent(token)}&repairAction=preserved`);
          continue;
        }
        if (reason === 'assistant-error' && status?.ok === true && status.assistantError === false &&
            status.assistantErrorKind !== 'conversation-unavailable') {
          const why = typeof status.assistantErrorWhy === 'string' ? status.assistantErrorWhy.slice(0, 24) : '';
          await call(`/status?repaired=${encodeURIComponent(token)}&repairAction=preserved${why ? `&why=${encodeURIComponent(why)}` : ''}`);
          continue;
        }
        if (reason === 'assistant-error') {
          // Installed c6, 2026-10-23 (worker-65): two interrupted-response reloads landed on the
          // same "Error in message stream" card and then on "Something went wrong" with a 401 for
          // the chat's own history; upstream #1405 measured the same. Only a page that answered
          // for this exact chat with a current failure on an already-ended turn keeps the one
          // reload the app grants per question. Everything else is kept as it is.
          const blocked = why => call(`/status?repaired=${encodeURIComponent(token)}&repairAction=blocked&why=${why}`);
          if (status?.ok !== true) { await blocked('status-unknown'); continue; }
          if (status.conversationId && status.conversationId !== conversationId) {
            await call(`/status?repairFailed=${encodeURIComponent(token)}&repairAction=preserved`);
            continue;
          }
          if (status.assistantErrorKind === 'conversation-unavailable') { await blocked('conversation-unavailable'); continue; }
          if (status.assistantErrorKind === 'stream-interrupted') {
            // A brief "Connection interrupted" card may clear while ChatGPT is polling or
            // streaming. Recheck later and never Stop the answer solely on a fresh card.
            // A resume 404 already passed this same 60-second unchanged-turn fence in content.js.
            if (!Number.isFinite(status.assistantErrorAgeMs) || status.assistantErrorAgeMs < 60_000) {
              await call(`/status?repairFailed=${encodeURIComponent(token)}&repairAction=held&why=transient-card`);
              continue;
            }
            // ChatGPT still shows Stop: the app files one durable Continue for this exact turn,
            // and its delivery stops the answer first. Nothing here navigates or sends.
            await call(`/status?repaired=${encodeURIComponent(token)}&repairAction=continued`);
            continue;
          }
        }
      }
      if (target && reason === 'compaction') {
        // A responsive source already owns the durable compaction ticket. Reloading that exact
        // document destroys an in-progress settle/Stop attempt and can create a loop where the
        // watchdog keeps interrupting the recovery it is meant to help. Ask the current document
        // to retry its own ticket first; only an unavailable/stale page falls through to the
        // reload below. The content script still has to pass every source Stop/Send fence.
        // (Ported from upstream chat-on-steroids 6a07106.)
        const documentId = typeof tabDocuments[String(target.id)] === 'string' ? tabDocuments[String(target.id)] : null;
        const resumed = await tabReply(target.id, { type: 'clf-resume-compaction', conversationId },
          documentId ? { documentId } : undefined);
        if (resumed?.accepted === true) {
          await call(`/status?repaired=${encodeURIComponent(token)}&repairAction=resumed`);
          continue;
        }
      }
      if (target) {
        if (await browserRepairReloadVetoed(target, conversationId)) {
          await call(`/status?repairFailed=${encodeURIComponent(token)}&repairAction=preserved`);
          continue;
        }
        await chrome.tabs.reload(target.id);
        // Select the working tab within Chrome without stealing OS focus from the desktop app,
        // and only after the reload. A selected tab reloaded here is already in front, and an
        // unselected one is never raised over the human's current tab. Inside a focused Chrome
        // window tab selection *is* a visible focus steal, so never replace the human's current
        // foreground tab for recovery presentation.
        if (focus && await foregroundTabAllowsSelection(target)) {
          await chrome.tabs.update(target.id, { active: true });
        }
      } else {
        await createChatTab(`https://chatgpt.com/c/${encodeURIComponent(conversationId)}`, policy.background === true, focus);
      }
    } catch {
      // A tab changed between the scan and action, or Chrome refused it. Report the exact failed
      // handout so the app can show the failure while keeping the same repair retryable. The
      // rest of the batch is unaffected: these are separate chats and separate failures.
      await call(`/status?repairFailed=${encodeURIComponent(token)}&repairAction=${repairAction}`);
      continue;
    }
    await call(`/status?repaired=${encodeURIComponent(token)}&repairAction=${repairAction}`);
  }
}

/** Whether the exact selected page answers that it shows this chat and nothing is running in it. */
async function selectedTabQuiet(target, conversationId) {
  const documentId = typeof tabDocuments[String(target.id)] === 'string' ? tabDocuments[String(target.id)] : null;
  const status = await tabReply(target.id, { type: 'clf-page-status' }, documentId ? { documentId } : undefined);
  return status?.ok === true && status.conversationId === conversationId && status.streaming === false;
}

/**
 * The last check before any automatic repair reload, whatever its reason.
 *
 * The first safety probe, the claim and the page-status/compaction probes all await, and the
 * user can select the tab, start typing or a Voice call, or navigate it in that time. Repeat the
 * exact-document protection probe (draft, typing, voice, app-owned composer work, conversation
 * change; no answer is protection) and then re-read Chrome's native tab state last, so nothing
 * after it awaits before the reload. A tab Chrome cannot describe is not proven safe.
 */
async function browserRepairReloadVetoed(target, conversationId) {
  if (await browserRepairProtected(target, conversationId)) return true;
  // A selected tab may be reloaded only when the exact page answers that it shows this chat with
  // nothing running: a reload mid-stream ends that turn. No answer is not quiet.
  let selectedQuiet = false;
  let selected = target.active === true;
  try { selected = selected || (await chrome.tabs.get(target.id))?.active === true; } catch { return true; }
  if (selected) {
    if (!(await selectedTabQuiet(target, conversationId))) return true;
    selectedQuiet = true;
  }
  let latest;
  try { latest = await chrome.tabs.get(target.id); } catch { return true; }
  return !latest || (latest.active === true && !selectedQuiet) || latest.audible === true || Boolean(latest.pendingUrl) ||
    latest.status === 'loading' || conversationForTab(latest) !== conversationId;
}

function conversationStillOpen(conversationId) {
  return Object.values(tabConversations).some((value) => value === conversationId);
}

async function enqueueClose(conversationId) {
  const id = cleanConversationId(conversationId);
  if (!id) return false;
  // One status pass after the final tab closes lets the app decide whether that exact chat is
  // an active agent needing a reopen. The pass clears this again when it is ordinary history.
  recoveryMonitoring = true;
  if (!closeOutbox.some((entry) => entry && entry.conversationId === id)) {
    closeOutbox.push({ conversationId: id, queuedAt: Date.now() });
    closeOutbox = closeOutbox.slice(-200);
    await persistLive();
  }
  scheduleRetry();
  return true;
}

async function drainCloses() {
  await load();
  if (closing || closeOutbox.length === 0 || !token) return { ok: true, pending: closeOutbox.length };
  closing = true;
  let changed = false;
  try {
    for (const entry of [...closeOutbox]) {
      const conversationId = cleanConversationId(entry && entry.conversationId);
      if (!conversationId) {
        closeOutbox = closeOutbox.filter((candidate) => candidate !== entry);
        changed = true;
        continue;
      }
      if (conversationStillOpen(conversationId)) continue;
      let openChatTabs;
      try { openChatTabs = (await chrome.tabs.query({ url: CHATGPT_TAB_URLS })).length; } catch { /* Older/closing Chrome can make the census temporarily unavailable. */ }
      const result = await call('/closed', {
        method: 'POST',
        body: JSON.stringify({ conversationId, ...(openChatTabs === undefined ? {} : { openChatTabs }) })
      });
      if (!result.ok) {
        scheduleRetry();
        break;
      }
      closeOutbox = closeOutbox.filter((candidate) => candidate !== entry);
      changed = true;
    }
    if (changed) await persistLive();
    clearRetryIfIdle();
    return { ok: true, pending: closeOutbox.length };
  } finally {
    closing = false;
  }
}

/**
 * Removes one tab's ownership and closes the app-side conversation only if it was last.
 *
 * `expected` protects an old page's delayed close from deleting a mapping that the same
 * tab has already replaced with a new conversation.
 */
async function releaseTab(tab, expected = null, expectedDocument = null, expectedEpoch = null) {
  await load();
  if (typeof tab !== 'number') return { ok: true, closed: false };
  const key = String(tab);
  const stillOwned = () =>
    (!expectedDocument || tabDocuments[key] === expectedDocument) &&
    (!Number.isSafeInteger(expectedEpoch) || tabEpochs[key] === expectedEpoch);
  if (!stillOwned()) return { ok: true, closed: false };
  // A fresh chat can have durable provisional observations before ChatGPT assigns /c/<id>.
  // Once this browser tab concretely leaves ChatGPT (or closes), those observations cannot be
  // safely rebound to a later unrelated chat that happens to reuse the same tab id.
  const provisional = expectedDocument ? `tab-${tab}:${expectedDocument}` : null;
  const reloadProvisional = reloadProvisionalKey(tab);
  const beforeJournal = journal.length;
  journal = journal.filter(
    (entry) =>
      (!provisional || entry.provisional !== provisional) &&
      (!reloadProvisional || entry.provisional !== reloadProvisional)
  );
  if (journal.length !== beforeJournal) await persistJournal();
  if (!stillOwned()) return { ok: true, closed: false };
  const current = cleanConversationId(tabConversations[key]);
  const wanted = cleanConversationId(expected);
  const protectedHere = discardProtectedTabs[key] === true;
  if (current && (!wanted || current === wanted)) {
    delete tabConversations[key];
  }
  if (protectedHere) {
    try {
      await chrome.tabs.update(tab, { autoDiscardable: true });
    } catch {
      // A closed tab needs no restoration; navigation races are reconciled on the next pass.
    }
    delete discardProtectedTabs[key];
  }
  if ((current && (!wanted || current === wanted)) || protectedHere) await persistLive();
  if (!stillOwned()) return { ok: true, closed: false };
  const conversationId = wanted || current;
  if (!conversationId || conversationStillOpen(conversationId)) {
    return { ok: true, closed: false };
  }
  // Deliver anything still queued before telling the app the final browser view is gone.
  await drain();
  if (!stillOwned() || conversationStillOpen(conversationId)) return { ok: true, closed: false };
  await enqueueClose(conversationId);
  const delivered = await drainCloses();
  // Closing runs inside this tab's ownership queue. Maintenance can offer input to
  // the same document and await its claim through that queue: awaiting it here
  // deadlocks New Chat reuse. Request the existing flight's next pass, then release
  // tab ownership so the elected document can claim its queued input.
  if (delivered.pending === 0) void maintain(true).catch(() => undefined);
  return { ok: true, closed: delivered.pending === 0, pendingClose: delivered.pending };
}

function conversationFromUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:' || (url.hostname !== 'chatgpt.com' && url.hostname !== 'chat.openai.com')) return null;
    // Matches chatgpt-dom.js: a Project conversation is `/g/<project>/c/<id>`, while
    // `/share/c/<id>` is a public snapshot the service worker must never bind a tab to.
    const match = /^\/(?:g\/[^/]+\/)?c\/([0-9a-f-]{8,64})(?:\/|$)/i.exec(url.pathname);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/**
 * The ChatGPT Project a URL belongs to, or null.
 *
 * Matches src/main/session/continuation.ts's
 * normalizeProjectId: only `g-p-` plus 32 hex digits counts. A Project chat's path appends the
 * Project's display name to that id, so the name is stripped here rather than carried into an
 * address that a rename would invalidate. Custom GPTs are also served from `/g/`, and their
 * slugs do not have this shape, so they are correctly not Projects.
 */
function projectFromUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:' || (url.hostname !== 'chatgpt.com' && url.hostname !== 'chat.openai.com')) return null;
    if (url.pathname.length > 512) return null;
    const match = /^\/g\/(g-p-[0-9a-f]{32})(?:-[^/]*)?\//i.exec(url.pathname);
    return match ? match[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

function isChatGptUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && (url.hostname === 'chatgpt.com' || url.hostname === 'chat.openai.com');
  } catch {
    return false;
  }
}

/** Serializes every ownership transition and owned side effect for one browser tab. */
const tabOperationQueues = new Map();

/**
 * Which checkpoint fields may cross to the app, and what each one has to look like.
 *
 * Named in one list rather than eight hand-copied ternaries, because this body is rebuilt
 * field by field and a field nobody remembered to list is dropped in silence with both ends
 * of the feature looking correct. `destinationLost` did exactly that: content.js sends it and
 * bridge.ts acts on it, so the page could prove a brief never left it and the app would have
 * retired the lease and re-offered the brief at once — but the relay never carried the field,
 * so that path could not run and the chat waited out the whole lease instead.
 *
 * Still an allowlist, not a passthrough: nothing reaches the app unless it is named here, and
 * every field stays token-paired, because the field only says anything about the transaction
 * the token names.
 */
const COMPACT_CHECKPOINT_FLAGS = [
  'sourceAttempt',
  'sourceDispatch',
  'sourceUndelivered',
  'sourceLost',
  'sourceDeferred',
  'destinationAttempt',
  'destinationDispatch',
  'destinationLost',
  'destinationUnresolved'
];
const COMPACT_CHECKPOINT_TEXT = ['summary', 'sourceMessageId', 'destinationMessageId', 'sourceError', 'before', 'newestUserMessage'];
// Not a checkpoint of its own: it qualifies `sourceMessageId` by saying how far that exact
// marked response has grown. Sent only alongside the field it describes, so a bare count can
// never move a deadline by itself.
const COMPACT_CHECKPOINT_COUNTS = { sourceProgress: 'sourceMessageId', documentSince: 'newestUserMessage' };

function compactCheckpointFields(message) {
  if (!message || typeof message.token !== 'string') return {};
  const fields = {};
  for (const flag of COMPACT_CHECKPOINT_FLAGS) {
    if (message[flag] === true) fields[flag] = true;
  }
  for (const name of COMPACT_CHECKPOINT_TEXT) {
    if (typeof message[name] === 'string') fields[name] = message[name];
  }
  for (const [name, requires] of Object.entries(COMPACT_CHECKPOINT_COUNTS)) {
    if (Number.isSafeInteger(message[name]) && typeof fields[requires] === 'string') fields[name] = message[name];
  }
  // Only the exact leased destination may report this observation. Do not forward arbitrary
  // web-page text, and do not lose the known ChatGPT refusal in the background transport.
  if (fields.destinationUnresolved === true && message.refusal === 'account-changed') fields.refusal = 'account-changed';
  return Object.keys(fields).length > 0 ? { token: message.token, ...fields } : {};
}

function serializeTab(tab, operation) {
  if (!Number.isInteger(tab)) return operation();
  const prior = tabOperationQueues.get(tab) || Promise.resolve();
  const current = prior.then(operation, operation);
  const tracked = current.finally(() => {
    if (tabOperationQueues.get(tab) === tracked) tabOperationQueues.delete(tab);
  });
  tabOperationQueues.set(tab, tracked);
  return tracked;
}

const HANDLERS = {
  async tab_conversation(message, _sender, source) {
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const tab = await chrome.tabs.get(source.tab).catch(() => null);
    if (!tab || !ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const sourceConversationId = cleanConversationId(message.sourceConversationId);
    const current = conversationFromUrl(tab.url);
    const pending = conversationFromUrl(tab.pendingUrl);
    // During the exact "Opening a fresh chat" window Chrome can still report the root page in
    // `url` while the concrete `/c/<id>` already exists in `pendingUrl`, or briefly retain source
    // chat A in `url` while B is pending. The caller supplies A only as an exclusion fence; the
    // exact document/navigation owner is still proven by authorizeDocument().
    const conversationId = [current, pending].find(id => id && id !== sourceConversationId) || current || pending;
    return { ok: true, conversationId };
  },
  async plugin_refresh(message, _sender, source) {
    if (!ownsDocument(source) || !/^[a-f0-9-]{36}$/i.test(String(message.id || ''))) return { ok: false };
    const tab = await chrome.tabs.get(source.tab);
    if (!ownsDocument(source) || pluginRefreshMarker(tab) !== message.id) return { ok: false };
    if (!['claim', 'current', 'manual', 'complete', 'fail'].includes(message.action)) return { ok: false };
    const body = JSON.stringify({ action: message.action, id: message.id, appId: message.appId, connectorName: message.connectorName, tools: message.tools, versionId: message.versionId, error: message.error });
    if (body.length > 310000) return { ok: false };
    const result = await call('/plugin-refresh', { method: 'POST', body });
    if (!ownsDocument(source) || pluginRefreshMarker(await chrome.tabs.get(source.tab)) !== message.id) return { ok: false };
    if (['current', 'manual', 'complete', 'fail'].includes(message.action) && result.ok && result.data?.ok) void maintain();
    return result;
  },
  async model_catalog(message, _sender, source) {
    if (!ownsDocument(source) || typeof message.nonce !== 'string' || !/^[a-f0-9-]{36}$/i.test(message.nonce)) return { ok: false };
    const tab = await chrome.tabs.get(source.tab);
    const target = await currentModelCatalogTarget(message.nonce);
    if (!ownsDocument(source) || !target || target.tab !== source.tab || target.nonce !== message.nonce || target.url !== (tab.url || tab.pendingUrl) ||
        (target.documentId !== undefined && target.documentId !== source.documentId) ||
        (target.navigationEpoch !== undefined && target.navigationEpoch !== source.navigationEpoch)) return { ok: false };
    const body = JSON.stringify({ nonce: message.nonce, models: message.models, nativeDefault: message.nativeDefault, error: message.error });
    if (body.length > 12000) return { ok: false };
    const result = await call('/models', { method: 'POST', body });
    // A restarted MV3 worker has no surviving inspection flight/finally. Once the app
    // accepts this exact nonce, release the recovered browser target here as the same
    // completion boundary; rejected/ambiguous posts retain custody for a safe retry.
    if (result.ok && result.data?.ok) await releaseModelCatalogTarget(message.nonce);
    return result;
  },
  async usage_observation(message, _sender, source) {
    if (Date.now() >= usagePolicyUntil) return { ok: false };
    if (!ownsDocument(source) || !Array.isArray(message.rows) || message.rows.length > 80) return { ok: false };
    const body = JSON.stringify({ rows: message.rows, observedAt: message.observedAt });
    if (body.length > 24000) return { ok: false };
    return call('/usage', { method: 'POST', body });
  },
  /**
   * The exact marked entry chat of a fresh linked-project input could not enter its ChatGPT
   * Project. Only that document may say so, and the app fails only the still-queued input whose
   * recorded entry chat this is. Nothing was claimed or typed.
   */
  async desktop_input_project_unreachable(message, _sender, source) {
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const id = String(message.id || '');
    const conversationId = cleanConversationId(message.conversationId);
    if (!/^[a-f0-9-]{36}$/i.test(id) || !conversationId) return { ok: false };
    const tab = await chrome.tabs.get(source.tab).catch(() => null);
    if (!tab || tab.pendingUrl || conversationFromUrl(tab.url) !== conversationId ||
        !String(tab.url || '').includes(`eve-input=${id}`) || !ownsDocument(source)) return { ok: false };
    return call('/input/unreachable', { method: 'POST', body: JSON.stringify({ id, conversationId }) });
  },
  async desktop_input_project_missing(message, _sender, source) {
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const id = String(message.id || '');
    const project = String(message.project || '').toLowerCase();
    if (!/^[a-f0-9-]{36}$/i.test(id) || !/^g-p-[0-9a-f]{32}$/.test(project)) return { ok: false };
    const elected = inputOpenings[id];
    if (elected?.tab !== source.tab || elected.project !== project) return { ok: false };
    const tab = await chrome.tabs.get(source.tab).catch(() => null);
    if (!tab || tab.pendingUrl || !ownsDocument(source)) return { ok: false };
    try {
      const url = new URL(tab.url);
      const home = /^\/g\/(g-p-[0-9a-f]{32})(?:-[^/]+)?\/project\/?$/i.exec(url.pathname)?.[1]?.toLowerCase();
      if (home !== project || (url.searchParams.get('eve-input') !== id &&
          new URLSearchParams(url.hash.slice(1)).get('eve-input') !== id)) return { ok: false };
    } catch { return { ok: false }; }
    // Does not open or navigate a tab: the outbox owner decides whether this queued exact
    // Project entry may be terminally failed, with its original message left intact for Retry.
    return call('/input/unreachable', { method: 'POST', body: JSON.stringify({ id, projectId: project }) });
  },
  async desktop_input(message, sender, source) {
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const id = String(message.id || '');
    if (!/^[a-f0-9-]{36}$/i.test(id)) return { ok: false };
    const tab = await chrome.tabs.get(source.tab);
    const conversationId = conversationFromUrl(tab.url);
    if (message.inspectUnsent === true) {
      if (!conversationId || message.conversationId !== conversationId || !ownsDocument(source)) return { ok: false };
      return call('/input/own-unsent', { method: 'POST', body: JSON.stringify({ id, conversationId }) });
    }
    const prefix = `${source.tab}:${sender.documentId}:`;
    const completed = message.ack === true || message.fail === true || typeof message.response === 'string' || typeof message.partial === 'string';
    const owner = completed ? String(message.owner || '') : `${prefix}${source.navigationEpoch}`;
    if (completed) {
      if (!owner.startsWith(prefix) || !ownsDocument(source)) return { ok: false };
      if (message.lifetime === 'temporary-planner' && (owner !== `${prefix}${source.navigationEpoch}` ||
          new URL(tab.url).searchParams.get('temporary-chat') !== 'true')) return { ok: false };
    } else {
      if (!conversationId && !String(tab.url || '').includes(`eve-input=${id}`)) return { ok: false };
      if (message.conversationId !== conversationId || !ownsDocument(source)) return { ok: false };
    }
    if (message.ack === true && message.lifetime !== 'temporary-planner') {
      if (message.conversationId !== conversationId || !ownsDocument(source)) return { ok: false, error: 'stale_send_receipt' };
      const receipt = await ackDesktopInput(id, owner, conversationId, message.messageId);
      if (message.purpose === 'schedule' && receipt?.ok === true && receipt?.data?.ok !== false) {
        await returnScheduledInputToBackground(source);
      }
      return receipt;
    }
    if (typeof message.attachmentId === 'string') {
      if (message.owner !== owner || !ownsDocument(source)) return { ok: false };
      const result = await call('/input/attachment', { method: 'POST', body: JSON.stringify({ id, owner, conversationId, attachmentId: message.attachmentId, offset: message.offset }) });
      return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
    }
    const result = await call(typeof message.partial === 'string' ? '/input/progress' : typeof message.response === 'string' ? '/input/answer' : message.fail === true ? '/input/fail' : message.ack === true ? '/input/ack' : '/input/claim', {
      method: 'POST', body: JSON.stringify({ id, owner, conversationId, requiresAuthorization: message.requiresAuthorization === true, authorize: message.authorize === true,
        ...(message.authorize === true ? { modelProof: message.modelProof } : {}), ...(message.fail === true ? { pickerDiagnostic: message.pickerDiagnostic, modelTrace: message.modelTrace } : {}),
        partial: typeof message.partial === 'string' ? message.partial.slice(-8000) : undefined, messageId: typeof message.messageId === 'string' ? message.messageId : undefined, error: message.error, detail: typeof message.detail === 'string' && INPUT_FAILURE_DETAIL.test(message.detail) ? message.detail : undefined, response: typeof message.response === 'string' ? message.response.slice(0, 16001) : undefined })
    });
    if (message.lifetime === 'temporary-planner' && (typeof message.response === 'string' || message.fail === true)) {
      if (result.ok) await rememberPlannerRoute(source.tab, tab.url);
      setTimeout(() => void maintain(true).catch(() => undefined), 500);
    }
    if (typeof message.response === 'string' && message.lifetime !== 'temporary-planner' && result.ok && result.data?.ok === true && ownsDocument(source)) {
      // Accepting the answer retires the helper's work, not the user's tab or draft.
      // Use the same live page proof as maintenance before the final physical close.
      try {
        const current = await chrome.tabs.get(source.tab);
        if (!current.pinned && !current.pendingUrl && ownsDocument(source) && conversationFromUrl(current.url) === conversationId) {
          const proof = await tabReply(source.tab, { type: 'clf-tab-close-check', conversationId,
            completedDecision: { id, owner } }, { documentId: source.documentId });
          const latest = await chrome.tabs.get(source.tab);
          if (proof?.safe === true && proof.conversationId === conversationId && proof.navigationEpoch === source.navigationEpoch &&
              !latest.pinned && !latest.pendingUrl && ownsDocument(source) && conversationFromUrl(latest.url) === conversationId &&
              journalCountForConversation(conversationId) === 0) await closeTabLogged(source.tab, latest, 'answered-helper', 'accepted answer + page close check');
        }
      } catch { /* already closed; the accepted app-side answer remains authoritative */ }
    }
    return result;
  },
  async register_document(_message, sender) {
    const result = await registerDocument(sender, _message);
    if (result?.ok === true) void maintain(true).catch(() => undefined);
    if (result && result.ok === true) void recoverDeferredRevivals().catch(() => undefined);
    return result;
  },
  async restart_wake_ready(message, _sender, source) {
    const watch = restartWakeReadinessWatches.get(message.id);
    if (!watch || watch.conversationId !== message.conversationId ||
        watch.tab !== source.tab || watch.documentId !== source.documentId ||
        watch.navigationEpoch !== source.navigationEpoch || !ownsDocument(source)) return { ok: false };
    restartWakeReadinessWatches.delete(message.id);
    // This is a wake-up hint, never a Send or claim receipt. The new pass asks
    // the main process whether the same durable wake is still eligible.
    void maintain(true).catch(() => undefined);
    return { ok: true };
  },
  async status() {
    await load();
    const found = await discover();
    // Provisioning here as well as in call() is what makes the popup show "Connected"
    // the first time it is opened, rather than a truthful but useless "not paired".
    // Not after a deliberate disconnect: opening the popup to check is not a request to
    // undo the thing the popup was opened to check.
    if (found && !token && !disconnected) await provision();
    if (found && token) {
      void drainCommandAcks()
        .then(() => drain())
        .then(() => drainCloses())
        .catch(() => undefined);
    }
    return {
      connected: found !== null,
      port: found ? found.port : null,
      paired: token !== null,
      disconnected,
      usagePolicyUntil: found && token && !disconnected && usagePolicyUntil > Date.now() ? usagePolicyUntil : 0,
      ...(found && token && !disconnected && recorderDebugUntil > Date.now() ? { recorderDebugUntil } : {}),
      pending: journal.length,
      pendingCommandAcks: commandAckOutbox.length,
      compatible: found ? found.compatible !== false : null,
      appVersion: found ? found.version : null,
      appProtocol: found ? found.bridge : null,
      extensionVersion: chrome.runtime.getManifest().version,
      extensionProtocol: BRIDGE_PROTOCOL,
      ...(pairingError ? { pairError: pairingError } : {})
    };
  },
  async pair() {
    await load();
    // This message exists only behind the popup's Connect/Retry control. Advance the intent
    // generation so an older silent provision already on the wire cannot win after this
    // explicit reconnect, then tell the app this /pair is allowed to clear its durable latch.
    connectionEpoch++;
    const result = await provision(true);
    if (result && result.ok) {
      void drainCommandAcks()
        .then(() => drain())
        .then(() => drainCloses())
        .catch(() => undefined);
    }
    return result;
  },
  async unpair() {
    await load();
    closeWakeSocket();
    // Invalidate any `/pair` already on the wire before changing the visible/persisted state.
    connectionEpoch++;
    token = null;
    // Remembered, not just cleared. Otherwise the next request — two seconds away in any
    // open tab — provisions a new token and the browser is connected again.
    disconnected = true;
    pairingError = null;
    await persist();
    return { ok: true };
  },
  /** Ask every eligible ChatGPT tab to rebuild its Chat On Steroids activity stream now. */
  async overwriteNow() {
    await load();
    const known = Object.keys(tabConversations)
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value));
    // The registry is authoritative for session lifetime, but it is populated only after a
    // page has bound/observed something. A valid ChatGPT tab can therefore be absent at the
    // exact moment the user turns Overwrite on. Discover the same host allowlist used by
    // extension-reload recovery and union it with the durable registry. Host permissions in
    // manifest.json already authorize URL-filtered tabs.query on these origins.
    let discovered = [];
    try {
      discovered = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
    } catch {
      discovered = [];
    }
    const tabs = [
      ...new Set([
        ...known,
        ...discovered
          .map((tab) => (tab && typeof tab.id === 'number' ? tab.id : NaN))
          .filter((value) => Number.isInteger(value))
      ])
    ];
    let applied = 0;
    for (const id of tabs) {
      try {
        const result = await chrome.tabs.sendMessage(id, { type: 'clf-overwrite-now' });
        if (result && result.ok === true) applied += 1;
      } catch {
        // A tab may be between navigations/reloads and temporarily have no receiver. The
        // registry is tab-lifetime state, so do not retire it merely because one send raced.
      }
    }
    return { ok: true, tabs: applied, attempted: tabs.length };
  },
  /**
   * Everything this worker and the visible page know about the chat in front of the user.
   *
   * Read-only and popup-only. It exists because the three questions people actually have
   * — did it pick up this chat, what is the chat called, is anything reaching the app —
   * were previously unanswerable without opening the app's log next to the browser's.
   */
  async tabStatus() {
    await load();
    let active = null;
    try {
      const found = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      active = found && found.length > 0 ? found[0] : null;
    } catch {
      active = null;
    }
    const tab = active && typeof active.id === 'number' ? active.id : null;
    const key = tab === null ? null : String(tab);
    const isChat = isChatGptUrl(active && active.url);
    const bound = key ? cleanConversationId(tabConversations[key]) : null;
    const documentId = key && typeof tabDocuments[key] === 'string' ? tabDocuments[key] : null;
    const provisional = tab !== null && documentId ? `tab-${tab}:${documentId}` : null;
    const terminal = key ? Object.prototype.hasOwnProperty.call(terminalDocuments, key) : false;

    let page = null;
    if (tab !== null && isChat) {
      try {
        page = await chrome.tabs.sendMessage(tab, { type: 'clf-page-status' });
      } catch {
        // No live recorder in that document: an unreloaded tab from before this extension
        // was loaded, or a page still starting up. Reported as such rather than as an error.
        page = null;
      }
    }

    let chatTabs = 0;
    try {
      chatTabs = (await chrome.tabs.query({ url: CHATGPT_TAB_URLS })).length;
    } catch {
      chatTabs = 0;
    }

    const conversationId = bound || (page && cleanConversationId(page.conversationId)) || conversationFromUrl(active && active.url);
    return {
      tab,
      isChat,
      url: isChat ? String((active && active.url) || '') : null,
      conversationId,
      bound: bound !== null,
      documentId,
      epoch: key && Number.isSafeInteger(tabEpochs[key]) ? tabEpochs[key] : null,
      terminal,
      recorder: page !== null,
      page,
      chatTabs,
      pending: journal.filter(
        (entry) =>
          (conversationId && entry.conversationId === conversationId) ||
          (provisional && entry.provisional === provisional)
      ).length,
      pendingAll: journal.length,
      pendingCloses: closeOutbox.length,
      pendingCommandAcks: commandAckOutbox.length,
      delivery
    };
  },
  /**
   * Takes observations off a content script's hands.
   *
   * Answering ok means "journalled here", not "the app has it". That is the point: the
   * page can be reloaded a moment later, and this worker will keep retrying delivery.
   * Entries with no conversation id yet are journalled too, under the tab that saw
   * them, so the very first message of a fresh chat is durable before ChatGPT has
   * decided what to call the conversation.
   */
  async events(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    if (message.projectInput) {
      const claim = message.projectInput;
      const tab = await chrome.tabs.get(source.tab);
      const conversationId = conversationFromUrl(tab.url);
      const prefix = `${source.tab}:${_sender.documentId}:`;
      if (!conversationId || message.conversationId !== conversationId ||
          !/^[a-f0-9-]{36}$/i.test(String(claim.id || '')) ||
          typeof claim.owner !== 'string' || !claim.owner.startsWith(prefix) || !ownsDocument(source)) {
        return { ok: false, error: 'project_binding_pending' };
      }
      const bound = await call('/input/bind', { method: 'POST', body: JSON.stringify({ id: claim.id, owner: claim.owner, conversationId }) });
      if (!bound.ok || bound.data?.ok !== true || !ownsDocument(source)) return { ok: false, error: 'project_binding_pending' };
    }
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const key = tabKey(source);
    // Capture the native ChatGPT Project at journal time, from Chrome's own tab URL, the same way
    // Compact & Resume does. Only entries for the chat that tab is showing (or a fresh chat not
    // yet named) take it; a page never supplies its own project claim.
    const tab = await chrome.tabs.get(source.tab).catch(() => null);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const tabConversation = conversationFromUrl(tab?.pendingUrl || tab?.url);
    const tabProject = tab?.pendingUrl ? null : projectFromUrl(tab?.url);
    const entries = (Array.isArray(message.entries) ? message.entries : []).map((entry) => {
      if (!entry || typeof entry !== 'object') return entry;
      const owner = entry.conversationId || null;
      const project = tabProject && (owner ? owner === tabConversation : !tabConversation) ? tabProject : null;
      return { ...entry, project, ...(!entry.conversationId ? { provisional: key } : {}) };
    });
    enqueue(entries);
    let ackBound = 0;
    if (message.conversationId) {
      bindProvisional(key, message.conversationId);
      ackBound = bindCommandAckProvisional(key, message.conversationId);
    }
    const stored = await persistJournal();
    if (ackBound > 0) await persistLive();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    if (ackBound > 0) await drainCommandAcks();
    const result = await drain();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    return { ok: true, pending: result.pending, durable: stored, projectBound: message.projectInput?.id };
  },

  /**
   * The tab now knows which conversation it is in.
   *
   * Everything it observed beforehand belongs to that conversation, including anything
   * journalled during a page load that happened before the id existed — the tab key
   * survives a reload, which is the whole reason it is the tab and not the page.
   */
  async bind(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const key = tabKey(source);
    const bound = bindProvisional(key, String(message.conversationId || ''));
    const ackBound = bindCommandAckProvisional(key, String(message.conversationId || ''));
    if (bound > 0) {
      await persistJournal();
    }
    if (ackBound > 0) await persistLive();
    if (ackBound > 0) await drainCommandAcks();
    if (bound > 0) await drain();
    return { ok: true, bound, ackBound };
  },
  async drain() {
    return drain();
  },
  /**
   * Registers exact request-id ownership for the currently live ChatGPT turn.
   *
   * Unlike normal transcript events this is an acknowledged identity operation: the app
   * creates/reuses the conversation session, stores the request-id join, reads it back, and
   * tells the page which ids are actually confirmed. content.js retries unconfirmed ids on a
   * later Fiber scan, so a sleeping worker/app can delay attribution but cannot silently turn a
   * known request into a permanent Unattributed call.
   */
  async correlate(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId) return { ok: false, error: 'bad_conversation_id' };
    await noteTabConversation(source, conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const calls = Array.isArray(message.calls) ? message.calls : [];
    if (calls.length === 0) return { ok: false, error: 'bad_request_evidence' };
    // A fresh worker page proves its exact leased slot so the app can bind it before recording.
    const agent = typeof message.agent === 'string' && /^[a-z0-9-]{1,40}$/i.test(message.agent) ? message.agent : null;
    const agentCommandId = agent && typeof message.agentCommandId === 'string' && message.agentCommandId.length <= 200
      ? message.agentCommandId
      : null;
    const result = await call('/correlations', {
      method: 'POST',
      body: JSON.stringify({ conversationId, calls, ...(agent && agentCommandId ? { agent, agentCommandId } : {}) })
    });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  async activity(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    // Goal drafts are conversation-scoped in the app but browser writes are tab-scoped. Tell
    // the app which tab is polling so two tabs showing the same chat cannot both receive and
    // submit one ready Goal draft.
    const query =
      `?conversationId=${encodeURIComponent(message.conversationId)}` +
      `&since=${Number(message.since) || 0}` +
      `&goalClient=${encodeURIComponent(String(source.tab))}` +
      (typeof message.approval === 'boolean' ? `&approval=${message.approval ? 1 : 0}` : '');
    const result = await call(`/activity${query}`);
    // Only Eve's native notification click can mint this one-shot request. The existing
    // content document must still report its own provider approval card, and the live
    // tab must still display that exact conversation. Never open/navigate/reload a tab.
    if (ownsDocument(source) && result.ok && result.data?.approvalFocus === true && message.approval === true) {
      try {
        const tab = await chrome.tabs.get(source.tab);
        if (ownsDocument(source) && tab && !tab.pendingUrl &&
          conversationFromUrl(tab.url) === cleanConversationId(message.conversationId)) {
          await chrome.tabs.update(source.tab, { active: true });
          if (Number.isInteger(tab.windowId)) await chrome.windows.update(tab.windowId, { focused: true });
        }
      } catch { /* An exact tab that vanished cannot be replaced with a guessed/new tab. */ }
    }
    if (ownsDocument(source) && result.ok && result.data && await acceptBrowserRevival(result.data.revival)) {
      await recoverDeferredRevivals();
    }
    // A fresh chat the app wants opened beside this one. Offered only to the home chat's own
    // poll, so the window this tab is in is the window its successor is created in.
    if (ownsDocument(source) && result.ok && result.data && result.data.placement) {
      await placeSuccessorChat(result.data.placement, source.tab);
    }
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /** Reinstall the least-trusted MAIN-world reader when a live content script loses it. */
  async repair_fiber(_message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    try {
      await chrome.scripting.executeScript({
        target: { tabId: source.tab, documentIds: [source.documentId] },
        world: 'MAIN',
        files: ['fiber.js', 'usage.js']
      });
      return ownsDocument(source) ? { ok: true } : { ok: false, error: 'stale_document' };
    } catch {
      return { ok: false, error: 'fiber_repair_failed' };
    }
  },
  async closed(message, _sender, source) {
    // releaseTab drains the queue and posts /closed itself, and only when this was the
    // last live tab on the conversation.
    return releaseTab(source.tab, message.conversationId, source.documentId, source.navigationEpoch);
  },
  async compact(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    await noteTabConversation(source, message.conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    // MessageSender.url can still name the document's initial New Chat address after
    // ChatGPT assigns /c/B through an SPA transition. Read Chrome's current tab and
    // retain the exact document/epoch lease across that await before accepting its route.
    const tab = await chrome.tabs.get(source.tab).catch(() => null);
    if (!ownsDocument(source) || !tab || !isChatGptUrl(tab.url))
      return { ok: false, error: 'stale_document' };
    const named = cleanConversationId(message.conversationId);
    // Destination checkpoints happen before ChatGPT gives the replacement chat a conversation
    // id. That exact leased New Chat document is allowed to still be `loading`, and Chrome may
    // report its own unchanged URL as pending while hydration finishes. The old blanket
    // loading/pending guard rejected that healthy B before `/compact` ever saw its Send permit,
    // so content.js cleared the handoff and the bridge eventually timed out with "the chat this
    // app opened did not report back in time". Named source checkpoints stay strict; an unnamed
    // destination is accepted only while both current and pending routes are still fresh-chat.
    if (named
      ? (tab.pendingUrl || tab.status === 'loading' || conversationFromUrl(tab.url) !== named)
      : (message.destinationUnresolved !== true && (conversationFromUrl(tab.url) !== null ||
          (tab.pendingUrl && (tab.pendingUrl !== tab.url || conversationFromUrl(tab.pendingUrl) !== null)))))
      return { ok: false, error: 'stale_document' };
    const sourceUrl = tab.url;
    const result = await call('/compact', {
      method: 'POST',
      body: JSON.stringify({
        conversationId: message.conversationId,
        ...(sourceUrl ? { project: projectFromUrl(sourceUrl) } : {}),
        resume: message.resume !== false,
        cancel: message.cancel === true,
        // Browser-owned provenance, not a user-authentication claim. A source page can mark
        // the exact visible control whose click dispatched Cancel; only a trusted DOM click
        // is eligible to override the irreversible destination uncertainty fence.
        ...(message.cancel === true ? {
          cancelAction: ['control', 'menu'].includes(message.cancelAction) ? message.cancelAction : 'unknown',
          cancelTrusted: message.cancelTrusted === true,
          cancelRequestId: typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID() : `${source.tab}-${Date.now()}`,
          cancelDocumentId: String(source.documentId || '').slice(0, 256)
        } : {}),
        ticket: message.ticket === true,
        automatic: message.automatic === true,
        ...((message.destinationAttempt === true || message.destinationDispatch === true || message.destinationLost === true || message.destinationUnresolved === true)
          ? { commandId: String(message.commandId || ''), client: String(message.client || '') } : {}),
        // The capture. `token` names the transaction the page was given when it marked the
        // compaction turn, and `summary` is that turn's own answer. Both are forwarded
        // verbatim and only together: the app refuses a brief whose token does not name an
        // open continuation for this chat, which is what keeps some other tab's text from
        // ever becoming this session's handoff.
        ...compactCheckpointFields(message)
      })
    });
    // Chat B, for this window. The app produced it inside this very request precisely so that
    // the browser holding chat A is the browser that opens its successor — see
    // placeSuccessorChat for what the operating system does with the URL instead.
    if (ownsDocument(source) && result.ok && result.data && result.data.placement) {
      await placeSuccessorChat(result.data.placement, source.tab);
    }
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /**
   * The goal loop: this page saw its turn genuinely finish and wants the next user message.
   *
   * The API key never comes near this worker. The app is handed the conversation id and the
   * generation id and answers with a draft — which is also why `turnId` is forwarded
   * verbatim: it is the app's idempotency key, and a retried send must not become a second
   * message in somebody's chat.
   */
  async goal_draft(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId) return { ok: false, status: 400, error: 'bad_conversation_id' };
    await noteTabConversation(source, conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    // Goal builds its prompt from the app's durable session transcript. The final assistant
    // row that caused this request can still be only in this worker's storage.session journal
    // when an earlier /events call was delayed or failed. Spend no OpenRouter request until
    // that row has crossed the same /events boundary normal transcript delivery uses.
    if (!(await deliverConversationJournal(conversationId))) {
      return { ok: false, status: 503, error: 'transcript_not_delivered', retryable: true };
    }
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const result = await call('/goal/draft', {
      method: 'POST',
      body: JSON.stringify({
        conversationId,
        turnId: String(message.turnId || ''),
        clientId: String(source.tab),
        ...(message.terminalRequired === true ? { terminalRequired: true } : {})
      })
    });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /**
   * Selects the exact tab whose owned document is about to act on its own — a Goal draft, an
   * automatic Compact & Resume.
   *
   * The sender is the locator. Never search by conversation and never open a fallback: focus is
   * only presentation after the content script has independently decided to act. That keeps
   * background visibility out of completion/draft/compaction authority and makes a duplicate
   * tab impossible on this path.
   */
  async focus_tab(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId) return { ok: false, status: 400, error: 'bad_conversation_id' };
    const key = String(source.tab);
    const registeredConversation = cleanConversationId(tabConversations[key]);
    if (registeredConversation && registeredConversation !== conversationId) {
      return { ok: false, error: 'stale_conversation' };
    }
    if (!registeredConversation) {
      await noteTabConversation(source, conversationId);
      if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    }
    try {
      const tab = await chrome.tabs.get(source.tab);
      if (!tab || !await foregroundTabAllowsSelection(tab)) {
        return ownsDocument(source) ? { ok: false, error: 'foreground_protected' } : { ok: false, error: 'stale_document' };
      }
      await chrome.tabs.update(source.tab, { active: true });
    } catch {
      // Focus is a courtesy. The page owns Goal regardless, so browser/UI refusal must not turn
      // a valid hidden completion into a failed continuation.
      return ownsDocument(source) ? { ok: false, error: 'focus_failed' } : { ok: false, error: 'stale_document' };
    }
    return ownsDocument(source) ? { ok: true, focused: true } : { ok: false, error: 'stale_document' };
  },
  /** Typed, or given up on. Either way that draft is spent. */
  async goal_ack(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const result = await call('/goal/ack', {
      method: 'POST',
      body: JSON.stringify({
        conversationId: message.conversationId,
        token: String(message.token || ''),
        clientId: String(source.tab)
      })
    });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /**
   * This chat's specific goal, set or cleared from the settings sheet.
   *
   * The text is the user's own and goes straight through; the app trims it and answers with
   * what it actually stored, which is what the sheet then draws.
   *
   * `mode` is the button the goal was written under — "add specific goal" or "add specific
   * loop" — and the app pins it as this chat's own switch in the same write. Only those two
   * words cross; anything else is dropped rather than passed on, so a malformed sheet cannot
   * put a third mode into a durable file.
   */
  async goal_objective(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId) return { ok: false, status: 400, error: 'bad_conversation_id' };
    await noteTabConversation(source, conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const result = await call('/goal/objective', {
      method: 'POST',
      body: JSON.stringify({ conversationId, text: String(message.text || ''), ...goalMode(message) })
    });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /**
   * The opening message for a chat ChatGPT has not named yet.
   *
   * No conversation id, because there is none to send: this is the request whose answer
   * becomes the message that causes ChatGPT to issue one. Everything else about it is an
   * ordinary goal draft, and the key stays in the app exactly as it does for those.
   */
  async goal_open(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const result = await call('/goal/open', {
      method: 'POST',
      timeoutMs: MODEL_REQUEST_TIMEOUT_MS,
      body: JSON.stringify({ text: String(message.text || ''), ...goalMode(message) })
    });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /**
   * The same two settings, for a chat that has no feed to read them from.
   *
   * `/activity` carries them otherwise, and it needs a conversation id. A New Chat has none
   * and is still somewhere a goal can be written, so the sheet above that composer asks for
   * them directly. Read-only, and conversation-free by construction.
   */
  async settings_get(_message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const result = await call('/settings', { method: 'GET' });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  /** The composer's settings menu, which owns exactly two switches. */
  async settings_set(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const requestedConversation = cleanConversationId(message.conversationId);
    const key = String(source.tab);
    const registeredConversation = cleanConversationId(tabConversations[key]);
    if (requestedConversation && registeredConversation && requestedConversation !== registeredConversation) {
      return { ok: false, error: 'stale_conversation' };
    }
    if (requestedConversation && !registeredConversation) {
      await noteTabConversation(source, requestedConversation);
      if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    }
    // A named chat's auto-compaction switch is not anonymous global authority. Pass the
    // document's proven conversation to the app so worker-role policy is enforced there even
    // if stale UI state somehow reaches this handler.
    const conversationId = cleanConversationId(tabConversations[key]) ?? requestedConversation;
    const body = {};
    if (typeof message.autoCompact === 'boolean') body.autoCompact = message.autoCompact;
    // Goal and Loop are one setting behind two switches, and the app refuses a body carrying
    // both. Pass through whichever one the sheet actually moved.
    if (typeof message.goal === 'boolean') body.goal = message.goal;
    else if (typeof message.loop === 'boolean') body.loop = message.loop;
    // The conversation, whichever switch moved. Auto-compaction needs it so worker-role policy
    // is enforced in the app; Goal and Loop need it because they are now that chat's own setting,
    // and a sheet drawn beside one conversation is answering about that conversation. A New Chat
    // has none, and moves the app-wide default it would have inherited.
    if (conversationId) body.conversationId = conversationId;
    const result = await call('/settings', { method: 'POST', body: JSON.stringify(body) });
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  async stop_redeem(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const tab = await chrome.tabs.get(source.tab);
    if (!ownsDocument(source) || conversationFromUrl(tab.url) !== message.conversationId) return { ok: false, error: 'wrong_conversation' };
    const result = await redeemCommand(String(message.id || ''), String(message.client || ''), message.conversationId);
    return ownsDocument(source) ? result : { ok: false, error: 'stale_document' };
  },
  async stop_ack(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const tab = await chrome.tabs.get(source.tab);
    if (!ownsDocument(source) || conversationFromUrl(tab.url) !== message.conversationId ||
        typeof message.turnId !== 'string' || !message.turnId || message.turnId.length > 256) return { ok: false, error: 'wrong_turn' };
    return ackCommand(String(message.id || ''), message.status === 'sent' ? 'sent' : 'failed', message.error,
      message.conversationId, null, message.client, source, message.turnId);
  },
  /** The marked page asking for the one command it was opened for. */
  async redeem(message) {
    // The message itself proves the exact created page reached the Companion. Record that
    // before the app round-trip: a lost `/commands/redeem` response is handled page-side by
    // the same-document retry, while this placement watchdog only covers "never redeemed".
    noteSuccessorRedeem(message.id);
    return redeemCommand(
      String(message.id || ''),
      String(message.client || ''),
      typeof message.conversationId === 'string' ? message.conversationId : null,
      message.projectEntry === true
    );
  },
  /**
   * A revival page has positively identified the exact target chat but it is not submit-ready
   * yet. Persist only its inert correlation marker so a service-worker/browser restart can put
   * the same durable app command back in front of that conversation. No command text is copied.
   */
  async defer_revival(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const conversationId = cleanConversationId(message.conversationId);
    if (!conversationId) return { ok: false, error: 'bad_conversation_id' };
    await noteTabConversation(source, conversationId);
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const id = deferredRevivalId(message.id);
    if (!id) return { ok: false, error: 'bad_command_id' };
    const senderTabId = Number.isInteger(source?.tab) ? source.tab : null;
    const remembered = await rememberDeferredRevival(id, conversationId, true);
    if (remembered && senderTabId !== null) deferredRevivalOffers.set(id, senderTabId);
    return remembered ? { ok: true, deferred: true } : { ok: false, error: 'bad_command_id' };
  },
  async forget_revival(message, _sender, source) {
    await load();
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    await forgetDeferredRevival(message.id);
    return { ok: true };
  },
  async ack(message, _sender, source) {
    const result = await ackCommand(
      String(message.id || ''),
      message.status === 'failed' ? 'failed' : 'sent',
      message.error,
      message.conversationId,
      message.agent,
      message.client,
      source
    );
    // ackCommand first made this irreversible page result durable in the browser-owned outbox.
    // From that point recovery must never reopen the pre-send marker, even if the bridge HTTP
    // response itself was lost; the outbox is now the sole retry path.
    await forgetDeferredRevival(message.id);
    return result;
  },
  async recorder_diagnostic(message, sender) {
    if (Date.now() >= recorderDebugUntil) return { ok: false };
    await load();
    const source = { tab: tabId(sender), documentId: senderDocument(sender), navigationEpoch: messageEpoch(message) };
    if (!ownsDocument(source) || currentWorkerDocuments.get(source.tab) !== source.documentId) return { ok: false };
    const tab = await chrome.tabs.get(source.tab);
    const id = conversationFromUrl(tab.url);
    if (!ownsDocument(source) || !id || id !== message.conversationId ||
        id !== cleanConversationId(tabConversations[String(source.tab)])) return { ok: false };
    const body = JSON.stringify({ conversationId: id, diagnostic: message.diagnostic });
    if (body.length > 2000) return { ok: false };
    return call('/recorder/diagnostic', { method: 'POST', body });
  },
  async command_picker_diagnostic(message, _sender, source) {
    if (!ownsDocument(source)) return { ok: false, error: 'stale_document' };
    const body = JSON.stringify({ id: message.id, client: message.client, diagnostic: message.diagnostic });
    if (body.length > 24000) return { ok: false };
    return call('/commands/picker-diagnostic', { method: 'POST', body });
  }
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = message && typeof message.type === 'string' ? HANDLERS[message.type] : null;
  if (!handler) {
    sendResponse({ ok: false, error: 'unknown_message' });
    return false;
  }
  const owned = new Set([
    'stop_redeem',
    'stop_ack',
    'desktop_input',
    'restart_wake_ready',
    'desktop_input_project_unreachable',
    'desktop_input_project_missing',
    'model_catalog',
    'plugin_refresh',
    'usage_observation',
    'tab_conversation',
    'events',
    'bind',
    'activity',
    'correlate',
    'closed',
    'compact',
    'goal_draft',
    'focus_tab',
    'goal_ack',
    'goal_objective',
    'goal_open',
    'settings_set',
    'settings_get',
    'repair_fiber',
    'redeem',
    'command_picker_diagnostic',
    'defer_revival',
    'forget_revival',
    'ack'
  ]);
  const run = async () => {
    let source = null;
    if (owned.has(message.type)) {
      source = await authorizeDocument(sender, message);
      if (!source.ok) return source;
    }
    return handler(message, sender, source);
  };
  const id = tabId(sender);
  const operation = owned.has(message.type) || message.type === 'register_document' ? serializeTab(id, run) : run();
  operation.then(sendResponse, (err) =>
    sendResponse({ ok: false, error: String(err && err.message ? err.message : err) })
  );
  return true;
});

/**
 * Best current conversation identity for one ChatGPT tab.
 *
 * A concrete `/c/<id>` URL wins. During full reload/startup Chrome can temporarily expose only
 * the ChatGPT root, a pending URL, or no URL at all while our tab registry still durably knows
 * which conversation this numeric tab represents. That transient shape must count as "the exact
 * worker tab is present" for revival routing, otherwise recovery creates a duplicate tab ~at
 * random depending on which lifecycle event won the race.
 *
 * The registry is deliberately ignored when a concrete *different* conversation is in the URL;
 * that is a real A->B navigation and stale registry state must not keep A artificially present.
 */
function conversationForTab(tab) {
  if (!tab || typeof tab.id !== 'number') return null;
  const current = conversationFromUrl(tab.url);
  if (current) return current;
  const pending = conversationFromUrl(tab.pendingUrl);
  if (pending) return pending;
  const urls = [tab.url, tab.pendingUrl].filter((value) => typeof value === 'string' && value);
  if (urls.some((value) => !isChatGptUrl(value))) return null;
  return cleanConversationId(tabConversations[String(tab.id)]);
}

// Document unload is not conversation lifetime. A real tab close is: reload keeps the
// same tab id, while closing it wakes the service worker and retires only that tab's claim.
chrome.tabs.onRemoved.addListener((id) => {
  clearDeferredRevivalOffersForTab(id);
  recoveryReloadedTabs.delete(id);
  void serializeTab(id, async () => {
    const documentId = await markTerminal(id);
    return releaseTab(id, null, documentId);
  }).then(() => maintain(true)).catch(() => undefined);
});

// A tab can survive while its ChatGPT document does not: navigating it to another site kills
// the content script, so neither pagehide nor any later observer can retire this conversation.
// onRemoved never fires because the tab itself still exists. A URL outside ChatGPT is terminal
// here, and so is a full document load of any ChatGPT URL that is concretely not chat A's own:
// the root, another chat, a project page. The user typing chatgpt.com into a Prime's tab used to
// leave A bound to that tab until some later chat happened to be given an id there, so the app
// never heard that A's page was gone and never reopened it (2026-09-03). A same-chat reload
// carries A's own URL and stays ambiguous until the replacement document binds; an SPA move,
// which fires no `loading` status, remains the content script's to prove.
chrome.tabs.onUpdated.addListener((id, changeInfo) => {
  if (!changeInfo) return;
  const fullNavigation = changeInfo.status === 'loading';
  const completedNavigation = changeInfo.status === 'complete';
  const leftChatGpt = typeof changeInfo.url === 'string' && !isChatGptUrl(changeInfo.url);
  // A same-document address change inside ChatGPT. A background tab's own once-a-second check can
  // be held back for many seconds; messages reach it at once, so tell the page to observe now.
  // Ported from Chat On Steroids #1514's route nudge.
  if (!fullNavigation && !completedNavigation && typeof changeInfo.url === 'string' && !leftChatGpt) {
    void rememberPlannerRoute(id, changeInfo.url).catch(() => undefined);
    const documentId = tabDocuments[String(id)];
    void tabReply(id, { type: 'clf-route-changed' }, documentId ? { documentId } : undefined).catch(() => undefined);
    return;
  }
  if (!fullNavigation && !completedNavigation && !leftChatGpt) return;
  if (fullNavigation || leftChatGpt) clearDeferredRevivalOffersForTab(id);
  // A loading transition is a browser document boundary even when both URLs are ChatGPT.
  // SPA pushState does not emit it. The replacement document must register with its own
  // MessageSender.documentId before any identity-sensitive IPC is accepted.
  if (completedNavigation && !leftChatGpt) {
    void (async () => {
      const key = String(id);
      const { documentId, epoch, conversation } = await serializeTab(id, async () => ({
        documentId: tabDocuments[key], epoch: tabEpochs[key],
        conversation: cleanConversationId(tabConversations[key])
      }));
      // With ChatGPT-only host permission Chrome hides an external destination's URL.
      // Loading alone is ambiguous. A completed tab absent from a successful ChatGPT
      // query proves departure without requesting access to the user's other sites.
      const stillDeparting = () => Boolean(documentId) && tabDocuments[key] === documentId &&
        tabEpochs[key] === epoch && terminalDocuments[key] === documentId;
      if (!conversation || !stillDeparting()) return;
      try {
        const tab = await chrome.tabs.get(id);
        const targetUrl = tab?.pendingUrl || tab?.url;
        if (tab?.status !== 'complete' || (targetUrl && isChatGptUrl(targetUrl))) return;
        const present = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
        if (!Array.isArray(present) || present.some((tab) => tab.id === id) || !stillDeparting()) return;
      } catch {
        // Query failure is unknown presence, never permission to detach a live chat.
        return;
      }
      // Let replacement-document registration proceed while the browser query is pending.
      // Re-enter the tab's mutation queue only to commit the still-current departure.
      return serializeTab(id, () => stillDeparting() ?
        releaseTab(id, conversation, documentId, epoch) : undefined);
    })().catch(() => undefined);
    return;
  }
  void serializeTab(id, async () => {
    // A brand-new chat can be reloaded before ChatGPT has assigned /c/<id>. Keep only that
    // id-less root reload's provisional journal across the document swap. It is parked under
    // a reload-only key and adopted by the replacement document when it registers. Known-chat
    // navigations do not use this path, so chat A cannot hand its provisional observations to B.
    // The known chat this tab is concretely leaving for another ChatGPT URL, or null.
    let departed = null;
    if (fullNavigation && !leftChatGpt) {
      const key = String(id);
      const knownConversation = cleanConversationId(tabConversations[key]);
      let targetUrl = typeof changeInfo.url === 'string' ? changeInfo.url : '';
      if (!targetUrl) {
        try {
          const tab = await chrome.tabs.get(id);
          targetUrl = typeof tab?.pendingUrl === 'string' && tab.pendingUrl ? tab.pendingUrl :
            typeof tab?.url === 'string' ? tab.url : '';
        } catch {
          targetUrl = '';
        }
      }
      let rootReload = false;
      try {
        const url = new URL(targetUrl);
        rootReload = isChatGptUrl(targetUrl) && (url.pathname === '/' || url.pathname === '');
      } catch {
        rootReload = false;
      }
      const documentId = typeof tabDocuments[key] === 'string' ? tabDocuments[key] : null;
      // Not an ambiguous reload: Chrome is replacing known chat A's document with a URL that is
      // not A's. releaseTab() below retires A here and now — its provisional observations are
      // too old to be adopted by whatever loads next, and its final tab leaving is the app's
      // cue to bring it back if a turn is still running in it.
      if (knownConversation && targetUrl && (!isChatGptUrl(targetUrl) || conversationFromUrl(targetUrl) !== knownConversation)) {
        departed = knownConversation;
      } else if (!knownConversation && rootReload && documentId) {
        await carryFreshReloadProvisional(id, documentId);
      }
    }
    const documentId = await markTerminal(id);
    // A full ChatGPT navigation may be a normal reload of the same conversation. Block the
    // dying document immediately, but preserve the conversation until the replacement page
    // binds and proves whether it is the same chat or a different one.
    if (fullNavigation && !leftChatGpt && !departed) return { ok: true, closed: false };
    return releaseTab(id, departed, documentId);
  }).catch(() => undefined);
});

// -------------------------------------------------------------------- recovery

/**
 * Restores the page half of the bridge after this extension itself is updated/reloaded.
 *
 * Chrome invalidates an extension's isolated content-script world when the extension is
 * reloaded, but it does not reload the user's already-open ChatGPT document. The dead
 * content.js then cannot send observations, request-id evidence or even the conversation's
 * first /events batch, while fiber.js can remain visibly alive in the page's MAIN world.
 * That exact split produces a healthy MCP tunnel plus a permanently growing Unattributed
 * session and no session at all for the ChatGPT tab.
 *
 * runtime.onInstalled fires for unpacked Reload as an update, so repair only at that real
 * lifecycle boundary — never from the service worker's ordinary wake/sleep cycle. The
 * isolated content script has its own one-instance guard because a newly loading page can
 * receive both its static manifest injection and this recovery injection.
 */
const CHATGPT_TAB_URLS = ['https://chatgpt.com/*', 'https://chat.openai.com/*'];
const PAGE_RECORDER_VERSION = 12;

let deferredRecoveryWork = null;

function clearDeferredRevivalOffersForTab(tabId) {
  if (!Number.isInteger(tabId)) return;
  for (const [id, offeredTab] of [...deferredRevivalOffers.entries()]) {
    if (offeredTab === tabId) deferredRevivalOffers.delete(id);
  }
}

function offerDeferredRevivalToTab(entry, tab) {
  if (!entry || !tab || typeof tab.id !== 'number') return false;
  const id = deferredRevivalId(entry.id);
  const conversationId = cleanConversationId(entry.conversationId);
  if (!id || !conversationId) return false;
  if (deferredRevivalOffers.get(id) === tab.id) return true;
  deferredRevivalOffers.set(id, tab.id);
  try {
    const offered = chrome.tabs.sendMessage(tab.id, {
      type: 'clf-run-command',
      id,
      conversationId,
      // This is browser-restart recovery of a marker that may already have been superseded by a
      // later app wake. content.js may abandon it only while it is still pre-redeem; a fresh
      // reuse handoff is never allowed to preempt an already redeeming/owned command.
      deferredRecovery: true
    });
    void Promise.resolve(offered).then(
      (reply) => {
        // A claimed response means this document crossed the durable bridge lease and remains
        // the sole owner until ACK. Every other response means this offer did not take custody;
        // allow a later document-registration/recovery signal to retry the same existing tab.
        if (!reply || reply.ok !== true || reply.claimed !== true) {
          if (deferredRevivalOffers.get(id) === tab.id) deferredRevivalOffers.delete(id);
        }
      },
      () => {
        if (deferredRevivalOffers.get(id) === tab.id) deferredRevivalOffers.delete(id);
      }
    );
    return true;
  } catch {
    if (deferredRevivalOffers.get(id) === tab.id) deferredRevivalOffers.delete(id);
    return false;
  }
}

function deferredRevivalUrl(entry) {
  if (!entry || !deferredRevivalId(entry.id) || !cleanConversationId(entry.conversationId)) return null;
  const url = new URL(`https://chatgpt.com/c/${entry.conversationId}`);
  url.searchParams.set('clf', entry.id);
  url.hash = `clf=${encodeURIComponent(entry.id)}`;
  return url.toString();
}

/**
 * Opens a fresh ChatGPT chat in the window of the chat it succeeds.
 *
 * The app can name which chat a resume's chat B — or a worker's first chat — belongs beside,
 * but it cannot open a tab there. Handing the URL to the operating system resolves to whichever
 * Chrome instance the platform picks, which is the one that last had focus. With two instances
 * running, the successor of a chat that had just finished in the background one was created in
 * the foreground one instead — a browser this extension was not even loaded in, so nothing ever
 * redeemed the command and the handoff died with nothing connected to it.
 *
 * Only the browser holding the home tab can put the successor in the same window, and a tab
 * this worker creates is by construction in a browser that has the extension. That is the whole
 * reason this decision lives here rather than in the app.
 *
 * The offer is spent by the app on handout, so this runs once per command; a second poll, from
 * this tab or another tab of the same chat, is never given the same id. A definite Chrome
 * placement failure is ACKed immediately; an ambiguous created-tab-without-redemption still
 * ends at the command deadline. Neither case grants another browser-opening attempt.
 */
/** Only the continuation's captured Project chooses a successor's scope. */
function successorChatBase(offered, source) {
  const project = typeof offered === 'string' && /^g-p-[0-9a-f]{32}$/.test(offered) ? offered : null;
  const conversation = cleanConversationId(source);
  return project && conversation ? `https://chatgpt.com/c/${conversation}` : 'https://chatgpt.com/';
}

/**
 * Worker bootstraps are unattended. During a Wi-Fi outage Chrome can still create a new
 * about:blank/error tab for every failed heartbeat attempt, but no Companion ever arrives to
 * redeem it. A network-only, credential-free origin probe is the admission fence *before*
 * tabs.create: a cached page, an OS online flag or a loopback Eve heartbeat is not proof that
 * ChatGPT can load. Manual Compact & Resume has its own explicit placement authority.
 */
async function workerChatOriginReachable() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 3500);
  try {
    const response = await fetch('https://chatgpt.com/', {
      method: 'HEAD', credentials: 'omit', cache: 'no-store', redirect: 'manual', signal: abort.signal
    });
    return response?.type === 'opaqueredirect' ||
      (Number.isInteger(response?.status) && response.status >= 200 && response.status < 500);
  } catch { return false; }
  finally { clearTimeout(timeout); }
}

async function placeSuccessorChat(raw, tabId) {
  const id = commandMarkerId(raw && raw.id);
  // The handout predates browser probes. A cancelled Compact & Resume can win while
  // these probes await Chrome, so the last step before tabs.create is a durable app cut.
  // A refusal leaves every existing tab untouched and never fabricates a new one.
  const authorizeOpening = async () => {
    if (raw?.type !== 'resume') return true;
    if (!id || typeof raw.token !== 'string' || !raw.token) return false;
    try {
      const result = await call('/commands/placement-authorize', {
        method: 'POST', body: JSON.stringify({ id, token: raw.token })
      });
      return result.ok && result.data?.authorized === true;
    } catch { return false; }
  };
  const fail = async (reason) => {
    if (!id) return false;
    // Placement is the one browser-owned step before any destination document exists, so no
    // page can ACK this failure for us. Put the exact command failure into the existing durable
    // ACK journal instead of leaving the app to wait out its long command deadline.
    try { await ackCommand(id, 'failed', String(reason || 'successor tab placement failed').slice(0, 180), null, null, null); }
    catch { /* The app's command deadline remains the final safety net if local receipt storage fails. */ }
    return false;
  };
  const guardCreated = async (created, expectedUrl) => {
    if (!id || !Number.isInteger(created?.id)) return fail('Chrome created the successor tab without a usable tab id');
    const createdTabId = created.id;
    try {
      if (await waitForSuccessorRedeem(id)) return true;

      // No content-side redeem arrived. Recover the one tab we already created, never open a
      // second one. The marker is the revocation fence: user navigation or ChatGPT retargeting
      // makes this recovery ineligible rather than something we are allowed to overwrite.
      let current;
      try { current = await chrome.tabs.get(createdTabId); }
      catch (err) { return fail(`the successor tab disappeared before Companion redeem: ${err && err.message ? err.message : err}`); }
      const currentUrl = current?.pendingUrl || current?.url || '';
      if (commandMarkerFromUrl(currentUrl) !== id || commandMarkerFromUrl(expectedUrl) !== id) {
        return fail('the successor tab changed route before Companion redeem; it was not reloaded');
      }
      // Liveness alone cannot veto recovery. A content script can be alive while its startup
      // command threw/stalled before `/commands/redeem`; treating a generic ping as a deliberate
      // refusal is what left a real 2026-09-15 handoff with claimedBy=null and
      // destinationSend=not-attempted. Only an explicit page-side safety veto (retargeted/user
      // state that must be preserved) blocks the one same-tab reload.
      const documentId = typeof tabDocuments[String(createdTabId)] === 'string'
        ? tabDocuments[String(createdTabId)]
        : null;
      if (!documentId) {
        return fail('the successor Companion could not prove the page safe to reload; the tab was preserved');
      }
      const recorder = await tabReply(createdTabId, { type: 'clf-recorder-ping', commandId: id }, { documentId });
      if (recorder?.ok !== true || recorder?.protectCommandReload === true) {
        return fail('the successor Companion did not prove the page safe to reload; the tab was preserved');
      }
      try { await chrome.tabs.reload(createdTabId); }
      catch (err) { return fail(`Chrome could not reload the unredeemed successor tab: ${err && err.message ? err.message : err}`); }

      if (await waitForSuccessorRedeem(id)) return true;
      return fail('the marked successor tab never reached the Companion after one same-tab reload');
    } finally {
      forgetSuccessorRedeem(id);
    }
  };
  if (raw?.type === 'worker' && !(await workerChatOriginReachable())) {
    return fail('ChatGPT is unreachable; no unattended worker tab was opened');
  }
  if (id && raw.background === true) {
    const marker = `clf=${encodeURIComponent(id)}`;
    const model = commandModelSlug(raw.model);
    const effort = commandReasoningEffort(raw.reasoningEffort);
    const query = [marker];
    void model;
    if (effort) query.push(`reasoning_effort=${encodeURIComponent(effort)}`);
    let created;
    const url = `https://chatgpt.com/?${query.join('&')}#${marker}`;
    try { created = await createChatTab(url, true); }
    catch (err) { return fail(`Chrome could not create the successor tab: ${err && err.message ? err.message : err}`); }
    if (Number.isInteger(created?.id)) {
      try {
        await chrome.tabs.update(created.id, { autoDiscardable: false });
        discardProtectedTabs[String(created.id)] = true;
        await persistLive();
      } catch { /* The tab exists; protection persistence is not placement failure. */ }
    }
    return guardCreated(created, url);
  }
  if (!id) return false;
  if (typeof tabId !== 'number') {
    const conversationId = cleanConversationId(raw.homeConversationId);
    if (!conversationId) return fail('the app did not name the source chat for successor placement');
    try {
      const tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
      tabId = tabs.filter(tab => conversationForTab(tab) === conversationId).sort((a, b) => a.id - b.id)[0]?.id;
    } catch (err) { return fail(`Chrome could not inspect the source chat: ${err && err.message ? err.message : err}`); }
    if (typeof tabId !== 'number') return fail('the source chat tab disappeared before its successor could be placed');
  }
  let home = null;
  try {
    home = await chrome.tabs.get(tabId);
  } catch (err) {
    return fail(`the source chat tab closed before successor placement: ${err && err.message ? err.message : err}`);
  }
  if (!home || typeof home.windowId !== 'number') return fail('the source chat no longer had a usable Chrome window');
  // Both a query and a fragment, matching the app's commandUrl(): ChatGPT rewrites its own URL
  // during boot and which of the two survives has changed between builds.
  const base = successorChatBase(raw.project, raw.homeConversationId);
  const marker = `clf=${encodeURIComponent(id)}${base !== 'https://chatgpt.com/' ? '&clf_project=1' : ''}`;
  const model = commandModelSlug(raw && raw.model);
  const reasoningEffort = commandReasoningEffort(raw && raw.reasoningEffort);
  const query = [marker];
  void model;
  if (reasoningEffort) query.push(`reasoning_effort=${encodeURIComponent(reasoningEffort)}`);
  // Compaction may prepare chat B while the user is still speaking or typing in chat A.
  // Preserve that source tab as the human-owned foreground surface and create B beside it in
  // the background. The page probe already covers trusted typing/drafts/app-owned composer
  // transactions; Chrome's audible bit is an extra fail-safe for live voice/audio if the
  // isolated world cannot answer in time.
  const sourceConversationId = cleanConversationId(raw.homeConversationId) || conversationForTab(home);
  const sourceProtected = home.audible === true ||
    !sourceConversationId ||
    await desktopInputTargetProtected(home, sourceConversationId);
  // A source chat can be idle while the human is typing in a different tab in the same focused
  // Chrome window. Preparing the successor is still fine; making it active is not.
  let sourceMayYieldForeground = false;
  try { sourceMayYieldForeground = await foregroundTabAllowsSelection(home); } catch { /* preserve foreground */ }
  const create = {
    url: `${base}?${query.join('&')}#${marker}`,
    windowId: home.windowId,
    active: raw.active !== false && !sourceProtected && sourceMayYieldForeground
  };
  // Directly after the chat it continues, so a handoff reads as one piece of work instead of a
  // tab appended to the far end of a long strip.
  if (typeof home.index === 'number') create.index = home.index + 1;
  if (!await authorizeOpening()) {
    return fail('Compact & Resume placement was cancelled or its durable authorization was unavailable');
  }
  // Authorization crosses an asynchronous app boundary. The person could start typing,
  // attach a file or start Voice after the initial check. Re-prove this exact source tab
  // immediately before creating the selectable successor; uncertainty means inactive B.
  if (create.active) {
    try {
      const latest = await chrome.tabs.get(home.id);
      create.active = Boolean(latest && latest.windowId === home.windowId && !latest.pendingUrl &&
        conversationFromUrl(latest.url) === sourceConversationId && latest.audible !== true &&
        !(await desktopInputTargetProtected(latest, sourceConversationId)) &&
        await foregroundTabAllowsSelection(latest));
    } catch { create.active = false; }
  }
  let created;
  try { created = await chrome.tabs.create(create); }
  catch (err) { return fail(`Chrome could not create the successor tab: ${err && err.message ? err.message : err}`); }
  // Report a failed placement only when Chrome made no tab. Once it exists it loads its marker and
  // can still redeem the command; a failed protection write must not retire the command and leave
  // a blank chat (upstream chat-on-steroids a72e8f0).
  if (create.active === false && Number.isInteger(created?.id)) {
    try {
      await chrome.tabs.update(created.id, { autoDiscardable: false });
      discardProtectedTabs[String(created.id)] = true;
      await persistLive();
    } catch { /* The tab exists; protection persistence is not placement failure. */ }
  }
  return guardCreated(created, create.url);
}

/** Accepts only the inert app command identity; the browser still decides the target tab. */
async function acceptBrowserRevival(raw) {
  const id = deferredRevivalId(raw?.id);
  const conversationId = cleanConversationId(raw?.conversationId);
  return id && conversationId ? rememberDeferredRevival(id, conversationId) : false;
}

/**
 * Reconciles browser-persisted wake markers with the app before recovery can create a tab.
 *
 * The marker deliberately survives a browser restart, while the corresponding app command can
 * be cancelled, committed, superseded or retired during the same interval. Treating the marker
 * itself as proof of live work lets a dead id reopen its old ChatGPT conversation on every
 * browser startup. The app owns command truth, so ask it once for the whole bounded set and fail
 * closed on transport/version errors: keeping an inert marker for a later retry is harmless;
 * opening an unproven tab is not.
 */
async function reconcileDeferredRevivalsWithApp() {
  if (deferredRevivals.length === 0) return true;
  const entries = deferredRevivals
    .map((entry) => ({ id: deferredRevivalId(entry?.id), conversationId: cleanConversationId(entry?.conversationId) }))
    .filter((entry) => entry.id && entry.conversationId)
    .slice(-100);
  const result = await call('/commands/revivals/pending', {
    method: 'POST',
    body: JSON.stringify({ entries })
  });
  if (!result.ok || !Array.isArray(result.data?.pending)) return false;

  const pending = new Set(result.data.pending.filter((id) => typeof id === 'string'));
  const before = deferredRevivals.length;
  deferredRevivals = deferredRevivals.filter((entry) => pending.has(entry?.id));
  if (deferredRevivals.length !== before) await persistLive();
  return true;
}

/**
 * Re-presents deferred revival markers after MV3/document/browser lifetime loss.
 *
 * There is deliberately no command text here and no local "sent" decision. An existing exact
 * conversation gets first chance to install the content-side readiness waiter. A marked exact
 * chat is created only after the app confirms a live command and the scan proves absence.
 * Either path still has to win `/commands/redeem`, so several recovery
 * triggers cannot duplicate or cross-deliver text.
 */
function recoverDeferredRevivals() {
  if (deferredRecoveryWork) return deferredRecoveryWork;
  const work = (async () => {
    await load();
    // A durable terminal page result supersedes its pre-send recovery marker. This matters on a
    // browser restart between ChatGPT accepting the message and the app accepting the ACK.
    const ackIds = new Set(commandAckOutbox.map((entry) => deferredRevivalId(entry?.id)).filter(Boolean));
    const before = deferredRevivals.length;
    deferredRevivals = deferredRevivals.filter(
      (entry) => deferredRevivalId(entry?.id) && cleanConversationId(entry?.conversationId) && !ackIds.has(entry.id)
    );
    if (deferredRevivals.length !== before) await persistLive();
    if (deferredRevivals.length === 0) return;

    if (!(await reconcileDeferredRevivalsWithApp()) || deferredRevivals.length === 0) return;

    let tabs = [];
    try {
      tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
    } catch {
      return;
    }

    for (const entry of [...deferredRevivals]) {
      const exact = tabs
        .filter((tab) => tab && typeof tab.id === 'number' && conversationForTab(tab) === entry.conversationId)
        .sort((a, b) => a.id - b.id);
      if (!entry.openingSpent) {
        entry.openingSpent = true;
        await persistLive();
      } else if (!exact.length) continue;
      let routed = false;
      for (const tab of exact) {
        if (await restoreChatgptTab(tab.id)) {
          offerDeferredRevivalToTab(entry, tab);
          routed = true;
          break;
        }
      }
      // A failed receiver/injection is not proof that its tab is absent. Keep the exact
      // conversation as the only target, including complete but temporarily inaccessible pages.
      if (routed || exact.length) continue;

      const url = deferredRevivalUrl(entry);
      if (!url) continue;
      try {
        // A worker revival is background work; do not select its tab in the user's window.
        const created = await chrome.tabs.create({ url, active: false });
        if (created && typeof created.id === 'number') tabs.push({ ...created, url });
      } catch {
        // Opening authority stays spent even if Chrome rejects creation. The app's command
        // deadline reports failure; a browser/service-worker restart cannot mint another tab.
      }
    }
  })();
  const tracked = work.finally(() => {
    if (deferredRecoveryWork === tracked) deferredRecoveryWork = null;
  });
  deferredRecoveryWork = tracked;
  return tracked;
}

async function restoreChatgptTab(id, options = {}) {
  const allowReload = options.allowReload !== false;
  try {
    const live = await chrome.tabs.sendMessage(id, { type: 'clf-recorder-ping' });
    if (live && live.ok === true && live.recorderVersion === PAGE_RECORDER_VERSION) {
      // Healthy content.js does not prove the independently running MAIN-world helper is
      // still present. Exact ownership uses Fiber and the passive stream observer;
      // both helpers make same-version injection idempotent.
      try {
        await chrome.scripting.executeScript({ target: { tabId: id }, world: 'MAIN', files: ['fiber.js', 'usage.js'] });
      } catch {
        // The tab can navigate between the ping and repair. Static injection covers it.
      }
      recoveryReloadedTabs.delete(id);
      return true;
    }
  } catch {
    // No receiver is the expected signature of an already-open tab whose isolated world
    // was invalidated by an extension reload. Fall through to deterministic recovery.
  }
  try {
    // Rebuild the isolated-world DOM adapter before the recorder that consumes it.
    await chrome.scripting.executeScript({ target: { tabId: id }, files: ['chatgpt-dom.js'] });
    // Keep the React/Fiber reader in ChatGPT's own world, exactly like the static manifest
    // declaration. An older helper may still answer too; the nonce/version gate in
    // content.js makes those replies harmless, and a future version bump rejects them.
    await chrome.scripting.executeScript({ target: { tabId: id }, world: 'MAIN', files: ['fiber.js', 'usage.js'] });
    await chrome.scripting.executeScript({ target: { tabId: id }, files: ['content.js'] });
    await chrome.scripting.insertCSS({ target: { tabId: id }, files: ['overlay.css'] });
    // Successful injection means this exact tab is recovering. Its document registration will
    // re-run revival routing; opening a second tab during that handoff recreates the race.
    recoveryReloadedTabs.delete(id);
    return true;
  } catch {
    if (!allowReload) return false;
    // Injection failure leaves the human state unknowable. Do not turn an extension/runtime
    // failure into authority to reload a possibly active voice call or unsent draft. A later
    // successful injection/page reload performed by the user can recover this same exact tab.
    return false;
  }
}

async function restoreOpenChatgptTabs() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: CHATGPT_TAB_URLS });
  } catch {
    return;
  }
  for (const tab of tabs) {
    const id = tab && typeof tab.id === 'number' ? tab.id : null;
    if (id !== null) await restoreChatgptTab(id);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void restoreOpenChatgptTabs().then(() => recoverDeferredRevivals()).catch(() => undefined);
  void load().then(() => {
    scheduleRetry();
  });
});

if (chrome.runtime.onStartup && typeof chrome.runtime.onStartup.addListener === 'function') {
  chrome.runtime.onStartup.addListener(() => {
    // A new browser session numbers its windows afresh; an old background window id means nothing.
    void chrome.storage.local.remove(BACKGROUND_WINDOW_MIRROR).catch(() => undefined);
    void load()
      .then(() => drainCommandAcks())
      .then(() => drain())
      .then(() => drainCloses())
      .then(() => recoverDeferredRevivals())
      // The browser just came back; the app may have been waiting the whole time it was gone.
      .then(() => maintain())
      .catch(() => undefined)
      .then(() => scheduleRetry());
  });
}

if (chrome.alarms && chrome.alarms.onAlarm && typeof chrome.alarms.onAlarm.addListener === 'function') {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (!alarm || alarm.name !== RETRY_ALARM) return;
    void drainCommandAcks()
      .then(() => drain())
      .then(() => drainCloses())
      .then(() => maintain())
      .catch(() => undefined)
      .then(() => {
        // Re-armed here and nowhere else. Every other caller of scheduleRetry() finds the
        // alarm already standing and leaves it alone, which is what keeps a burst of failing
        // requests from pushing the next pass further and further away.
        retryAlarmScheduled = false;
        scheduleRetry();
      });
  });
}

// `chrome://extensions` Reload does not provide a dependable install/update event across
// development/reload paths. The service worker itself *must* start, though. Ping first, so
// ordinary worker wake-ups are one cheap message per ChatGPT tab and inject nothing; only a
// dead or stale recorder pays the scripting cost.
void restoreOpenChatgptTabs().then(() => recoverDeferredRevivals()).catch(() => undefined);
void load().then(() => {
  scheduleRetry();
});
