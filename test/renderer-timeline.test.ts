import { promises as fs } from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_GOAL_SYSTEM_PROMPT } from '../src/shared/goal.js';
import { prependUserPrompt } from '../src/shared/user-prompt.js';
import type { SessionEvent, SessionSummary } from '../src/shared/session.js';
import type { InputArgs, InputEntry } from '../src/main/session/input.js';
import type { LocalProject } from '../src/shared/projects.js';
import type { ChatModelOption } from '../src/shared/chat-models.js';

/**
 * The session timeline as the user reads it while a chat is running.
 *
 * Two things went wrong in the 2026-09-02 test run that only this view can show. A Compact &
 * Resume was recorded as four long rows in observation order — brief request, brief, "handoff
 * saved", bootstrap — that read as three unrelated things. And every repaint rebuilt the whole
 * list, so a tool row the user had unfolded closed again (its `<details>` was a new node) and
 * the scroller jumped while the chat kept appending. Both are checked here against the real
 * renderer booted into jsdom.
 */

let dom: JSDOM | null = null;
afterEach(() => {
  dom?.window.close();
  dom = null;
  vi.resetModules();
});

const TOKEN = 'tok_0123456789abcdef';
const T0 = Date.UTC(2026, 8, 2, 0, 50, 0);

function text(value: string) {
  return { text: value, truncated: false, chars: value.length };
}

function summary(events: SessionEvent[]): SessionSummary {
  return {
    id: '2026-09-02-test0001',
    title: 'Loop under test',
    conversationId: 'chat-b',
    selectedModel: { conversationId: 'chat-b', model: 'gpt-5.6-sol', reasoningEffort: 'high', observedAt: T0 },
    chatIds: ['chat-a', 'chat-b'],
    startedAt: T0,
    updatedAt: T0 + 120_000,
    endedAt: null,
    events: events.length,
    userMessages: 2,
    toolCalls: 1,
    lastToolCallAt: null,
    processExitNonzero: 0,
    toolRejected: 0,
    toolInternalErrors: 0,
    errors: 0,
    estimatedTokens: 12_000,
    contextTokens: 900,
    lastHandoffId: null,
    lastHandoffAt: null,
    lastTurnOutcome: null,
    activeTurnId: null,
    agents: [],
    origin: null
  };
}

function toolCall(seq: number, callId: string): SessionEvent {
  return {
    seq,
    time: T0 + seq * 1000,
    source: 'mcp',
    kind: 'tool_call',
    call: {
      callId,
      tool: 'read',
      attribution: 'request_id',
      requestId: `req-${callId}`,
      conversationId: 'chat-a',
      attributionMethod: 'request_id',
      args: text('{"path":"README.md"}'),
      result: text('# Chat On Steroids'),
      outcome: 'ok',
      durationMs: 40,
      summary: { kind: 'read', title: 'Read README.md', tone: 'neutral' }
    }
  };
}

/** The rows the recorder writes for one Compact & Resume, in the order it observes them. */
function compaction(seq: number): SessionEvent[] {
  return [
    {
      seq,
      time: T0 + seq * 1000,
      source: 'extension',
      kind: 'user_message',
      messageId: 'm-brief-request',
      turnId: 'turn-brief',
      message: text(`[[CLF-HANDOFF:${TOKEN}]] Write the handoff brief for this session.`)
    },
    { seq: seq + 1, time: T0 + (seq + 1) * 1000, source: 'extension', kind: 'turn_start', turnId: 'turn-brief' },
    {
      seq: seq + 2,
      time: T0 + (seq + 2) * 1000,
      source: 'extension',
      kind: 'assistant_message',
      messageId: 'm-brief',
      turnId: 'turn-brief',
      message: text('# Brief\n\nGoal: keep the loop running.'),
      state: 'final',
      final: true
    },
    {
      seq: seq + 3,
      time: T0 + (seq + 3) * 1000,
      source: 'extension',
      kind: 'turn_end',
      turnId: 'turn-brief',
      outcome: 'completed'
    },
    { seq: seq + 4, time: T0 + (seq + 4) * 1000, source: 'app', kind: 'handoff', handoffId: 'h-1', chars: 44, reason: 'auto' },
    {
      seq: seq + 5,
      time: T0 + (seq + 5) * 1000,
      source: 'extension',
      kind: 'user_message',
      messageId: 'm-bootstrap',
      message: text(`[[CLF-RESUME:${TOKEN}]] Continue from this brief: keep the loop running.`)
    }
  ];
}

