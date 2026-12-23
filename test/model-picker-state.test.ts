import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHATGPT_SOL_RETIREMENT_AT } from '../src/shared/chat-models.js';

const domSource = readFileSync(new URL('../extension/chatgpt-dom.js', import.meta.url), 'utf8')
  .replace('Date.UTC(2026, 11, 22, 23)', String(CHATGPT_SOL_RETIREMENT_AT));
const fiberSource = readFileSync(new URL('../extension/fiber.js', import.meta.url), 'utf8');
let page: JSDOM;
afterEach(() => { vi.useRealTimers(); page?.window.close(); });
it('reveals the native New Chat control through the compact sidebar before reuse', async () => {
  page = new JSDOM('<button data-testid="open-sidebar-button" aria-expanded="false" aria-controls="stage-popover-sidebar">Menu</button>', { url: 'https://chatgpt.com/c/existing', runScripts: 'outside-only' });
  Object.defineProperty(page.window.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
  page.window.eval(domSource);
  const button = page.window.document.querySelector('button')!;
  const click = vi.fn(() => {
    button.setAttribute('aria-expanded', 'true');
    const sidebar = page.window.document.createElement('aside'); sidebar.id = 'stage-popover-sidebar';
    sidebar.innerHTML = '<a data-testid="create-new-chat-button" data-sidebar-item="true" href="/">New Chat</a>';
    page.window.document.body.append(sidebar);
  });
  button.addEventListener('click', click);
  const api = (page.window as any).CLF_DOM;
  expect(await api.newChatControl(() => false)).toBeNull(); expect(click).not.toHaveBeenCalled();
  const control = await api.newChatControl();
  expect(control?.getAttribute('data-testid')).toBe('create-new-chat-button');
  expect(click).toHaveBeenCalledTimes(1);
});
it('switches the observed Work surface to Chat once without relying on translated labels', async () => {
  page = new JSDOM('<button role="radio" data-tpp-toggle-value="chatgpt" aria-checked="false">Unterhaltung</button><button role="radio" data-tpp-toggle-value="work" aria-checked="true">Arbeit</button>', { url: 'https://chatgpt.com/', runScripts: 'outside-only' });
  Object.defineProperty(page.window.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
  page.window.eval(domSource);
  const chat = page.window.document.querySelector('[data-tpp-toggle-value="chatgpt"]')!;
  const click = vi.fn(() => {
    chat.setAttribute('aria-checked', 'true');
    page.window.document.querySelector('[data-tpp-toggle-value="work"]')!.setAttribute('aria-checked', 'false');
  });
  chat.addEventListener('click', click);
  const api = (page.window as any).CLF_DOM;
  expect(await api.prepareChatModelSurface(() => false)).toBe(false); expect(click).not.toHaveBeenCalled();
  expect(await api.prepareChatModelSurface()).toBe(true); expect(click).toHaveBeenCalledTimes(1);
  expect(await api.prepareChatModelSurface()).toBe(true); expect(click).toHaveBeenCalledTimes(1);
});
it('waits for a late picker trigger instead of sending an explicit model on what looked like a default-only composer', async () => {
  page = new JSDOM('<form><div id="prompt-textarea" contenteditable="true"></div><div data-testid="composer-footer-actions"><button type="button" data-testid="composer-tools">Tools</button></div><div data-testid="composer-trailing-actions"><button data-testid="send-button">Send</button></div></form>', { url: 'https://chatgpt.com/', runScripts: 'outside-only' });
  Object.defineProperty(page.window.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
  page.window.eval(domSource);
  const doc = page.window.document;
  setTimeout(() => {
    const tier = doc.createElement('button'); tier.type = 'button'; tier.textContent = 'Medium';
    doc.querySelector('[data-testid="composer-trailing-actions"]')!.prepend(tier);
  }, 200);
  expect(await (page.window as any).CLF_DOM.selectModelSettings('5.6', 'high')).toBe(false);
  expect((page.window as any).CLF_DOM.modelSelectionFailureReason()).not.toBe('native_default_surface');
});
it('recognizes a hydrated Think-only composer as provider-native default without inventing a model', async () => {
  page = new JSDOM('<form><div id="prompt-textarea" contenteditable="true"></div><div data-testid="composer-footer-actions"><div data-testid="system-hint-reason"><button type="button" aria-pressed="false">Think</button></div></div><div data-testid="composer-trailing-actions"><button data-testid="send-button">Send</button></div></form>', { url: 'https://chatgpt.com/', runScripts: 'outside-only' });
  Object.defineProperty(page.window.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
  page.window.eval(domSource);
  const failure = vi.fn(), nativeDefault = vi.fn();
  expect(await (page.window as any).CLF_DOM.inspectModelSettings(() => true, failure, nativeDefault)).toBeNull();
  expect(nativeDefault).toHaveBeenCalledTimes(1);
  expect(failure).not.toHaveBeenCalled();
  expect(await (page.window as any).CLF_DOM.selectModelSettings('5.6', 'medium')).toBe(false);
  expect((page.window as any).CLF_DOM.modelSelectionFailureReason()).toBe('native_default_surface');
  expect(page.window.document.querySelector('[role="menu"]')).toBeNull();
  expect(await (page.window as any).CLF_DOM.selectModelSettings(null, null)).toBe(true);
  const think = page.window.document.querySelector<HTMLButtonElement>('[data-testid="system-hint-reason"] button')!;
  think.addEventListener('click', () => think.setAttribute('aria-pressed', 'true'));
  expect(await (page.window as any).CLF_DOM.selectNativeMode('think')).toBe(true);
});
it('recognizes the current Free composer without the retired Think test id and ignores an unrelated Tools menu', async () => {
  page = new JSDOM('<form><div id="prompt-textarea" contenteditable="true"></div><div data-testid="composer-footer-actions"><button type="button" aria-haspopup="menu" data-testid="composer-tools">Tools</button></div><div data-testid="composer-trailing-actions"><button data-testid="send-button">Send</button></div></form>', { url: 'https://chatgpt.com/', runScripts: 'outside-only' });
  Object.defineProperty(page.window.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
  page.window.eval(domSource);
  const failure = vi.fn(), nativeDefault = vi.fn();
  expect(await (page.window as any).CLF_DOM.inspectModelSettings(() => true, failure, nativeDefault)).toBeNull();
  expect(nativeDefault).toHaveBeenCalledTimes(1);
  expect(failure).not.toHaveBeenCalled();
});
it('does not mistake a visible paid High tier for native-default when the picker is unreadable', async () => {
  page = new JSDOM('<button type="button" aria-label="High">High</button><form><div id="prompt-textarea" contenteditable="true"></div><div data-testid="composer-footer-actions"><button type="button" data-testid="composer-tools">Tools</button></div><div data-testid="composer-trailing-actions"><button data-testid="send-button">Send</button></div></form>', { url: 'https://chatgpt.com/c/current', runScripts: 'outside-only' });
  Object.defineProperty(page.window.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
  const schedule = page.window.setTimeout.bind(page.window);
  page.window.setTimeout = ((handler: TimerHandler, _delay?: number, ...args: unknown[]) =>
    schedule(handler, 0, ...args)) as typeof page.window.setTimeout;
  page.window.eval(domSource);
  const nativeDefault = vi.fn(), failure = vi.fn();
  expect(await (page.window as any).CLF_DOM.inspectModelSettings(() => true, failure, nativeDefault)).toBeNull();
  expect(nativeDefault).not.toHaveBeenCalled();
  expect(failure).toHaveBeenCalledWith('paid_picker_unreadable');
  expect(page.window.document.querySelector('button')?.textContent).toBe('High');
});
it('falls back to provider-native only after bounded picker discovery finds no catalog', async () => {
  page = new JSDOM('<form><div id="prompt-textarea" contenteditable="true"></div><div data-testid="composer-trailing-actions"><button data-testid="send-button">Send</button></div></form>', { url: 'https://chatgpt.com/', runScripts: 'outside-only' });
  Object.defineProperty(page.window.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
  page.window.eval(domSource);
  const delays: number[] = [];
  const schedule = page.window.setTimeout.bind(page.window);
  page.window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
    delays.push(Number(delay || 0));
    return schedule(handler, 0, ...args);
  }) as typeof page.window.setTimeout;
  const failure = vi.fn(), nativeDefault = vi.fn();
  expect(await (page.window as any).CLF_DOM.inspectModelSettings(() => true, failure, nativeDefault)).toBeNull();
  expect(delays).toEqual(expect.arrayContaining([15000, 350]));
  expect(delays.indexOf(15000)).toBeLessThan(delays.indexOf(350));
  expect(nativeDefault).toHaveBeenCalledTimes(1);
  expect(failure).not.toHaveBeenCalled();
});
it('activates current Free Think through the native Tools menu and proves the active chip', async () => {
  page = new JSDOM('<form><div id="prompt-textarea" contenteditable="true"></div><div data-testid="composer-footer-actions"><button type="button" data-testid="composer-tools">Tools</button></div><div data-testid="composer-trailing-actions"><button data-testid="send-button">Send</button></div></form>', { url: 'https://chatgpt.com/', runScripts: 'outside-only' });
  Object.defineProperty(page.window.HTMLElement.prototype, 'getClientRects', { value() { return this.hidden ? [] : [{}]; } });
  page.window.eval(domSource);
  const tools = page.window.document.querySelector<HTMLButtonElement>('[data-testid="composer-tools"]')!;
  tools.addEventListener('click', () => {
    if (page.window.document.querySelector('[role="menu"]')) return;
    const menu = page.window.document.createElement('div'); menu.setAttribute('role', 'menu');
    const option = page.window.document.createElement('button'); option.setAttribute('role', 'menuitemradio'); option.textContent = 'Thinking';
    option.addEventListener('click', () => {
      menu.remove();
      const chip = page.window.document.createElement('button'); chip.textContent = 'Think'; chip.setAttribute('aria-label', 'Think, click to remove');
      page.window.document.querySelector('[data-testid="composer-footer-actions"]')!.append(chip);
    });
    menu.append(option); page.window.document.body.append(menu);
  });
  const api = (page.window as any).CLF_DOM;
  expect(await api.selectNativeMode(null)).toBe(true);
  expect(await api.selectNativeMode('think')).toBe(true);
  expect(page.window.document.querySelector('button[aria-label="Think, click to remove"]')).not.toBeNull();
});
it('fails Free Think closed when the native menu exposes no Think control', async () => {
  page = new JSDOM('<form><div id="prompt-textarea" contenteditable="true"></div><div data-testid="composer-footer-actions"><button type="button" data-testid="composer-tools">Tools</button></div><div data-testid="composer-trailing-actions"><button data-testid="send-button">Send</button></div></form>', { url: 'https://chatgpt.com/', runScripts: 'outside-only' });
  Object.defineProperty(page.window.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
  page.window.setTimeout = ((fn: TimerHandler) => { queueMicrotask(() => typeof fn === 'function' && fn()); return 1; }) as typeof page.window.setTimeout;
  page.window.eval(domSource);
  const tools = page.window.document.querySelector<HTMLButtonElement>('[data-testid="composer-tools"]')!;
  tools.addEventListener('click', () => {
    const menu = page.window.document.createElement('div'); menu.setAttribute('role', 'menu'); menu.innerHTML = '<button role="menuitemradio">Search</button>'; page.window.document.body.append(menu);
  });
  expect(await (page.window as any).CLF_DOM.selectNativeMode('think')).toBe(false);
});
function fixture(splitPickerOwners = false, brokenVersion: string | null = null, openFails = false, rows: { caption?: boolean; rowless?: string } = {}) {
  page = new JSDOM('<form><div id="prompt-textarea" contenteditable="true"></div><div data-testid="composer-trailing-actions"><button type="button" aria-haspopup="menu">Denkaufwand</button><button data-testid="send-button">Senden</button></div></form>', { url: 'https://chatgpt.com/', runScripts: 'outside-only' });
  const win = page.window, doc = win.document;
  Object.defineProperty(win.HTMLElement.prototype, 'getClientRects', { value() { return this.hidden ? [] : [{}]; } });
  win.postMessage = (data: unknown) => queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', { data, source: win as unknown as Window, origin: win.location.origin })));
  const choice = (bucket: number, modelSlug: string, thinkingEffort: string, available = true) => ({ bucket, modelSlug, thinkingEffort,
    availability: { status: available ? 'available' : 'upgrade_required' },
    category: { modelLane: modelSlug.endsWith('pro') ? 'pro' : 'thinking', shortLabel: modelSlug.startsWith('future') ? 'Neues Modell' : modelSlug.endsWith('pro') ? '6 Pro' : '5.6 Sol' } });
  const versions = [{ id: 'latest', displayTextForIntelligence: 'Aktuell', enabled: true }, { id: 'future', displayTextForIntelligence: 'Neues Modell', enabled: true }];
  const selections = [[choice(1, 'gpt-5-6-thinking', 'standard'), choice(2, 'gpt-5-6-thinking', 'extended'), choice(3, 'gpt-6-pro', 'standard', false)],
    [choice(10, 'future-model', 'low'), choice(11, 'future-model', 'ultra')]];
  const state = { bucketSelections: selections[0]!, currentBucket: 2, selectedVersionEntry: versions[0]!, currentSelection: selections[0]![1]! };
  const props = { modelsData: { versions }, composerIntelligencePickerState: state, modelSwitcherDenialsBySlug: {}, conversation: { privateSecret: 'must-never-cross' } };
  const trigger = doc.querySelector('button')!;
  const pickerFiber = () => splitPickerOwners
    ? { memoizedProps: { composerIntelligencePickerState: state }, return: { memoizedProps: { modelsData: props.modelsData }, return: { memoizedProps: { modelSwitcherDenialsBySlug: props.modelSwitcherDenialsBySlug }, return: null } } }
    : { memoizedProps: props, return: null };
  (trigger as any).__reactFiber$test = pickerFiber();
  const actions = vi.fn();
  let frozen = false;
  const render = () => {
    let panel = doc.querySelector('[data-testid="composer-intelligence-picker-content"]') as HTMLElement;
    if (!panel) { panel = doc.createElement('div'); panel.dataset.testid = 'composer-intelligence-picker-content'; doc.body.append(panel); }
    (panel as any).__reactFiber$test = pickerFiber();
    panel.innerHTML = '<div role="menuitem" aria-expanded="false">Modell auswählen</div><div role="menuitem" aria-keyshortcuts="ArrowLeft ArrowRight" aria-label="Leistung"></div>';
    panel.querySelector('[aria-expanded]')!.addEventListener('click', () => {
      panel.innerHTML = '';
      for (const version of versions) {
        if (version.id === rows.rowless) continue;
        const row = doc.createElement('div'); row.setAttribute('role', 'menuitemradio');
        if (rows.caption) row.innerHTML = `<span>${version.displayTextForIntelligence}</span><span>Older generation</span>`;
        else row.textContent = version.displayTextForIntelligence;
        row.addEventListener('click', () => { actions('version'); if (frozen || version.id === brokenVersion) return;
          state.selectedVersionEntry = version; state.bucketSelections = selections[versions.indexOf(version)]!;
          state.currentBucket = state.bucketSelections[0]!.bucket; state.currentSelection = state.bucketSelections[0]!; render(); }); panel.append(row);
      }
    });
    panel.querySelector('[aria-keyshortcuts]')!.addEventListener('keydown', (event: any) => {
      actions('effort'); if (frozen) return;
      const at = state.bucketSelections.findIndex(c => c.bucket === state.currentBucket) + (event.key === 'ArrowRight' ? 1 : -1);
      if (!state.bucketSelections[at]) return;
      state.currentBucket = state.bucketSelections[at]!.bucket; state.currentSelection = state.bucketSelections[at]!; render();
    });
  };
  trigger.addEventListener('click', () => { if (!openFails) render(); });
  // Like ChatGPT's menu, Escape closes the picker wherever focus is inside it. Selection now
  // requires a proven close (upstream #2142), so the fixture must not ignore an Escape sent
  // to the open panel.
  let stayOpen = false;
  doc.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !stayOpen) doc.querySelector('[data-testid="composer-intelligence-picker-content"]')?.remove();
  });
  win.eval(fiberSource); win.eval(domSource);
  return { api: (win as any).CLF_DOM, state, props, selections, actions, trigger, freeze: () => { frozen = true; },
    keepOpen: () => { stayOpen = true; } };
}
it('reads localized nested models and future efforts from account state, excludes locked choices, and restores selection', async () => {
  const f = fixture();
  expect(await f.api.inspectModelSettings()).toEqual([
    { id: 'gpt-5-6-thinking', label: 'GPT-5.6 Sol', efforts: ['medium', 'high'], aliases: ['gpt-5-6-thinking'] },
    { id: 'future-model', label: 'Neues Modell', efforts: ['low', 'ultra'], aliases: ['future-model'] }
  ]);
  expect(f.state.selectedVersionEntry.id).toBe('latest'); expect(f.state.currentBucket).toBe(2);
  // Only restore the original High once; discovery never sweeps every power level.
  expect(f.actions.mock.calls.filter(([action]) => action === 'effort')).toHaveLength(1);
});
// 2026-10-13 (c8): one picker version that never confirmed its state discarded every family read.
// 2026-10-13 (c9): the closed GPT-6 trigger was readable but the picker did not open, and discovery
// reported no models (even a Free account), so the app could offer only ChatGPT's default.
it('publishes the family the closed picker proves when the picker itself will not open', async () => {
  const f = fixture(false, null, true);
  const failure = vi.fn(), nativeDefault = vi.fn();
  expect(await f.api.inspectModelSettings(() => true, failure, nativeDefault)).toEqual([
    { id: 'gpt-5-6-thinking', label: 'GPT-5.6 Sol', efforts: ['medium', 'high'], aliases: ['gpt-5-6-thinking'] }
  ]);
  expect(failure).not.toHaveBeenCalled();
  expect(nativeDefault).not.toHaveBeenCalled();
});
it('keeps the families it could read when another picker version cannot be confirmed', async () => {
  const f = fixture(false, 'future');
  const failure = vi.fn();
  expect(await f.api.inspectModelSettings(() => true, failure)).toEqual([
    { id: 'gpt-5-6-thinking', label: 'GPT-5.6 Sol', efforts: ['medium', 'high'], aliases: ['gpt-5-6-thinking'] }
  ]);
  expect(failure).toHaveBeenCalledWith('versions_skipped');
  expect(f.state.selectedVersionEntry.id).toBe('latest'); expect(f.state.currentBucket).toBe(2);
});
it('discovers account models when picker state and model data belong to adjacent React owners', async () => {
  const f = fixture(true);
  expect(await f.api.inspectModelSettings()).toEqual([
    { id: 'gpt-5-6-thinking', label: 'GPT-5.6 Sol', efforts: ['medium', 'high'], aliases: ['gpt-5-6-thinking'] },
    { id: 'future-model', label: 'Neues Modell', efforts: ['low', 'ultra'], aliases: ['future-model'] }
  ]);
  expect(f.state.selectedVersionEntry.id).toBe('latest');
  expect(f.state.currentBucket).toBe(2);
});
it('rejects a mounted composer hidden by Settings while recognizing the visible High picker', async () => {
  const f = fixture(), doc = page.window.document;
  doc.querySelector('button')!.textContent = 'High';
  expect(f.api.composerVisible()).toBe(true);
  const editor = doc.querySelector('#prompt-textarea')!;
  editor.setAttribute('aria-hidden', 'true');
  expect(f.api.composerVisible()).toBe(false);
  editor.removeAttribute('aria-hidden');
  doc.querySelector('form')!.setAttribute('inert', '');
  expect(f.api.composerVisible()).toBe(false);
  doc.querySelector('form')!.removeAttribute('inert');
  expect(f.api.composerVisible()).toBe(true);
  expect(await f.api.inspectModelSettings()).toHaveLength(2);
  expect(f.state.currentBucket).toBe(2);
});
it('confirms the exact model and effort and refuses visible upgrade-only entries', async () => {
  const f = fixture();
  expect(await f.api.selectModelSettings('future-model', 'ultra')).toBe(true);
  expect(f.state.currentSelection).toMatchObject({ modelSlug: 'future-model', thinkingEffort: 'ultra' });
  expect(await f.api.selectModelSettings('gpt-6-pro', 'pro')).toBe(false);
  expect(f.state.currentSelection).toMatchObject({ modelSlug: 'future-model', thinkingEffort: 'ultra' });
});
it('opens a version whose row shows a caption beside its name', async () => {
  const f = fixture(false, null, false, { caption: true });
  expect(await f.api.selectModelSettings('future-model', 'ultra')).toBe(true);
  expect(f.state.currentSelection).toMatchObject({ modelSlug: 'future-model', thinkingEffort: 'ultra' });
});
it('refuses a model in a version it cannot open as unreadable, not absent, and stays on the chat model', async () => {
  const f = fixture(false, null, false, { rowless: 'future' });
  expect(await f.api.selectModelSettings('future-model', 'ultra')).toBe(false);
  expect(f.api.modelSelectionFailureReason()).toBe('requested_choice_unreadable');
  expect(f.api.modelSelectionFailureDiagnostic()).toBe('unreadable_versions=future');
  expect(f.state.selectedVersionEntry.id).toBe('latest'); expect(f.state.currentBucket).toBe(2);
});
it('still selects a readable model when an unrelated version cannot be opened', async () => {
  const f = fixture(false, null, false, { rowless: 'future' });
  f.state.currentBucket = f.selections[0]![0]!.bucket; f.state.currentSelection = f.selections[0]![0]!;
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(f.state.currentSelection).toMatchObject({ modelSlug: 'gpt-5-6-thinking', thinkingEffort: 'extended' });
});
it('never leaves the opening version when its own row is missing, so it can always come back', async () => {
  const f = fixture(false, null, false, { rowless: 'latest' });
  expect(await f.api.selectModelSettings('future-model', 'ultra')).toBe(false);
  expect(f.api.modelSelectionFailureReason()).toBe('requested_choice_unreadable');
  expect(f.actions.mock.calls.filter(([action]) => action === 'version')).toHaveLength(0);
  expect(f.state.selectedVersionEntry.id).toBe('latest');
  const failure = vi.fn();
  expect(await f.api.inspectModelSettings(() => true, failure)).toEqual([
    { id: 'gpt-5-6-thinking', label: 'GPT-5.6 Sol', efforts: ['medium', 'high'], aliases: ['gpt-5-6-thinking'] }
  ]);
  expect(failure).toHaveBeenCalledWith('versions_skipped');
  expect(f.state.selectedVersionEntry.id).toBe('latest'); expect(f.state.currentBucket).toBe(2);
});
// Upstream #2142, adapted: success needs a proven close and a matching post-close read.
it('does not report a selection while the picker refuses to close', async () => {
  const f = fixture();
  f.keepOpen();
  expect(await f.api.selectModelSettings('future-model', 'ultra')).toBe(false);
  expect(f.api.modelSelectionFailureReason()).toBe('picker_close_failed');
});
it('refuses success when the owned native reasoning control disagrees after the picker closes', async () => {
  const f = fixture();
  f.trigger.setAttribute('data-composer-navigation-target', 'reasoning');
  f.trigger.setAttribute('data-selected-reasoning-effort', 'medium');
  f.state.currentBucket = f.selections[0]![0]!.bucket;
  f.state.currentSelection = f.selections[0]![0]!;
  // ChatGPT keeps High in picker state, but its native control reverts to Medium on close.
  page.window.document.addEventListener('keydown', event => {
    if ((event as KeyboardEvent).key === 'Escape') f.trigger.setAttribute('data-selected-reasoning-effort', 'medium');
  });
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(false);
  expect(f.api.modelSelectionFailureReason()).toBe('selection_changed_after_close');
  expect(f.api.modelSelectionFailureDiagnostic()).toMatch(/^native_reasoning_disagrees;samples=\d+;want=[^;]+;first=[^;]+;last=[^;]+;url_model=[^;]+$/);
  expect(f.state.currentSelection).toMatchObject({ thinkingEffort: 'extended' });
});
it('accepts the selection when the owned native reasoning control agrees after close', async () => {
  const f = fixture();
  f.trigger.setAttribute('data-composer-navigation-target', 'reasoning');
  f.trigger.setAttribute('data-selected-reasoning-effort', 'medium');
  f.state.currentBucket = f.selections[0]![0]!.bucket;
  f.state.currentSelection = f.selections[0]![0]!;
  page.window.document.addEventListener('keydown', event => {
    if ((event as KeyboardEvent).key === 'Escape') f.trigger.setAttribute('data-selected-reasoning-effort', 'high');
  });
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
});
it('waits for the closed native reasoning control to settle before rejecting a matching selection', async () => {
  const f = fixture();
  f.trigger.setAttribute('data-composer-navigation-target', 'reasoning');
  f.trigger.setAttribute('data-selected-reasoning-effort', 'medium');
  f.state.currentBucket = f.selections[0]![0]!.bucket;
  f.state.currentSelection = f.selections[0]![0]!;
  let updates = 0;
  page.window.document.addEventListener('keydown', event => {
    if ((event as KeyboardEvent).key !== 'Escape') return;
    page.window.setTimeout(() => {
      updates++;
      f.trigger.setAttribute('data-selected-reasoning-effort', 'high');
    }, 40);
  });
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(updates).toBe(1);
  expect(f.api.modelSelectionFailureReason()).toBeNull();
});
it('refuses a closed native reasoning control that briefly matches then reverts', async () => {
  const f = fixture();
  f.trigger.setAttribute('data-composer-navigation-target', 'reasoning');
  f.trigger.setAttribute('data-selected-reasoning-effort', 'medium');
  f.state.currentBucket = f.selections[0]![0]!.bucket;
  f.state.currentSelection = f.selections[0]![0]!;
  let reverted = false;
  page.window.document.addEventListener('keydown', event => {
    if ((event as KeyboardEvent).key !== 'Escape') return;
    f.trigger.setAttribute('data-selected-reasoning-effort', 'high');
    page.window.setTimeout(() => {
      reverted = true;
      f.trigger.setAttribute('data-selected-reasoning-effort', 'medium');
    }, 100);
  });
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(false);
  expect(reverted).toBe(true);
  expect(f.api.modelSelectionFailureReason()).toBe('selection_changed_after_close');
  expect(f.api.modelSelectionFailureDiagnostic()).toMatch(/^reverted_native_reasoning_disagrees;samples=\d+;want=[^;]+;first=[^;]+;last=[^;]+;url_model=[^;]+$/);
});
it('reports a selection changed by a failed opening click and never clicks again', async () => {
  const f = fixture(false, null, true);
  let clicks = 0;
  f.trigger.addEventListener('click', () => {
    clicks++;
    f.state.currentBucket = f.selections[0]![0]!.bucket;
    f.state.currentSelection = f.selections[0]![0]!;
  });
  expect(await f.api.selectModelSettings('future-model', 'ultra')).toBe(false);
  expect(f.api.modelSelectionFailureReason()).toBe('picker_selection_changed');
  expect(f.api.modelSelectionFailureDiagnostic()).toMatch(/^opening_before=[^;]+;opening_after=[^;]+;panel=missing$/);
  expect(clicks).toBe(1);
});
it('clicks the native High text rather than its Enter effort shortcut, then selects the version before effort', async () => {
  const f = fixture();
  f.trigger.setAttribute('data-composer-navigation-target', 'reasoning');
  f.trigger.textContent = 'High';
  f.trigger.setAttribute('data-selected-reasoning-effort', 'high');
  const shortcut = vi.fn(() => {
    f.state.currentBucket = f.selections[0]![0]!.bucket;
    f.state.currentSelection = f.selections[0]![0]!;
  });
  f.trigger.addEventListener('keydown', event => { if (event.key === 'Enter') shortcut(); });
  const click = vi.fn();
  f.trigger.addEventListener('click', click);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(shortcut).not.toHaveBeenCalled();
  expect(click).toHaveBeenCalledTimes(1);
  expect(f.actions.mock.calls).toEqual([['version'], ['effort']]);
  expect((await f.api.modelSelectionProof('5.6', 'high')).matches).toBe(true);
});
it('waits for the native picker trigger to become enabled before its only opening click', async () => {
  const f = fixture();
  f.trigger.setAttribute('disabled', '');
  const clicks = vi.fn();
  f.trigger.addEventListener('click', clicks);
  page.window.setTimeout(() => f.trigger.removeAttribute('disabled'), 80);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(clicks).toHaveBeenCalledTimes(1);
  expect(f.actions.mock.calls).toEqual([['version'], ['effort']]);
});
it('performs the four native picker clicks in order even when 5.6 High was already selected', async () => {
  const f = fixture();
  const steps: string[] = [];
  page.window.document.addEventListener('click', event => {
    const node = event.target as Element;
    if (node === f.trigger) steps.push('open-effort-picker');
    else if (node.matches('[role="menuitem"][aria-expanded]')) steps.push('open-model-versions');
    else if (node.matches('[role="menuitemradio"]')) steps.push('select-model-version');
    else if (node.matches('[role="menuitem"][aria-keyshortcuts]')) steps.push('select-effort');
  }, true);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(steps).toEqual(['open-effort-picker', 'open-model-versions', 'select-model-version', 'select-effort']);
  expect((await f.api.modelSelectionProof('5.6', 'high')).matches).toBe(true);
});
it('performs the same four-click path when the currently selected model is different', async () => {
  const f = fixture();
  f.state.selectedVersionEntry = f.props.modelsData.versions[1]!;
  f.state.bucketSelections = f.selections[1]!;
  f.state.currentBucket = f.selections[1]![0]!.bucket;
  f.state.currentSelection = f.selections[1]![0]!;
  const steps: string[] = [];
  page.window.document.addEventListener('click', event => {
    const node = event.target as Element;
    if (node === f.trigger) steps.push('open-effort-picker');
    else if (node.matches('[role="menuitem"][aria-expanded]')) steps.push('open-model-versions');
    else if (node.matches('[role="menuitemradio"]')) steps.push('select-model-version');
    else if (node.matches('[role="menuitem"][aria-keyshortcuts]')) steps.push('select-effort');
  }, true);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(steps).toEqual(['open-effort-picker', 'open-model-versions', 'select-model-version', 'select-effort']);
  expect(f.state.selectedVersionEntry.id).toBe('latest');
  expect(f.state.currentSelection).toMatchObject({ modelSlug: 'gpt-5-6-thinking', thinkingEffort: 'extended' });
});
it('refuses the final proof if the effort control click changes the requested selection', async () => {
  const f = fixture();
  page.window.document.addEventListener('click', event => {
    const node = event.target as Element;
    if (!node.matches('[role="menuitem"][aria-keyshortcuts]')) return;
    f.state.currentBucket = f.selections[0]![0]!.bucket;
    f.state.currentSelection = f.selections[0]![0]!;
  }, true);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(false);
  expect(f.api.modelSelectionFailureReason()).toBe('effort_selection_unconfirmed');
  expect((await f.api.modelSelectionProof('5.6', 'high')).matches).toBe(false);
});
it('waits for the reasoning control to become a genuine menu opener rather than clicking its slider shortcut', async () => {
  const f = fixture();
  f.trigger.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight');
  const clicks = vi.fn();
  f.trigger.addEventListener('click', clicks);
  page.window.setTimeout(() => f.trigger.removeAttribute('aria-keyshortcuts'), 80);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(clicks).toHaveBeenCalledTimes(1);
  expect(f.actions.mock.calls).toEqual([['version'], ['effort']]);
});
it('allows a partially mounted new-chat mode selector to finish loading before switching to Chat', async () => {
  const f = fixture(), doc = page.window.document;
  const work = doc.createElement('button');
  work.setAttribute('role', 'radio'); work.setAttribute('data-tpp-toggle-value', 'work');
  work.setAttribute('aria-checked', 'true');
  doc.body.append(work);
  const chat = doc.createElement('button');
  chat.setAttribute('role', 'radio'); chat.setAttribute('data-tpp-toggle-value', 'chatgpt');
  chat.setAttribute('aria-checked', 'false');
  chat.addEventListener('click', () => {
    chat.setAttribute('aria-checked', 'true');
    work.setAttribute('aria-checked', 'false');
  });
  page.window.setTimeout(() => doc.body.append(chat), 80);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(chat.getAttribute('aria-checked')).toBe('true');
  expect(f.actions.mock.calls).toEqual([['version'], ['effort']]);
});
it('refuses an opening click that moves effort even if the native menu mounts', async () => {
  const f = fixture();
  f.trigger.addEventListener('click', () => {
    f.state.currentBucket = f.selections[0]![0]!.bucket;
    f.state.currentSelection = f.selections[0]![0]!;
  });
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(false);
  expect(f.api.modelSelectionFailureReason()).toBe('picker_selection_changed');
  expect(f.api.modelSelectionFailureDiagnostic()).toMatch(/^opening_before=[^;]+;opening_after=[^;]+;panel=mounted$/);
  expect(f.actions).not.toHaveBeenCalled();
  expect(page.window.document.querySelector('[data-testid="composer-intelligence-picker-content"]')).toBeNull();
});
it('treats a stale pre-open state as stale when the menu mounts and the native effort did not move (C19)', async () => {
  const f = fixture();
  f.trigger.setAttribute('data-selected-reasoning-effort', 'medium');
  f.trigger.addEventListener('click', () => {
    f.state.currentBucket = f.selections[0]![0]!.bucket;
    f.state.currentSelection = f.selections[0]![0]!;
  });
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(f.state.currentSelection).toMatchObject({ modelSlug: 'gpt-5-6-thinking', thinkingEffort: 'extended' });
});
it.each(['5.6', 'gpt-5.6-sol', 'gpt-5-6', 'gpt-5-6-thinking'])('explicitly reselects the version and effort even with matching proof for %s', async requested => {
  const f = fixture(), trigger = page.window.document.querySelector('button')!;
  trigger.setAttribute('data-clf-selected-model', 'gpt-5-6-thinking');
  trigger.setAttribute('data-clf-selected-effort', 'high');
  trigger.setAttribute('data-clf-selected-route', page.window.location.pathname);
  expect(await f.api.selectModelSettings(requested, 'high')).toBe(true);
  expect(page.window.document.querySelector('[data-testid="composer-intelligence-picker-content"]')).toBeNull();
  expect(f.actions.mock.calls).toEqual([['version'], ['effort']]);
});
it('actively opens and selects even when fresh-document provider proof already matches', async () => {
  const f = fixture();
  expect(f.api.visibleModelSelection()).toBeNull();
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(f.api.visibleModelSelection()).toEqual({ model: 'gpt-5-6-thinking', reasoningEffort: 'high' });
  expect(page.window.document.querySelector('[data-testid="composer-intelligence-picker-content"]')).toBeNull();
  expect(f.actions.mock.calls).toEqual([['version'], ['effort']]);
});
it('refuses an already-selected Sol Medium when its native version row is unavailable', async () => {
  const f = fixture();
  f.state.currentBucket = f.selections[0]![0]!.bucket;
  f.state.currentSelection = f.selections[0]![0]!;
  const originalFiber = (f.trigger as any).__reactFiber$test;
  delete (f.trigger as any).__reactFiber$test;
  let opened = 0;
  f.trigger.addEventListener('click', () => {
    opened++;
    (f.trigger as any).__reactFiber$test = originalFiber;
    const panel = page.window.document.querySelector('[data-testid="composer-intelligence-picker-content"]');
    if (panel) panel.innerHTML = '<div role="menuitemradio">Other picker control</div>';
  });
  const api = f.api;
  const confirmed = await api.selectModelSettings('5.6', 'medium');
  expect(confirmed).toBe(false);
  expect(opened).toBe(1);
  expect(f.state.currentSelection).toMatchObject({ modelSlug: 'gpt-5-6-thinking', thinkingEffort: 'standard' });
  expect(page.window.document.querySelector('[data-testid="composer-intelligence-picker-content"]')).toBeNull();
  expect(api.modelSelectionFailureReason()).toBe('requested_choice_unreadable');
});
it('refuses the explicitly reselected Sol when the provider changes effort as the picker closes', async () => {
  const f = fixture();
  f.state.currentBucket = f.selections[0]![0]!.bucket;
  f.state.currentSelection = f.selections[0]![0]!;
  const originalFiber = (f.trigger as any).__reactFiber$test;
  delete (f.trigger as any).__reactFiber$test;
  f.trigger.addEventListener('click', () => {
    (f.trigger as any).__reactFiber$test = originalFiber;
  });
  page.window.document.addEventListener('keydown', event => {
    if ((event as KeyboardEvent).key !== 'Escape') return;
    f.state.currentBucket = f.selections[0]![1]!.bucket;
    f.state.currentSelection = f.selections[0]![1]!;
  });
  expect(await f.api.selectModelSettings('5.6', 'medium')).toBe(false);
  expect(f.api.modelSelectionFailureReason()).toBe('selection_changed_after_close');
});
it('refuses fresh GPT-6 High worker when matching provider state cannot be explicitly selected', async () => {
  page = new JSDOM('<form data-chatgpt-composer><div contenteditable="true" role="textbox"></div><button type="button" data-codex-intelligence-trigger data-selected-reasoning-effort="high">Models</button><button type="submit">Send</button></form>',
    { url: 'https://chatgpt.com/?clf=worker-test&model=gpt-6&reasoning_effort=high', runScripts: 'outside-only' });
  const win = page.window, doc = win.document;
  Object.defineProperty(win.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
  win.postMessage = (data: unknown) => queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', { data, source: win as unknown as Window, origin: win.location.origin })));
  const lanes = [
    { powerSettingIndex: 0, model: 'gpt-6', modelLabel: 'GPT-6', reasoningEffort: 'none', labels: { effort: 'Instant' } },
    { powerSettingIndex: 1, model: 'gpt-6-thinking', modelLabel: 'GPT-6', reasoningEffort: 'medium' },
    { powerSettingIndex: 2, model: 'gpt-6-thinking', modelLabel: 'GPT-6', reasoningEffort: 'high' },
  ];
  const props = { powerSelections: lanes, selectedPowerSelection: lanes[2],
    modelListConfig: { options: [{ id: 'gpt-6', label: 'GPT-6', selected: true }] }, modelSelectionDisabled: false };
  const trigger = doc.querySelector<HTMLButtonElement>('[data-codex-intelligence-trigger]')!;
  (trigger as any).__reactFiber$test = { memoizedProps: props, return: null };
  const clicks = vi.fn();
  trigger.addEventListener('click', clicks);
  win.eval(fiberSource); win.eval(domSource);
  const api = (win as any).CLF_DOM;
  expect(api.visibleModelSelection()).toBeNull();
  expect(await api.selectModelSettings('gpt-6', 'high')).toBe(false);
  expect(clicks).toHaveBeenCalledTimes(1);
  expect(doc.querySelector('[role="menu"]')).toBeNull();
  expect(api.modelSelectionFailureReason()).toBe('picker_open_failed');
  const clock = win.Date.now.bind(win.Date);
  let advance = 0;
  win.Date.now = () => clock() + (advance += 2200);
  expect(await api.selectModelSettings('gpt-6', 'medium')).toBe(false);
  expect(clicks).toHaveBeenCalled();
  expect(props.selectedPowerSelection).toBe(lanes[2]);
});
it('does not treat late provider hydration as a substitute for opening the picker', async () => {
  page = new JSDOM('<form data-chatgpt-composer><div contenteditable="true" role="textbox"></div><button type="button" data-codex-intelligence-trigger data-selected-reasoning-effort="high">Models</button><button type="submit">Send</button></form>',
    { url: 'https://chatgpt.com/?clf=late-worker&model=gpt-6&reasoning_effort=high#clf=late-worker', runScripts: 'outside-only' });
  const win = page.window, doc = win.document;
  Object.defineProperty(win.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
  win.postMessage = (data: unknown) => queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', { data, source: win as unknown as Window, origin: win.location.origin })));
  const medium = { powerSettingIndex: 1, model: 'gpt-6-thinking', modelLabel: 'GPT-6', reasoningEffort: 'medium' };
  const high = { powerSettingIndex: 2, model: 'gpt-6-thinking', modelLabel: 'GPT-6', reasoningEffort: 'high' };
  const props = { powerSelections: [medium, high], selectedPowerSelection: medium,
    modelListConfig: { options: [{ id: 'gpt-6', label: 'GPT-6', selected: true }] }, modelSelectionDisabled: false };
  const trigger = doc.querySelector<HTMLButtonElement>('[data-codex-intelligence-trigger]')!;
  (trigger as any).__reactFiber$test = { memoizedProps: props, return: null };
  trigger.setAttribute('data-clf-picker-route', '/');
  const clicks = vi.fn();
  trigger.addEventListener('click', clicks);
  win.eval(fiberSource); win.eval(domSource);
  win.setTimeout(() => { props.selectedPowerSelection = high; }, 75);
  const api = (win as any).CLF_DOM;
  expect(await api.selectModelSettings('gpt-6', 'high')).toBe(false);
  expect(clicks).toHaveBeenCalledTimes(1);
  expect(doc.querySelector('[role="menu"]')).toBeNull();
  expect(props.selectedPowerSelection).toBe(high);
  const clock = win.Date.now.bind(win.Date);
  win.setTimeout(() => {
    props.selectedPowerSelection = medium;
    let advance = 0;
    win.Date.now = () => clock() + (advance += 2200);
  }, 65);
  expect(await api.selectModelSettings('gpt-6', 'high')).toBe(false);
  expect(clicks).toHaveBeenCalled();
  expect(props.selectedPowerSelection).toBe(medium);
});
function wireShellVersionRows(panel: HTMLElement, options: {id: string; label: string; selected: boolean}[]) {
  const heading = panel.querySelector<HTMLElement>('[data-model-picker-view-toggle]')!;
  const effort = panel.querySelector<HTMLElement>('[aria-keyshortcuts]')!;
  heading.addEventListener('click', () => {
    panel.replaceChildren(...options.map(option => {
      const row = panel.ownerDocument.createElement('div');
      row.setAttribute('role', 'menuitemradio');
      row.setAttribute('aria-checked', String(option.selected));
      row.textContent = option.label;
      row.addEventListener('click', () => {
        for (const item of options) item.selected = item === option;
        panel.replaceChildren(heading, effort);
      });
      return row;
    }));
  });
}

it('selects the GPT-6 version then its exact High lane on a marked worker', async () => {
  page = new JSDOM('<form data-chatgpt-composer><div contenteditable="true" role="textbox"></div><button type="button" data-codex-intelligence-trigger data-selected-reasoning-effort="none">Models</button><button type="submit">Send</button></form>',
    { url: 'https://chatgpt.com/?clf=worker-native-select&model=gpt-6&reasoning_effort=high#clf=worker-native-select', runScripts: 'outside-only' });
  const win = page.window, doc = win.document;
  Object.defineProperty(win.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
  win.postMessage = (data: unknown) => queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', { data, source: win as unknown as Window, origin: win.location.origin })));
  const instant = { powerSettingIndex: 0, model: 'gpt-6', modelLabel: 'GPT-6', reasoningEffort: 'none', labels: { effort: 'Instant' } };
  const high = { powerSettingIndex: 1, model: 'gpt-6-thinking', modelLabel: 'GPT-6', reasoningEffort: 'high', labels: { effort: 'High' } };
  const props = { powerSelections: [instant, high], selectedPowerSelection: instant,
    modelListConfig: { options: [{ id: 'gpt-6', label: 'GPT-6', selected: true }] }, modelSelectionDisabled: false };
  const trigger = doc.querySelector<HTMLButtonElement>('[data-codex-intelligence-trigger]')!;
  (trigger as any).__reactFiber$test = { memoizedProps: props, return: null };
  trigger.setAttribute('data-clf-picker-route', '/');
  const clicks = vi.fn(), arrows = vi.fn();
  trigger.addEventListener('click', () => {
    clicks();
    if (doc.querySelector('[data-model-picker-view]')) return;
    const menu = doc.createElement('div'); menu.setAttribute('role', 'menu');
    const panel = doc.createElement('div'); panel.setAttribute('data-model-picker-view', '');
    (panel as any).__reactFiber$test = { memoizedProps: props, return: null };
    panel.innerHTML = '<div role="menuitem" data-model-picker-view-toggle></div><div role="menuitem" aria-keyshortcuts="ArrowLeft ArrowRight"></div>';
    panel.querySelector('[aria-keyshortcuts]')!.addEventListener('keydown', (key: any) => {
      arrows();
      if (key.key === 'ArrowRight') props.selectedPowerSelection = high;
      trigger.setAttribute('data-selected-reasoning-effort', props.selectedPowerSelection.reasoningEffort);
    });
    wireShellVersionRows(panel, props.modelListConfig.options);
    panel.addEventListener('keydown', (key: any) => { if (key.key === 'Escape') menu.remove(); });
    menu.append(panel); doc.body.append(menu);
  });
  win.eval(fiberSource); win.eval(domSource);
  const api = (win as any).CLF_DOM;
  expect(await api.selectModelSettings('gpt-6', 'high')).toBe(true);
  expect(clicks).toHaveBeenCalledTimes(1);
  expect(arrows).toHaveBeenCalledTimes(1);
  expect(doc.querySelector('[data-model-picker-view]')).toBeNull();
  expect(props.selectedPowerSelection).toBe(high);
  expect(api.modelSelectionFailureReason()).toBeNull();
});
it('does not treat current-model proof as confirmation when the requested effort differs', async () => {
  const f = fixture(), trigger = page.window.document.querySelector('button')!;
  f.state.currentBucket = f.selections[0]![0]!.bucket;
  f.state.currentSelection = f.selections[0]![0]!;
  const opened = vi.fn();
  trigger.addEventListener('click', opened);
  trigger.setAttribute('data-clf-selected-model', 'gpt-5-6-thinking');
  trigger.setAttribute('data-clf-selected-effort', 'medium');
  trigger.setAttribute('data-clf-selected-route', page.window.location.pathname);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(opened).toHaveBeenCalled();
  expect(f.state.currentSelection).toMatchObject({ modelSlug: 'gpt-5-6-thinking', thinkingEffort: 'extended' });
});
it('reports a bounded diagnostic when no native model picker trigger exists', async () => {
  page = new JSDOM('<form><div id="prompt-textarea" contenteditable="true"></div><button data-testid="send-button">Send</button></form>', { url: 'https://chatgpt.com/', runScripts: 'outside-only' });
  Object.defineProperty(page.window.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
  page.window.eval(domSource);
  const api = (page.window as any).CLF_DOM;
  expect(await api.selectModelSettings('5.6', 'high')).toBe(false);
  expect(api.modelSelectionFailureReason()).toBe('picker_trigger_missing');
});
it('selects the native labelled model control when ChatGPT renders it as a sibling of the composer form', async () => {
  const f = fixture(), doc = page.window.document;
  const editor = doc.querySelector('#prompt-textarea')!;
  editor.removeAttribute('id'); editor.setAttribute('role', 'textbox');
  const trigger = doc.querySelector('button')!;
  trigger.removeAttribute('aria-haspopup');
  trigger.setAttribute('aria-label', 'Select ChatGPT model');
  const form = doc.querySelector('form')!;
  form.before(trigger);
  expect(form.contains(trigger)).toBe(false);
  expect(await f.api.selectModelSettings('gpt-5-6-thinking', 'high')).toBe(true);
  expect(f.state.currentSelection).toMatchObject({ modelSlug: 'gpt-5-6-thinking', thinkingEffort: 'extended' });
});
it('selects a native picker beside the composer without relying on an English aria-label', async () => {
  const f = fixture(), doc = page.window.document;
  const trigger = doc.querySelector('button')!;
  trigger.removeAttribute('aria-haspopup');
  trigger.setAttribute('aria-label', 'Välj ChatGPT-modell');
  trigger.setAttribute('data-codex-intelligence-trigger', '');
  const form = doc.querySelector('form')!;
  form.before(trigger);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(f.state.currentSelection).toMatchObject({ modelSlug: 'gpt-5-6-thinking', thinkingEffort: 'extended' });
});
it('uses the alternate shell picker owner and portal without requiring the classic picker test id', async () => {
  page = new JSDOM('<form data-chatgpt-composer><div contenteditable="true" role="textbox"></div><button type="button" data-codex-intelligence-trigger data-selected-reasoning-effort="high">Select ChatGPT model</button><button type="submit">Send</button></form>',
    { url: 'https://chatgpt.com/c/shell-picker', runScripts: 'outside-only' });
  const win = page.window, doc = win.document;
  Object.defineProperty(win.HTMLElement.prototype, 'getClientRects', { value() { return this.hidden ? [] : [{}]; } });
  win.postMessage = (data: unknown) => queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', { data, source: win as unknown as Window, origin: win.location.origin })));
  const medium = { powerSettingIndex: 0, model: 'gpt-5-6-thinking', modelLabel: 'GPT-5.6 Sol', reasoningEffort: 'medium' };
  const high = { powerSettingIndex: 1, model: 'gpt-5-6-thinking', modelLabel: 'GPT-5.6 Sol', reasoningEffort: 'high' };
  const props: any = { powerSelections: [medium, high], selectedPowerSelection: high,
    modelListConfig: { options: [{ id: '5.6', label: 'GPT-5.6 Sol', selected: true }] }, modelSelectionDisabled: false };
  const trigger = doc.querySelector<HTMLElement>('[data-codex-intelligence-trigger]')!;
  const fiber = { memoizedProps: props, return: null };
  (trigger as any).__reactFiber$test = fiber;
  const render = () => {
    const menu = doc.createElement('div'); menu.setAttribute('role', 'menu');
    const panel = doc.createElement('div'); panel.setAttribute('data-model-picker-view', '');
    (panel as any).__reactFiber$test = fiber;
    panel.innerHTML = '<div role="menuitem" data-model-picker-view-toggle></div><div role="menuitem" aria-keyshortcuts="ArrowLeft ArrowRight"></div>';
    panel.querySelector('[aria-keyshortcuts]')!.addEventListener('keydown', (event: any) => {
      props.selectedPowerSelection = event.key === 'ArrowLeft' ? medium : high;
      trigger.setAttribute('data-selected-reasoning-effort', props.selectedPowerSelection.reasoningEffort);
    });
    wireShellVersionRows(panel, props.modelListConfig.options);
    panel.addEventListener('keydown', (event: any) => { if (event.key === 'Escape') menu.remove(); });
    menu.append(panel); doc.body.append(menu);
  };
  trigger.addEventListener('click', () => { if (!doc.querySelector('[data-model-picker-view]')) render(); });
  win.eval(fiberSource); win.eval(domSource);
  const api = (win as any).CLF_DOM;
  // Same-pair sends are confirmed passively and never have to open the menu.
  expect(await api.selectModelSettings('gpt-5-6-thinking', 'high')).toBe(true);
  expect(doc.querySelector('[data-model-picker-view]')).toBeNull();
  // A real change opens the alternate portal, drives its native power control and closes it.
  expect(await api.selectModelSettings('gpt-5-6-thinking', 'medium')).toBe(true);
  expect(props.selectedPowerSelection).toBe(medium);
  expect(doc.querySelector('[data-model-picker-view]')).toBeNull();
});
it('reads GPT-6 Instant and thinking lanes as one family, and names "5.6" in full (ported from Chat On Steroids 2.1.31)', async () => {
  // ChatGPT's picker as observed 2026-10-07: gpt-6 (Instant) and gpt-6-thinking (Medium, High) under one name,
  // and older models by number alone. GPT-5.6 Sol is no longer offered.
  page = new JSDOM('<form data-chatgpt-composer><div contenteditable="true" role="textbox"></div><button type="button" data-codex-intelligence-trigger data-selected-reasoning-effort="high">Select ChatGPT model</button><button type="submit">Send</button></form>',
    { url: 'https://chatgpt.com/c/gpt6-picker', runScripts: 'outside-only' });
  const win = page.window, doc = win.document;
  Object.defineProperty(win.HTMLElement.prototype, 'getClientRects', { value() { return this.hidden ? [] : [{}]; } });
  win.postMessage = (data: unknown) => queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', { data, source: win as unknown as Window, origin: win.location.origin })));
  const lanes = [
    { powerSettingIndex: 0, model: 'gpt-6', modelLabel: 'GPT-6', reasoningEffort: 'none', sliderLabel: 'Instant', labels: { effort: 'Instant' } },
    { powerSettingIndex: 1, model: 'gpt-6-thinking', modelLabel: 'GPT-6', reasoningEffort: 'medium' },
    { powerSettingIndex: 2, model: 'gpt-6-thinking', modelLabel: 'GPT-6', reasoningEffort: 'high' },
    { powerSettingIndex: 3, model: 'gpt-5-6-instant', modelLabel: '5.6', reasoningEffort: 'none', sliderLabel: 'Instant', labels: { effort: 'Instant' } },
    { powerSettingIndex: 4, model: 'gpt-5-6-thinking', modelLabel: '5.6', reasoningEffort: 'high' }
  ];
  const props: any = { powerSelections: lanes, selectedPowerSelection: lanes[2],
    modelListConfig: { options: [{ id: 'gpt-6', label: 'GPT-6', selected: true }] }, modelSelectionDisabled: false };
  const trigger = doc.querySelector<HTMLElement>('[data-codex-intelligence-trigger]')!;
  const fiber = { memoizedProps: props, return: null };
  (trigger as any).__reactFiber$test = fiber;
  trigger.addEventListener('click', () => {
    if (doc.querySelector('[data-model-picker-view]')) return;
    const menu = doc.createElement('div'); menu.setAttribute('role', 'menu');
    const panel = doc.createElement('div'); panel.setAttribute('data-model-picker-view', '');
    (panel as any).__reactFiber$test = fiber;
    panel.innerHTML = '<div role="menuitem" data-model-picker-view-toggle></div><div role="menuitem" aria-keyshortcuts="ArrowLeft ArrowRight"></div>';
    panel.querySelector('[aria-keyshortcuts]')!.addEventListener('keydown', (key: any) => {
      const at = lanes.indexOf(props.selectedPowerSelection) + (key.key === 'ArrowRight' ? 1 : -1);
      if (lanes[at]) props.selectedPowerSelection = lanes[at];
    });
    wireShellVersionRows(panel, props.modelListConfig.options);
    panel.addEventListener('keydown', (key: any) => { if (key.key === 'Escape') menu.remove(); });
    menu.append(panel); doc.body.append(menu);
  });
  win.eval(fiberSource); win.eval(domSource);
  const failures: unknown[] = [];
  const models = await (win as any).CLF_DOM.inspectModelSettings(() => true, (reason: unknown) => failures.push(reason), () => {});
  expect(failures).toEqual([]);
  expect(models.find((model: any) => model.id === 'gpt-6')).toEqual({ id: 'gpt-6', label: 'GPT-6', efforts: ['none', 'medium', 'high'], aliases: ['gpt-6', 'gpt-6-thinking'] });
  expect(models.find((model: any) => model.id === 'gpt-5-6')).toMatchObject({ label: 'GPT-5.6', efforts: ['none', 'high'] });
  // The grouped family is actionable, not discovery-only: Eve can move between GPT-6's
  // automatic Instant lane and its thinking lanes while preserving the provider's exact slug.
  expect(await (win as any).CLF_DOM.selectModelSettings('gpt-6', 'none')).toBe(true);
  expect(props.selectedPowerSelection).toBe(lanes[0]);
  expect(await (win as any).CLF_DOM.selectModelSettings('gpt-6', 'medium')).toBe(true);
  expect(props.selectedPowerSelection).toBe(lanes[1]);
  expect(await (win as any).CLF_DOM.selectModelSettings('gpt-6', 'high')).toBe(true);
  expect(props.selectedPowerSelection).toBe(lanes[2]);
  // Shell picker group ids can contain colons. They must not be confused with
  // execution slugs such as `gpt-6-thinking`, which retain the strict allowlist.
  props.modelListConfig.options[0].id = 'gpt-6-pro:';
  expect(await (win as any).CLF_DOM.inspectModelSettings()).toContainEqual({
    id: 'gpt-6', label: 'GPT-6', efforts: ['none', 'medium', 'high'], aliases: ['gpt-6', 'gpt-6-thinking']
  });
  expect(await (win as any).CLF_DOM.selectModelSettings('gpt-6-pro:', 'pro')).toBe(false);
});
it('collapses equivalent intelligence and reasoning controls to one exact shell picker owner', async () => {
  page = new JSDOM('<form data-chatgpt-composer><div contenteditable="true" role="textbox"></div><button type="button" data-codex-intelligence-trigger data-selected-reasoning-effort="high">Select ChatGPT model</button><button type="button" data-composer-navigation-target="reasoning">Reasoning</button><button type="submit">Send</button></form>',
    { url: 'https://chatgpt.com/c/double-shell-picker', runScripts: 'outside-only' });
  const win = page.window, doc = win.document;
  Object.defineProperty(win.HTMLElement.prototype, 'getClientRects', { value() { return this.hidden ? [] : [{}]; } });
  win.postMessage = (data: unknown) => queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', { data, source: win as unknown as Window, origin: win.location.origin })));
  const medium = { powerSettingIndex: 0, model: 'gpt-5-6-thinking', modelLabel: 'GPT-5.6 Sol', reasoningEffort: 'medium' };
  const high = { powerSettingIndex: 1, model: 'gpt-5-6-thinking', modelLabel: 'GPT-5.6 Sol', reasoningEffort: 'high' };
  const props: any = { powerSelections: [medium, high], selectedPowerSelection: high,
    modelListConfig: { options: [{ id: '5.6', label: 'GPT-5.6 Sol', selected: true }] }, modelSelectionDisabled: false };
  const owner = { memoizedProps: props, return: null };
  const intelligence = doc.querySelector<HTMLElement>('[data-codex-intelligence-trigger]')!;
  const reasoning = doc.querySelector<HTMLElement>('[data-composer-navigation-target="reasoning"]')!;
  (intelligence as any).__reactFiber$test = owner;
  (reasoning as any).__reactFiber$test = owner;
  const render = () => {
    const menu = doc.createElement('div'); menu.setAttribute('role', 'menu');
    const panel = doc.createElement('div'); panel.setAttribute('data-model-picker-view', '');
    (panel as any).__reactFiber$test = owner;
    panel.innerHTML = '<div role="menuitem" data-model-picker-view-toggle></div><div role="menuitem" aria-keyshortcuts="ArrowLeft ArrowRight"></div>';
    panel.querySelector('[aria-keyshortcuts]')!.addEventListener('keydown', (event: any) => {
      props.selectedPowerSelection = event.key === 'ArrowLeft' ? medium : high;
      intelligence.setAttribute('data-selected-reasoning-effort', props.selectedPowerSelection.reasoningEffort);
    });
    wireShellVersionRows(panel, props.modelListConfig.options);
    panel.addEventListener('keydown', (event: any) => { if (event.key === 'Escape') menu.remove(); });
    menu.append(panel); doc.body.append(menu);
  };
  intelligence.addEventListener('click', () => { if (!doc.querySelector('[data-model-picker-view]')) render(); });
  win.eval(fiberSource); win.eval(domSource);
  const api = (win as any).CLF_DOM;
  expect(await api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(intelligence.getAttribute('data-clf-picker-route')).toBe(win.location.pathname);
  expect(reasoning.hasAttribute('data-clf-picker-route')).toBe(false);
  expect(await api.selectModelSettings('5.6', 'medium')).toBe(true);
  expect(props.selectedPowerSelection).toBe(medium);
});
it('keeps conflicting provider picker owners ambiguous even when both controls share one composer', async () => {
  page = new JSDOM('<form data-chatgpt-composer><div contenteditable="true" role="textbox"></div><button type="button" data-codex-intelligence-trigger>Select ChatGPT model</button><button type="button" data-composer-navigation-target="reasoning">Reasoning</button><button type="submit">Send</button></form>',
    { url: 'https://chatgpt.com/c/conflicting-shell-picker', runScripts: 'outside-only' });
  const win = page.window, doc = win.document;
  Object.defineProperty(win.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
  win.postMessage = (data: unknown) => queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', { data, source: win as unknown as Window, origin: win.location.origin })));
  const state = (model: string) => ({ memoizedProps: {
    powerSelections: [{ powerSettingIndex: 0, model, modelLabel: model, reasoningEffort: 'medium' }],
    selectedPowerSelection: { powerSettingIndex: 0, model, modelLabel: model, reasoningEffort: 'medium' },
    modelListConfig: { options: [{ id: model, label: model, selected: true }] }, modelSelectionDisabled: false
  }, return: null });
  (doc.querySelector('[data-codex-intelligence-trigger]') as any).__reactFiber$test = state('gpt-5-6-thinking');
  (doc.querySelector('[data-composer-navigation-target="reasoning"]') as any).__reactFiber$test = state('future-model');
  win.eval(fiberSource); win.eval(domSource);
  const api = (win as any).CLF_DOM;
  vi.useFakeTimers();
  const selected = api.selectModelSettings('5.6', 'medium');
  await vi.advanceTimersByTimeAsync(60_000);
  vi.useRealTimers();
  expect(await selected).toBe(false);
  expect(api.modelSelectionFailureReason()).toBe('picker_trigger_ambiguous');
  expect(doc.querySelectorAll('[data-clf-picker-route]')).toHaveLength(0);
});
it('groups provider family lanes and selects Pro through the same family instead of a separate execution slug', async () => {
  const f = fixture();
  const version = f.props.modelsData.versions[0]!;
  version.id = '5.6'; version.displayTextForIntelligence = 'GPT-5.6 Sol';
  for (const selection of f.selections[0]!) (selection.category as any).modelVersion = '5.6';
  const pro = f.selections[0]![2]!;
  pro.modelSlug = 'gpt-5-6-pro'; pro.availability.status = 'available'; pro.category.shortLabel = '5.6 Pro';
  expect(await f.api.inspectModelSettings()).toContainEqual({ id: '5.6', label: 'GPT-5.6 Sol', efforts: ['medium', 'high', 'pro'], aliases: ['gpt-5-6-thinking', 'gpt-5-6-pro'] });
  expect(await f.api.selectModelSettings('5.6', 'pro')).toBe(true);
  expect(f.state.currentSelection.modelSlug).toBe('gpt-5-6-pro');
  // Existing stored family display slugs retain their requested Pro effort too.
  expect(await f.api.selectModelSettings('gpt-5.6-sol', 'pro')).toBe(true);
});
it('reads an already-open version submenu and restores its original exact power', async () => {
  const f = fixture();
  page.window.document.querySelector('button')!.click();
  (page.window.document.querySelector('[aria-expanded]') as HTMLElement).click();
  expect(page.window.document.querySelectorAll('[role=menuitemradio]')).toHaveLength(2);
  expect(await f.api.inspectModelSettings()).toHaveLength(2);
  expect(f.state.selectedVersionEntry.id).toBe('latest');
  expect(f.state.currentSelection).toMatchObject({ modelSlug: 'gpt-5-6-thinking', thinkingEffort: 'extended' });
});
it('invalidates mounted selection proof when provider state becomes unrecognized', async () => {
  const f = fixture();
  page.window.document.querySelector('button')!.click();
  const read = async () => {
    await new Promise<void>(resolve => {
      const receive = (event: MessageEvent) => { if (event.data?.source === 'clf-picker-reply') { page.window.removeEventListener('message', receive as any); resolve(); } };
      page.window.addEventListener('message', receive as any);
      page.window.postMessage({ source: 'clf-picker-ask', nonce: 'fixture' }, page.window.location.origin);
    });
    return f.api.visibleModelSelection();
  };
  expect(await read()).toEqual({ model: 'gpt-5-6-thinking', reasoningEffort: 'high' });
  f.state.currentSelection.thinkingEffort = 'unknown-provider-value';
  expect(await read()).toBeNull();
});
// Chat On Steroids #1905/#1907 (MIT): an account picker can list colon ids, unknown Work efforts
// and dozens of entries. One unreadable unselected entry must not hide the known selected model;
// an unreadable selected entry still proves nothing.
describe('an expanded account model menu', () => {
  const extras = (count: number) => Array.from({ length: count }, (_, index) => ({
    bucket: 40 + index,
    modelSlug: index % 2 ? `research:preview-${index}` : `work-model-${index}`,
    thinkingEffort: index % 2 ? 'standard' : 'deliberate-work',
    availability: { status: 'available' },
    category: { modelLane: 'thinking', shortLabel: `Extra ${index}` }
  }));
  const read = async (f: ReturnType<typeof fixture>) => {
    await new Promise<void>(resolve => {
      const receive = (event: MessageEvent) => { if (event.data?.source === 'clf-picker-reply') { page.window.removeEventListener('message', receive as any); resolve(); } };
      page.window.addEventListener('message', receive as any);
      page.window.postMessage({ source: 'clf-picker-ask', nonce: 'fixture' }, page.window.location.origin);
    });
    return f.api.visibleModelSelection();
  };

  it('confirms the exact selected model and effort beside unreadable entries and more than twelve choices', async () => {
    const f = fixture();
    f.selections[0]!.push(...extras(14));
    page.window.document.querySelector('button')!.click();
    expect(await read(f)).toEqual({ model: 'gpt-5-6-thinking', reasoningEffort: 'high' });
    const models = await f.api.inspectModelSettings();
    expect(models[0]).toEqual({ id: 'gpt-5-6-thinking', label: 'GPT-5.6 Sol', efforts: ['medium', 'high'], aliases: ['gpt-5-6-thinking'] });
    // Readable extra entries are offered; unreadable ones are skipped, never guessed.
    expect(JSON.stringify(models)).not.toContain('research:preview');
    expect(JSON.stringify(models)).not.toContain('deliberate');
  });

  it('accepts a provider version group ending with colon without treating it as an executable model slug', async () => {
    const f = fixture();
    f.props.modelsData.versions[0]!.id = 'gpt-6-pro:';
    f.props.modelsData.versions[0]!.displayTextForIntelligence = 'GPT-6 Pro';
    for (const selection of f.selections[0]!) (selection.category as any).modelVersion = 'gpt-6-pro:';
    expect(await read(f)).toEqual({ model: 'gpt-5-6-thinking', reasoningEffort: 'high' });
    expect(await f.api.inspectModelSettings()).toContainEqual({
      id: 'gpt-5-6-thinking', label: 'GPT-6 Pro', efforts: ['medium', 'high'], aliases: ['gpt-5-6-thinking']
    });
    expect(await f.api.selectModelSettings('gpt-5-6-thinking', 'high')).toBe(true);

    // A colon is allowed for the GROUP identity only. A native execution slug containing
    // that colon still fails the existing exact slug validator: never offer or send it.
    f.state.currentSelection.modelSlug = 'gpt-6-pro:';
    expect(await read(f)).toBeNull();
    expect(await f.api.selectModelSettings('gpt-6-pro:', 'pro')).toBe(false);
  });

  it('refuses when the selected entry itself is unreadable', async () => {
    const f = fixture();
    const [odd] = extras(2).slice(1);
    f.selections[0]!.push(odd!);
    f.state.currentBucket = odd!.bucket;
    f.state.currentSelection = odd as never;
    page.window.document.querySelector('button')!.click();
    expect(await read(f)).toBeNull();
  });

  it('still refuses an unbounded menu', async () => {
    const f = fixture();
    f.selections[0]!.push(...extras(70));
    page.window.document.querySelector('button')!.click();
    expect(await read(f)).toBeNull();
  });
});
it.each([false, true])('observes direct Chrome selection with the picker closed and invalidates another route (idless=%s)', async idless => {
  const f = fixture();
  if (idless) {
    const editor = page.window.document.querySelector('#prompt-textarea')!;
    editor.removeAttribute('id');
    editor.setAttribute('role', 'textbox');
  }
  page.window.document.querySelector('[data-testid="composer-trailing-actions"]')!.removeAttribute('data-testid');
  const plus = page.window.document.createElement('button');
  plus.id = 'composer-plus-btn'; plus.setAttribute('aria-haspopup', 'menu');
  page.window.document.querySelector('form')!.append(plus);
  const trigger = page.window.document.querySelector('button')!;
  trigger.textContent = idless ? 'Thinking effortExtra High' : 'Extra High';
  (trigger as any).__reactFiber$test = { memoizedProps: {}, return: { memoizedProps: { currentModelId: 'gpt-5-6-thinking' }, return: null } };
  const scan = () => new Promise<void>(resolve => {
    const receive = (event: MessageEvent) => { if (event.data?.source === 'clf-fiber-reply') { page.window.removeEventListener('message', receive as any); resolve(); } };
    page.window.addEventListener('message', receive as any);
    page.window.postMessage({ source: 'clf-fiber-ask', nonce: 'passive-test' }, page.window.location.origin);
  });
  await scan();
  expect(page.window.document.querySelector('[data-testid="composer-intelligence-picker-content"]')).toBeNull();
  expect(f.actions).not.toHaveBeenCalled();
  expect(f.api.visibleModelSelection()).toEqual({ model: 'gpt-5-6-thinking', reasoningEffort: 'xhigh' });
  const owner = (trigger as any).__reactFiber$test.return;
  owner.return = { memoizedProps: { currentModelId: 'different-model' }, return: null };
  await scan();
  expect(f.api.visibleModelSelection()).toBeNull();
  owner.return = null;
  await scan();
  page.window.history.pushState({}, '', '/c/other');
  expect(f.api.visibleModelSelection()).toBeNull();
  trigger.textContent = 'Unrecognized effort';
  await scan();
  page.window.history.pushState({}, '', '/');
  expect(f.api.visibleModelSelection()).toBeNull();
});
it('invalidates closed model proof when an idless composer becomes ambiguous', async () => {
  const f = fixture(), doc = page.window.document;
  const editor = doc.querySelector('#prompt-textarea')!;
  editor.removeAttribute('id'); editor.setAttribute('role', 'textbox');
  // One version permits passive account discovery without opening a portal.
  f.props.modelsData.versions.splice(1);
  expect(await f.api.inspectModelSettings()).toHaveLength(1);
  expect(f.api.visibleModelSelection()).toMatchObject({ model: 'gpt-5-6-thinking' });
  const duplicate = doc.createElement('form');
  duplicate.innerHTML = '<div role="textbox" contenteditable="true"></div><button data-testid="send-button">Send</button>';
  doc.body.append(duplicate);
  await new Promise<void>(resolve => {
    const receive = (event: MessageEvent) => {
      if (event.data?.source !== 'clf-picker-reply') return;
      page.window.removeEventListener('message', receive as any); resolve();
    };
    page.window.addEventListener('message', receive as any);
    page.window.postMessage({ source: 'clf-picker-ask', nonce: 'ambiguous-composer' }, page.window.location.origin);
  });
  expect(f.api.visibleModelSelection()).toBeNull();
});
it.each([false, true])('keeps an explicit model denial unavailable even when picker evidence is split (split=%s)', async split => {
  const f = fixture(split); (f.props.modelSwitcherDenialsBySlug as any)['future-model'] = { reason: 'workspace_policy' };
  expect(await f.api.inspectModelSettings()).toEqual([{ id: 'gpt-5-6-thinking', label: 'GPT-5.6 Sol', efforts: ['medium', 'high'], aliases: ['gpt-5-6-thinking'] }]);
});
it('recognizes the provider min effort as Low without invalidating the account catalog', async () => {
  const f = fixture(); f.selections[0]![0]!.thinkingEffort = 'min';
  expect(await f.api.inspectModelSettings()).toContainEqual({ id: 'gpt-5-6-thinking', label: 'GPT-5.6 Sol', efforts: ['low', 'high'], aliases: ['gpt-5-6-thinking'] });
});
it('does not mutate the picker after navigation ownership is lost', async () => {
  const f = fixture(); expect(await f.api.selectModelSettings('future-model', 'ultra', () => false)).toBe(false);
  expect(f.actions).not.toHaveBeenCalled();
});
it('projects an allowlist rather than leaking conversation props through the bridge', async () => {
  const f = fixture(); const replies: unknown[] = [];
  page.window.addEventListener('message', event => { if (event.data?.source === 'clf-picker-reply') replies.push(event.data); });
  await f.api.inspectModelSettings();
  expect(replies.length).toBeGreaterThan(0);
  expect(JSON.stringify(replies)).not.toMatch(/privateSecret|must-never-cross|conversation|modelsData/);
});
