import { createFindBar, phrasePattern, textMatches } from './workspace-find.js';
import { el, icon } from './dom.js';
import { t, ui } from './i18n.js';

export type PlanItemStatus = 'todo' | 'in-progress' | 'done';
export type PlanPriority = 'high' | 'medium' | 'low';
export type PlanLifecycle = 'live' | 'ready-to-archive' | 'done';
export type PlanAudience = 'human' | 'eve';

export interface PlanProvenance {
  /** Human label such as "Living room refresh" or "Chat · Sep 12". */
  label: string;
  /** Optional supporting context that can be shown without exposing internal ids. */
  detail?: string;
  /** Only `linked` permits the Open source callback. */
  sourceState: 'linked' | 'saved-only';
}

export interface PlanReminder {
  /** Already human-formatted reminder text, e.g. "Tomorrow · 08:30". */
  label: string;
  /** A due reminder is visually stronger but has no scheduling authority here. */
  due?: boolean;
}

export interface PlanItemViewModel {
  id: string;
  title: string;
  status: PlanItemStatus;
  detail?: string;
  priority?: PlanPriority;
  /** App-owned status rows (such as worker report proof) are informative, not user-editable. */
  readOnly?: boolean;
}

export interface PlanViewModel {
  sourceSessionId?: string;
  id: string;
  title: string;
  description?: string;
  lifecycle: PlanLifecycle;
  /** Defaults to human so manually-authored/test plans remain in the manager-facing view. */
  audience?: PlanAudience;
  items: readonly PlanItemViewModel[];
  /** These ids are presentation facts supplied by the plan owner; the renderer does not infer them. */
  currentItemId?: string | null;
  nextItemId?: string | null;
  /** Durable record revision, used only as the final Live-card recency tie-break. */
  updatedAt?: number;
  priority?: PlanPriority;
  reminder?: PlanReminder | null;
  provenance?: PlanProvenance | null;
  /** Optional display text such as "Finished today" for an archived plan. */
  completedLabel?: string;
  /** An archived Plan the user cancelled; its checklist shows the progress it really reached. */
  cancelled?: boolean;
  /** Durable Pins-library projection for this Plan; the presentational card never infers it. */
  pinned?: boolean;
  /** User-facing Pin/Unpin label supplied by the Pins owner, including its Quilt when useful. */
  pinLabel?: string;
  /** Disables mutating controls while the owner is committing an acknowledged change. */
  pending?: boolean;
}

export interface PlansLibraryCallbacks {
  /** The owner decides whether an unchecked item returns to todo or another valid state. */
  onToggleItemDone?: (planId: string, itemId: string, done: boolean) => void;
  onArchive?: (planId: string) => void;
  /** Archives a Live Plan as cancelled, keeping its checklist as it is. */
  onCancel?: (planId: string) => void;
  onPin?: (planId: string) => void;
  onOpenSource?: (planId: string, provenance: PlanProvenance) => void;
  /** Starts the 2.2.3 conversational Plan-create flow; durable Plan mutation remains Eve/tool-owned. */
  onCreatePlanChat?: () => void;
  /** Review remains an editable chat shortcut. */
  onReviewPlansChat?: () => void;
}

export interface PlansLibraryOptions extends PlansLibraryCallbacks {
  findSource?: (sessionId: string, query: string) => Promise<number[] | null>;
  revealSource?: (sessionId: string, seq: number) => void;
  host: HTMLElement;
  plans?: readonly PlanViewModel[];
}

export interface PlansLibraryController {
  suspendSearch(): void;
  update(plans: readonly PlanViewModel[]): void;
  destroy(): void;
}

const PRIORITY_LABEL: Record<PlanPriority, string> = {
  high: 'High priority',
  medium: 'Medium priority',
  low: 'Low priority'
};