async function settle(ms = 0): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function boot(events: SessionEvent[], selectExisting = true, pausedHelpers: Array<{ id: string; sourceSessionId: string }> = [], projects: LocalProject[] = [], options: { origin?: SessionSummary["origin"]; developerMode?: boolean; sessions?: SessionSummary[]; connectorName?: string; swarm?: any; models?: ChatModelOption[]; nativeChatModelPreference?: boolean } = {}) {
  const html = await fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'index.html'), 'utf8');
  dom = new JSDOM(html, { url: 'https://local.test/', pretendToBeVisual: true });
  const w = dom.window;
  Object.assign(globalThis, {
    window: w,
    Event: w.Event,
    document: w.document,
    HTMLElement: w.HTMLElement,
    Element: w.Element,
    Node: w.Node,
    DocumentFragment: w.DocumentFragment,
    HTMLInputElement: w.HTMLInputElement,
    HTMLSelectElement: w.HTMLSelectElement,
    HTMLTextAreaElement: w.HTMLTextAreaElement,
    HTMLButtonElement: w.HTMLButtonElement,
    HTMLDetailsElement: w.HTMLDetailsElement
  });
  if (!(w.HTMLElement.prototype as any).scrollIntoView) (w.HTMLElement.prototype as any).scrollIntoView = () => {};

  const config = {
    roots: [{ name: 'repo', path: 'C:\\repo' }],
    readOnly: true,
    capabilities: {
      browse: true, search: true, read: true, metadata: true,
      create: false, edit: false, move: false, deleteFile: false, command: false,
      screen: false, control: false, clipboardRead: false, clipboardWrite: false
    },
    tunnel: { kind: 'openai', tunnelId: 'tunnel_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', desktopTunnelId: '', binaryPath: '' },
    mcp: { connectorName: options.connectorName ?? 'Eve', instructions: '' },
    ui: { minimizeToTray: true, autoConnect: false, privacyScreenshots: false, theme: 'light', chatModel: null, chatReasoning: null, developerMode: options.developerMode ?? false,
      // An absent choice is now the paid Sol Medium default; tests of the user-selected
      // native setting must provide its persisted null explicitly.
      ...(options.nativeChatModelPreference ? { chatModel: null, chatReasoning: null } : {}) },
    sessions: { record: true, retainDays: 30, advisoryTokens: 300000, limitTokens: 400000 },
    compaction: { auto: true, autoTokens: 300000 },
    multiAgent: { enabled: false, maxWorkers: 2, allowUnattributedCalls: false, recoverAgentTabs: true },
    goal: { enabled: false, model: 'deepseek/deepseek-v4-flash', reasoning: 'default' as const, prompt: DEFAULT_GOAL_SYSTEM_PROMPT }
  };
  const state = {
    config,
    status: { state: 'disconnected', detail: '', publicUrl: null, localUrl: null, handshakeAt: null, lastRequestAt: null, lastToolCallAt: null, health: null, surfaces: [] },
    hasApiKey: false,
    hasGoalKey: false,
    resolvedBinary: null,
    bundledTunnelVersion: null,
    bridge: { running: true, port: 8765, paired: false, present: false, lastSeenAt: null, extensionVersion: null },
    update: { current: '2.0.3', latest: null, stage: 'idle', error: null, checkedAt: null }
  };
  const ok = (data: any) => Promise.resolve({ ok: true, data });
  const live = {
    events: [...events],
    inputs: [] as InputEntry[],
    sent: [] as InputArgs[],
    automation: 'off',
    controlCalls: [] as Array<{ id: string; action: string }>,
    compacting: false,
    finishHeld: true,
    // Production listInputs() can publish a just-delivered input into canonical history before
    // returning its historyRecorded row. Tests can model that cross-surface handoff without
    // teaching the renderer a second source of transcript truth.
    beforeListInputs: null as null | (() => void | Promise<void>)
  };
  let sessionListener: () => void = () => undefined;
  const planListeners = new Set<() => void>();
  const taskProgressListeners = new Set<(progress: any) => void>();
  const api: any = new Proxy(
    {
      getState: () => ok(state),
      getChatModels: () => ok({ state: 'ready', requestedAt: 1, observedAt: Date.now(), models: options.models ?? [{ id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', efforts: ['none', 'high'] }] }),
      getSessionControls: (id: string) => ok({ sessionId: id, conversationId: 'chat-a', automation: live.automation, activeTurnId: 'held-turn', finishHeld: live.finishHeld, blocked: '', job: live.compacting ? { busy: true } : null }),
      releaseSessionFinish: (id: string, turn: string) => { live.controlCalls.push({ id, action: `release:${turn}` }); live.finishHeld = false; return ok({}); },
      setSessionAutomation: (id: string, action: string) => { live.controlCalls.push({ id, action }); live.automation = action; return ok({}); },
      compactSession: (id: string) => { live.controlCalls.push({ id, action: 'compact' }); live.compacting = true; return ok({}); },
      cancelSessionCompaction: (id: string) => { live.controlCalls.push({ id, action: 'cancel' }); live.compacting = false; return ok({}); },
      resumeFromHandoff: (id: string, handoffId: string) => { live.controlCalls.push({ id, action: `resume:${handoffId}` }); return ok({}); },
      getLog: () => ok([]),
      getSwarm: () => ok(options.swarm ?? { running: false, runId: null, agents: [], maxWorkers: 2, pendingReports: 0 }),
      onStateChanged: () => () => undefined,
      onTaskProgress: (listener: (progress: any) => void) => { taskProgressListeners.add(listener); return () => taskProgressListeners.delete(listener); },
      draftGoalOpening: (text: string) => ok({ reply: `Start: ${text}`, model: 'fixture' }),
      onLogEntry: () => () => undefined,
      onSwarmChanged: () => () => undefined,
      onSessionChanged: (fn: any) => {
        sessionListener = fn;
        return () => undefined;
      },
      onPlansChanged: (fn: () => void) => {
        planListeners.add(fn);
        return () => planListeners.delete(fn);
      },
      listSessions: () => ok({ sessions: options.sessions ?? [{ ...summary(live.events), ...(options.origin ? { origin: options.origin } : {}), ...(projects[0] ? { projectId: projects[0].id } : {}) }], activeId: summary(live.events).id, pressure: [] }),
      listProjects: () => ok(projects),
      // IPC snapshots cannot share the backend's mutable array with the renderer.
      listInputs: async () => {
        await live.beforeListInputs?.();
        return { ok: true, data: structuredClone(live.inputs) };
      },
      listPausedHelpers: () => ok(pausedHelpers),
      retryHelper: (id: string, sourceSessionId: string) => {
        live.controlCalls.push({ id: sourceSessionId, action: `retry:${id}` });
        pausedHelpers = pausedHelpers.filter(row => row.id !== id);
        return ok(true);
      },
      sendInput: (input: InputArgs) => {
        live.sent.push(input);
        const row: InputEntry = { ...input, state: 'queued', owner: null, createdAt: Date.now(), conversationId: null };
        if (input.mode === 'finish' && input.stages) {
          row.stagesApplied = true;
          live.inputs.push(row, ...input.stages.map((text, index) => ({ ...row, id: `${input.id}-${index}`, text, stages: undefined })));
          return ok(row);
        }
        live.inputs.push(row);
        return ok(row);
      },
      getSession: (_id: string, pageOptions?: { from?: number; before?: number; limit?: number }) => {
        const from = pageOptions?.from ?? 0;
        const eligible = live.events.filter((event) => event.seq >= from && (pageOptions?.before === undefined || event.seq < pageOptions.before));
        const page = pageOptions?.before === undefined ? eligible : eligible.slice(-(pageOptions.limit ?? 160));
        return ok({
          summary: options?.sessions?.find((row) => row.id === _id) ?? summary(live.events),
          events: page,
          total: live.events.length,
          nextFrom: live.events.reduce((max, e) => Math.max(max, e.seq + 1), 0)
        });
      },
      getHandoff: () => ok(null)
    },
    {
      get(target, prop) {
        if (prop in target) return (target as any)[prop];
        return (..._args: any[]) => ok(null);
      }
    }
  );
  Object.defineProperty(w, 'api', { value: api, configurable: true });

  await import('../src/renderer/main.js');
  await settle();
  if (selectExisting) {
    (w.document.querySelector('#sessionList [data-id]') as HTMLElement).click();
    await settle();
  }

  return {
    w,
    live,
    notifySession: () => sessionListener(),
    notifyPlans: () => { for (const listener of planListeners) listener(); },
    progress: (value: any) => { for (const listener of taskProgressListeners) listener(value); },
    async append(more: SessionEvent[]) {
      live.events.push(...more);
      sessionListener();
      await settle(500);
    }
  };
}

it('uses the configured agent name for prime-attributed timeline UI while keeping the wire id as the filter value', async () => {
  const report: SessionEvent = {
    seq: 3,
    time: T0 + 3000,
    source: 'app',
    kind: 'agent_message',
    agent: 'worker-1',
    messageId: 'report-to-prime',
    from: 'worker-1',
    to: 'prime',
    delivery: 'delivered',
    message: text('Found the issue')
  };
  const events: SessionEvent[] = [
    { ...toolCall(1, 'prime-call'), agent: 'prime' },
    { ...toolCall(2, 'worker-call'), agent: 'worker-1' },
    report
  ];
  const { w } = await boot(events, true, [], [], { developerMode: true, connectorName: 'Eva' });

  const buttons = [...w.document.querySelectorAll<HTMLButtonElement>('#chatAgentFilter button')];
  expect(buttons.map(button => button.textContent)).toEqual(['All', 'Eva', 'worker-1']);
  expect(buttons.find(button => button.textContent === 'Eva')?.dataset.agent).toBe('prime');
  expect(w.document.querySelector<HTMLElement>('.agent-communication')?.title)
    .toBe('Received by Eva; recorded when it acknowledged delivery');
});

it.each(['compaction', 'blocked', 'worker'])('retires %s control status when leaving its session, including late IPC and locale refresh', async kind => {
  const { w, append } = await boot([]);
  const api = (w as any).api;
  const controls = { sessionId: summary([]).id, automation: 'off', objective: '',
    blocked: kind === 'compaction' ? '' : kind, job: kind === 'compaction' ? { busy: true } : null };
  api.getSessionControls = async () => ({ ok: true, data: controls });
  await append([]);
  const status = w.document.getElementById('sessionControlStatus')!;
  expect(status.textContent).not.toBe('');
  let release!: (value: unknown) => void;
  api.getSessionControls = () => new Promise(resolve => { release = resolve; });
  await append([]);
  // An ordinary refresh of the same selected owner retains its last known status.
  expect(status.textContent).not.toBe('');
  w.document.getElementById('newChat')!.click();
  expect(status.textContent).toBe('');
  expect(w.document.getElementById('compactSession')!.hidden).toBe(true);
  expect(w.document.getElementById('cancelCompaction')!.hidden).toBe(true);
  release({ ok: true, data: controls }); await settle();
  const { setLanguage } = await import('../src/renderer/i18n.js');
  setLanguage('sv-SE');
  expect(status.textContent).toBe('');
  setLanguage('en');
  // Returning to A is a new selection epoch; only its new read may restore status.
  (w.document.querySelector('#sessionList [data-id]') as HTMLElement).click();
  expect(status.textContent).toBe('');
  release({ ok: true, data: controls }); await settle();
  expect(status.textContent).not.toBe('');
});

it('keeps the Plan archive confirmation visible when a Plans refresh selects a chat without a recorded conversation', async () => {
  const unbound = { ...summary([]), conversationId: null, selectedModel: undefined };
  const { w, notifyPlans } = await boot([], true, [], [], { sessions: [unbound] });
  const api = (w as any).api;
  const controls = vi.fn(async () => ({ ok: false, error: 'session_not_recorded' }));
  api.getSessionControls = controls;
  const { toast } = await import('../src/renderer/dom.js');
  toast('Plan archived as finished');

  // The Plan catalog emits plans:changed, which also reloads the selected chat. It must not
  // attempt browser-only controls for a durable session without a browser conversation.
  notifyPlans();
  await settle(550);
  expect(controls).not.toHaveBeenCalled();
  expect(w.document.querySelector('.toast')?.textContent).toBe('Plan archived as finished');
  expect(w.document.getElementById('sessionControls')!.hidden).toBe(true);
});

it('ignores only missing-session control lookups during a Plans refresh, not unrelated control errors', async () => {
  const { w, notifyPlans } = await boot([]);
  const api = (w as any).api;
  api.getSessionControls = async () => ({ ok: false, error: 'session_not_recorded' });
  notifyPlans();
  await settle(550);
  expect(w.document.querySelector('.toast')?.textContent).not.toBe('session_not_recorded');

  api.getSessionControls = async () => ({ ok: false, error: 'conversation_superseded' });
  notifyPlans();
  await settle(550);
  expect(w.document.querySelector('.toast')?.textContent).toBe('conversation_superseded');
});

it('clears control projections on an existing-session switch and fences A to B to A responses', async () => {
  const first = summary([]), second = { ...summary([]), id: '2026-09-02-test0002', title: 'Other session' };
  const { w, append } = await boot([], true, [], [], { sessions: [first, second] });
  const api = (w as any).api;
  const busy = { automation: 'off', objective: '', blocked: '', job: { busy: true } };
  api.getSessionControls = async () => ({ ok: true, data: busy });
  await append([]);
  const status = w.document.getElementById('sessionControlStatus')!;
  expect(status.textContent).toContain('Compaction');
  const pending: Array<(value: unknown) => void> = [];
  api.getSessionControls = () => new Promise(resolve => pending.push(resolve));
  await append([]); // old A refresh
  (w.document.querySelector(`#sessionList [data-id="${second.id}"]`) as HTMLElement).click();
  expect(status.textContent).toBe('');
  expect(w.document.getElementById('cancelCompaction')!.hidden).toBe(true);
  (w.document.querySelector(`#sessionList [data-id="${first.id}"]`) as HTMLElement).click();
  expect(pending).toHaveLength(3);
  pending[2]!({ ok: true, data: { ...busy, job: null } }); await settle();
  pending[1]!({ ok: true, data: busy });
  pending[0]!({ ok: true, data: busy }); await settle();
  expect(status.textContent).toBe('');
  expect(w.document.getElementById('cancelCompaction')!.hidden).toBe(true);
});

it('returns to Timeline when selecting another historical session from Handoff view', async () => {
  const first = summary([]), second = { ...summary([]), id: '2026-09-02-history02', title: 'Historical session' };
  const { w } = await boot([], true, [], [], { sessions: [first, second] });
  const compact = w.document.querySelector<HTMLButtonElement>('#chatView [data-view="compact"]')!;
  compact.click();
  expect(w.document.querySelector<HTMLElement>('#chatBody > [data-view="compact"]')!.hidden).toBe(false);
  expect(w.document.querySelector<HTMLElement>('#chatBody > [data-view="timeline"]')!.hidden).toBe(true);

  (w.document.querySelector(`#sessionList [data-id="${second.id}"]`) as HTMLElement).click();
  await settle();
  expect(w.document.querySelector<HTMLElement>('#chatBody > [data-view="timeline"]')!.hidden).toBe(false);
  expect(w.document.querySelector<HTMLElement>('#chatBody > [data-view="compact"]')!.hidden).toBe(true);
  expect(w.document.getElementById('chatTitle')!.textContent).toBe('Historical session');
});

it('reorders queued tasks by drag and keyboard through the durable IPC operation', async () => {
  const { w, live, append } = await boot([]);
  const sessionId = summary([]).id;
  for (const [index, label] of ['first', 'second'].entries()) live.inputs.push({
    id: `queue-${index}`, sessionId, text: label, mode: 'finish', dueAt: 0, model: null, reasoningEffort: null,
    state: 'queued', owner: null, createdAt: index, conversationId: 'chat-b'
  });
  const reorder = vi.fn(async () => ({ ok: true, data: true }));
  (w as any).api.reorderQueuedInputs = reorder;
  await append([]);
  let labels = w.document.querySelectorAll<HTMLElement>('#finishQueue .queue-label');
  expect(labels[0]!.draggable).toBe(true);
  labels[1]!.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
  await settle();
  expect(reorder).toHaveBeenCalledWith(sessionId, ['queue-1', 'queue-0']);
  const data = new Map<string, string>();
  const transfer = { setData: (key: string, value: string) => data.set(key, value), getData: (key: string) => data.get(key) ?? '', effectAllowed: '', dropEffect: '' };
  labels = w.document.querySelectorAll<HTMLElement>('#finishQueue .queue-label');
  const start = new w.Event('dragstart', { bubbles: true }); Object.defineProperty(start, 'dataTransfer', { value: transfer });
  labels[1]!.dispatchEvent(start);
  const drop = new w.MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 0 }); Object.defineProperty(drop, 'dataTransfer', { value: transfer });
  labels[0]!.parentElement!.dispatchEvent(drop);
  await settle();
  expect(reorder).toHaveBeenCalledTimes(2);
});

it.each([false, true])('closes a saved queue editor while Save has focus (delayed refresh: %s)', async delayedRefresh => {
  const { w, live, append } = await boot([]);
  live.inputs.push({ id: 'edit-task', sessionId: summary([]).id, text: 'Before', mode: 'after-turn', dueAt: 0,
    model: null, reasoningEffort: null, state: 'queued', owner: null, createdAt: 0, conversationId: 'chat-b' });
  await append([]);
  (w.document.querySelector('[aria-label="Edit queued task"]') as HTMLButtonElement).click();
  const field = w.document.querySelector<HTMLTextAreaElement>('#finishQueue textarea')!;
  field.value = '  Saved task  ';
  const save = field.nextElementSibling as HTMLButtonElement;
  const edit = vi.fn(async () => { live.inputs[0]!.text = field.value.trim(); return { ok: true, data: true }; });
  (w as any).api.editQueuedInput = edit;
  // A refresh can wait on unrelated outbox work. Its completion is not the save receipt.
  if (delayedRefresh) (w as any).api.listInputs = () => new Promise(() => {});
  save.focus(); save.click(); await settle();
  expect(edit).toHaveBeenCalledWith('edit-task', '  Saved task  ');
  expect(w.document.querySelector('#finishQueue textarea')).toBeNull();
  expect(w.document.querySelector('#finishQueue .queue-label')?.textContent).toBe('Saved task');
});

it('keeps queue edits during refresh and allows only one pending save, retaining failed drafts', async () => {
  const { w, live, append } = await boot([]);
  live.inputs.push({ id: 'edit-task', sessionId: summary([]).id, text: 'Before', mode: 'finish', dueAt: 0,
    model: null, reasoningEffort: null, state: 'queued', owner: null, createdAt: 0, conversationId: 'chat-b' });
  await append([]);
  (w.document.querySelector('[aria-label="Edit queued task"]') as HTMLButtonElement).click();
  const field = w.document.querySelector<HTMLTextAreaElement>('#finishQueue textarea')!;
  field.value = 'Keep my edit';
  const save = field.nextElementSibling as HTMLButtonElement;
  let finish!: (result: unknown) => void;
  const edit = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  (w as any).api.editQueuedInput = edit;
  save.focus(); save.click(); save.click();
  expect(edit).toHaveBeenCalledTimes(1);
  expect(save.disabled).toBe(true);
  expect(save.textContent).toBe('Saving…');
  w.document.getElementById('chatInput')!.focus(); await append([]);
  expect(w.document.querySelector('#finishQueue textarea')).toBe(field);
  finish({ ok: false, error: 'Could not save this task' }); await settle();
  expect(field.value).toBe('Keep my edit'); expect(field.readOnly).toBe(false);
  expect(save.disabled).toBe(false); expect(save.textContent).toBe('Save');
  expect(w.document.body.textContent).toContain('Could not save this task');
});

it('puts Copy before Pin in aligned message footers and copies only the message text', async () => {
  const user = '  My exact message\nwith a second line.';
  const reply = '**Reply**\n\n```js\n1 + 1\n```';
  const events: SessionEvent[] = [
    { seq: 1, time: T0, source: 'extension', kind: 'user_message', messageId: 'copy-user',
      authoredText: user, message: text('Stored framing, not the user text') },
    { seq: 2, time: T0 + 1, source: 'extension', kind: 'assistant_message', messageId: 'copy-reply',
      final: true, state: 'final', message: text(reply) },
    { seq: 3, time: T0 + 2, source: 'extension', kind: 'turn_end', turnId: 'copy-turn', outcome: 'completed' },
    { seq: 4, time: T0 + 3, source: 'extension', kind: 'assistant_message', messageId: 'copy-pointer',
      final: true, state: 'final', message: text('::chatgpt-content-reference{id="example"}') }
  ];
  const { w, live } = await boot(events);
  const writeClipboard = vi.fn(async () => ({ ok: true, data: true }));
  (w as any).api.writeClipboard = writeClipboard;
  const userRow = w.document.querySelector('[data-event-seq="1"]')!;
  const replyRow = w.document.querySelector('[data-event-seq="2"]')!;
  const right = userRow.querySelector('.chat-message-actions.is-right')!;
  const left = replyRow.querySelector('.chat-message-actions.is-left')!;
  expect(right.previousElementSibling?.classList.contains('user-message-text')).toBe(true);
  expect(replyRow.querySelector('.said')?.lastElementChild).toBe(left);
  expect(w.document.querySelector('[data-event-seq="3"] .chat-message-actions')).toBeNull();
  expect(w.document.querySelector('[data-event-seq="4"] .chat-message-actions button[aria-label="Copy"]')).toBeNull();
  for (const footer of [right, left]) {
    const buttons = [...footer.querySelectorAll('button')];
    expect(buttons).toHaveLength(2);
    const button = buttons[0]!;
    const pin = buttons[1]!;
    expect(button.getAttribute('aria-label')).toBe('Copy');
    expect(pin.classList.contains('timeline-pin-action')).toBe(true);
    expect(footer.parentElement?.querySelectorAll('.timeline-pin-action')).toHaveLength(1);
    button.click();
    await settle();
    expect(footer.querySelector('[role="status"]')?.textContent).toBe('Copied ✓');
  }
  expect(writeClipboard.mock.calls).toEqual([[user], [reply]]);
  expect(live.sent).toEqual([]);
});

it('shows ordinary after-turn messages in the task dock until actual delivery', async () => {
  const { w, live, append } = await boot([]);
  for (const [index, label] of ['Next task', 'Following task'].entries()) live.inputs.push({
    id: `after-${index}`, sessionId: summary([]).id, text: label, mode: 'after-turn', dueAt: 0,
    model: 'gpt-5.6-sol', reasoningEffort: 'high', state: 'queued', owner: null, createdAt: index, conversationId: 'chat-b'
  });
  await append([]);
  expect(w.document.querySelectorAll('#finishQueue .queued-input')).toHaveLength(2);
  expect(w.document.getElementById('inputQueue')!.textContent).not.toContain('Next task');
  live.inputs[0] = { ...live.inputs[0]!, state: 'sent', historyRecorded: true, messageId: 'after-message' };
  await append([{ seq: 1, time: T0, source: 'app', kind: 'user_message', messageId: 'after-message', inputId: 'after-0', message: text('Next task') }]);
  expect(w.document.querySelectorAll('#finishQueue .queued-input')).toHaveLength(1);
  expect(w.document.getElementById('timeline')!.textContent).toContain('Next task');
});

it.each([
  ['image/webp', 'abcdef.bin', 'data:image/webp;base64,YQ=='],
  ['image/png', 'abcdef.png', 'data:image/png;base64,YQ=='],
  ['image/jpeg', 'abcdef.jpg', 'data:image/jpeg;base64,YQ==']
] as const)('keeps canonical %s attachments above the user text bubble for the selected session', async (mimeType, assetId, dataUrl) => {
  const app = await boot([]);
  const { w } = app;
  const message: SessionEvent = { seq: 1, time: T0, source: 'app', kind: 'user_message', messageId: 'input:one', inputId: 'one', message: text('Inspect this'), assets: [{ id: assetId, mimeType, bytes: 12 }] };
  const getImage = vi.fn(async () => ({ ok: true, data: dataUrl }));
  // Match the real IPC result envelope used by this harness.
  (w as any).api.getSessionImage = getImage;
  await app.append([message]);
  const attachments = w.document.querySelector('.message-attachments')!;
  expect(attachments.tagName).toBe('DIV');
  expect(attachments.querySelector('summary')).toBeNull();
  expect(attachments.nextElementSibling?.classList.contains('user-message-text')).toBe(true);
  expect(attachments.nextElementSibling?.nextElementSibling?.querySelector('.timeline-pin-action')).not.toBeNull();
  await settle();
  expect(getImage).toHaveBeenCalledWith(summary([]).id, assetId);
  expect(attachments.querySelector('img')?.getAttribute('src')).toBe(dataUrl);
});

it('repaints a browser-authored text row when its archived image arrives in a later canonical revision', async () => {
  const initial: SessionEvent = {
    seq: 1, origin: 1, time: T0, source: 'extension', kind: 'user_message',
    messageId: 'browser-upload', message: text('Here is a browser attached image')
  };
  const app = await boot([initial]);
  const dataUrl = 'data:image/png;base64,YQ==';
  const getImage = vi.fn(async () => ({ ok: true, data: dataUrl }));
  (app.w as any).api.getSessionImage = getImage;

  expect(app.w.document.querySelector('.said.is-user img')).toBeNull();
  await app.append([{
    ...initial,
    seq: 2,
    archivedAttachments: [{
      attachmentId: 'file_browser_upload',
      asset: { id: 'browser-upload.png', mimeType: 'image/png', bytes: 12 }
    }]
  }]);
  await settle();

  const row = app.w.document.querySelector('.said.is-user')!;
  expect(row.textContent).toContain('Here is a browser attached image');
  expect(getImage).toHaveBeenCalledWith(summary([]).id, 'browser-upload.png');
  expect(row.querySelector('img')?.getAttribute('src')).toBe(dataUrl);
});

it('keeps a late-observed image-bearing user turn after the previous completed assistant, including preview revisions', async () => {
  const previous: SessionEvent = { seq: 1, origin: 1, time: T0, source: 'extension', kind: 'assistant_message',
    messageId: 'previous-final', turnId: 'previous-turn', final: true, state: 'final', message: text('Previous turn completed.') };
  const app = await boot([previous]);
  (app.w as any).api.getSessionImage = vi.fn(async () => ({ ok: true, data: 'data:image/webp;base64,YQ==' }));
  const user: SessionEvent = { seq: 2, origin: 2, time: T0 + 20_000, source: 'extension',
    kind: 'user_message', messageId: 'new-user-with-two-images', message: text('These screenshots prove the issue'),
    assets: [{ id: 'first.webp', mimeType: 'image/webp', bytes: 100 },
      { id: 'second.webp', mimeType: 'image/webp', bytes: 100 }] };
  await app.append([user]);
  await settle();
  const timeline = app.w.document.getElementById('timeline')!;
  expect(timeline.textContent).toContain('These screenshots prove the issue');
  expect(timeline.textContent!.indexOf('Previous turn completed.'))
    .toBeLessThan(timeline.textContent!.indexOf('These screenshots prove the issue'));
  expect(timeline.querySelectorAll('.said.is-user .message-attachments img')).toHaveLength(2);
  await app.append([{ ...user, seq: 3, message: text('These screenshots prove the issue'),
    assets: [{ id: 'first.webp', mimeType: 'image/webp', bytes: 100 },
      { id: 'second.webp', mimeType: 'image/webp', bytes: 100 }] }]);
  expect(timeline.textContent!.indexOf('Previous turn completed.'))
    .toBeLessThan(timeline.textContent!.indexOf('These screenshots prove the issue'));
  expect(timeline.textContent?.match(/These screenshots prove the issue/g)).toHaveLength(1);
});

it('shows a native image-only message immediately as a card without a guessed caption or image fetch', async () => {
  const app = await boot([]);
  await app.append([{ seq: 1, time: T0, source: 'extension', kind: 'user_message', messageId: 'native-image-only',
    message: text(''), attachments: [{ id: 'native-provider-file', name: 'example.png', size: 123, mimeType: 'image/png' }] }]);
  const row = app.w.document.querySelector('.said.is-user')!;
  expect(row.querySelector('.attachment-card')?.textContent).toContain('example.png');
  expect(row.querySelector('.user-message-text')).toBeNull();
  expect(row.querySelector('img')).toBeNull();
});

it('rehydrates a durable generated-image preview from its exact session asset after reload', async () => {
  const app = await boot([]);
  const dataUrl = 'data:image/webp;base64,Ym91bmRlZA==';
  const getImage = vi.fn(async () => ({ ok: true, data: dataUrl }));
  (app.w as any).api.getSessionImage = getImage;
  await app.append([{
    seq: 1, time: T0, source: 'extension', kind: 'native_image',
    messageId: '3150f756-bf2d-45fa-ac0f-45010b2239fb',
    providerAssetId: 'file_000000005f2c823085a542762d1de785',
    providerRole: 'tool', providerChannel: 'final', providerStatus: 'finished_successfully',
    width: 1254, height: 1254, previewStatus: 'available', previewWidth: 12, previewHeight: 8,
    asset: { id: 'abcdef0123456789abcdef0123456789.bin', mimeType: 'image/webp', bytes: 12 }
  }]);
  await settle();
  const row = app.w.document.querySelector('.said.native-image')!;
  expect(row.textContent).toContain('ChatGPT generated image');
  expect(row.querySelector<HTMLElement>('.generated-image-frame')?.style.aspectRatio).toBe('1254 / 1254');
  expect(row.querySelector<HTMLImageElement>('img')?.getAttribute('src')).toBe(dataUrl);
  expect(getImage).toHaveBeenCalledWith(summary([]).id, 'abcdef0123456789abcdef0123456789.bin');
});

it('keeps metadata-only generated images explicit without attempting a provider download', async () => {
  const app = await boot([]);
  const getImage = vi.fn();
  (app.w as any).api.getSessionImage = getImage;
  await app.append([{
    seq: 1, time: T0, source: 'extension', kind: 'native_image',
    messageId: '4150f756-bf2d-45fa-ac0f-45010b2239fb',
    providerAssetId: 'file_00000000000000000000000000000099',
    providerRole: 'tool', providerChannel: 'final', providerStatus: 'finished_successfully',
    width: 30_000, height: 30_000, previewStatus: 'unavailable', previewError: 'oversized'
  }]);
  const row = app.w.document.querySelector('.said.native-image')!;
  expect(row.textContent).toContain('image exceeds the recording limit');
  expect(row.querySelector('img')).toBeNull();
  expect(getImage).not.toHaveBeenCalled();
});

it('uses the same separate image row for pending and recorded native attachments', async () => {
  const app = await boot([]);
  const attachment = { id: 'a'.repeat(32), name: 'meme.png', mimeType: 'image/png', size: 42, preview: 'data:image/webp;base64,YQ==' };
  app.live.inputs.push({ id: 'image-input', sessionId: summary([]).id, text: 'whats that', attachments: [attachment],
    mode: 'auto', dueAt: 0, model: null, reasoningEffort: null, state: 'browser', owner: null, createdAt: T0, conversationId: 'chat-b' });
  await app.append([]);
  const pending = app.w.document.querySelector('.pending-message')!;
  expect(pending.querySelector('.message-attachments')?.nextElementSibling?.className).toBe('pending-message-text');
  expect(pending.querySelector('.composer-image')).toBeNull();
  await app.append([{ seq: 1, time: T0, source: 'app', kind: 'user_message', messageId: 'native-image',
    inputId: 'image-input', message: text('whats that'), attachments: [attachment] }]);
  const recorded = app.w.document.querySelector('.said.is-user')!;
  expect(recorded.querySelector('.message-attachments')?.nextElementSibling?.classList.contains('user-message-text')).toBe(true);
  expect(recorded.querySelector('.user-message-text')?.nextElementSibling?.querySelector('.timeline-pin-action')).not.toBeNull();
  expect(recorded.querySelector('.message-attachments > img')?.getAttribute('alt')).toBe('meme.png');
  expect(recorded.querySelector('.composer-image')).toBeNull();
});

it.each([
  ['text + image', 'Please inspect this'],
  ['image-only', '']
] as const)('keeps an app %s attachment visible when listInputs publishes canonical history while retiring the pending row', async (_case, authored) => {
  const attachment = { id: 'b'.repeat(32), name: 'issue.png', mimeType: 'image/png', size: 84, preview: 'data:image/webp;base64,Yg==' };
  const initial: SessionEvent = {
    seq: 1, origin: 1, time: T0, source: 'extension', kind: 'user_message', messageId: 'sent-image',
    message: text(authored)
  };
  const app = await boot([initial]);
  app.live.inputs.push({
    id: 'image-input', sessionId: summary([]).id, text: authored, attachments: [attachment],
    mode: 'auto', dueAt: 0, model: null, reasoningEffort: null, state: 'browser', owner: null,
    createdAt: T0, conversationId: 'chat-b'
  });
  await app.append([]);
  expect(app.w.document.querySelector('.pending-message img')?.getAttribute('alt')).toBe('issue.png');
  expect(app.w.document.querySelector('.said.is-user img')).toBeNull();

  let published = false;
  app.live.beforeListInputs = () => {
    if (published) return;
    published = true;
    app.live.beforeListInputs = null;
    app.live.events[0] = {
      ...initial,
      seq: 3,
      inputId: 'image-input',
      inputDelivery: 'confirmed',
      attachments: [attachment]
    };
    app.live.inputs[0] = {
      ...app.live.inputs[0]!, state: 'sent', messageId: 'sent-image', historyRecorded: true
    };
    // input.listInputs() publishes history before returning the historyRecorded row and the
    // main process emits session:changed during that publication.
    app.notifySession();
  };

  app.notifySession();
  // The first scheduled reload has already read the old transcript before listInputs publishes
  // history. Do not wait for a second 400 ms notification cycle: retiring the pending row must
  // hand off to canonical history atomically from the user's point of view.
  await settle(550);

  expect(app.w.document.querySelector('.pending-message')).toBeNull();
  const recorded = app.w.document.querySelectorAll('.said.is-user');
  expect(recorded).toHaveLength(1);
  expect(recorded[0]?.querySelector('.message-attachments > img')?.getAttribute('alt')).toBe('issue.png');
});

it.each([
  ['image-only', 'Please look at the attached files.'],
  ['text + image', 'Please inspect this']
] as const)('does not pin a delivered %s message above the composer once its canonical copy is older than the loaded tail', async (_case, authored) => {
  const attachment = { id: 'c'.repeat(32), name: 'screenshot.png', mimeType: 'image/png', size: 84, preview: 'data:image/webp;base64,Yg==' };
  const recorded: SessionEvent = {
    seq: 1, origin: 1, time: T0, source: 'app', kind: 'user_message', messageId: 'old-image', inputId: 'old-image-input',
    inputDelivery: 'confirmed', message: text(authored), attachments: [attachment]
  };
  // Eve kept working after the screenshot: its canonical copy is now outside the 160-row tail.
  const later = Array.from({ length: 200 }, (_, index) => toolCall(index + 2, `after-${index}`));
  const app = await boot([recorded, ...later]);
  const tail = (app.w as any).api.getSession;
  (app.w as any).api.getSession = (id: string, options?: { from?: number; before?: number; limit?: number }) =>
    options?.before === undefined && options?.from === undefined
      ? tail(id, { ...options, before: Number.MAX_SAFE_INTEGER })
      : tail(id, options);
  app.live.inputs.push({
    id: 'old-image-input', sessionId: summary([]).id, text: authored, attachments: [attachment],
    mode: 'auto', dueAt: 0, model: null, reasoningEffort: null, state: 'sent', owner: null,
    createdAt: T0, deliveredAt: T0, messageId: 'old-image', historyRecorded: true, conversationId: 'chat-a'
  });
  app.notifySession();
  await settle(550);

  expect(app.w.document.querySelector('.said.is-user')).toBeNull();
  expect(app.w.document.querySelector('.pending-message')).toBeNull();
});

it('loads recorded tool images on expansion and hides truncated binary envelopes', async () => {
  const app = await boot([]);
  const { w } = app;
  const event = toolCall(1, 'plugin-image') as Extract<SessionEvent, { kind: 'tool_call' }>;
  event.call.tool = 'get_viewport_screenshot';
  event.call.result = { text: '{"content":[{"type":"image","data":"AAAA', truncated: true, chars: 140000, assetId: 'aaaaaaaa.txt' };
  event.call.assets = [{ id: 'abcdefab.png', mimeType: 'image/png', bytes: 99000 }];
  const getImage = vi.fn(async () => ({ ok: true, data: 'data:image/png;base64,YQ==' }));
  (w as any).api.getSessionImage = getImage;
  await app.append([event]);
  const tool = w.document.querySelector('details.tool') as HTMLDetailsElement;
  expect(getImage).not.toHaveBeenCalled();
  expect(tool.textContent).not.toContain('AAAA');
  expect(tool.textContent).toContain('aaaaaaaa.txt');
  tool.open = true; tool.dispatchEvent(new w.Event('toggle'));
  await settle();
  expect(getImage).toHaveBeenCalledWith(summary([]).id, 'abcdefab.png');
  expect(tool.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,YQ==');
});

it('pages project tasks as complete parent/worker groups and keeps the selected task visible after reordering', async () => {
  const project = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', name: 'Paged', path: '/paged', createdAt: 1 };
  const tasks = Array.from({ length: 8 }, (_, index) => ({ ...summary([]), id: `project-task-${index}`, conversationId: `chat-${index}`, title: `Task ${index}`, projectId: project.id }));
  const worker = { ...summary([]), id: 'project-worker', conversationId: 'worker-chat', projectId: project.id,
    origin: { kind: 'worker' as const, fromSessionId: tasks[0]!.id, agentId: 'worker-1', task: 'Inspect' } };
  const entries = [...tasks, worker];
  const { w, append } = await boot([], true, [], [project], { sessions: entries });
  const section = () => w.document.querySelector('.project-group')!;
  expect(section().querySelectorAll(':scope > .sess')).toHaveLength(5);
  (section().querySelector('.worker-toggle') as HTMLButtonElement).click();
  expect(section().querySelectorAll(':scope > .sess')).toHaveLength(5);
  expect(section().querySelector('.worker-group [data-id="project-worker"]')).not.toBeNull();
  // A refresh can move the selected older task below the default five. Keep its complete
  // group visible without expanding every other old task or splitting off its child.
  entries.splice(0, entries.length, ...tasks.slice(1), tasks[0]!, worker);
  await append([]);
  expect(section().querySelectorAll(':scope > .sess')).toHaveLength(6);
  expect(section().querySelector('[data-id="project-task-0"]')).not.toBeNull();
  expect(section().querySelector('.worker-group [data-id="project-worker"]')).not.toBeNull();
  (section().querySelector('.project-show-more') as HTMLButtonElement).click();
  expect(section().querySelectorAll(':scope > .sess')).toHaveLength(8);
  expect(section().querySelector('.project-show-more')).toBeNull();
  await append([]);
  expect(section().querySelectorAll(':scope > .sess')).toHaveLength(8);
});

it('shows only the configured agent, worker, helper and Unattributed role badges', async () => {
  const base = summary([]);
  const prime = { ...base, id: 'prime-session', conversationId: 'prime-chat', title: 'Coordinator', agents: ['prime'] };
  const ordinary = { ...base, id: 'ordinary-session', conversationId: 'ordinary-chat', title: '@worker-5 · Ordinary chat', agents: [] };
  const worker = { ...base, id: 'worker-session', conversationId: 'worker-chat', title: '@worker-5 · Inspect identity UX', agents: [],
    origin: { kind: 'worker' as const, fromSessionId: prime.id, agentId: 'worker-5', task: 'Inspect identity UX' } };
  const helper = { ...base, id: 'helper-session', conversationId: 'helper-chat', title: 'Task helper', agents: [],
    origin: { kind: 'helper' as const, fromSessionId: prime.id, agentId: null, task: '' } };
  const unattributed = { ...base, id: 'unattributed-session', conversationId: null, chatIds: [], title: 'Unattributed activity', agents: [] };
  const { w } = await boot([], false, [], [], {
    sessions: [prime, ordinary, worker, helper, unattributed],
    connectorName: 'Eva',
    swarm: {
      running: true,
      runId: 'run-identity',
      currentAgentConversationId: prime.conversationId,
      agents: [{ id: 'prime', role: 'prime', state: 'active', conversationId: prime.conversationId }],
      maxWorkers: 2,
      pendingReports: 0
    }
  });

  expect(w.document.querySelector('[data-id="prime-session"] .session-role-badge')?.textContent).toBe('Eva');
  expect(w.document.querySelector('[data-id="ordinary-session"] .session-role-badge')).toBeNull();
  expect(w.document.querySelector('[data-id="ordinary-session"] b')?.textContent).toBe('@worker-5 · Ordinary chat');
  (w.document.querySelector('[data-id="prime-session"] .worker-toggle') as HTMLButtonElement).click();
  expect(w.document.querySelector('[data-id="worker-session"] .session-role-badge')?.textContent).toBe('Worker 5');
  expect(w.document.querySelector('[data-id="worker-session"] b')?.textContent).toBe('Inspect identity UX');
  // Helpers are normally hidden by the store's ordinary-session listing, but when a proven helper
  // summary is projected, its app-owned origin remains sufficient identity evidence.
  expect(w.document.querySelector('[data-id="helper-session"] .session-role-badge')?.textContent).toBe('Helper');
  const diagnostics = w.document.querySelector('.session-diagnostics') as HTMLDetailsElement;
  diagnostics.open = true; diagnostics.dispatchEvent(new w.Event('toggle'));
  expect(w.document.querySelector('[data-id="unattributed-session"] .session-role-badge')?.textContent).toBe('Unattributed');

  (w.document.querySelector('[data-id="prime-session"]') as HTMLElement).click();
  await settle();
  expect(w.document.getElementById('chatRoleBadge')?.textContent).toBe('Eva');
  expect(w.document.getElementById('chatRoleBadge')?.hasAttribute('hidden')).toBe(false);
  (w.document.querySelector('[data-id="worker-session"]') as HTMLElement).click();
  await settle();
  expect(w.document.getElementById('chatTitle')?.textContent).toBe('Inspect identity UX');
  expect(w.document.getElementById('chatRoleBadge')?.textContent).toBe('Worker 5');
  (w.document.querySelector('[data-id="ordinary-session"]') as HTMLElement).click();
  await settle();
  expect(w.document.getElementById('chatRoleBadge')?.hasAttribute('hidden')).toBe(true);
});

it('explains unverified tool origins without hiding the recorded request, command or result', async () => {
  const call = toolCall(1, 'unverified-exec');
  if (call.kind !== 'tool_call') throw new Error('Expected a tool call');
  call.call.tool = 'exec_command';
  call.call.attribution = 'inferred';
  call.call.attributionMethod = 'unattributed';
  call.call.conversationId = null;
  call.call.requestId = '2b6c21b7-a565-4c98-bdd3-bec4f9c5564a';
  call.call.args = text('{"cmd":"Get-ChildItem"}');
  call.call.result = text('Completed successfully');
  const diagnostic = { ...summary([call]), id: 'unattributed-session', conversationId: null, chatIds: [], title: 'Unattributed activity' };
  const { w } = await boot([call], false, [], [], { sessions: [diagnostic] });

  const group = w.document.querySelector('.session-diagnostics')!;
  expect(group.querySelector('.diagnostics-explanation')?.textContent).toContain('does not prove who requested or approved it');
  expect(group.querySelector('.diagnostics-explanation')?.textContent).toContain('Exact browser request-ID evidence');
  (group.querySelector('[data-id="unattributed-session"]') as HTMLElement).click();
  await settle();

  const row = w.document.querySelector('.ev-tool_call')!;
  expect(row.querySelector('.meta')?.textContent).toContain('could not verify which ChatGPT conversation');
  expect(row.querySelector('.meta')?.textContent).toContain('does not prove who requested or approved it');
  expect(row.querySelector('.raw')?.textContent).toContain('Request ID: 2b6c21b7-a565-4c98-bdd3-bec4f9c5564a');
  expect(row.querySelector('.raw')?.textContent).toContain('Originating conversation: not verified');
  expect(row.querySelector('.raw')?.textContent).toContain('Get-ChildItem');
  expect(row.querySelector('.raw')?.textContent).toContain('Completed successfully');
});

it.each(['request_id', 'superseded'] as const)('does not imply unverified origin for %s tool calls', async method => {
  const call = toolCall(1, `verified-${method}`);
  if (call.kind !== 'tool_call') throw new Error('Expected a tool call');
  call.call.attributionMethod = method;
  if (method === 'superseded') call.call.attribution = 'superseded';
  const { w } = await boot([call]);
  const row = w.document.querySelector('.ev-tool_call')!;
  expect(row.textContent).not.toContain('does not prove who requested or approved it');
  expect(row.querySelector('.raw')?.textContent).not.toContain('Originating conversation: not verified');
  expect(row.querySelector('.raw')?.textContent).toContain(`Request ID: req-verified-${method}`);
  if (method === 'superseded') expect(row.querySelector('.meta')?.textContent).toContain('Refused by design');
});

it('shows original user text while retaining transport instructions outside the visible bubble', async () => {
  const { w } = await boot([{ seq: 1, time: T0, source: 'app', kind: 'user_message', messageId: 'native-one', inputId: 'one', authoredText: 'hello', message: text('hello\n\nTransport-only control instruction') }]);
  expect(w.document.querySelector('.said.is-user .msg')?.textContent).toBe('hello');
  expect(w.document.body.textContent).toContain('hello');
});
it.each(['', '\n', '\n\n'])('hides complete worker instructions without an app receipt, including native prefix %j', async prefix => {
  const sent = prefix + prependUserPrompt('Visible authored message', 'Invisible complete guidance');
  const { w } = await boot([{ seq: 1, time: T0, source: 'extension', kind: 'user_message', messageId: 'echo', message: text(sent) }]);
  expect(w.document.querySelector('.said.is-user .msg')?.textContent).toBe('Visible authored message');
  expect(w.document.body.textContent).not.toContain('Invisible complete guidance');
});

it('appends dropped files to the originating composer draft and caps attachments', async () => {
  const { w } = await boot([], false);
  const api = (w as any).api;
  const image = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', name: 'dropped.md', size: 12, mimeType: 'text/markdown' };
  api.dropFiles = vi.fn(async () => ({ ok: true, data: [image] }));
  const composer = w.document.getElementById('composer')!;
  const drop = (count: number) => {
    const event = new w.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: Array.from({ length: count }, () => new w.File(['image'], 'image.png', { type: 'image/png' })) } });
    composer.dispatchEvent(event);
    return event;
  };
  expect(drop(1).defaultPrevented).toBe(true);
  await settle();
  expect(w.document.querySelectorAll('#composerImages .attachment-card')).toHaveLength(1);
  expect(w.document.getElementById('composerImages')!.textContent).toContain('dropped.md');
  drop(20);
  await settle();
  expect(api.dropFiles).toHaveBeenCalledTimes(1);
  expect(w.document.querySelectorAll('#composerImages .attachment-card')).toHaveLength(1);
});

it('removes a project group in one click, keeps its chats and draft, and rejects an older refresh', async () => {
  const project = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', name: 'Removed', path: '/removed', createdAt: 1 };
  const other = { id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff', name: 'Other', path: '/other', createdAt: 2 };
  const parent = { ...summary([]), projectId: project.id };
  const child = { ...summary([]), id: 'child-session', conversationId: 'child-chat', projectId: project.id,
    origin: { kind: 'worker' as const, fromSessionId: parent.id, agentId: 'worker-1', task: 'Keep working' } };
  const { w, live } = await boot([], false, [], [project, other], { sessions: [parent, child] });
  const api = (w as any).api;
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  (w.document.querySelector('.worker-toggle') as HTMLButtonElement).click();
  (w.document.querySelector(`[data-new-project="${project.id}"]`) as HTMLButtonElement).click();
  input.value = 'Keep my draft';
  let finishList!: (value: unknown) => void;
  api.listSessions = () => new Promise(resolve => { finishList = resolve; });
  (w.document.getElementById('chatRefresh') as HTMLButtonElement).click();
  await settle();
  api.removeProject = vi.fn(async () => ({ ok: true, data: { ...project, ungrouped: true } }));
  (w.document.querySelector('.project-remove') as HTMLButtonElement).click();
  await settle();
  expect(api.removeProject).toHaveBeenCalledExactlyOnceWith(project.id);
  expect(w.document.querySelector(`[data-project-id="${project.id}"]`)).toBeNull();
  expect(w.document.querySelector(`[data-project-id="${other.id}"]`)).not.toBeNull();
  expect(w.document.querySelector(`#sessionList > [data-id="${parent.id}"]`)).not.toBeNull();
  expect(w.document.querySelector('#sessionList > .worker-group [data-id="child-session"]')).not.toBeNull();
  expect(input.value).toBe('Keep my draft');
  expect(input.placeholder).toBe('Ask anything…');
  finishList({ ok: true, data: { sessions: [parent, child], activeId: null, pressure: [], blocked: [] } });
  await settle();
  expect(w.document.querySelector(`[data-project-id="${project.id}"]`)).toBeNull();
  (w.document.getElementById('chatSend') as HTMLButtonElement).click();
  await settle();
  expect(live.sent[0]).toMatchObject({ sessionId: null, projectId: null, text: 'Keep my draft' });
});

it('keeps the project visible when its removal fails', async () => {
  const project = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', name: 'Keep', path: '/keep', createdAt: 1 };
  const { w } = await boot([], false, [], [project]);
  (w as any).api.removeProject = async () => ({ ok: false, error: 'Could not save' });
  (w.document.querySelector('.project-remove') as HTMLButtonElement).click();
  await settle();
  expect(w.document.querySelector('.project-group')).not.toBeNull();
  expect((w.document.querySelector('.project-remove') as HTMLButtonElement).disabled).toBe(false);
});

it('Share a folder creates a sidebar project and keeps it when an older list refresh finishes', async () => {
  const { w, live } = await boot([], false);
  const api = (w as any).api;
  const project = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', name: 'Shared', path: '/shared', createdAt: 1 };
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  let finishList!: (value: unknown) => void;
  api.listSessions = () => new Promise(resolve => { finishList = resolve; });
  (w.document.getElementById('chatRefresh') as HTMLButtonElement).click();
  await settle();
  api.addProject = vi.fn(async () => ({ ok: true, data: project }));
  api.addRoot = vi.fn();
  (w.document.getElementById('composerFolder') as HTMLButtonElement).click();
  await settle();
  expect(api.addProject).toHaveBeenCalledTimes(1);
  expect(api.addRoot).not.toHaveBeenCalled();
  expect(w.document.querySelector(`[data-project-id="${project.id}"]`)).not.toBeNull();
  finishList({ ok: true, data: { sessions: [], activeId: null, pressure: [], blocked: [] } });
  await settle();
  expect(w.document.querySelector(`[data-project-id="${project.id}"]`)).not.toBeNull();
  expect(input.placeholder).toContain('Shared');
  input.value = 'Work in this folder';
  (w.document.getElementById('chatSend') as HTMLButtonElement).click();
  await settle();
  expect(live.sent[0]).toMatchObject({ sessionId: null, projectId: project.id, text: 'Work in this folder' });
});

it('keeps a fresh unselected send provider-native when model discovery is unavailable', async () => {
  const { w, live } = await boot([], false, [], [], { nativeChatModelPreference: true });
  const discover = vi.fn(async () => ({ ok: true, data: { state: 'unavailable', requestedAt: 1, observedAt: null, models: [] } }));
  (w as any).api.requestChatModels = discover;
  (w.document.getElementById('refreshComposerModels') as HTMLButtonElement).click();
  await settle();
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Use ChatGPT native default';
  (w.document.getElementById('chatSend') as HTMLButtonElement).click();
  await settle();
  expect(input.value).toBe('');
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({ text: 'Use ChatGPT native default', model: null, reasoningEffort: null });
  expect(discover).toHaveBeenCalledTimes(1); // Explicit refresh only; Send must not brick a fresh unselected chat.
  expect(w.document.body.textContent).not.toContain('Model discovery could not confirm your selection');
});

it('keeps provider-native default after a fresh send becomes a durable session', async () => {
  const established = summary([]);
  established.conversationId = 'chat-native-default';
  delete established.selectedModel;
  const { w, live, notifySession } = await boot([], false, [], [], { sessions: [established], nativeChatModelPreference: true });
  const deliveredAt = T0 + 10_000;
  const authoritative = { ...established,
    browserModelIntent: { conversationId: established.conversationId, mode: 'native' as const, confirmedAt: deliveredAt } };
  const authoritativeRead = vi.fn(async () => ({ ok: true, data: {
    summary: authoritative, events: [], total: 0, nextFrom: 0
  } }));
  (w as any).api.getSession = authoritativeRead;
  let listReads = 0;
  (w as any).api.listSessions = vi.fn(async () => ({ ok: true, data: {
    // Reproduce the real race: the session-list refresh was captured before the receipt
    // projection, while the authoritative point read below can already see it.
    sessions: [listReads++ === 0 ? established : authoritative], activeId: established.id, pressure: [], blocked: []
  } }));
  const discover = vi.fn(async () => ({ ok: true, data: { state: 'unavailable', requestedAt: 1, observedAt: null, models: [] } }));
  (w as any).api.requestChatModels = discover;
  (w.document.getElementById('refreshComposerModels') as HTMLButtonElement).click();
  await settle();

  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'First native-default message';
  (w.document.getElementById('chatSend') as HTMLButtonElement).click();
  await settle();
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({ sessionId: null, model: null, reasoningEffort: null });

  Object.assign(live.inputs[0]!, {
    state: 'sent',
    conversationId: established.conversationId,
    deliveredSessionId: established.id,
    deliveredAt,
    messageId: 'native-first-message'
  });
  notifySession();
  await settle(500);
  expect(authoritativeRead).toHaveBeenCalledWith(established.id, { limit: 1 });
  expect(w.document.getElementById('composerModelLabel')!.textContent).toBe('ChatGPT default');
  expect((w.document.getElementById('chatSend') as HTMLButtonElement).disabled).toBe(false);

  input.value = 'Second native-default message';
  (w.document.getElementById('chatSend') as HTMLButtonElement).click();
  await settle();
  expect(live.sent).toHaveLength(2);
  expect(live.sent[1]).toMatchObject({ sessionId: established.id, model: null, reasoningEffort: null });
  expect(input.value).toBe('');
  expect(w.document.getElementById('composerModelLabel')!.textContent).toBe('ChatGPT default');
  expect(w.document.body.textContent).not.toContain('Model discovery could not confirm your selection');
});
it('shows the exact conversation\'s last observed GPT-6 High when account discovery falsely reports native default', async () => {
  const established = summary([]);
  established.selectedModel = {
    conversationId: established.conversationId!, model: 'gpt-6-thinking', reasoningEffort: 'high', observedAt: T0
  };
  const { w, live } = await boot([], true, [], [], { sessions: [established], nativeChatModelPreference: true });
  (w as any).api.requestChatModels = vi.fn(async () => ({ ok: true, data: {
    state: 'ready', requestedAt: Date.now(), observedAt: Date.now(), models: [], nativeDefault: true
  } }));
  (w.document.getElementById('refreshComposerModels') as HTMLButtonElement).click();
  await settle();
  expect(w.document.getElementById('composerModelLabel')!.textContent).toBe('GPT-6 · High · Last observed');
  expect(w.document.getElementById('composerPowerTitle')!.textContent).toBe('High');
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Continue without changing the provider model';
  (w.document.getElementById('chatSend') as HTMLButtonElement).click();
  await settle();
  // Last-observed metadata is not permission to request an unavailable model or change High.
  expect(live.sent[0]).toMatchObject({ model: null, reasoningEffort: null });
});

it('keeps an explicitly chosen Sol High after its first receipt binds the new session', async () => {
  const established = summary([]);
  established.conversationId = 'chat-explicit-sol';
  delete established.selectedModel;
  const models: ChatModelOption[] = [
    { id: 'gpt-6', label: 'GPT-6', efforts: ['high'] },
    { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', efforts: ['high'] }
  ];
  const { w, live, notifySession } = await boot([], false, [], [], { sessions: [established], models });
  const deliveredAt = T0 + 10_000;
  const authoritative = {
    ...established,
    selectedModel: { conversationId: established.conversationId!, model: '5.6', reasoningEffort: 'high' as const, observedAt: deliveredAt },
    browserModelIntent: { conversationId: established.conversationId!, mode: 'explicit' as const, confirmedAt: deliveredAt }
  };
  const authoritativeRead = vi.fn(async () => ({ ok: true, data: {
    summary: authoritative, events: [], total: 0, nextFrom: 0
  } }));
  (w as any).api.getSession = authoritativeRead;
  let listReads = 0;
  (w as any).api.listSessions = vi.fn(async () => ({ ok: true, data: {
    sessions: [listReads++ === 0 ? established : authoritative], activeId: established.id, pressure: [], blocked: []
  } }));

  const slider = w.document.querySelector<HTMLInputElement>('#composerPowerChoices input')!;
  slider.value = '1';
  slider.dispatchEvent(new w.Event('input'));
  expect(w.document.getElementById('composerModelLabel')!.textContent).toBe('GPT-5.6 Sol · High');

  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'First Sol High message';
  (w.document.getElementById('chatSend') as HTMLButtonElement).click();
  await settle();
  expect(live.sent[0]).toMatchObject({ sessionId: null, model: '5.6', reasoningEffort: 'high' });

  Object.assign(live.inputs[0]!, {
    state: 'sent',
    conversationId: established.conversationId,
    deliveredSessionId: established.id,
    deliveredAt,
    messageId: 'native-explicit-message'
  });
  notifySession();
  await settle(500);
  expect(authoritativeRead).toHaveBeenCalledWith(established.id, { limit: 1 });
  expect(w.document.getElementById('composerModelLabel')!.textContent).toBe('GPT-5.6 Sol · High');

  input.value = 'Second Sol High message';
  (w.document.getElementById('chatSend') as HTMLButtonElement).click();
  await settle();
  expect(live.sent[1]).toMatchObject({ sessionId: established.id, model: '5.6', reasoningEffort: 'high' });
});

it('does not bind a first-send session until the point read contains that exact conversation receipt', async () => {
  const established = summary([]);
  established.conversationId = 'chat-delayed-model-proof';
  delete established.selectedModel;
  const deliveredAt = T0 + 20_000;
  const authoritative = {
    ...established,
    selectedModel: { conversationId: established.conversationId!, model: '5.6', reasoningEffort: 'high' as const, observedAt: deliveredAt },
    browserModelIntent: { conversationId: established.conversationId!, mode: 'explicit' as const, confirmedAt: deliveredAt }
  };
  const { w, live, notifySession } = await boot([], false, [], [], { sessions: [established] });
  let pointSummary: SessionSummary = { ...established, conversationId: 'unrelated-conversation' };
  const pointRead = vi.fn(async () => ({ ok: true, data: {
    summary: pointSummary, events: [], total: 0, nextFrom: 0
  } }));
  (w as any).api.getSession = pointRead;

  const slider = w.document.querySelector<HTMLInputElement>('#composerPowerChoices input')!;
  // The observed Instant lane occupies position 0; Medium and High follow it.
  slider.value = '2';
  slider.dispatchEvent(new w.Event('input'));
  expect(w.document.getElementById('composerModelLabel')!.textContent).toBe('GPT-5.6 Sol · High');
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'First message awaiting model proof';
  (w.document.getElementById('chatSend') as HTMLButtonElement).click();
  await settle();
  expect(live.sent[0]).toMatchObject({ sessionId: null, model: '5.6', reasoningEffort: 'high' });

  Object.assign(live.inputs[0]!, {
    state: 'sent',
    conversationId: established.conversationId,
    deliveredSessionId: established.id,
    deliveredAt,
    messageId: 'native-delayed-model-proof',
    requiresAuthorization: true,
    sendAuthorizedAt: deliveredAt - 100
  });
  notifySession();
  await settle(500);
  expect(pointRead).toHaveBeenCalledWith(established.id, { limit: 1 });
  expect(w.document.querySelector<HTMLElement>(`#sessionList [data-id="${established.id}"]`)?.classList.contains('is-sel')).toBe(false);

  pointSummary = authoritative;
  notifySession();
  await settle(500);
  expect(w.document.querySelector<HTMLElement>(`#sessionList [data-id="${established.id}"]`)?.classList.contains('is-sel')).toBe(true);
  expect(w.document.getElementById('composerModelLabel')!.textContent).toBe('GPT-5.6 Sol · High');
});

it('keeps shipped Sol usable in an existing session when model discovery is unavailable', async () => {
  const explicit = summary([]);
  explicit.browserModelIntent = { conversationId: explicit.conversationId!, mode: 'native', confirmedAt: T0 - 1 };
  const { w, live } = await boot([], true, [], [], { sessions: [explicit] });
  const discover = vi.fn(async () => ({ ok: true, data: { state: 'unavailable', requestedAt: 1, observedAt: null, models: [] } }));
  (w as any).api.requestChatModels = discover;
  (w.document.getElementById('refreshComposerModels') as HTMLButtonElement).click();
  await settle();
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Keep this existing-session draft';
  (w.document.getElementById('chatSend') as HTMLButtonElement).click();
  await settle();
  expect(input.value).toBe('');
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({ sessionId: explicit.id, model: '5.6', reasoningEffort: 'high' });
  expect(discover).toHaveBeenCalledTimes(1); // Manual Reload only; shipped Sol no longer needs discovery admission on Send.
  expect(w.document.body.textContent).not.toContain('Model discovery could not confirm your selection');
});

it('hands a Copilot chat to ChatGPT with the explicitly selected GPT-6 High and the same Eve session', async () => {
  const copilot: SessionSummary = {
    ...summary([]), conversationId: 'copilot-12345678-1234-4234-8234-123456789abc',
    provider: { id: 'copilot', model: 'copilot', transport: 'gateway' }
  };
  delete copilot.selectedModel;
  const { w, live } = await boot([], true, [], [], {
    sessions: [copilot], models: [{ id: 'gpt-6', label: 'GPT-6', efforts: ['high'] }]
  });
  const api = (w as any).api;
  // Main owns the final privacy/consent fence; this test isolates renderer send intent.
  api.providerPreview = vi.fn(async () => ({ ok: false, error: 'Test preview handled by main' }));
  (w.document.querySelector('[data-provider="chatgpt"]') as HTMLButtonElement).click();
  const slider = w.document.querySelector<HTMLInputElement>('#composerPowerChoices input')!;
  for (let step = 0; step <= Number(slider.max); step++) {
    slider.value = String(step);
    slider.dispatchEvent(new w.Event('input'));
    if (w.document.getElementById('composerModelLabel')!.textContent === 'GPT-6 · High') break;
  }
  expect(w.document.getElementById('composerModelLabel')!.textContent).toBe('GPT-6 · High');
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Continue reviewing #plans in ChatGPT';
  (w.document.getElementById('chatSend') as HTMLButtonElement).click();
  await settle();
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({
    sessionId: copilot.id, text: 'Continue reviewing #plans in ChatGPT',
    model: 'gpt-6', reasoningEffort: 'high'
  });
  expect(live.sent[0]).not.toHaveProperty('provider');
  expect(live.sent[0]).not.toHaveProperty('conversationId');
});

it('holds a Copilot to ChatGPT handover if Plus has no confirmed native-default model', async () => {
  const copilot: SessionSummary = {
    ...summary([]), conversationId: 'copilot-12345678-1234-4234-8234-123456789abc',
    provider: { id: 'copilot', model: 'copilot', transport: 'gateway' }
  };
  delete copilot.selectedModel;
  const { w, live } = await boot([], true, [], [], { sessions: [copilot] });
  (w.document.querySelector('[data-provider="chatgpt"]') as HTMLButtonElement).click();
  (w.document.querySelector('#composerModelChoices button') as HTMLButtonElement).click();
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Do not silently use ChatGPT default';
  (w.document.getElementById('chatSend') as HTMLButtonElement).click();
  await settle();
  expect(live.sent).toHaveLength(0);
  expect(input.value).toBe('Do not silently use ChatGPT default');
  expect(w.document.body.textContent).toContain('Choose an available ChatGPT model and thinking effort');
});

it('cancelling Share a folder preserves the selected composer and creates no sidebar group', async () => {
  const { w } = await boot([], false);
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Keep this draft';
  (w as any).api.addProject = vi.fn(async () => ({ ok: true, data: null }));
  (w.document.getElementById('composerFolder') as HTMLButtonElement).click();
  await settle();
  expect(input.value).toBe('Keep this draft');
  expect(w.document.querySelector('.project-group')).toBeNull();
});

it('groups project chats and starts an empty composer with the selected project identity', async () => {
  const projects = [{ id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', name: 'Alpha', path: '/alpha', createdAt: 1 }, { id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff', name: 'Beta', path: '/beta', createdAt: 2 }];
  const { w, live, append } = await boot([], false, [], projects);
  const groups = w.document.querySelectorAll<HTMLDetailsElement>('.project-group');
  expect(groups).toHaveLength(2);
  expect(groups[0]!.querySelector('[data-id]')?.getAttribute('data-id')).toBe(summary([]).id);
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  const choose = (id: string) => (w.document.querySelector(`[data-new-project="${id}"]`) as HTMLButtonElement).click();
  choose(projects[0]!.id); input.value = 'Alpha draft';
  choose(projects[1]!.id); expect(input.value).toBe(''); input.value = 'Beta draft';
  (w.document.getElementById('newChat') as HTMLButtonElement).click();
  expect(input.value).toBe(''); input.value = 'Unfiled draft';
  choose(projects[0]!.id); expect(input.value).toBe(''); input.value = 'Alpha request';
  (w.document.getElementById('chatSend') as HTMLButtonElement).click();
  await settle();
  expect(live.sent[0]).toMatchObject({ sessionId: null, projectId: projects[0]!.id, text: 'Alpha request' });
  choose(projects[1]!.id); expect(input.value).toBe('');
  const beta = w.document.querySelector<HTMLDetailsElement>(`[data-project-id="${projects[1]!.id}"]`)!;
  beta.open = false; beta.dispatchEvent(new w.Event('toggle')); await append([]);
  expect(w.document.querySelector<HTMLDetailsElement>(`[data-project-id="${projects[1]!.id}"]`)!.open).toBe(false);
});

it('folds a whole Compact & Resume into one row that says the new chat opened', async () => {
  const { w } = await boot([
    { seq: 1, time: T0, source: 'app', kind: 'session_start', conversationId: 'chat-a', title: 'Loop under test' },
    toolCall(2, 'call-1'),
    ...compaction(3),
    toolCall(9, 'call-2')
  ]);
  const timeline = w.document.getElementById('timeline')!;

  const cards = timeline.querySelectorAll('details.compaction');
  expect(cards).toHaveLength(1);
  const card = cards[0]!;
  expect(card.className).toContain('tone-good');
  expect(card.querySelector('summary')!.textContent).toMatch(/^Compact & Resume:New chat opened at .* \(44 characters\)$/);
  expect(card.querySelectorAll('summary .step')).toHaveLength(0);

  // The rows the card replaces are gone from the list; nothing else is.
  expect(timeline.querySelector('.ev-handoff')).toBeNull();
  expect(timeline.textContent).not.toContain('[[CLF-');
  expect(timeline.querySelectorAll('.ev-turn_start, .ev-turn_end')).toHaveLength(0);
  expect(timeline.querySelectorAll('.ev-tool_call')).toHaveLength(2);
  // The card sits where the compaction happened, between the two calls.
  const order = [...timeline.children].map((row) => row.className);
  expect(order).toEqual(['ev ev-tool_call', 'ev ev-compaction', 'ev ev-tool_call']);

  // Everything is still there for whoever unfolds the card.
  card.toggleAttribute('open', true);
  expect(card.textContent).toContain('Brief request');
  expect(card.textContent).toContain('keep the loop running');
  expect(card.textContent).toContain('Handoff saved');
  expect(card.textContent).toContain('Bootstrap sent into the new chat');
});

it('starts in New Chat despite active history and selects only the exact acknowledged send', async () => {
  const established = summary([]);
  const deliveredAt = T0 + 30_000;
  const authoritative = {
    ...established,
    selectedModel: undefined,
    browserModelIntent: { conversationId: established.conversationId!, mode: 'native' as const, confirmedAt: deliveredAt }
  };
  const app = await boot([], false, [], [], { sessions: [established], nativeChatModelPreference: true });
  const { w, live } = app;
  (w as any).api.getSession = vi.fn(async () => ({ ok: true, data: { summary: authoritative, events: [], total: 0, nextFrom: 0 } }));
  expect(w.document.querySelector('#sessionList .is-sel')).toBeNull();
  await app.append([]);
  expect(w.document.querySelector('#sessionList .is-sel')).toBeNull();
  (w.document.getElementById('chatInput') as HTMLTextAreaElement).value = 'A new request';
  (w.document.getElementById('chatAutomation') as HTMLSelectElement).value = 'loop';
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  expect(live.sent[0]).toMatchObject({ sessionId: null, text: 'A new request', automation: 'loop', model: null, reasoningEffort: null });
  live.inputs[0] = { ...live.inputs[0]!, state: 'sent', conversationId: established.conversationId, deliveredSessionId: established.id,
    deliveredAt, messageId: 'native-active-history-opening' };
  await app.append([]);
  expect(w.document.querySelector('#sessionList .is-sel')?.getAttribute('data-id')).toBe(established.id);
});

it('selects an acknowledged New Chat while recording notifications keep arriving', async () => {
  const established = summary([]);
  const deliveredAt = T0 + 40_000;
  const authoritative = {
    ...established,
    selectedModel: undefined,
    browserModelIntent: { conversationId: established.conversationId!, mode: 'native' as const, confirmedAt: deliveredAt }
  };
  const app = await boot([], false, [], [], { sessions: [established], nativeChatModelPreference: true });
  const { w, live } = app;
  (w as any).api.getSession = vi.fn(async () => ({ ok: true, data: { summary: authoritative, events: [], total: 0, nextFrom: 0 } }));
  (w.document.getElementById('chatInput') as HTMLTextAreaElement).value = 'Streaming request';
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  expect(live.sent[0]).toMatchObject({ sessionId: null, model: null, reasoningEffort: null });
  live.inputs[0] = { ...live.inputs[0]!, state: 'sent', conversationId: established.conversationId, deliveredSessionId: established.id,
    deliveredAt, messageId: 'native-recording-opening' };
  const timer = setInterval(app.notifySession, 30);
  try {
    await vi.waitFor(() => expect(w.document.querySelector('#sessionList .is-sel')?.getAttribute('data-id')).toBe(established.id), { timeout: 2000 });
  } finally { clearInterval(timer); }
});

it.each(['composer', 'bubble'])('clears New Chat drafts and removes a delivery cancelled with %s', async (control) => {
  const app = await boot([], false);
  const { w, live } = app;
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Old attempt';
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  expect(w.document.getElementById('inputQueue')!.textContent).toContain('Old attempt');
  live.inputs[0] = { ...live.inputs[0]!, state: 'browser' };
  input.value = 'Discard this draft';
  w.document.getElementById('newChat')!.click();
  await app.append([]);
  expect(input.value).toBe('');
  expect(w.document.getElementById('inputQueue')!.textContent).toContain('Old attempt');
  expect(live.inputs[0]!.state).toBe('browser'); // Preserve ambiguous receipts; never retry them.
  const cancel = vi.fn(async (id: string) => { live.inputs = live.inputs.map(row => row.id === id ? { ...row, state: 'cancelled' as const, error: 'Not sent: this delivery was cancelled before Send was authorized.' } : row); return { ok: true, data: true }; });
  (w as any).api.cancelInput = cancel;
  expect(w.document.getElementById('chatSend')!.getAttribute('aria-label')).toBe('Cancel delivery');
  if (control === 'composer') w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true }));
  else (w.document.querySelector('#inputQueue [title="Cancel delivery"]') as HTMLButtonElement).click();
  await settle();
  expect(cancel).toHaveBeenCalledWith(live.inputs[0]!.id);
  expect(w.document.getElementById('inputQueue')!.textContent).not.toContain('Old attempt');
  input.value = 'Fresh attempt';
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  expect(w.document.getElementById('inputQueue')!.textContent).toContain('Fresh attempt');
  expect(w.document.getElementById('inputQueue')!.textContent).not.toContain('Old attempt');
});