export function workerActivityCardTitle(workerId: string, title: string, createdAt: number, fallbackTitle: string): string {
  const numericId = /^(?:worker-)?(\d+)$/i.exec(workerId)?.[1];
  const workerLabel = numericId ? numericId.padStart(2, '0') : workerId;
  const stripped = title
    .replace(/^(?:Resumed\s*\u00b7\s*)+/i, '')
    .replace(/^worker-\d+\s*[\u00b7:\u2014-]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const generic = !stripped || /^(?:Worker-?\d+|resumed session|task helper)$/i.test(stripped);
  const rawTitle = generic ? fallbackTitle : stripped;
  const shortTitle = rawTitle.length > 44 ? `${rawTitle.slice(0, 43).trimEnd()}\u2026` : rawTitle;
  const stamp = new Date(createdAt);
  const two = (value: number) => String(value).padStart(2, '0');
  const date = `${two(stamp.getDate())}.${two(stamp.getMonth() + 1)}.${stamp.getFullYear()}`;
  const time = `${two(stamp.getHours())}:${two(stamp.getMinutes())}`;
  return `Worker ${workerLabel} - ${shortTitle} - ${date} - ${time}`;
}

function priorityChip(priority: PlanPriority, compact = false): HTMLElement {
  const chip = el('span', `plans-priority is-${priority}`);
  chip.textContent = compact ? t(priority[0]!.toUpperCase()) : t(PRIORITY_LABEL[priority]);
  chip.title = t(PRIORITY_LABEL[priority]);
  return chip;
}

function progress(plan: PlanViewModel): { done: number; total: number; percent: number } {
  const total = plan.items.length;
  const done = plan.items.reduce((count, item) => count + (item.status === 'done' ? 1 : 0), 0);
  return { done, total, percent: total === 0 ? 0 : Math.round((done / total) * 100) };
}

function itemRelation(plan: PlanViewModel, item: PlanItemViewModel): 'current' | 'next' | null {
  if (plan.currentItemId === item.id) return 'current';
  if (plan.nextItemId === item.id) return 'next';
  return null;
}

function itemRow(
  plan: PlanViewModel,
  item: PlanItemViewModel,
  callbacks: PlansLibraryCallbacks
): HTMLLIElement {
  const relation = itemRelation(plan, item);
  const row = document.createElement('li');
  row.className = 'plans-item';
  row.dataset.status = item.status;
  if (relation) row.dataset.relation = relation;

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'plans-item-toggle';
  toggle.disabled = item.readOnly === true || plan.lifecycle === 'done' || plan.pending === true || callbacks.onToggleItemDone === undefined;
  toggle.setAttribute('aria-pressed', String(item.status === 'done'));
  if (item.readOnly === true) toggle.setAttribute('aria-label', item.title);
  else ui(toggle, 'aria-label', () => t(
      item.status === 'done' ? 'Mark {0} unfinished' : 'Mark {0} done',
      [item.title]
    ));
  if (item.status === 'done') toggle.append(icon('i-check'));
  else if (item.status === 'in-progress') toggle.append(el('span', 'plans-item-dot'));
  toggle.addEventListener('click', () => {
    callbacks.onToggleItemDone?.(plan.id, item.id, item.status !== 'done');
  });

  const content = el('div', 'plans-item-content');
  const titleLine = el('div', 'plans-item-title');
  const title = el('span', '', item.title);
  title.dir = 'auto';
  titleLine.append(title);
  if (relation) titleLine.append(el('span', `plans-item-relation is-${relation}`, () => t(relation === 'current' ? 'Current' : 'Next')));
  if (item.priority) titleLine.append(priorityChip(item.priority, true));
  content.append(titleLine);
  if (item.detail) {
    const detail = el('p', 'plans-item-detail', item.detail);
    detail.dir = 'auto';
    detail.title = item.detail;
    content.append(detail);
  }

  row.append(toggle, content);
  return row;
}

function provenanceRow(plan: PlanViewModel, callbacks: PlansLibraryCallbacks): HTMLElement | null {
  const provenance = plan.provenance;
  if (!provenance) return null;

  const row = el('div', 'plans-source');
  const copy = el('div', 'plans-source-copy');
  const state = el(
    'span',
    `plans-source-state is-${provenance.sourceState}`,
    () => t(provenance.sourceState === 'linked' ? 'Source linked' : 'Saved copy only')
  );
  const label = el('strong', '', provenance.label);
  label.dir = 'auto';
  copy.append(state, label);
  if (provenance.detail) {
    const detail = el('span', 'plans-source-detail', provenance.detail);
    detail.dir = 'auto';
    copy.append(detail);
  }
  row.append(copy);

  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'plans-source-open';
  open.disabled = provenance.sourceState !== 'linked' || callbacks.onOpenSource === undefined;
  open.setAttribute('aria-label', `${t('Open source')} · ${provenance.label}`);
  open.append(icon('i-out'), el('span', '', () => t('Open source')));
  open.addEventListener('click', () => callbacks.onOpenSource?.(plan.id, provenance));
  row.append(open);
  return row;
}

/** How long the armed "Click again to cancel" state waits for its confirming second click. */
const CANCEL_CONFIRM_MS = 5_000;

/**
 * Two clicks cancel a Plan: the first arms the button, the second within a few seconds commits.
 * Cancelling moves the Plan to Done, so one stray click must not do it.
 */
function cancelButton(plan: PlanViewModel, callbacks: PlansLibraryCallbacks): HTMLElement | null {
  if (!callbacks.onCancel) return null;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'plans-cancel';
  button.disabled = plan.pending === true;
  const label = el('span', '', () => t('Cancel plan'));
  button.append(icon('i-x'), label);
  button.setAttribute('aria-label', `${t('Cancel plan')} · ${plan.title}`);
  let disarm: ReturnType<typeof setTimeout> | null = null;
  const reset = (): void => {
    if (disarm) clearTimeout(disarm);
    disarm = null;
    button.classList.remove('is-armed');
    ui(label, 'textContent', () => t('Cancel plan'));
    button.setAttribute('aria-label', `${t('Cancel plan')} · ${plan.title}`);
  };
  button.addEventListener('click', () => {
    if (!button.classList.contains('is-armed')) {
      button.classList.add('is-armed');
      ui(label, 'textContent', () => t('Click again to cancel'));
      button.setAttribute('aria-label', `${t('Click again to cancel')} · ${plan.title}`);
      disarm = setTimeout(reset, CANCEL_CONFIRM_MS);
      return;
    }
    reset();
    callbacks.onCancel?.(plan.id);
  });
  return button;
}

function planCard(plan: PlanViewModel, callbacks: PlansLibraryCallbacks): HTMLElement {
  const card = el('article', 'plans-card');
  card.setAttribute('aria-label', plan.title);
  card.dataset.lifecycle = plan.lifecycle;
  if (plan.priority) card.dataset.priority = plan.priority;
  if (plan.pending) card.dataset.pending = 'true';

  const head = el('div', 'plans-card-head');
  const heading = el('div', 'plans-card-heading');
  const titleLine = el('div', 'plans-card-title-line');
  const title = el('h3', '', plan.title);
  title.dir = 'auto';
  titleLine.append(title);
  if (plan.priority) titleLine.append(priorityChip(plan.priority));
  heading.append(titleLine);
  if (plan.description) {
    const description = el('p', '', plan.description);
    description.dir = 'auto';
    heading.append(description);
  }
  head.append(heading);
  const headActions = el('div', 'plans-card-head-actions');
  if (callbacks.onPin) {
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = `plans-pin${plan.pinned ? ' is-pinned' : ''}`;
    pin.textContent = plan.pinLabel ?? t('Pin');
    ui(pin, 'title', () => plan.pinned ? t('Unpin this plan') : t('Pin this plan to a Thread'));
    pin.setAttribute('aria-pressed', String(plan.pinned === true));
    pin.addEventListener('click', () => callbacks.onPin?.(plan.id));
    headActions.append(pin);
  }
  if (plan.lifecycle === 'ready-to-archive') {
    headActions.append(el('span', 'plans-ready', () => t('Ready to archive')));
  } else if (plan.lifecycle === 'done') {
    headActions.append(plan.cancelled
      ? el('span', 'plans-finished is-cancelled', () => t('Cancelled'))
      : el('span', 'plans-finished', () => t('Finished')));
  }
  if (headActions.childElementCount) head.append(headActions);
  card.append(head);

  const tally = progress(plan);
  const progressRow = el('div', 'plans-progress');
  const progressTrack = el('div', 'plans-progress-track');
  progressTrack.setAttribute('role', 'progressbar');
  progressTrack.setAttribute('aria-valuemin', '0');
  progressTrack.setAttribute('aria-valuemax', String(tally.total));
  progressTrack.setAttribute('aria-valuenow', String(tally.done));
  ui(progressTrack, 'aria-valuetext', () => t('{0} of {1} complete', [tally.done, tally.total]));
  const progressFill = el('span', 'plans-progress-fill');
  progressFill.style.setProperty('--plans-progress', `${tally.percent}%`);
  progressTrack.append(progressFill);
  progressRow.append(
    progressTrack,
    el('span', 'plans-progress-label', () => t('{0} / {1}', [tally.done, tally.total]))
  );
  card.append(progressRow);

  if (plan.reminder) {
    const reminder = el('div', `plans-reminder${plan.reminder.due ? ' is-due' : ''}`);
    reminder.append(icon('i-clock'), el('span', '', plan.reminder.label));
    card.append(reminder);
  }

  const list = document.createElement('ol');
  list.className = 'plans-checklist';
  if (plan.items.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'plans-items-empty';
    empty.append(el('span', '', () => t('No checklist items yet')));
    list.append(empty);
  } else {
    for (const item of plan.items) list.append(itemRow(plan, item, callbacks));
  }
  card.append(list);

  const source = provenanceRow(plan, callbacks);
  if (source) card.append(source);

  if (plan.lifecycle === 'ready-to-archive') {
    const actions = el('div', 'plans-card-actions');
    const status = el('span', 'plans-archive-note', () => t('Everything is complete. Archive this plan as finished when you are ready.'));
    const archive = document.createElement('button');
    archive.type = 'button';
    archive.className = 'plans-archive';
    archive.disabled = plan.pending === true || callbacks.onArchive === undefined;
    archive.setAttribute('aria-label', `${t(plan.pending ? 'Archiving…' : 'Archive as finished')} · ${plan.title}`);
    archive.append(icon('i-check'), el('span', '', () => t(plan.pending ? 'Archiving…' : 'Archive as finished')));
    archive.addEventListener('click', () => callbacks.onArchive?.(plan.id));
    actions.append(status, archive);
    const cancel = cancelButton(plan, callbacks);
    if (cancel) actions.append(cancel);
    card.append(actions);
  } else if (plan.lifecycle === 'live') {
    const cancel = cancelButton(plan, callbacks);
    if (cancel) {
      const actions = el('div', 'plans-card-actions is-quiet');
      actions.append(cancel);
      card.append(actions);
    }
  } else if (plan.lifecycle === 'done' && plan.completedLabel) {
    card.append(el('div', 'plans-completed-label', plan.completedLabel));
  }

  return card;
}

function section(
  title: string,
  plans: readonly PlanViewModel[],
  emptyText: string,
  callbacks: PlansLibraryCallbacks
): HTMLElement {
  const root = el('section', 'plans-section');
  const head = el('div', 'plans-section-head');
  const heading = el('h2', '', () => t(title));
  const count = el('span', 'plans-section-count', String(plans.length));
  head.append(heading, count);
  root.append(head);

  if (plans.length === 0) {
    root.append(el('div', 'plans-empty', () => t(emptyText)));
    return root;
  }

  const cards = el('div', 'plans-cards');
  cards.append(...plans.map(plan => planCard(plan, callbacks)));
  root.append(cards);
  return root;
}

/**
 * Worker plans are valuable evidence, but their full execution cards overwhelm the manager view.
 * Keep a compact, expandable record here so completed audits/checklists remain visible without
 * turning Plans into a worker transcript. The full cards stay available under Eve activity.
 */
function verifiedWorkSection(plans: readonly PlanViewModel[]): HTMLElement {
  const root = el('section', 'plans-section plans-verified-work');
  const head = el('div', 'plans-section-head');
  head.append(
    el('h2', '', () => t('Verified work')),
    el('span', 'plans-section-count', String(plans.length))
  );
  root.append(head);
  if (!plans.length) {
    root.append(el('div', 'plans-empty', () => t('No worker agent results yet. Completed audits and verifications will collect here.')));
    return root;
  }

  const stack = el('div', 'plans-evidence-stack');
  for (const plan of plans) {
    const tally = progress(plan);
    const details = document.createElement('details');
    details.className = 'plans-evidence';
    const summary = document.createElement('summary');
    const title = el('span', 'plans-evidence-title', plan.title);
    title.dir = 'auto';
    summary.append(
      title,
      el('span', 'plans-evidence-progress', () => t('{0} of {1} complete', [tally.done, tally.total]))
    );
    details.append(summary);

    const list = document.createElement('ol');
    list.className = 'plans-evidence-items';
    for (const item of plan.items) {
      const row = document.createElement('li');
      row.dataset.status = item.status;
      row.append(
        item.status === 'done' ? icon('i-check') : el('span', 'plans-evidence-dot'),
        el('span', '', item.title)
      );
      list.append(row);
    }
    details.append(list);
    stack.append(details);
  }
  root.append(stack);
  return root;
}

/**
 * Presentational Plans surface. Durable plan state remains with the caller: every action emits a
 * callback and this component only changes after the owner supplies a new `update(...)` snapshot.
 */
export function createPlansLibrary(options: PlansLibraryOptions): PlansLibraryController {
  const callbacks: PlansLibraryCallbacks = {
    onToggleItemDone: options.onToggleItemDone,
    onArchive: options.onArchive,
    onCancel: options.onCancel,
    onPin: options.onPin,
    onOpenSource: options.onOpenSource,
    onCreatePlanChat: options.onCreatePlanChat,
    onReviewPlansChat: options.onReviewPlansChat
  };
  const root = el('div', 'plans-library');
  const intro = el('div', 'plans-library-head');
  const introCopy = el('div', 'plans-library-intro-copy');
  introCopy.append(
    el('h1', '', () => t('Plans')),
    el('p', '', () => t('Keep active plans visible here until the whole checklist is finished.'))
  );
  intro.append(icon('i-plan-steps', 'plans-library-icon'), introCopy);
  const headActions = el('div', 'plans-head-actions');
  const createPlanChat = document.createElement('button');
  createPlanChat.type = 'button';
  createPlanChat.className = 'plans-header-create';
  ui(createPlanChat, 'textContent', () => t('Create'));
  createPlanChat.disabled = callbacks.onCreatePlanChat === undefined;
  createPlanChat.addEventListener('click', () => callbacks.onCreatePlanChat?.());
  const shortcuts = el('div', 'plans-chat-shortcuts');
  const reviewPlansChat = document.createElement('button');
  reviewPlansChat.type = 'button';
  reviewPlansChat.className = 'plans-chat-shortcut';
  ui(reviewPlansChat, 'textContent', () => t('Review #Plans'));
  reviewPlansChat.disabled = callbacks.onReviewPlansChat === undefined;
  reviewPlansChat.addEventListener('click', () => callbacks.onReviewPlansChat?.());
  shortcuts.append(reviewPlansChat);
  headActions.append(createPlanChat, shortcuts);
  intro.append(headActions);
  const switcher = el('div', 'plans-audience-tabs');
  switcher.setAttribute('role', 'tablist');
  let audience: PlanAudience = 'human';
  const humanTab = document.createElement('button');
  const eveTab = document.createElement('button');
  for (const [button, value, label] of [
    [humanTab, 'human', 'Plans'],
    [eveTab, 'eve', 'Eve activity']
  ] as const) {
    button.type = 'button';
    button.className = 'plans-audience-tab';
    button.setAttribute('role', 'tab');
    button.dataset.audience = value;
    button.append(el('span', '', () => t(label)), el('span', 'plans-audience-count', '0'));
    button.addEventListener('click', () => {
      audience = value;
      paint(currentPlans);
    });
    switcher.append(button);
  }
  const search = el('div', 'plans-find');
  const find = createFindBar(() => t('Search plans'), () => refresh(true));
  const deep = document.createElement('input');
  deep.type = 'checkbox';
  const label = document.createElement('label');
  label.append(deep, el('span', '', () => t('Include source chats')));
  const status = el('span', 'plans-find-status');
  status.setAttribute('role', 'status');
  search.append(find.bar);
  if (options.findSource) search.append(label, status);
  deep.addEventListener('change', () => refresh(true));
  root.append(intro, search, switcher);
  options.host.replaceChildren(root);

  let currentPlans: readonly PlanViewModel[] = options.plans ?? [];
  let generation = 0;
  let timer: number | undefined;
  let sourceKey = '';
  const sources = new Map<string, number[]>();
  function suspendSearch() {
    ++generation;
    window.clearTimeout(timer);
    sourceKey = '';
    sources.clear();
    status.textContent = '';
    find.update([]);
  }
  function refresh(reset = false) {
    const query = find.field.value.trim();
    const ids = [...new Set(currentPlans.flatMap(p => p.sourceSessionId ? [p.sourceSessionId] : []))];
    const key = query && deep.checked && ids.length ? JSON.stringify([query, ids]) : '';
    if (sourceKey !== key) {
      suspendSearch();
      sourceKey = key;
      const request = generation;
      if (key && options.findSource) {
        const lookup = options.findSource;
        status.textContent = '…';
        timer = window.setTimeout(async () => {
          let incomplete = false;
          for (const id of ids) {
            if (request !== generation) return;
            const matches = await lookup(id, query).catch(() => null);
            if (request !== generation) return;
            if (!matches) incomplete = true;
            else if (matches.length) sources.set(id, matches);
          }
          status.textContent = incomplete ? t('Some source chats could not be searched.') : '';
          paint(currentPlans, false);
        }, 300);
      }
    }
    paint(currentPlans, reset);
  }
  function paint(plans: readonly PlanViewModel[], reset = true): void {
    currentPlans = plans;
    const query = find.field.value.trim();
    const pattern = query ? phrasePattern(query) : null;
    const filtered = !pattern ? plans : plans.filter(plan => {
      if (plan.sourceSessionId && sources.has(plan.sourceSessionId)) return true;
      const fields = [plan.title, plan.description, plan.priority, plan.lifecycle, plan.pinLabel,
        plan.reminder?.label, plan.provenance?.label, plan.provenance?.detail, plan.completedLabel,
        plan.priority && t(PRIORITY_LABEL[plan.priority]),
        ...plan.items.flatMap(item => [item.title, item.detail, item.status, item.priority,
          item.priority && t(PRIORITY_LABEL[item.priority]), itemRelation(plan, item) === 'current' ? t('Current')
            : itemRelation(plan, item) === 'next' ? t('Next') : null])];
      return fields.some(field => field && field.search(pattern) >= 0);
    });
    const human = filtered.filter(plan => (plan.audience ?? 'human') === 'human');
    const eve = filtered.filter(plan => plan.audience === 'eve');
    humanTab.querySelector<HTMLElement>('.plans-audience-count')!.textContent = String(human.length);
    eveTab.querySelector<HTMLElement>('.plans-audience-count')!.textContent = String(eve.length);
    for (const button of [humanTab, eveTab]) {
      const selected = button.dataset.audience === audience;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-selected', String(selected));
    }
    const visible = audience === 'eve' ? eve : human;
    // Preserve the durable Live order supplied by the Plans owner. Checklist progress, Current/
    // Next changes, Pin state and other card updates must repaint in place instead of making the
    // user's cards jump around. Archiving removes one card; the remaining relative order stays put.
    const live = visible.filter(plan => plan.lifecycle !== 'done');
    const done = visible.filter(plan => plan.lifecycle === 'done');
    const sections = el('div', 'plans-sections');
    sections.append(
      section('Live', live, query ? 'No matches' : audience === 'eve'
        ? 'No live Eve activity. Worker execution plans appear here when they are active.'
        : 'No live plans. Keep this view for meaningful goals and milestones from the work you asked Eve to do.', callbacks),
      section('Done', done, query ? 'No matches' : audience === 'eve'
        ? 'Finished worker execution plans collect here after they are archived.'
        : 'Finished goals collect here after you archive them.', callbacks),
      ...(audience === 'human' && !query ? [verifiedWorkSection(eve)] : [])
    );
    root.querySelector('.plans-sections')?.remove();
    root.append(sections);
    const hits: (Range | HTMLElement)[] = [];
    if (pattern) {
      const ordered = [...live, ...done];
      sections.querySelectorAll<HTMLElement>('.plans-card').forEach((card, i) => {
        const plan = ordered[i]!;
        const ranges = textMatches(card, pattern);
        hits.push(...ranges);
        const id = plan.sourceSessionId;
        const matches = id && sources.get(id);
        if (id && matches) {
          const link = document.createElement('button');
          link.type = 'button';
          link.className = 'plans-source-open plans-find-source';
          link.textContent = t('Source chat') + ' · ' + matches.length;
          link.addEventListener('click', () => options.revealSource?.(id, matches[0]!));
          card.append(link);
          hits.push(link);
        } else if (!ranges.length) hits.push(card);
      });
    }
    find.update(hits, reset);
  }

  paint(currentPlans);
  return {
    update(plans) { currentPlans = plans; refresh(); },
    suspendSearch,
    destroy(): void {
      suspendSearch();
      if (root.parentElement === options.host) root.remove();
    }
  };
}