it('cancels only the pending delivery the button showed, never one that appears during its refresh', async () => {
  // Upstream #2217, isolated half: the controls refresh between click and cancel can reorder
  // the queue. Cancelling whichever input is now first would withdraw a message the person
  // never saw offered for cancellation.
  const app = await boot([], true);
  const { w, live } = app;
  const original = (w as any).api.getSessionControls;
  // An idle chat: no turn for the empty-composer button to Stop.
  const controls = async (id: string) => {
    const reply = await original(id);
    return { ...reply, data: { ...reply.data, activeTurnId: null } };
  };
  (w as any).api.getSessionControls = controls;
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Shown request';
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  live.inputs[0] = { ...live.inputs[0]!, state: 'browser' };
  app.notifySession();
  await app.append([]);
  expect(w.document.getElementById('chatSend')!.getAttribute('aria-label')).toBe('Cancel delivery');
  const shown = live.inputs[0]!;
  const other = { ...shown, id: 'ffffffff-1111-4222-8333-444444444444', text: 'Unseen request', createdAt: shown.createdAt + 1 };
  let reordered = false;
  let reorderedDone: () => void = () => undefined;
  const reorderLanded = new Promise<void>(resolve => { reorderedDone = resolve; });
  (w as any).api.getSessionControls = async (id: string) => {
    if (!reordered) {
      reordered = true;
      live.inputs = [other, { ...shown, state: 'sent' as const, messageId: 'shown-native' }];
      // Let the queue refresh land while the click's controls read is still outstanding.
      await app.append([]);
      await vi.waitFor(() => expect(w.document.getElementById('inputQueue')!.textContent).toContain('Unseen request'), { timeout: 3000 });
      reorderedDone();
    }
    return controls(id);
  };
  const cancel = vi.fn(async () => ({ ok: true, data: true }));
  (w as any).api.cancelInput = cancel;
  input.value = '';
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true }));
  await reorderLanded;
  await settle();
  expect(cancel).not.toHaveBeenCalled();
  expect(w.document.getElementById('inputQueue')!.textContent).toContain('Unseen request');
});

it.each([false, true])('dismisses retired delivery errors in selected-chat=%s without resending', async selected => {
  const app = await boot([], selected);
  const { w, live } = app;
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  const submit = () => w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  input.value = 'Expired request'; submit(); await settle();
  live.inputs[0] = { ...live.inputs[0]!, state: 'cancelled', error: 'Delivery confirmation timed out. The message may already have reached ChatGPT.' };
  if (!selected) w.document.getElementById('newChat')!.click();
  await app.append([]);
  const queue = w.document.getElementById('inputQueue')!;
  expect(queue.textContent).toContain('Expired request');
  expect(queue.textContent).toContain('may already have reached ChatGPT');
  const retry = queue.querySelector<HTMLButtonElement>('[aria-label="Retry delivery"]')!;
  expect(retry.classList.contains('delivery-retry')).toBe(true);
  expect(retry.textContent).toBe('');
  expect(retry.querySelector('use')?.getAttribute('href')).toBe('#i-retry');
  expect(w.document.getElementById('chatSend')!.getAttribute('aria-label')).not.toBe('Cancel delivery');
  (queue.querySelector('[title="Dismiss delivery notice"]') as HTMLButtonElement).click();
  await app.append([]);
  expect(queue.textContent).not.toContain('Expired request');
  input.value = 'Fresh request'; submit(); await settle();
  expect(live.sent.at(-1)).toMatchObject({ text: 'Fresh request' });
  expect(queue.textContent).not.toContain('Expired request');
});

it('offers Force send for an unclaimed reboot timeout without replacing a newer draft or retrying an ambiguous claim', async () => {
  const { w, live, append } = await boot([]);
  const row: InputEntry = {
    id: 'dddddddd-eeee-4fff-8aaa-bbbbbbbbbbbb',
    sessionId: summary([]).id,
    text: 'Message stuck during reboot',
    mode: 'auto', dueAt: T0, model: null, reasoningEffort: null,
    state: 'failed', transportIntent: 'browser', owner: null, createdAt: T0,
    conversationId: 'chat-b', error: 'Not sent: the browser did not pick up this message within 60 seconds.'
  };
  live.inputs = [row];
  await append([]);
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Keep my newer draft';
  const api = (w as any).api;
  api.forceSendInput = vi.fn(async (id: string) => {
    expect(id).toBe(row.id);
    live.inputs[0] = { ...row, state: 'queued', forceBrowser: true, error: undefined };
    return { ok: true, data: live.inputs[0] };
  });
  const force = w.document.querySelector<HTMLButtonElement>('#inputQueue [aria-label="Force send"]');
  expect(force?.querySelector('use')?.getAttribute('href')).toBe('#i-send');
  const pending = force!.closest('.pending-message')!;
  expect(pending.classList.contains('has-delivery-retry')).toBe(true);
  expect(pending.querySelector('.pending-message-status')).not.toBeNull();
  // A failed pickup is definitively unclaimed: the live outbox UUID can be
  // force-sent after Main rechecks authority. The old renderer also rendered
  // Restore/Retry *on top of* Force Send at right:28px; never show both.
  const controls = pending.querySelector('.pending-message-actions')!;
  expect([...controls.children].map(button => button.getAttribute('aria-label'))).toEqual([
    'Force send', 'Dismiss delivery notice'
  ]);
  expect(pending.querySelector('[aria-label="Retry delivery"]')).toBeNull();
  expect(controls.querySelectorAll('button')).toHaveLength(2);
  force!.click();
  await settle();
  expect(api.forceSendInput).toHaveBeenCalledExactlyOnceWith(row.id);
  expect(live.sent).toHaveLength(0);
  expect(input.value).toBe('Keep my newer draft');
  live.inputs[0] = { ...row, state: 'browser', owner: 'claimed-document', offeredAt: T0, error: undefined };
  await append([]);
  expect(w.document.querySelector('#inputQueue [aria-label="Force send"]')).toBeNull();
});

it('uses a spaced action rail for pickup failures but never offers Force Send after an ambiguous browser claim', async () => {
  const app = await boot([]);
  const { w, live, append } = app;
  const row: InputEntry = {
    id: 'e1234567-1234-4234-8234-123456789abc',
    sessionId: summary([]).id, text: 'Unclaimed timeout', mode: 'auto', dueAt: T0,
    model: null, reasoningEffort: null, state: 'failed', transportIntent: 'browser',
    owner: null, createdAt: T0, conversationId: 'chat-b',
    error: 'Not sent: the browser did not pick up this message within 60 seconds.'
  };
  live.inputs = [row];
  await append([]);
  let rail = w.document.querySelector<HTMLElement>('#inputQueue .pending-message-actions')!;
  expect(rail.closest('.pending-message')?.classList.contains('is-delivery-error')).toBe(true);
  expect(rail.querySelectorAll('button')).toHaveLength(2);
  expect([...rail.querySelectorAll('button')].map(button => button.getAttribute('aria-label')))
    .toEqual(['Force send', 'Dismiss delivery notice']);

  live.inputs[0] = { ...row, state: 'cancelled', owner: 'claimed-browser', offeredAt: T0,
    error: 'Delivery confirmation timed out. The message may already have reached ChatGPT.' };
  await append([]);
  rail = w.document.querySelector<HTMLElement>('#inputQueue .pending-message-actions')!;
  expect([...rail.querySelectorAll('button')].map(button => button.getAttribute('aria-label')))
    .toEqual(['Retry delivery', 'Dismiss delivery notice']);
  expect(rail.querySelector('[aria-label="Force send"]')).toBeNull();
  const stylesheet = await fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'styles.css'), 'utf8');
  expect(stylesheet).toMatch(/\.pending-message-actions\s*\{[^}]*display:\s*inline-flex;[^}]*gap:\s*6px;/u);
  expect(stylesheet).toMatch(/\.pending-message\.is-delivery-error \.pending-message-actions\s*\{[^}]*position:\s*static;/u);
  expect(stylesheet).toMatch(/\.pending-message \.pending-message-actions \.dock-action\s*\{[^}]*position:\s*static;/u);
});

it('never offers the impossible Force Send action for a queued Copilot-to-ChatGPT opening', async () => {
  const copilot: SessionSummary = {
    ...summary([]), conversationId: 'copilot-12345678-1234-4234-8234-123456789abc',
    provider: { id: 'copilot', model: 'copilot', transport: 'gateway' }
  };
  const { w, live, append } = await boot([], true, [], [], { sessions: [copilot] });
  live.inputs = [{
    id: 'e1234567-1234-4234-8234-123456789abc', sessionId: copilot.id,
    text: 'Review #plans with me', mode: 'auto', dueAt: T0,
    model: 'gpt-6', reasoningEffort: 'high', state: 'queued', owner: null,
    createdAt: T0, conversationId: null
  }];
  await append([]);
  const queue = w.document.getElementById('inputQueue')!;
  expect(queue.textContent).toContain('Review #plans with me');
  expect(queue.querySelector('[aria-label="Force send"]')).toBeNull();
  expect(queue.querySelector('[aria-label="Cancel delivery"]')).not.toBeNull();
});

it('does not steal a newer New Chat draft when an older queued send is acknowledged', async () => {
  const app = await boot([], false);
  const { w, live } = app;
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'First request';
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  w.document.getElementById('newChat')!.click();
  input.value = 'Newer unsent draft';
  live.inputs[0] = { ...live.inputs[0]!, state: 'sent', conversationId: 'chat-b', deliveredSessionId: summary([]).id };
  await app.append([]);
  expect(w.document.querySelector('#sessionList .is-sel')).toBeNull();
  expect(input.value).toBe('Newer unsent draft');
  w.document.getElementById('newChat')!.click();
  input.value = '';
  await app.append([]);
  expect(w.document.querySelector('#sessionList .is-sel')).toBeNull();
});

it.each(['stopped', 'failed'] as const)('shows the exact summary turn %s instead of writing, then updates the same card on recovery', async outcome => {
  const [request, start, brief, end, handoff, resume] = compaction(2);
  const app = await boot([request!, start!, { ...brief!, final: false, state: 'streaming' } as SessionEvent]);
  const card = app.w.document.querySelector<HTMLDetailsElement>('details.compaction')!;
  const state = () => card.querySelector('summary .state')!.textContent;
  expect(state()).toBe('ChatGPT is writing the summary…');
  await app.append([{ ...end!, outcome, detail: outcome === 'failed' ? 'Provider request limit' : undefined } as SessionEvent]);
  expect(state()).toBe(outcome === 'stopped' ? 'Summary generation stopped' : 'Summary generation failed — Provider request limit');
  expect(card.className).toContain('tone-bad');
  await app.append([{ ...handoff!, seq: 9, time: T0 + 9000 }]);
  expect(state()).toContain('Summary saved');
  expect(card.className).toContain('tone-wait');
  await app.append([{ ...resume!, seq: 10, time: T0 + 10000 }]);
  expect(app.w.document.querySelector('details.compaction')).toBe(card);
  expect(state()).toContain('New chat opened');
  expect(card.className).toContain('tone-good');
});

it('keeps a stopped empty summary truthful without adopting another turn or its completed outcome', async () => {
  const [request, start, , end] = compaction(2);
  const app = await boot([request!, start!, { ...end!, outcome: 'stopped' } as SessionEvent]);
  await app.append([
    { seq: 10, time: T0 + 10000, source: 'extension', kind: 'turn_start', turnId: 'other' },
    { seq: 11, time: T0 + 11000, source: 'extension', kind: 'turn_end', turnId: 'other', outcome: 'completed' }
  ]);
  expect(app.w.document.querySelector('details.compaction summary .state')!.textContent).toBe('Summary generation stopped');
});

it('a committed resume supersedes an older abandonment on the same compaction', async () => {
  const [request, start, , end, , resume] = compaction(2);
  const app = await boot([request!, start!, { ...end!, outcome: 'failed' } as SessionEvent,
    { seq: 8, time: T0 + 8000, source: 'app', kind: 'note', continuation: TOKEN, message: text('Compact & Resume abandoned — earlier failure') }]);
  await app.append([{ ...resume!, seq: 9, time: T0 + 9000 }]);
  expect(app.w.document.querySelector('details.compaction summary .state')!.textContent).toContain('New chat opened');
});

it('does not infer compaction failure from a later tool call while the handoff is being saved', async () => {
  const [request, start, brief, end] = compaction(2);
  const { w, append } = await boot([
    { seq: 1, time: T0, source: 'app', kind: 'session_start', conversationId: 'chat-a', title: 'Loop under test' },
    request!,
    start!,
    brief!,
    end!
  ]);
  const timeline = w.document.getElementById('timeline')!;
  const state = () => timeline.querySelector('details.compaction summary .state')!.textContent;
  // Still the newest thing recorded: the summary is written, the app is saving it.
  expect(state()).toBe('Summary written — saving the handoff…');
  expect(timeline.querySelector('details.compaction')!.className).toContain('tone-wait');

  // A late call does not settle the continuation transaction.
  await append([toolCall(9, 'call-late')]);
  expect(state()).toBe('Summary written — saving the handoff…');
  expect(timeline.querySelector('details.compaction')!.className).toContain('tone-wait');
});

it('keeps one live compaction across refused source calls and unrelated old-turn commentary', async () => {
  const [request, start, brief, end, handoff, resume] = compaction(2);
  const app = await boot([request!, start!]);
  const card = app.w.document.querySelector<HTMLDetailsElement>('details.compaction')!;
  const state = () => card.querySelector('summary .state')!.textContent;
  const late = toolCall(4, 'late-source-call') as Extract<SessionEvent, { kind: 'tool_call' }>;
  late.call.outcome = 'tool_rejected';
  late.call.result = text('COMPACTION_IN_PROGRESS: no local tool was run.');
  await app.append([late, { seq: 5, time: T0 + 5000, source: 'extension', kind: 'assistant_message',
    messageId: 'old-commentary', turnId: 'old-turn', final: false, message: text('Still reading the old task.') }]);
  expect(state()).toBe('Summary requested — waiting for ChatGPT…');
  expect(card.className).toContain('tone-wait');
  expect(card.textContent).not.toContain('Still reading the old task.');
  expect(app.w.document.querySelector('.ev-assistant_message')!.textContent).toContain('Still reading the old task.');
  await app.append([{ ...brief!, seq: 6, time: T0 + 6000 }, { ...end!, seq: 7, time: T0 + 7000 }]);
  expect(state()).toBe('Summary written — saving the handoff…');
  expect(card.textContent).toContain('Goal: keep the loop running.');
  await app.append([{ ...handoff!, seq: 8, time: T0 + 8000 }, toolCall(9, 'late-recording')]);
  expect(state()).toContain('opening the new chat');
  await app.append([{ ...resume!, seq: 10, time: T0 + 10000 }]);
  expect(app.w.document.querySelector('details.compaction')).toBe(card);
  expect(app.w.document.querySelectorAll('details.compaction')).toHaveLength(1);
  expect(card.className).toContain('tone-good');
});

/**
 * The shape the live recorder actually writes. The brief request is typed by the app, so its
 * row carries no local turn id; the turn ChatGPT answers it in opens right after it. Folding by
 * the request's own turn id left the start, the brief, the end and the handoff loose under an
 * empty card — twenty rows for one compaction.
 */
it('folds the answer turn into the card when the request row has no turn id', async () => {
  const [request, start, brief, end, handoff, resume] = compaction(2) as [
    SessionEvent, SessionEvent, SessionEvent, SessionEvent, SessionEvent, SessionEvent
  ];
  delete (request as { turnId?: string }).turnId;
  const { w } = await boot([
    { seq: 1, time: T0, source: 'app', kind: 'session_start', conversationId: 'chat-a', title: 'Loop under test' },
    request,
    start,
    brief,
    end,
    handoff,
    { seq: 8, time: T0 + 8000, source: 'extension', kind: 'turn_start', turnId: 'turn-next' },
    resume
  ]);
  const timeline = w.document.getElementById('timeline')!;
  const order = [...timeline.children].map((row) => row.className);
  expect(order).toEqual(['ev ev-compaction']);
  expect(timeline.querySelector('details.compaction')!.className).toContain('tone-good');
});

it('says why a compaction died when the app abandoned it', async () => {
  const [request, start, brief, end] = compaction(2);
  const { w } = await boot([
    { seq: 1, time: T0, source: 'app', kind: 'session_start', conversationId: 'chat-a', title: 'Loop under test' },
    request!,
    start!,
    brief!,
    end!,
    {
      seq: 7,
      time: T0 + 7000,
      source: 'app',
      kind: 'note',
      continuation: TOKEN,
      message: text('Compact & Resume abandoned — the handover never landed and was given up on')
    },
    toolCall(8, 'call-after')
  ]);
  const timeline = w.document.getElementById('timeline')!;
  const card = timeline.querySelector('details.compaction')!;
  expect(card.className).toContain('tone-bad');
  expect(card.querySelector('summary .state')!.textContent).toBe('Failed — the handover never landed and was given up on');
  // The note is the card's, not a loose row of its own.
  expect(timeline.querySelectorAll('.ev-note')).toHaveLength(0);
  card.toggleAttribute('open', true);
  expect(card.textContent).toContain('abandoned');
});

// Ported from Chat On Steroids #1215 (d6fa758e, c720d8e0).
it('offers to open a new chat with the summary an abandoned compaction already saved', async () => {
  const [request, start, brief, end, handoff] = compaction(2);
  const abandoned = { seq: 9, time: T0 + 9000, source: 'app', kind: 'note', continuation: TOKEN,
    message: text('Compact & Resume abandoned — the new chat could not be opened') } as SessionEvent;
  const { w, live } = await boot([request!, start!, brief!, end!, handoff!, abandoned]);
  const card = w.document.querySelector<HTMLDetailsElement>('details.compaction')!;
  const reuse = card.querySelector<HTMLButtonElement>('.compaction-reuse')!;
  expect(reuse.textContent).toBe('Open a new chat with this summary');
  reuse.click();
  await vi.waitFor(() => expect(live.controlCalls).toContainEqual(
    expect.objectContaining({ action: `resume:${(handoff as Extract<SessionEvent, { kind: 'handoff' }>).handoffId}` })));
});

it('offers no summary reuse when the abandoned run never saved a summary', async () => {
  const [request, start, brief, end] = compaction(2);
  const abandoned = { seq: 9, time: T0 + 9000, source: 'app', kind: 'note', continuation: TOKEN,
    message: text('Compact & Resume abandoned — the summary was not written') } as SessionEvent;
  const { w } = await boot([request!, start!, brief!, end!, abandoned]);
  expect(w.document.querySelector('details.compaction')).not.toBeNull();
  expect(w.document.querySelector('.compaction-reuse')).toBeNull();
});

it('takes the summary reuse off an abandoned run once a later Compact & Resume started', async () => {
  const [request, start, brief, end, handoff] = compaction(2);
  const abandoned = { seq: 9, time: T0 + 9000, source: 'app', kind: 'note', continuation: TOKEN,
    message: text('Compact & Resume abandoned — cancelled') } as SessionEvent;
  const later = { seq: 10, time: T0 + 10000, source: 'extension', kind: 'user_message', messageId: 'm-later-bootstrap',
    message: text('[[CLF-RESUME:tok_fedcba9876543210]] Continue from this brief: keep the loop running.') } as SessionEvent;
  const { w } = await boot([request!, start!, brief!, end!, handoff!, abandoned, later]);
  expect(w.document.querySelectorAll('details.compaction')).toHaveLength(2);
  expect(w.document.querySelector('.compaction-reuse')).toBeNull();
});

it('offers no summary reuse once the new chat opened', async () => {
  const [request, start, brief, end, handoff, resume] = compaction(2);
  const { w } = await boot([request!, start!, brief!, end!, handoff!, resume!]);
  expect(w.document.querySelector('details.compaction')).not.toBeNull();
  expect(w.document.querySelector('.compaction-reuse')).toBeNull();
});

it('retains the open compaction disclosure and brief request while the summary streams and completes', async () => {
  const [request, start, original, , handoff, resume] = compaction(2);
  const brief = { ...original, origin: original!.seq, state: 'streaming', final: false } as Extract<SessionEvent, { kind: 'assistant_message' }>;
  const { w, append } = await boot([request!, start!, brief]);
  const card = w.document.querySelector<HTMLDetailsElement>('details.compaction')!;
  card.open = true;
  card.dispatchEvent(new w.Event('toggle'));
  const requestText = card.querySelector('.pre')!;
  const head = card.querySelector('summary')!;
  head.focus();
  for (let i = 0; i < 3; i++) {
    await append([{ ...brief, seq: 20 + i, message: text('# Brief\n\n' + 'More summary text. '.repeat(i + 2)), final: i === 2, state: i === 2 ? 'final' : 'streaming' }]);
    expect(w.document.querySelector('details.compaction')).toBe(card);
    expect(card.open).toBe(true);
    expect(card.querySelector('.pre')).toBe(requestText);
    expect(w.document.activeElement).toBe(head);
    expect(card.querySelector('.rich')!.textContent).toContain('More summary text.');
  }
  expect(card.querySelector('summary .state')!.textContent).toBe('Summary written — saving the handoff…');
  await append([{ ...handoff!, seq: 23 }, { ...resume!, seq: 24 }]);
  expect(w.document.querySelector('details.compaction')).toBe(card);
  expect(card.className).toContain('tone-good');
  card.open = false;
  card.dispatchEvent(new w.Event('toggle'));
  await append([toolCall(25, 'after-resume')]);
  expect(card.open).toBe(false);
});

it('keeps a streaming message anchor and its following tool group across canonical revisions', async () => {
  const message: Extract<SessionEvent, { kind: 'assistant_message' }> = { seq: 1, origin: 1, time: T0, source: 'extension',
    kind: 'assistant_message', messageId: 'live-message', message: text('Working'), state: 'streaming', final: false };
  const { w, append } = await boot([message, toolCall(2, 'live-tool'), toolCall(3, 'next-tool')]);
  const timeline = w.document.getElementById('timeline')!;
  const anchor = timeline.querySelector<HTMLElement>('.ev-assistant_message')!.dataset.timelineKey;
  const group = timeline.querySelector<HTMLDetailsElement>('.tool-group')!;
  group.open = true;
  group.dispatchEvent(new w.Event('toggle'));
  await append([{ ...message, seq: 4, message: text('Working on the next step') }]);
  expect(timeline.querySelector<HTMLElement>('.ev-assistant_message')!.dataset.timelineKey).toBe(anchor);
  expect(timeline.querySelector('.tool-group')).toBe(group);
  expect(group.open).toBe(true);
});

it('keeps an unfolded tool row as the same open node while the chat keeps appending', async () => {
  const { w, append } = await boot([
    { seq: 1, time: T0, source: 'app', kind: 'session_start', conversationId: 'chat-a', title: 'Loop under test' },
    toolCall(2, 'call-1')
  ]);
  const timeline = w.document.getElementById('timeline')!;
  const before = timeline.querySelector('.ev-tool_call details.tool') as HTMLDetailsElement;
  expect(before.open).toBe(false);
  before.open = true;
  before.dispatchEvent(new w.Event('toggle'));

  await append([toolCall(3, 'call-2'), toolCall(4, 'call-3')]);
  const rows = timeline.querySelectorAll('.ev-tool_call');
  expect(rows).toHaveLength(3);
  const after = rows[0]!.querySelector('details.tool') as HTMLDetailsElement;
  // Not rebuilt: the very node the user unfolded, still unfolded.
  expect(after).toBe(before);
  expect(after.open).toBe(true);
  const group = timeline.querySelector('details.tool-group') as HTMLDetailsElement;
  expect(group.open).toBe(true);
  group.open = false;
  group.dispatchEvent(new w.Event('toggle'));
  const detached: Node[] = [];
  const observer = new w.MutationObserver(records => records.forEach(record => detached.push(...record.removedNodes)));
  observer.observe(timeline, { childList: true, subtree: true });
  await append([toolCall(5, 'call-4')]);
  observer.disconnect();
  expect(detached.some(node => node === group || node === before || (node as Element).contains?.(before))).toBe(false);
  expect(timeline.querySelector('details.tool-group')).toBe(group);
  expect(group.open).toBe(false);
  expect(group.querySelector('summary')!.textContent).toBe('Read README.md');
  expect(group.querySelector('summary')!.title).toContain('4 actions');
});

it('keeps mixed tool and agent activity in one latest-action disclosure between authored messages', async () => {
  const { w, append } = await boot([
    { seq: 1, time: T0, source: 'extension', kind: 'progress', message: text('Checking the implementation') },
    toolCall(2, 'first'),
    { seq: 3, time: T0 + 3000, source: 'app', kind: 'agent_message', messageId: 'agent-update', from: 'worker-2', to: 'prime', delivery: 'delivered', message: text('Found the root cause') },
    toolCall(4, 'last')
  ]);
  const timeline = w.document.getElementById('timeline')!;
  const group = timeline.querySelector<HTMLDetailsElement>('.tool-group')!;
  expect(group.open).toBe(false);
  expect(group.querySelector('.activity-title')!.textContent).toBe('Read README.md');
  expect(group.querySelector('.agent-communication summary')!.textContent).toContain('Message from worker-2');
  expect(group.querySelector('.agent-avatar')).not.toBeNull();
  expect(group.querySelectorAll('.ev')).toHaveLength(3);
  await append([
    { seq: 5, time: T0 + 5000, source: 'extension', kind: 'progress', message: text('Now validating') },
    toolCall(6, 'next'), toolCall(7, 'next-2')
  ]);
  expect(timeline.querySelectorAll('.tool-group')).toHaveLength(2);
  expect(timeline.children[0]!.className).toContain('ev-progress');
});

it('controls the selected session without submitting another user message', async () => {
  const { w, live } = await boot([]);
  const mode = w.document.getElementById('chatAutomation') as HTMLSelectElement;
  mode.value = 'loop'; mode.dispatchEvent(new w.Event('change'));
  await settle();
  expect(live.controlCalls).toEqual([{ id: summary([]).id, action: 'loop' }]);
  expect(live.sent).toEqual([]);
  w.document.getElementById('compactSession')!.click(); await settle();
  expect(live.controlCalls.at(-1)).toEqual({ id: summary([]).id, action: 'compact' });
  expect((w.document.getElementById('compactSession') as HTMLButtonElement).disabled).toBe(true);
  expect((w.document.getElementById('cancelCompaction') as HTMLElement).hidden).toBe(false);
  w.document.getElementById('cancelCompaction')!.click(); await settle();
  expect(live.controlCalls.at(-1)).toEqual({ id: summary([]).id, action: 'cancel' });
  w.document.getElementById('newChat')!.click(); await settle();
  expect((w.document.getElementById('sessionControls') as HTMLElement).hidden).toBe(false);
});

it('refreshes a silent Working state and shows the stopped browser-recovery verdict', async () => {
  const { w } = await boot([]);
  const api = (w as any).api;
  const original = api.getSessionControls;
  const reads = vi.fn(async (id: string) => ({
    ok: true, data: { ...(await original(id)).data, repairStopped: true }
  }));
  api.getSessionControls = reads;
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 9000);
  try {
    await settle(1150);
    expect(reads).toHaveBeenCalledWith(summary([]).id);
    expect(w.document.getElementById('chatState')?.textContent).toContain('Recovery stopped');
    expect(w.document.getElementById('chatState')?.classList.contains('is-working')).toBe(false);
  } finally {
    clock.mockRestore();
  }
});

it('does not project a late timed-controls verdict into a newly selected chat', async () => {
  const { w } = await boot([]);
  const api = (w as any).api;
  let resolveControls: ((reply: any) => void) | null = null;
  api.getSessionControls = () => new Promise(resolve => { resolveControls = resolve; });
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 9000);
  try {
    await settle(1150);
    expect(resolveControls).not.toBeNull();
    w.document.getElementById('newChat')!.click();
    await settle();
    resolveControls!({ ok: true, data: { sessionId: summary([]).id, activeTurnId: 'held-turn',
      blocked: '', automation: 'off', objective: '', repairStopped: true } });
    await settle();
    expect(w.document.getElementById('chatState')?.textContent).not.toContain('Recovery stopped');
    expect(w.document.getElementById('sessionControlStatus')?.textContent).not.toContain('recovery stopped');
  } finally {
    clock.mockRestore();
  }
});

it('offers deliberate helper retry only for the selected source session', async () => {
  const sourceSessionId = summary([]).id;
  const { w, live } = await boot([], true, [
    { id: 'paused-selected', sourceSessionId },
    { id: 'paused-other', sourceSessionId: 'another-session' }
  ]);
  const queue = w.document.getElementById('inputQueue')!;
  expect(queue.textContent).toContain('Its old chat may still be running');
  expect(queue.querySelectorAll('button')).toHaveLength(1);
  expect(live.controlCalls).toEqual([]);
  (queue.querySelector('button') as HTMLButtonElement).click();
  await settle();
  expect(live.controlCalls).toEqual([{ id: sourceSessionId, action: 'retry:paused-selected' }]);
  expect(queue.querySelectorAll('button')).toHaveLength(0);
});

it('does not expose the retired End turn menu action', async () => {
  const { w, live } = await boot([]);
  expect(w.document.getElementById('releaseFinish')).toBeNull();
  expect(live.controlCalls).toEqual([]);
  expect(live.sent).toEqual([]);
});

it('updates an offered injection receipt in its existing transcript position', async () => {
  const message: SessionEvent = { seq: 1, time: T0, source: 'app', kind: 'user_message', messageId: 'input:receipt-test', message: text('Injected instruction'), inputDelivery: 'offered' };
  const app = await boot([message, toolCall(2, 'later-work')]);
  expect(app.w.document.querySelector('.input-receipt')?.getAttribute('aria-label')).toBe('Sent to the active turn · awaiting receipt');
  app.live.events[0] = { ...message, seq: 3, inputDelivery: 'confirmed' };
  await app.append([]);
  expect(app.w.document.querySelectorAll('.input-receipt')).toHaveLength(1);
  expect(app.w.document.querySelector('.input-receipt')?.getAttribute('aria-label')).toBe('Delivery confirmed');
});

it.each(['menu', 'send'])('queues an Astra finish message through %s using the existing staged queue', async action => {
  const app = await boot([]);
  const { w, live } = app;
  const api = (w as any).api;
  const original = api.getSessionControls;
  api.getSessionControls = async (id: string) => ({ ok: true, data: { ...(await original(id)).data, queueAtFinish: true, canInject: true } });
  await app.append([]);
  expect(w.document.getElementById('queueAtFinish')!.hidden).toBe(false);
  expect(w.document.getElementById('afterTurnLabel')!.textContent).toBe('Queue at Session finish');
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'The next stage';
  input.dispatchEvent(new w.Event('input'));
  if (action === 'menu') w.document.getElementById('queueAtFinish')!.click();
  else {
    (w.document.getElementById('sendMode') as HTMLSelectElement).value = 'after-turn';
    w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true }));
  }
  await settle();
  expect(live.sent.at(-1)).toMatchObject({ text: 'The next stage', mode: 'finish' });
});

it('shows injection only for an exact active turn, never merely recent chat activity', async () => {
  const { w, append } = await boot([toolCall(1, 'recent-call')]);
  const options = w.document.getElementById('sendOptions')!;
  expect(options.hidden).toBe(false);
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'An authored follow-up'; input.dispatchEvent(new w.Event('input'));
  expect(options.hidden).toBe(false);
  (w as any).api.getSessionControls = (id: string) => Promise.resolve({ ok: true, data: { sessionId: id, automation: 'off', activeTurnId: null, finishHeld: false, blocked: '', job: null } });
  await append([toolCall(2, 'more-recent-call')]);
  expect(options.hidden).toBe(true);
  expect((w.document.getElementById('sendMode') as HTMLSelectElement).value).toBe('auto');
});

it('shows Send directly before MCP, keeps After this turn selected, and changes the visible menu after MCP', async () => {
  const { w, append } = await boot([]);
  const api = (w as any).api;
  const original = api.getSessionControls;
  let tools = false;
  api.getSessionControls = async (id: string) => ({ ok: true, data: { ...(await original(id)).data,
    activeTurnId: 'plain-turn', canInject: tools, canSendDirectly: !tools, queueAtFinish: false } });
  await append([]);
  const options = w.document.getElementById('sendOptions')!;
  expect(options.hidden).toBe(false);
  expect(options.querySelector('[data-delivery="auto"]')!.textContent).toBe('Send directly');
  (options.querySelector('[data-delivery="after-turn"]') as HTMLButtonElement).click();
  await append([]);
  expect((w.document.getElementById('sendMode') as HTMLSelectElement).value).toBe('after-turn');
  tools = true;
  await append([toolCall(1, 'first-mcp-call')]);
  expect(options.querySelector('[data-delivery="auto"]')!.textContent).toBe('Inject now');
  expect((w.document.getElementById('sendMode') as HTMLSelectElement).value).toBe('after-turn');
});

it('shows elapsed work for the exact recorded turn without exposing lifecycle rows', async () => {
  const { w, append } = await boot([{ seq: 1, time: T0, source: 'extension', kind: 'turn_start', turnId: 'held-turn' }]);
  expect(w.document.getElementById('chatState')!.textContent).toMatch(/^Working for /);
  (w as any).api.getSessionControls = (id: string) => Promise.resolve({ ok: true, data: { sessionId: id, automation: 'off', activeTurnId: null, finishHeld: false, blocked: '', job: null } });
  await append([{ seq: 2, time: T0 + 65_000, source: 'extension', kind: 'turn_end', turnId: 'held-turn', outcome: 'completed' }]);
  expect(w.document.getElementById('chatState')!.textContent).toBe('Worked for 1m 5s');
});


it('stops directly from the empty composer without a second Stop menu action', async () => {
  const { w } = await boot([]);
  const stop = vi.fn(async () => ({ ok: true, data: {} }));
  (w as any).api.stopSessionTurn = stop;
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  const send = w.document.getElementById('chatSend') as HTMLButtonElement;
  expect(send.getAttribute('aria-label')).toBe('Stop turn');
  input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await settle(); expect(stop).not.toHaveBeenCalled();
  input.value = 'Keep this draft'; input.dispatchEvent(new w.Event('input'));
  expect(send.getAttribute('aria-label')).toBe('Send message');
  expect(w.document.getElementById('sendOptions')!.hidden).toBe(false);
  expect(w.document.getElementById('stopTurnAction')).toBeNull();
  input.value = ''; input.dispatchEvent(new w.Event('input'));
  expect(w.document.getElementById('sendOptions')!.hidden).toBe(false);
  send.click();
  await settle();
  expect(stop).toHaveBeenCalledWith('2026-09-02-test0001', 'held-turn');
  expect(input.value).toBe('');
});

it('shows Stop immediately for a queued first send, switches to Send for a new draft, and cancels through the same button', async () => {
  const { w, live } = await boot([], false);
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  const send = w.document.getElementById('chatSend') as HTMLButtonElement;
  const form = w.document.getElementById('composer')!;
  input.value = 'First request';
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  expect(send.dataset.action).toBe('stop');
  expect(send.disabled).toBe(false);
  await settle();
  expect(send.dataset.action).toBe('stop');
  expect(w.document.querySelector('#inputQueue button')?.textContent).not.toBe('Cancel');
  input.value = 'Second request'; input.dispatchEvent(new w.Event('input'));
  expect(send.dataset.action).toBe('send');
  input.value = ''; input.dispatchEvent(new w.Event('input'));
  expect(send.dataset.action).toBe('stop');
  const cancel = vi.fn(async (id: string) => { live.inputs = live.inputs.map(row => row.id === id ? { ...row, state: 'cancelled' } : row); return { ok: true, data: true }; });
  (w as any).api.cancelInput = cancel;
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  expect(cancel).toHaveBeenCalledWith(live.sent[0]!.id);
  expect(send.dataset.action).toBe('send');
});

it('opens the saved task editor from the Goal dock and still closes it on outside clicks', async () => {
  const { w } = await boot([]);
  (w.document.querySelector('#automationSwitch [data-mode="goal"]') as HTMLButtonElement).click();
  await settle();
  const menu = w.document.getElementById('composerSettings') as HTMLDetailsElement;
  const objective = w.document.getElementById('sessionObjective') as HTMLTextAreaElement;
  const edit = w.document.querySelector('#activeGoalRow button[aria-label="Edit task"]') as HTMLButtonElement;
  expect(edit).not.toBeNull();
  menu.open = false;
  edit.click();
  expect(menu.open).toBe(true);
  expect(w.document.activeElement).toBe(objective);
  w.document.body.click();
  expect(menu.open).toBe(false);
  await settle();
});

it('retains the New Chat objective through Goal, Off and Goal toggles', async () => {
  const { w } = await boot([], false);
  const objective = w.document.getElementById('sessionObjective') as HTMLTextAreaElement;
  objective.value = 'Build and verify the requested feature';
  objective.dispatchEvent(new w.Event('input'));
  for (const mode of ['goal', 'off', 'goal']) {
    (w.document.querySelector(`#automationSwitch [data-mode="${mode}"]`) as HTMLButtonElement).click();
    await settle();
    expect(objective.value).toBe('Build and verify the requested feature');
    expect(objective.hidden).toBe(mode === 'off');
    expect(w.document.getElementById('saveSessionObjective')!.hidden).toBe(mode === 'off');
    expect((w.document.getElementById('chatAutomation') as HTMLSelectElement).value).toBe(mode);
  }
  expect(w.document.getElementById('clearSessionObjective')).toBeNull();
  expect(w.document.getElementById('showHandoff')).toBeNull();
});

it('keeps editable stages and sends the original request with the full workflow exactly once', async () => {
  const { w, live } = await boot([], false);
  const api = (w as any).api;
  (await api.getState()).data.config.ui.finishTool = true;
  api.draftTaskPlan = vi.fn(async () => ({ ok: true, data: ['Build foundation', 'Verify it'] }));
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Build the whole task';
  input.dispatchEvent(new w.Event('input'));
  w.document.getElementById('createPlan')!.click();
  await settle();
  expect(live.sent).toHaveLength(0);
  expect(w.document.getElementById('taskPlanPreview')!.textContent).not.toMatch(/Start plan|Review stages/);
  const edit = w.document.querySelector<HTMLButtonElement>('[aria-label="Edit stage 1"]')!;
  edit.click();
  const stage = w.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit stage 1"]')!;
  stage.value = 'Build the edited foundation'; stage.dispatchEvent(new w.Event('input'));
  expect(w.document.getElementById('chatSend')!.getAttribute('aria-label')).toBe('Start full plan');
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true }));
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true }));
  await settle();
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({ text: 'Build the edited foundation', stages: ['Verify it'], objective: 'Build the whole task' });
  expect(w.document.getElementById('taskPlanPreview')!.hidden).toBe(true);
  expect(w.document.getElementById('finishQueue')!.hidden).toBe(false);
  expect(w.document.getElementById('finishQueue')!.textContent).toContain('Verify it');
  expect(w.document.querySelector('[aria-label="Plan stage · waiting for the first message to be sent"]')).not.toBeNull();
});

it.each([true, false])('hands plan presentation to queued stages while sending and restores a rejected draft (accepted=%s)', async accepted => {
  const { w, live, append } = await boot([], false);
  const api = (w as any).api;
  const stages = ['Define the build', 'Assign first worker', 'Assign second worker', 'Integrate', 'Verify', 'Acceptance'];
  api.draftTaskPlan = vi.fn(async () => ({ ok: true, data: stages }));
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Build the whole task'; input.dispatchEvent(new w.Event('input'));
  w.document.getElementById('createPlan')!.click();
  await settle();
  const preview = w.document.getElementById('taskPlanPreview')!;
  expect(preview.hidden).toBe(false);
  expect(preview.querySelectorAll('.plan-stage')).toHaveLength(6);
  let finish!: (result: unknown) => void;
  let first!: InputEntry;
  api.sendInput = vi.fn((args: InputArgs) => {
    live.sent.push(args);
    first = { ...args, state: 'queued', owner: null, createdAt: Date.now(), conversationId: 'chat-b' };
    // An outbox observation can arrive before the original send IPC response. Its
    // checkpoint projection must not coexist with the editable six-stage draft.
    live.inputs = [first];
    return new Promise(resolve => { finish = resolve; });
  });
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true }));
  await append([]);
  expect(preview.hidden).toBe(true);
  expect(preview.querySelectorAll('.plan-stage')).toHaveLength(0);
  expect(w.document.querySelectorAll('#finishQueue .queued-input')).toHaveLength(5);
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({ text: stages[0], stages: stages.slice(1) });
  if (!accepted) live.inputs = [];
  finish(accepted ? { ok: true, data: first } : { ok: false, error: 'Fixture send rejected' });
  await settle();
  expect(preview.hidden).toBe(accepted);
  expect(preview.querySelectorAll('.plan-stage')).toHaveLength(accepted ? 0 : 6);
  if (!accepted) expect(input.value).toBe('Build the whole task');
});

it.each(['delivery', 'model', 'refresh-failed', 'enqueue-failed'])('retries the durable full plan without pasting stage one (%s)', async failure => {
  const { w, live, append } = await boot([], false);
  const api = (w as any).api;
  const original: InputEntry = { id: 'failed-plan', sessionId: null, projectId: null, text: 'Implement everything',
    objective: 'Original complete request', stages: ['Verify gameplay', 'Verify voice', 'Final review'], automation: 'off',
    model: failure === 'refresh-failed' ? 'gpt-6-experimental' : 'gpt-5.6-sol', reasoningEffort: 'high', mode: 'auto', dueAt: 1, createdAt: Date.now(), state: 'failed',
    owner: 'old-page', conversationId: null, error: failure === 'model' || failure === 'refresh-failed'
      ? 'Requested model or reasoning could not be confirmed' : 'Delivery failed' };
  live.inputs = [original]; await append([]);
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'An independent draft'; input.dispatchEvent(new w.Event('input'));
  api.requestChatModels = vi.fn(async () => ({ ok: true, data: failure === 'refresh-failed'
    ? { state: 'unavailable', models: [], error: 'Unavailable' }
    : { state: 'ready', models: [{ id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', efforts: ['high'] }] } }));
  if (failure === 'enqueue-failed') api.sendInput = vi.fn(async () => ({ ok: false, error: 'Connection failed' }));
  const retry = w.document.querySelector<HTMLButtonElement>('[aria-label="Retry delivery"]')!;
  retry.click(); retry.click(); await settle(); await append([]);
  expect(input.value).toBe('An independent draft');
  if (failure === 'refresh-failed' || failure === 'enqueue-failed') {
    expect(live.sent).toHaveLength(0);
    expect(w.document.querySelector('[aria-label="Retry delivery"]')).not.toBeNull();
    expect(live.inputs[0]!.stages).toEqual(original.stages);
    expect(w.localStorage.getItem('dismissed-input-notices') ?? '').not.toContain(original.id);
  } else {
    expect(live.sent).toHaveLength(1);
    expect(live.sent[0]).toMatchObject({ text: original.text, objective: original.objective, stages: original.stages,
      automation: 'off', model: '5.6', reasoningEffort: 'high', mode: 'auto' });
    expect(live.sent[0]!.id).not.toBe(original.id);
    expect(live.sent[0]).not.toHaveProperty('owner');
    expect(w.document.querySelectorAll('#finishQueue .queued-input')).toHaveLength(3);
  }
  expect(api.requestChatModels).toHaveBeenCalledTimes(failure === 'refresh-failed' ? 1 : 0);
});

it('disables empty task actions and confirms saving without the old helper sentence', async () => {
  const { w } = await boot([], false);
  const save = w.document.getElementById('saveSessionObjective') as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  const plan = w.document.getElementById('createPlan') as HTMLButtonElement;
  plan.click();
  expect(w.document.activeElement?.id).toBe('chatInput');
  expect((w.document.getElementById('chatInput') as HTMLTextAreaElement).placeholder).toContain('plan');
  expect(w.document.getElementById('chatSend')!.title).toBe('Click to generate plan');
  expect(w.document.getElementById('chatSend')!.getAttribute('aria-label')).toBe('Generate plan');
  expect(plan.getAttribute('aria-pressed')).toBe('true');
  plan.click();
  expect(plan.getAttribute('aria-pressed')).toBe('false');
  expect((w.document.getElementById('chatInput') as HTMLTextAreaElement).placeholder).toBe('Ask anything…');
  expect(w.document.getElementById('chatSend')!.title).toBe('');
  const objective = w.document.getElementById('sessionObjective') as HTMLTextAreaElement;
  objective.value = 'Implement and verify'; objective.dispatchEvent(new w.Event('input'));
  expect(save.disabled).toBe(false); save.click(); await settle();
  expect(save.textContent).toContain('Saved'); expect(save.disabled).toBe(true);
  expect(w.document.getElementById('sessionControlStatus')!.textContent).toBe('');
  objective.value += ' everything'; objective.dispatchEvent(new w.Event('input'));
  expect(save.disabled).toBe(false); expect(save.textContent).not.toContain('Saved');
});


it('omits the selected worker identity but retains a different sender', async () => {
  const events: SessionEvent[] = [
    { seq: 1, time: T0, source: 'extension', kind: 'assistant_message', agent: 'worker-2', message: text('Own reply'), final: true },
    { seq: 2, time: T0 + 1, source: 'extension', kind: 'assistant_message', agent: 'worker-3', message: text('Other reply'), final: true }
  ];
  const { w } = await boot(events, true, [], [], { origin: { kind: 'worker', agentId: 'worker-2', fromSessionId: 'parent', task: 'Audit' } });
  const labels = [...w.document.querySelectorAll('.ev-body > .chip')].map(el => el.textContent);
  expect(labels).toEqual(['worker-3']);
  expect(w.document.querySelector('.timeline')?.textContent ?? w.document.body.textContent).toContain('Own reply');
});

it('names Copilot as the actual provider for messages and a provider-neutral failure', async () => {
  const provider = { id: 'copilot' as const, model: 'copilot' };
  const events: SessionEvent[] = [
    { seq: 1, time: T0, source: 'app', kind: 'user_message',
      message: text('Start the EVE-Al run'), provider },
    { seq: 2, time: T0 + 1, source: 'app', kind: 'assistant_message',
      message: text('Checking the instructions'), provider, final: true },
    { seq: 3, time: T0 + 2, source: 'app', kind: 'chat_error',
      message: text('Microsoft Copilot daily limit reached') }
  ];
  const { w } = await boot(events);
  expect(w.document.querySelector('.ev-user_message .provider-tag')?.textContent).toContain('to Microsoft Copilot · copilot');
  expect(w.document.querySelector('.ev-assistant_message .said > b')?.textContent).toBe('Microsoft Copilot · copilot');
  expect(w.document.querySelector('.chat-error-notice strong')?.textContent).toBe('AI provider reported a problem');
  expect(w.document.querySelector('.chat-error-notice')?.textContent).toContain('Microsoft Copilot daily limit reached');
  expect(w.document.querySelector('.chat-error-notice')?.textContent).not.toContain('ChatGPT reported a problem');
});

it('docks recent app repair progress without hiding authored lookalikes', async () => {
  const events: SessionEvent[] = [
    { seq: 1, time: Date.now(), source: 'app', kind: 'progress', progressId: 'browser-repair:test', message: text('Restored the browser connection') },
    { seq: 2, time: Date.now(), source: 'extension', kind: 'assistant_message', message: text('Reopened chat to recover a missing browser tab.'), final: true }
  ];
  const { w } = await boot(events);
  expect(w.document.getElementById('recoveryStatus')!.hidden).toBe(false);
  expect(w.document.getElementById('recoveryStatus')!.textContent).toContain('Restored the browser connection');
  expect(w.document.querySelectorAll('.ev-progress')).toHaveLength(0);
  expect(w.document.querySelector('.ev-assistant_message')!.textContent).toContain('Reopened chat');
  w.document.getElementById('newChat')!.click();
  expect(w.document.getElementById('recoveryStatus')!.hidden).toBe(true);
});

it('keeps historical repair details in developer mode without reviving a status', async () => {
  const { w } = await boot([{ seq: 1, time: T0, source: 'app', kind: 'progress', progressId: 'browser-repair:old', message: text('Historical repair') }], true, [], [], { developerMode: true });
  expect(w.document.getElementById('recoveryStatus')!.hidden).toBe(true);
  expect(w.document.querySelector('.ev-progress')!.textContent).toContain('Historical repair');
});

it('keeps accepted pending-send Stop while the durable queue refresh is still in flight', async () => {
  const { w } = await boot([], false);
  const api = (w as any).api;
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  const send = w.document.getElementById('chatSend') as HTMLButtonElement;
  const form = w.document.getElementById('composer')!;
  const listings: Array<(value: any) => void> = [];
  api.listInputs = () => new Promise(resolve => listings.push(resolve));
  api.sendInput = async (value: InputArgs) => ({ ok: true, data: { ...value, state: 'queued', owner: null, createdAt: Date.now(), conversationId: null } });
  input.value = 'First request';
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  expect(send.dataset.action).toBe('stop');
  await settle();
  expect(send.dataset.action).toBe('stop');
  listings[0]!({ ok: true, data: [] });
  await settle();
  expect(send.dataset.action).toBe('stop');
});

it('dismisses only the displayed recovery revision and reveals a changed status or new incident', async () => {
  const time = Date.now();
  const repair: SessionEvent = { seq: 1, time, source: 'app', kind: 'progress', progressId: 'browser-repair:dismiss', message: text('Reloaded chat to recover an unresponsive open turn.') };
  const { w, append, live } = await boot([repair], true, [], [], { developerMode: true });
  const status = w.document.getElementById('recoveryStatus')!;
  const dismiss = () => (status.querySelector('[aria-label="Dismiss recovery notice"]') as HTMLButtonElement).click();
  expect(status.hidden).toBe(false); dismiss(); expect(status.hidden).toBe(true);
  expect(live.events).toEqual([repair]);
  expect(w.document.querySelector('.ev-progress')?.textContent).toContain('Reloaded chat');
  await append([]); expect(status.hidden).toBe(true);
  await append([{ ...repair, seq: 2, message: text('The browser connection is restored.') }]);
  expect(status.hidden).toBe(false); expect(status.textContent).toContain('connection is restored');
  dismiss(); await append([]); expect(status.hidden).toBe(true);
  await append([{ ...repair, seq: 3, progressId: 'browser-repair:new' }]);
  expect(status.hidden).toBe(false);
  expect((w.document.getElementById('chatInput') as HTMLTextAreaElement).disabled).toBe(false);
});

it('blocks an empty stage, deletes it explicitly, and hides the whole dock in settings', async () => {
  const { w, live } = await boot([], false);
  const api = (w as any).api;
  (await api.getState()).data.config.ui.finishTool = true;
  api.draftTaskPlan = vi.fn(async () => ({ ok: true, data: ['Write poem', 'Verify lines'] }));
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Rain poem'; input.dispatchEvent(new w.Event('input'));
  w.document.getElementById('createPlan')!.click(); await settle();
  const stage = w.document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit stage 1"]')!;
  stage.value = ''; stage.dispatchEvent(new w.Event('input'));
  expect(stage.getAttribute('aria-invalid')).toBe('true');
  expect((w.document.getElementById('chatSend') as HTMLButtonElement).disabled).toBe(true);
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true }));
  await settle(); expect(live.sent).toHaveLength(0);
  w.document.querySelector<HTMLButtonElement>('[aria-label="Delete stage 1"]')!.click();
  expect(w.document.querySelectorAll('.plan-stage')).toHaveLength(1);
  expect((w.document.getElementById('chatSend') as HTMLButtonElement).disabled).toBe(false);
  const chat = await import('../src/renderer/chat.js');
  chat.openChatView('settings');
  expect(w.document.getElementById('composerDock')!.hidden).toBe(true);
  chat.openChatView('timeline');
  expect(w.document.getElementById('composerDock')!.hidden).toBe(false);
  expect(w.document.querySelectorAll('.plan-stage')).toHaveLength(1);
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true }));
  await settle(); expect(live.sent[0]).toMatchObject({ text: 'Verify lines', stages: [] });
});

it('cancels pending planning without replacing the draft with a late result', async () => {
  const { w, live, progress } = await boot([], false);
  const api = (w as any).api;
  api.cancelTaskRequest = vi.fn(async () => ({ ok: true, data: true }));
  (await api.getState()).data.config.ui.finishTool = true;
  let finish!: (value: unknown) => void;
  api.draftTaskPlan = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Keep this draft';
  const plan = w.document.getElementById('createPlan') as HTMLButtonElement;
  plan.click(); await settle();
  const requestId = api.draftTaskPlan.mock.calls[0][2];
  expect(plan.getAttribute('aria-pressed')).toBe('true');
  plan.click();
  expect(api.cancelTaskRequest).toHaveBeenCalledWith(requestId);
  progress({ requestId, phase: 'generating', text: 'Stale cancelled plan' });
  expect(w.document.getElementById('taskPlanPreview')!.textContent).not.toContain('Stale cancelled plan');
  finish({ ok: true, data: ['First', 'Second'] }); await settle();
  expect(input.value).toBe('Keep this draft');
  expect(plan.getAttribute('aria-pressed')).toBe('false');
  expect(w.document.getElementById('taskPlanPreview')!.hidden).toBe(true);
  expect(live.sent).toHaveLength(0);
});

it('keeps completed stages after clearing or replacing the composer until explicitly deleted', async () => {
  const { w, live } = await boot([], false);
  const api = (w as any).api;
  api.draftTaskPlan = vi.fn(async () => ({ ok: true, data: ['Build foundation', 'Verify it'] }));
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Build the whole task'; input.dispatchEvent(new w.Event('input'));
  w.document.getElementById('createPlan')!.click(); await settle();
  for (const replacement of ['', 'Unrelated next message', '']) {
    input.value = replacement; input.dispatchEvent(new w.Event('input'));
    expect(w.document.querySelectorAll('.plan-stage')).toHaveLength(2);
    expect(w.document.getElementById('taskPlanPreview')!.textContent).toContain('Verify it');
  }
  expect(live.sent).toHaveLength(0);
  w.document.querySelector<HTMLButtonElement>('[aria-label="Delete stage 1"]')!.click();
  expect(w.document.querySelectorAll('.plan-stage')).toHaveLength(1);
  w.document.querySelector<HTMLButtonElement>('[aria-label="Delete stage 1"]')!.click();
  expect(w.document.getElementById('taskPlanPreview')!.hidden).toBe(true);
});

it('queues every generated stage in an existing session without Send and preserves them after clearing the composer', async () => {
  const { w, live } = await boot([]);
  const api = (w as any).api;
  api.draftTaskPlan = vi.fn(async () => ({ ok: true, data: ['Build foundation', 'Verify it'] }));
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Build the whole task'; input.dispatchEvent(new w.Event('input'));
  w.document.getElementById('createPlan')!.click(); await settle();
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({ sessionId: summary([]).id, text: 'Build foundation', stages: ['Verify it'], mode: 'finish', model: null, reasoningEffort: null });
  expect(input.value).toBe('Build the whole task');
  input.value = ''; input.dispatchEvent(new w.Event('input'));
  expect(w.document.querySelectorAll('#finishQueue .queued-input')).toHaveLength(2);
  expect(w.document.querySelectorAll('[aria-label="Remove queued task"]')).toHaveLength(2);
  expect(w.document.getElementById('taskPlanPreview')!.hidden).toBe(true);
  api.cancelInput = vi.fn(async (id: string) => { live.inputs = live.inputs.filter(row => row.id !== id); return { ok: true, data: true }; });
  w.document.querySelector<HTMLButtonElement>('[aria-label="Remove queued task"]')!.click(); await settle();
  expect(w.document.querySelectorAll('#finishQueue .queued-input')).toHaveLength(1);
  expect(w.document.getElementById('finishQueue')!.textContent).toContain('Verify it');
  expect(live.sent).toHaveLength(1);
});

it('retries a materialized finish checkpoint without recreating its already independent siblings', async () => {
  const { w, live, append } = await boot([]);
  live.inputs = [{ id: 'failed-first-checkpoint', sessionId: summary([]).id, text: 'Retry just this checkpoint', stages: ['Deleted sibling'],
    stagesApplied: true, mode: 'finish', dueAt: 0, model: null, reasoningEffort: null, state: 'failed', owner: null,
    createdAt: 0, conversationId: 'chat-b', error: 'Provider rejected opted-in after-turn delivery' }];
  await append([]);
  w.document.querySelector<HTMLButtonElement>('[aria-label="Retry delivery"]')!.click(); await settle();
  expect((w.document.getElementById('chatInput') as HTMLTextAreaElement).value).toBe('Retry just this checkpoint');
  expect(live.sent).toHaveLength(0);
  expect(w.document.getElementById('finishQueue')!.hidden).toBe(true);
});

it('retains a rejected queue admission independently of composer edits and retries as finish only', async () => {
  const { w, live } = await boot([]);
  const api = (w as any).api, send = api.sendInput;
  let reject!: (value: unknown) => void;
  api.sendInput = vi.fn(() => new Promise(resolve => { reject = resolve; }));
  api.draftTaskPlan = vi.fn(async () => ({ ok: true, data: ['First checkpoint', 'Last checkpoint'] }));
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Plan the remaining checks';
  w.document.getElementById('createPlan')!.click(); await settle();
  input.value = ''; input.dispatchEvent(new w.Event('input'));
  reject({ ok: false, error: 'Queue full' }); await settle();
  expect(w.document.querySelectorAll('.plan-stage')).toHaveLength(2);
  expect(w.document.getElementById('chatSend')!.getAttribute('aria-label')).toBe('Queue plan at Session finish');
  api.sendInput = send;
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true })); await settle();
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({ mode: 'finish', text: 'First checkpoint', stages: ['Last checkpoint'] });
  expect(w.document.querySelectorAll('#finishQueue .queued-input')).toHaveLength(2);
  expect(input.value).toBe('');
});

it('sends a retained new-chat plan with its captured request after the composer is cleared', async () => {
  const { w, live } = await boot([], false);
  (w as any).api.draftTaskPlan = vi.fn(async () => ({ ok: true, data: ['Build foundation', 'Verify it'] }));
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Original objective';
  w.document.getElementById('createPlan')!.click(); await settle();
  input.value = ''; input.dispatchEvent(new w.Event('input'));
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true })); await settle();
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({ objective: 'Original objective', text: 'Build foundation', stages: ['Verify it'] });
});

it('clearing the complete planner task cancels generation and restores Create plan', async () => {
  const { w, live } = await boot([], false);
  const api = (w as any).api;
  (await api.getState()).data.config.ui.finishTool = true;
  let finish!: (value: unknown) => void;
  api.draftTaskPlan = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  api.cancelTaskRequest = vi.fn(async () => ({ ok: true, data: true }));
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Write a poem'; w.document.getElementById('createPlan')!.click(); await settle();
  input.value = ''; input.dispatchEvent(new w.Event('input'));
  expect(api.cancelTaskRequest).toHaveBeenCalled();
  expect(w.document.getElementById('createPlan')!.getAttribute('aria-pressed')).toBe('false');
  expect(w.document.getElementById('createPlan')!.textContent).toBe('Create plan');
  finish({ ok: true, data: ['Old stage', 'Old check'] }); await settle();
  expect(live.sent).toHaveLength(0);
  expect(w.document.querySelectorAll('.plan-stage')).toHaveLength(0);
});

it('routes an armed empty-composer plan through the planner and paints only its live progress', async () => {
  const { w, live, progress } = await boot([], false);
  const api = (w as any).api;
  (await api.getState()).data.config.ui.finishTool = true;
  let finish!: (value: unknown) => void;
  api.draftTaskPlan = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  w.document.getElementById('createPlan')!.click();
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Create an SVG cat';
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true }));
  await settle();
  expect(live.sent).toHaveLength(0);
  expect(api.draftTaskPlan.mock.calls[0][0]).toBe('Create an SVG cat');
  const requestId = api.draftTaskPlan.mock.calls[0][2];
  progress({ requestId: 'another-request', phase: 'generating', text: 'Wrong work' });
  expect(w.document.getElementById('taskPlanPreview')!.textContent).not.toContain('Wrong work');
  progress({ requestId, phase: 'generating', text: 'Design the SVG paths' });
  expect(w.document.getElementById('taskPlanPreview')!.textContent).toContain('Design the SVG paths');
  progress({ requestId, phase: 'retrying', text: '', attempt: 2, retryAt: Date.now() + 30000, error: 'rate_limited' });
  expect(w.document.getElementById('taskPlanPreview')!.textContent).toContain('Provider busy · retry 2');
  expect(w.document.getElementById('createPlan')!.getAttribute('aria-busy')).toBe('true');
  finish({ ok: true, data: ['Write SVG paths', 'Validate the SVG'] }); await settle();
  expect(live.sent).toHaveLength(0);
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true }));
  await settle();
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({ text: 'Write SVG paths', stages: ['Validate the SVG'] });
});

it('keeps actual-turn Stop through two authored sends and stops only the captured active turn', async () => {
  const { w, live } = await boot([]);
  const api = (w as any).api;
  const stop = vi.fn(async () => ({ ok: true, data: {} }));
  api.stopSessionTurn = stop;
  const cancel = vi.fn(async () => ({ ok: true, data: true }));
  api.cancelInput = cancel;
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  const send = w.document.getElementById('chatSend') as HTMLButtonElement;
  const form = w.document.getElementById('composer')!;
  for (const text of ['First new direction', 'Second new direction']) {
    expect(send.dataset.action).toBe('stop');
    input.value = text; input.dispatchEvent(new w.Event('input'));
    expect(send.dataset.action).toBe('send');
    form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    expect(send.dataset.action).toBe('stop');
    await settle();
    expect(send.dataset.action).toBe('stop');
  }
  expect(live.sent.map(row => row.text)).toEqual(['First new direction', 'Second new direction']);
  expect(live.sent.every(row => row.sessionId === '2026-09-02-test0001' && row.mode === 'auto')).toBe(true);
  // A queued follow-up does not replace the real active turn as Stop's authority.
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  expect(stop).toHaveBeenCalledWith('2026-09-02-test0001', 'held-turn');
  expect(cancel).not.toHaveBeenCalled();
  expect(input.value).toBe('');
});

it('does not retarget an awaiting Stop after leaving and reselecting the same chat', async () => {
  const { w } = await boot([]);
  const api = (w as any).api;
  const baseControls = api.getSessionControls;
  const original = async (id: string) => ({ ok: true, data: { ...(await baseControls(id)).data,
    plan: { updatedAt: 2, plan: [{ step: 'Current plan', status: 'in_progress', details: 'Current selection' }] } } });
  const stop = vi.fn(async () => ({ ok: true, data: {} }));
  api.stopSessionTurn = stop;
  let resolve!: (value: any) => void;
  api.getSessionControls = () => new Promise(done => { resolve = done; });
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  api.getSessionControls = original;
  w.document.getElementById('newChat')!.click();
  (w.document.querySelector('#sessionList [data-id]') as HTMLElement).click();
  await settle();
  expect(w.document.getElementById('agentPlan')!.textContent).toContain('Current plan');
  resolve({ ok: true, data: { ...(await original('2026-09-02-test0001')).data,
    plan: { updatedAt: 1, plan: [{ step: 'Stale plan', status: 'pending' }] } } });
  await settle();
  expect(stop).not.toHaveBeenCalled();
  expect(w.document.getElementById('chatSend')!.dataset.action).toBe('stop');
  expect(w.document.getElementById('agentPlan')!.textContent).toContain('Current plan');
  expect(w.document.getElementById('agentPlan')!.textContent).not.toContain('Stale plan');
});

it('streams a new Goal opening, queues it once, and displays authoritative delivery failure', async () => {
  const { w, live, progress, append } = await boot([], false);
  let finish!: (value: any) => void;
  const opening = vi.fn((_text: string, _mode: string, _requestId: string) => new Promise(resolve => { finish = resolve; }));
  (w as any).api.draftGoalOpening = opening;
  const objective = w.document.getElementById('sessionObjective') as HTMLTextAreaElement;
  objective.value = 'Implement and verify'; objective.dispatchEvent(new w.Event('input'));
  (w.document.getElementById('saveSessionObjective') as HTMLButtonElement).click();
  const row = w.document.getElementById('goalLifecycle')!;
  expect(row.textContent).toContain('Preparing the opening message');
  expect(row.getAttribute('aria-busy')).toBe('true');
  const requestId = opening.mock.calls[0]![2];
  progress({ requestId: 'unrelated-request', phase: 'generating', text: 'Wrong Goal' });
  expect(row.textContent).not.toContain('Wrong Goal');
  progress({ requestId, phase: 'retrying', text: '', error: 'rate_limited', attempt: 2, retryAt: Date.now() + 30000 });
  expect(row.textContent).toContain('Provider busy · retry 2');
  expect(row.getAttribute('aria-busy')).toBe('true');
  progress({ requestId, phase: 'generating', text: 'Inspect the existing code first' });
  expect(row.textContent).toContain('Inspect the existing code first');
  expect(live.sent).toEqual([]);
  finish({ ok: true, data: { reply: 'Inspect and implement the task', model: 'fixture' } });
  await settle();
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({ text: 'Inspect and implement the task', objective: 'Implement and verify', automation: 'goal' });
  expect(row.textContent).toContain('Opening message queued');
  live.inputs = live.inputs.map(input => ({ ...input, state: 'failed', error: 'Model could not be selected' }));
  await append([]);
  expect(row.textContent).toContain('Model could not be selected');
  expect(row.getAttribute('aria-busy')).toBe('false');
});

it('preserves an Off goal and never sends its late generated opening after Off and On', async () => {
  const { w, live, progress } = await boot([], false);
  const cancel = vi.fn(async () => ({ ok: true, data: true }));
  (w as any).api.cancelTaskRequest = cancel;
  let finish!: (value: any) => void;
  let requestId = '';
  (w as any).api.draftGoalOpening = (_text: string, _mode: string, id: string) => { requestId = id; return new Promise(resolve => { finish = resolve; }); };
  const objective = w.document.getElementById('sessionObjective') as HTMLTextAreaElement;
  objective.value = 'Keep this objective'; objective.dispatchEvent(new w.Event('input'));
  w.document.getElementById('saveSessionObjective')!.click();
  for (const mode of ['off', 'goal']) (w.document.querySelector(`#automationSwitch [data-mode="${mode}"]`) as HTMLButtonElement).click();
  expect(cancel).toHaveBeenCalledWith(requestId);
  progress({ requestId, phase: 'generating', text: 'Late provider text' });
  finish({ ok: true, data: { reply: 'Must not send', model: 'fixture' } });
  await settle();
  expect(live.sent).toEqual([]);
  expect(objective.value).toBe('Keep this objective');
  expect(w.document.getElementById('goalLifecycle')!.hidden).toBe(true);
  expect(w.document.getElementById('goalLifecycle')!.textContent).not.toContain('Late provider text');
});

it.each(['navigate', 'objective edit', 'mode change', 'automation change'] as const)('cancels native Goal generation on %s and ignores stale progress', async (action) => {
  const { w, live, progress } = await boot([], false);
  const api = (w as any).api;
  api.cancelTaskRequest = vi.fn(async () => ({ ok: true, data: true }));
  let finish!: (value: any) => void;
  api.draftGoalOpening = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const objective = w.document.getElementById('sessionObjective') as HTMLTextAreaElement;
  objective.value = 'Original task'; objective.dispatchEvent(new w.Event('input'));
  w.document.getElementById('saveSessionObjective')!.click();
  const requestId = api.draftGoalOpening.mock.calls[0][2];
  if (action === 'navigate') {
    (w.document.querySelector('#sessionList [data-id]') as HTMLElement).click();
    await settle();
  } else if (action === 'objective edit') {
    objective.value = 'Replacement task'; objective.dispatchEvent(new w.Event('input'));
  } else if (action === 'mode change') {
    const mode = w.document.getElementById('sessionObjectiveMode') as HTMLSelectElement;
    mode.value = 'loop'; mode.dispatchEvent(new w.Event('change'));
  } else {
    (w.document.querySelector('#automationSwitch [data-mode="loop"]') as HTMLButtonElement).click();
  }
  expect(api.cancelTaskRequest).toHaveBeenCalledWith(requestId);
  progress({ requestId, phase: 'generating', text: 'Obsolete provider progress' });
  expect(w.document.getElementById('goalLifecycle')!.textContent).not.toContain('Obsolete provider progress');
  finish({ ok: true, data: { reply: 'Obsolete opening', model: 'fixture' } });
  await settle();
  expect(live.sent).toHaveLength(0);
});

it('follows the accepted New Chat receipt while preserving a typed follow-up', async () => {
  const established = summary([]);
  const deliveredAt = T0 + 50_000;
  const authoritative = {
    ...established,
    selectedModel: undefined,
    browserModelIntent: { conversationId: established.conversationId!, mode: 'native' as const, confirmedAt: deliveredAt }
  };
  const { w, live, append } = await boot([], false, [], [], { sessions: [established], nativeChatModelPreference: true });
  (w as any).api.getSession = vi.fn(async () => ({ ok: true, data: { summary: authoritative, events: [], total: 0, nextFrom: 0 } }));
  const composer = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  composer.value = 'Opening message';
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true }));
  await settle();
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({ sessionId: null, model: null, reasoningEffort: null });
  composer.value = 'Follow-up while delivery is pending';
  composer.dispatchEvent(new w.Event('input'));
  live.inputs = live.inputs.map(row => ({ ...row, state: 'sent', conversationId: established.conversationId,
    deliveredSessionId: established.id, deliveredAt, messageId: 'native-follow-up-opening' }));
  await append([]);
  expect(w.document.querySelector('#sessionList [data-id].is-sel')?.getAttribute('data-id')).toBe(established.id);
  expect(composer.value).toBe('Follow-up while delivery is pending');
});

it('follows a Copilot New Chat receipt only after its exact session provider is proven', async () => {
  const established = summary([]);
  const copilot = { ...established, selectedModel: undefined, provider: { id: 'copilot' as const, model: 'copilot' } };
  const { w, live, append } = await boot([], false, [], [], { sessions: [established] });
  const api = (w as any).api;
  let authoritative: SessionSummary = { ...established, selectedModel: undefined, provider: { id: 'openrouter', model: 'copilot' } };
  api.getSession = vi.fn(async () => ({ ok: true, data: { summary: authoritative, events: [], total: 0, nextFrom: 0 } }));
  const composer = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  composer.value = 'First message to Copilot';
  w.document.getElementById('composer')!.dispatchEvent(new w.Event('submit', { cancelable: true }));
  await settle();
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]!.sessionId).toBeNull();
  composer.value = 'Follow-up to Copilot';
  composer.dispatchEvent(new w.Event('input'));
  live.inputs = live.inputs.map(row => ({ ...row, state: 'sent', provider: 'copilot', model: 'copilot',
    conversationId: established.conversationId, deliveredSessionId: established.id,
    deliveredAt: T0 + 50_000, messageId: 'copilot-opening' }));

  // A same-ID session without the recorded provider cannot steal the New Chat composer.
  await append([]);
  expect(w.document.querySelector('#sessionList [data-id].is-sel')).toBeNull();
  expect(composer.value).toBe('Follow-up to Copilot');

  authoritative = copilot;
  await append([]);
  expect(w.document.querySelector('#sessionList [data-id].is-sel')?.getAttribute('data-id')).toBe(copilot.id);
  expect(composer.value).toBe('Follow-up to Copilot');
  expect(live.sent).toHaveLength(1);
});

it('applies Off to the exact accepted New Chat opening while preserving an unrelated composer draft', async () => {
  const { w, live, append } = await boot([], false);
  const api = (w as any).api;
  api.draftGoalOpening = vi.fn(async () => ({ ok: true, data: { reply: 'Say hello once', model: 'fixture' } }));
  const controls = api.getSessionControls;
  api.getSessionControls = async (id: string) => { const result = await controls(id); result.data.objective = 'Greeting goal'; return result; };
  api.setInputAutomation = vi.fn(async (id: string, mode: 'off' | 'goal' | 'loop') => {
    live.inputs = live.inputs.map(row => row.id === id ? { ...row, automation: mode } : row);
    return { ok: true, data: true };
  });
  const composer = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  composer.value = 'Keep my separate draft';
  const objective = w.document.getElementById('sessionObjective') as HTMLTextAreaElement;
  objective.value = 'Greeting goal'; objective.dispatchEvent(new w.Event('input'));
  w.document.getElementById('saveSessionObjective')!.click(); await settle();
  expect(live.sent).toHaveLength(1);
  const id = live.sent[0]!.id;
  (w.document.querySelector('#automationSwitch [data-mode="off"]') as HTMLButtonElement).click(); await settle();
  expect(api.setInputAutomation).toHaveBeenCalledWith(id, 'off');
  live.inputs = live.inputs.map(row => ({ ...row, state: 'sent', deliveredSessionId: summary([]).id }));
  await append([]);
  expect(composer.value).toBe('Keep my separate draft');
  expect(objective.value).toBe('Greeting goal');
  expect(live.sent).toHaveLength(1);
});

it('cancels pending plan generation when its own draft changes', async () => {
  const { w, live, progress } = await boot([], false);
  const api = (w as any).api;
  (await api.getState()).data.config.ui.finishTool = true;
  api.cancelTaskRequest = vi.fn(async () => ({ ok: true, data: true }));
  let finish!: (value: any) => void;
  api.draftTaskPlan = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Original plan';
  w.document.getElementById('createPlan')!.click(); await settle();
  const requestId = api.draftTaskPlan.mock.calls[0][2];
  input.value = 'Replacement plan'; input.dispatchEvent(new w.Event('input'));
  expect(api.cancelTaskRequest).toHaveBeenCalledWith(requestId);
  progress({ requestId, phase: 'generating', text: 'Old plan text' });
  expect(w.document.getElementById('taskPlanPreview')!.textContent).not.toContain('Old plan text');
  finish({ ok: true, data: ['Old first stage', 'Old second stage'] }); await settle();
  expect(live.sent).toHaveLength(0);
});

it('preserves composer drafts across chat and settings navigation without forcing a fixed height', async () => {
  const first = summary([]), second = { ...first, id: 'second-chat', title: 'Second chat' };
  const { w } = await boot([], true, [], [], { sessions: [first, second] });
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Long draft\n'.repeat(60); input.dispatchEvent(new w.Event('input'));
  const draft = input.value;
  expect(input.style.height).toBe('');
  (w.document.querySelector('#sessionList [data-id="second-chat"]') as HTMLElement).click(); await settle();
  expect(input.value).toBe('');
  expect(input.style.height).toBe('');
  (w.document.querySelector(`#sessionList [data-id="${first.id}"]`) as HTMLElement).click(); await settle();
  expect(input.value).toBe(draft);
  expect(input.style.height).toBe('');
  const chat = await import('../src/renderer/chat.js');
  chat.openChatView('settings');
  (w.document.querySelector('#sessionList [data-id="second-chat"]') as HTMLElement).click(); await settle();
  (w.document.querySelector(`#sessionList [data-id="${first.id}"]`) as HTMLElement).click(); await settle();
  chat.openChatView('timeline');
  expect(input.value).toBe(draft);
  expect(input.style.height).toBe('');
});

it('preserves an unsent New Chat draft across workspace view navigation while explicit New chat clears it', async () => {
  const { w } = await boot([], false);
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Keep this while I check another view';
  input.dispatchEvent(new w.Event('input'));

  const { navigateWorkspace } = await import('../src/renderer/workspace-navigation.js');
  navigateWorkspace({ screen: 'pins' });
  navigateWorkspace({ screen: 'chat' });
  await settle();
  expect(input.value).toBe('Keep this while I check another view');

  w.document.getElementById('newChat')!.click();
  await settle();
  expect(input.value).toBe('');
});

it('retains an existing running chat planner across navigation and accepts its result only in that draft', async () => {
  const first = summary([]), second = { ...first, id: 'second-chat', title: 'Second chat' };
  const { w, live, progress } = await boot([], true, [], [], { sessions: [first, second] });
  const api = (w as any).api;
  api.cancelTaskRequest = vi.fn(async () => ({ ok: true, data: true }));
  let finish!: (value: any) => void;
  api.draftTaskPlan = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'Plan for this running chat'; input.dispatchEvent(new w.Event('input'));
  w.document.getElementById('createPlan')!.click(); await settle();
  const requestId = api.draftTaskPlan.mock.calls[0][2];
  (w.document.querySelector('#sessionList [data-id="second-chat"]') as HTMLElement).click(); await settle();
  input.value = 'Unrelated draft'; input.dispatchEvent(new w.Event('input'));
  expect(api.cancelTaskRequest).not.toHaveBeenCalled();
  progress({ requestId, phase: 'generating', text: 'Original chat progress' });
  expect(w.document.getElementById('taskPlanPreview')!.textContent).not.toContain('Original chat progress');
  (w.document.querySelector('#sessionList [data-id]') as HTMLElement).click(); await settle();
  expect(input.value).toBe('Plan for this running chat');
  expect(w.document.getElementById('taskPlanPreview')!.textContent).toContain('Original chat progress');
  expect(w.document.getElementById('createPlan')!.getAttribute('aria-busy')).toBe('true');
  (w.document.querySelector('#sessionList [data-id="second-chat"]') as HTMLElement).click(); await settle();
  finish({ ok: true, data: ['Original first stage', 'Original checkpoint'] }); await settle();
  expect(input.value).toBe('Unrelated draft');
  expect(w.document.querySelectorAll('.plan-stage')).toHaveLength(0);
  (w.document.querySelector('#sessionList [data-id]') as HTMLElement).click(); await settle();
  expect(w.document.querySelectorAll('#finishQueue .queued-input')).toHaveLength(2);
  expect(w.document.getElementById('taskPlanPreview')!.hidden).toBe(true);
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({ sessionId: summary([]).id, mode: 'finish', text: 'Original first stage', stages: ['Original checkpoint'] });
});

it('keeps two planner owners independent and ignores a cancelled result after returning to its chat', async () => {
  const first = summary([]), second = { ...first, id: 'second-chat', title: 'Second chat' };
  const { w, live } = await boot([], true, [], [], { sessions: [first, second] });
  const api = (w as any).api;
  const pending = new Map<string, (value: any) => void>();
  api.draftTaskPlan = vi.fn((text: string) => new Promise(resolve => { pending.set(text, resolve); }));
  api.cancelTaskRequest = vi.fn(async () => ({ ok: true, data: true }));
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  const generate = () => w.document.getElementById('createPlan')!.click();
  const select = async (id: string) => { (w.document.querySelector(`#sessionList [data-id="${id}"]`) as HTMLElement).click(); await settle(); };
  input.value = 'Plan A'; generate(); await settle();
  const requestA = api.draftTaskPlan.mock.calls[0][2];
  await select(second.id);
  input.value = 'Plan B'; generate(); await settle();
  pending.get('Plan A')!({ ok: true, data: ['A first', 'A check'] }); await settle();
  expect(w.document.querySelectorAll('.plan-stage')).toHaveLength(0);
  expect(w.document.getElementById('createPlan')!.getAttribute('aria-busy')).toBe('true');
  await select(first.id);
  expect(w.document.getElementById('finishQueue')!.textContent).toContain('A first');
  await select(second.id);
  const requestB = api.draftTaskPlan.mock.calls[1][2];
  generate(); // Explicitly cancel B; A and navigation did not cancel it.
  expect(api.cancelTaskRequest.mock.calls).toEqual([[requestB]]);
  expect(api.cancelTaskRequest).not.toHaveBeenCalledWith(requestA);
  input.value = 'B replacement'; generate(); await settle();
  pending.get('Plan B')!({ ok: true, data: ['Stale B result'] }); await settle();
  expect(w.document.getElementById('taskPlanPreview')!.textContent).not.toContain('Stale B');
  pending.get('B replacement')!({ ok: false, error: 'Planner unavailable' }); await settle();
  await select(first.id); await select(second.id);
  expect(w.document.getElementById('taskPlanPreview')!.textContent).toContain('Planner unavailable');
  expect(input.value).toBe('B replacement');
  expect(live.sent).toHaveLength(1);
  expect(live.sent[0]).toMatchObject({ sessionId: first.id, text: 'A first', mode: 'finish' });
});

it('renders existing-chat Goal draft stages from main controls without starting another request', async () => {
  const { w, append } = await boot([]);
  const api = (w as any).api;
  const original = api.getSessionControls;
  let draft = { stage: 'answering', model: 'fixture', text: 'Actual continuation text', error: null as string | null };
  api.getSessionControls = async (id: string) => ({ ok: true, data: { ...(await original(id)).data, automation: 'goal', goalDraft: draft } });
  const opening = vi.fn(); api.draftGoalOpening = opening;
  await append([]);
  const row = w.document.getElementById('goalLifecycle')!;
  expect(row.textContent).toContain('Actual continuation text');
  expect(row.getAttribute('aria-busy')).toBe('true');
  draft = { ...draft, stage: 'ready' }; await append([]);
  expect(row.textContent).toContain('awaiting ChatGPT delivery');
  draft = { ...draft, stage: 'failed', error: 'no_api_key' }; await append([]);
  expect(row.textContent).toContain('no_api_key');
  expect(row.getAttribute('aria-busy')).toBe('false');
  expect(opening).not.toHaveBeenCalled();
});

it('reuses the Goal animation for a session-finish draft while ordinary automation is off', async () => {
  const { w, append } = await boot([]);
  const api = (w as any).api, original = api.getSessionControls;
  let finishGoalDraft: object | null = { stage: 'answering', model: 'fixture', text: 'Next useful action', error: null };
  api.getSessionControls = async (id: string) => ({ ok: true, data: { ...(await original(id)).data, automation: 'off', finishGoalDraft } });
  await append([]);
  const row = w.document.getElementById('goalLifecycle')!;
  expect(row.hidden).toBe(false);
  expect(row.textContent).toContain('Next useful action');
  expect(row.getAttribute('aria-busy')).toBe('true');
  finishGoalDraft = null; await append([]);
  expect(row.hidden).toBe(true);
  expect(row.getAttribute('aria-busy')).toBe('false');
});

it('shows the active finish animation after an earlier ordinary Goal save failed', async () => {
  const { w, append } = await boot([]);
  const api = (w as any).api, original = api.getSessionControls;
  let finishGoalDraft: object | null = null;
  api.getSessionControls = async (id: string) => ({ ok: true, data: { ...(await original(id)).data, automation: 'goal', finishGoalDraft } });
  api.setSessionObjective = vi.fn(async () => ({ ok: false, error: 'Save failed' }));
  await append([]);
  const objective = w.document.getElementById('sessionObjective') as HTMLTextAreaElement;
  objective.value = 'Verify remaining work'; objective.dispatchEvent(new w.Event('input'));
  w.document.getElementById('saveSessionObjective')!.click(); await settle();
  const row = w.document.getElementById('goalLifecycle')!;
  expect(row.textContent).toContain('Task could not be saved');
  finishGoalDraft = { stage: 'answering', model: 'fixture', text: 'Check the active task', error: null };
  await append([]);
  expect(row.textContent).toContain('Check the active task');
  expect(row.textContent).not.toContain('Task could not be saved');
  expect(row.getAttribute('aria-busy')).toBe('true');
  expect(row.querySelector('.session-status.is-working')).not.toBeNull();
});

it('offers Generate Goal only at an empty finish wait and preserves the manual draft', async () => {
  const { w, append, live } = await boot([]);
  const api = (w as any).api, original = api.getSessionControls;
  let waiting = false;
  api.getSessionControls = async (id: string) => ({ ok: true, data: { ...(await original(id)).data, finishWaiting: waiting } });
  const generate = vi.fn(async () => ({ ok: true, data: 'Goal queued' })); api.generateFinishGoal = generate;
  const button = w.document.getElementById('generateFinishGoal') as HTMLButtonElement;
  await append([]); expect(button.hidden).toBe(true);
  waiting = true; await append([]); expect(button.hidden).toBe(false);
  const input = w.document.getElementById('chatInput') as HTMLTextAreaElement;
  input.value = 'My own follow-up'; input.dispatchEvent(new w.Event('input', { bubbles: true }));
  expect(input.disabled).toBe(false);
  button.click(); await settle();
  expect(generate).toHaveBeenCalledWith(summary(live.events).id, 'held-turn');
  expect(input.value).toBe('My own follow-up');
  live.inputs.push({ id: 'pending', sessionId: summary(live.events).id, state: 'queued', mode: 'finish', text: 'Prior task', dueAt: Date.now(), createdAt: Date.now() } as InputEntry);
  await append([]); expect(button.hidden).toBe(true);
  button.click(); await settle(); expect(generate).toHaveBeenCalledTimes(1);
});

it('offers a per-task post-turn opt-in only for Astra', async () => {
  const { w, live, append } = await boot([]);
  const current = summary([]);
  live.inputs.push({ id: 'choice-task', sessionId: current.id, text: 'Next task', mode: 'finish', dueAt: 0,
    model: null, reasoningEffort: null, state: 'queued', owner: null, createdAt: 0, conversationId: 'chat-b' });
  await append([]);
  expect(w.document.querySelector('.queue-delivery')).toBeNull();
  current.selectedModel = { conversationId: 'chat-b', model: 'gpt-6-pro', reasoningEffort: 'pro', observedAt: T0 };
  (w as any).api.listSessions = async () => ({ ok: true, data: { sessions: [current], activeId: current.id, pressure: [] } });
  (w as any).api.getSession = async () => ({ ok: true, data: { summary: current, events: [], total: 0, nextFrom: 0 } });
  const edit = vi.fn(async () => ({ ok: true, data: true }));
  (w as any).api.editQueuedInput = edit;
  await append([]);
  const toggle = w.document.querySelector<HTMLButtonElement>('.queue-delivery');
  expect(toggle?.getAttribute('aria-pressed')).toBe('false');
  toggle!.click();
  await settle();
  expect(edit).toHaveBeenCalledWith('choice-task', 'Next task', true);
});

it('loads bounded earlier pages on deliberate upward scrolling without draining on render', async () => {
  const rows = Array.from({ length: 360 }, (_, i): SessionEvent => ({ seq: i + 1, time: T0 + i,
    source: 'extension', kind: 'user_message', messageId: `history-${i}`, message: text(`History item ${i + 1}`) }));
  const { w, append } = await boot(rows);
  const timeline = w.document.getElementById('timeline')!;
  const pane = w.document.getElementById('chatBody')!;
  expect(timeline.querySelector('[data-history="older"]')).toBeNull();
  pane.dispatchEvent(new w.Event('scroll')); await settle();
  expect(timeline.textContent).toContain('History item 360');
  expect(timeline.textContent).not.toContain('History item 121');
  Object.defineProperty(pane, 'clientHeight', { configurable: true, value: 400 });
  Object.defineProperty(pane, 'scrollHeight', { configurable: true, value: 10000 });
  for (const row of timeline.querySelectorAll<HTMLElement>('[data-timeline-key]')) row.getBoundingClientRect = () => {
    const top = [...timeline.querySelectorAll('[data-timeline-key]')].indexOf(row) * 20 - pane.scrollTop;
    return { top, bottom: top + 20, height: 20, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) };
  };  const up = async () => { pane.scrollTop = 0; pane.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -100 })); await settle(); };
  await up();
  expect(pane.scrollTop).toBe(1600);
  expect(timeline.textContent).toContain('History item 121');
  expect(timeline.textContent).not.toContain('History item 360');
  await append([{ seq: 361, time: T0 + 361, source: 'extension', kind: 'user_message', messageId: 'newest', message: text('Newest live input') }]);
  expect(timeline.textContent).toContain('History item 121');
  expect(timeline.textContent).not.toContain('Newest live input');
  await up(); expect(timeline.textContent).toContain('History item 41');
  await up(); expect(timeline.textContent).toContain('History item 1');
  expect(timeline.querySelectorAll('[data-timeline-key]').length).toBeLessThanOrEqual(160);
  (timeline.querySelector('[data-history="latest"]') as HTMLElement).click(); await settle();
  expect(timeline.textContent).toContain('Newest live input');
});
it('scrolls forward through evicted history with wheel, keyboard and scrollbar, then resumes live deltas', async () => {
  const rows = Array.from({ length: 400 }, (_, i): SessionEvent => ({ seq: i + 1, time: T0 + i,
    source: 'extension', kind: 'user_message', messageId: `bidirectional-${i}`, message: text(`Bidirectional item ${i + 1}.`) }));
  const { w, live, append } = await boot(rows);
  const api = (w as any).api;
  const read = vi.fn(async (_id: string, options: { from?: number; before?: number; limit: number }) => {
    const eligible = live.events.filter(e => (options.from === undefined || e.seq >= options.from) && (options.before === undefined || e.seq < options.before));
    const page = options.from === undefined ? eligible.slice(-options.limit) : eligible.slice(0, options.limit);
    return { ok: true, data: { summary: summary(live.events), events: page, total: live.events.length,
      nextFrom: page.reduce((next, e) => Math.max(next, e.seq + 1), options.from ?? 0) } };
  });
  api.getSession = read;
  const timeline = w.document.getElementById('timeline')!;
  const pane = w.document.getElementById('chatBody')!;
  Object.defineProperties(pane, { clientHeight: { configurable: true, value: 400 },
    scrollHeight: { configurable: true, get: () => timeline.querySelectorAll('[data-timeline-key]').length * 20 } });
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    const index = [...timeline.querySelectorAll('[data-timeline-key]')].indexOf(this);
    const top = index < 0 ? 0 : index * 20 - pane.scrollTop;
    return { top, bottom: top + 20, height: 20 } as DOMRect;
  };
  for (let i = 0; i < 3; i++) {
    pane.scrollTop = 0; pane.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -100 })); await settle();
  }
  expect(timeline.textContent).toContain('Bidirectional item 1.');
  expect(timeline.textContent).not.toContain('Bidirectional item 400.');
  const downward = async (kind: string) => {
    pane.scrollTop = pane.scrollHeight - pane.clientHeight;
    const anchor = timeline.querySelectorAll<HTMLElement>('[data-timeline-key]')[140]!;
    const before = anchor.getBoundingClientRect().top;
    if (kind === 'wheel') pane.dispatchEvent(new w.WheelEvent('wheel', { deltaY: 100 }));
    else if (kind === 'keyboard') pane.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'PageDown' }));
    else {
      pane.scrollTop -= 100;
      pane.dispatchEvent(new w.Event('pointerdown'));
      pane.scrollTop += 100; pane.dispatchEvent(new w.Event('scroll'));
      w.dispatchEvent(new w.Event('pointerup'));
    }
    await settle();
    expect(anchor.isConnected).toBe(true);
    expect(anchor.getBoundingClientRect().top).toBe(before);
    expect(timeline.querySelectorAll('[data-timeline-key]').length).toBeLessThanOrEqual(160);
    const count = read.mock.calls.length;
    pane.dispatchEvent(new w.Event('scroll')); await settle();
    expect(read).toHaveBeenCalledTimes(count);
  };
  await downward('wheel');
  expect(timeline.textContent).toContain('Bidirectional item 240.');
  await downward('keyboard');
  expect(timeline.textContent).toContain('Bidirectional item 320.');
  await downward('scrollbar');
  expect(timeline.textContent).toContain('Bidirectional item 400.');
  await downward('wheel'); // Empty forward page proves we reached the current tail.
  await append([{ seq: 401, time: T0 + 401, source: 'extension', kind: 'user_message', messageId: 'live-again', message: text('Live again') }]);
  expect(timeline.textContent).toContain('Live again');
}, 90_000);

it.each(['older', 'newer'])('does not apply a %s-page response or scroll after switching to a new chat', async direction => {
  const rows = Array.from({ length: 200 }, (_, i): SessionEvent => ({ seq: i + 1, time: T0 + i,
    source: 'extension', kind: 'user_message', messageId: `prior-${i}`, message: text(`Prior row ${i}`) }));
  const { w } = await boot(rows);
  const api = (w as any).api;
  const pane = w.document.getElementById('chatBody')!;
  if (direction === 'newer') {
    pane.scrollTop = 0; pane.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -100 })); await settle();
  }
  const original = api.getSession;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  api.getSession = async (id: string, options: any) => { if (options?.before || options?.from) await pending; return original(id, options); };
  pane.scrollTop = 0; pane.dispatchEvent(new w.WheelEvent('wheel', { deltaY: direction === 'older' ? -100 : 100 }));
  await settle();
  (w.document.getElementById('newChat') as HTMLElement).click(); await settle();
  pane.scrollTop = 73;
  release(); await settle();
  expect(w.document.getElementById('timeline')!.textContent).not.toContain('Prior row');
  expect(pane.scrollTop).toBe(73);
});

it('clears a delivered check when later model activity arrives without a timer', async () => {
  const message: SessionEvent = { seq: 1, time: T0, source: 'app', kind: 'user_message', messageId: 'input:receipt', inputId: 'receipt', inputDelivery: 'confirmed', message: text('Continue') };
  const app = await boot([message]);
  const receipt = app.w.document.querySelector('.input-receipt') as HTMLElement;
  expect(receipt.hidden).toBe(false);
  await app.append([toolCall(2, 'next-tool')]);
  expect(app.w.document.querySelector('.input-receipt')).toBe(receipt);
  expect(receipt.hidden).toBe(true);
});

it('shows a GPT-6 reply that so far is only a reference as waiting, then its real words in place', async () => {
  const pointer = { seq: 1, origin: 1, time: T0 + 1000, source: 'extension', kind: 'assistant_message', messageId: 'gpt6-reply',
    turnId: 'gpt6-turn', state: 'streaming', final: false,
    message: text('::chatgpt-content-reference{index="0" source_message_id="POINTER-ID-MUST-NOT-SHOW"}') } as SessionEvent;
  const { w, append } = await boot([pointer]);
  const row = () => [...w.document.querySelectorAll('.ev-assistant_message')];
  expect(row()).toHaveLength(1);
  expect(row()[0]!.textContent).toContain("Waiting for ChatGPT's reply text");
  expect(row()[0]!.textContent).not.toContain('POINTER-ID-MUST-NOT-SHOW');
  await append([{ ...pointer, seq: 2, state: 'final', final: true, message: text('The real GPT-6 answer.') } as SessionEvent]);
  expect(row()).toHaveLength(1);
  expect(row()[0]!.textContent).toContain('The real GPT-6 answer.');
  expect(row()[0]!.textContent).not.toContain('Waiting for');
});

// Find in chat (ported from Chat On Steroids 2.1.37): Ctrl/Cmd+F searches the open chat's whole
// recording, newest match first, and steps through it with the same reveal as a Pin source.
it('finds in the open chat with Cmd/Ctrl+F, steps through matches and closes with Escape', async () => {
  const rows: SessionEvent[] = [
    { seq: 1, time: T0 + 1000, source: 'extension', kind: 'user_message', messageId: 'q1', message: text('Check the Windows installer') },
    { seq: 2, time: T0 + 2000, source: 'extension', kind: 'assistant_message', messageId: 'a1', final: true, message: text('The windows installer builds.') },
    { seq: 3, time: T0 + 3000, source: 'extension', kind: 'user_message', messageId: 'q2', message: text('Now the docs') }
  ];
  const { w } = await boot(rows);
  const api = (w as any).api;
  const find = vi.fn(async () => ({ ok: true, data: [
    { seq: 1, kind: 'user_message', messageId: 'q1' },
    { seq: 2, kind: 'assistant_message', messageId: 'a1' }
  ] }));
  api.findInChat = find;
  const bar = w.document.getElementById('chatFind')!;
  expect(bar.hidden).toBe(true);
  // chat-find.ts reads the global navigator, not the jsdom window navigator.
  // On macOS CI these may identify different platforms, so derive the test
  // shortcut from the same source as the renderer listener.
  const mac = /mac/i.test(navigator.platform || navigator.userAgent);
  // Both modifiers at once is neither shortcut.
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'f', ctrlKey: true, metaKey: true, bubbles: true, cancelable: true }));
  expect(bar.hidden).toBe(true);
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'f', ctrlKey: !mac, metaKey: mac, bubbles: true, cancelable: true }));
  expect(bar.hidden).toBe(false);
  const field = w.document.getElementById('chatFindField') as HTMLInputElement;
  expect(w.document.activeElement).toBe(field);
  field.value = 'windows installer';
  field.dispatchEvent(new w.Event('input', { bubbles: true }));
  await vi.waitFor(() => expect(w.document.getElementById('chatFindCount')!.textContent).toBe('2 of 2'), { timeout: 10_000 });
  expect(find).toHaveBeenCalledWith(summary(rows).id, 'windows installer');
  field.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(w.document.getElementById('chatFindCount')!.textContent).toBe('1 of 2'), { timeout: 10_000 });
  field.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(w.document.getElementById('chatFindCount')!.textContent).toBe('2 of 2'), { timeout: 10_000 });
  field.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(w.document.getElementById('chatFindCount')!.textContent).toBe('1 of 2'), { timeout: 10_000 });
  find.mockResolvedValueOnce({ ok: true, data: [] });
  field.value = 'linux';
  field.dispatchEvent(new w.Event('input', { bubbles: true }));
  await vi.waitFor(() => expect(w.document.getElementById('chatFindCount')!.textContent).toBe('No matches'), { timeout: 10_000 });
  field.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  expect(bar.hidden).toBe(true);
});
