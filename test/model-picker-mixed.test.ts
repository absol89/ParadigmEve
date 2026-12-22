import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { it, expect } from 'vitest';
import { CHATGPT_SOL_RETIREMENT_AT, validExplicitPickerProof } from '../src/shared/chat-models.js';
const shippedCutoff = 'Date.UTC(2026, 11, 22, 23)';
const shippedDomSource = readFileSync(new URL('../extension/chatgpt-dom.js', import.meta.url), 'utf8');
const domSource = shippedDomSource.replace(shippedCutoff, String(CHATGPT_SOL_RETIREMENT_AT));
const fiberSource = readFileSync(new URL('../extension/fiber.js', import.meta.url), 'utf8');
function setup(landing: number, revert: boolean, startOn62 = false, omitSolHigh = false, now = Date.now(), closeOnEffort = false) {
  const page = new JSDOM('<form data-chatgpt-composer><div contenteditable="true" role="textbox" id="prompt-textarea"></div><button type="button" data-codex-intelligence-trigger>Select ChatGPT model</button><button type="submit">Send</button></form>', { url: 'https://chatgpt.com/?clf=w30&reasoning_effort=high#clf=w30', runScripts: 'outside-only' });
  const win = page.window, doc = win.document;
  const start = Date.now();
  win.Date.now = () => now + Date.now() - start;
  Object.defineProperty(win.HTMLElement.prototype, 'getClientRects', { value() { return this.hidden ? [] : [{}]; } });
  win.postMessage = (data: unknown) => queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', { data, source: win as unknown as Window, origin: win.location.origin })));
  const g6 = [
    { powerSettingIndex: 0, model: 'gpt-6', modelLabel: 'GPT-6', reasoningEffort: 'none', labels: { effort: 'Instant' } },
    { powerSettingIndex: 1, model: 'gpt-6-thinking', modelLabel: 'GPT-6', reasoningEffort: 'medium' },
    { powerSettingIndex: 2, model: 'gpt-6-thinking', modelLabel: 'GPT-6', reasoningEffort: 'high' }];
  const g56 = [
    { powerSettingIndex: 0, model: 'gpt-5-6', modelLabel: '5.6', reasoningEffort: 'none', labels: { effort: 'Instant' } },
    { powerSettingIndex: 1, model: 'gpt-5-6-thinking', modelLabel: '5.6', reasoningEffort: 'medium' },
    { powerSettingIndex: 2, model: 'gpt-5-6-thinking', modelLabel: '5.6', reasoningEffort: 'high' }];
  if (omitSolHigh) g56.pop();
  const g62 = [
    { powerSettingIndex: 0, model: 'gpt-6-2', modelLabel: 'GPT-6.2', reasoningEffort: 'none', labels: { effort: 'Instant' } },
    { powerSettingIndex: 1, model: 'gpt-6-2-thinking', modelLabel: 'GPT-6.2', reasoningEffort: 'medium' },
    { powerSettingIndex: 2, model: 'gpt-6-2-thinking', modelLabel: 'GPT-6.2', reasoningEffort: 'high' }];
  const options = startOn62
    ? [{ id: 'gpt-6.2', label: 'GPT-6.2', selected: true }, { id: '5.6', label: '5.6', selected: false }]
    : [{ id: 'gpt-6', label: 'GPT-6', selected: false }, { id: '5.6', label: '5.6', selected: true }];
  const props: any = { powerSelections: startOn62 ? g62 : g56, selectedPowerSelection: startOn62 ? g62[1] : g56[2], modelListConfig: { options }, modelSelectionDisabled: false };
  const actions: string[] = [];
  const trigger = doc.querySelector<HTMLElement>('[data-codex-intelligence-trigger]')!;
  const sync = () => trigger.setAttribute('data-selected-reasoning-effort', props.selectedPowerSelection.reasoningEffort);
  sync();
  const fiber = { memoizedProps: props, return: null };
  (trigger as any).__reactFiber$test = fiber;
  const setVersion = (id: string, lane: number) => {
    for (const o of options) o.selected = o.id === id;
    props.powerSelections = id === 'gpt-6' ? g6 : id === 'gpt-6.2' ? g62 : g56;
    props.selectedPowerSelection = props.powerSelections[lane]; sync();
  };
  trigger.addEventListener('click', () => {
    if (doc.querySelector('[data-model-picker-view]')) return;
    const menu = doc.createElement('div'); menu.setAttribute('role', 'menu');
    const panel = doc.createElement('div'); panel.setAttribute('data-model-picker-view', '');
    (panel as any).__reactFiber$test = fiber;
    const versions = () => {
      panel.innerHTML = '';
      for (const o of options) {
        const row = doc.createElement('div'); row.setAttribute('role', 'menuitemradio'); row.textContent = o.label;
        row.addEventListener('click', () => {
          actions.push('version:' + o.id);
          setVersion(o.id, landing); render();
        });
        panel.append(row);
      }
    };
    let firstRender = true;
    const render = () => {
      if (firstRender && startOn62) { firstRender = false; versions(); return; }
      firstRender = false;
      panel.innerHTML = '<div role="menuitem" data-model-picker-view-toggle></div><div role="menuitem" aria-keyshortcuts="ArrowLeft ArrowRight"></div>';
      panel.querySelector('[data-model-picker-view-toggle]')!.addEventListener('click', () => { actions.push('heading'); versions(); });
      const effortControl = panel.querySelector('[aria-keyshortcuts]')!;
      if (closeOnEffort) effortControl.addEventListener('click', () => {
        actions.push('effort-click-close');
        menu.remove();
        if (revert) setTimeout(() => setVersion(startOn62 ? 'gpt-6.2' : '5.6', startOn62 ? 1 : 2), 50);
      });
      effortControl.addEventListener('keydown', (key: any) => {
        actions.push('effort');
        const lanes = props.powerSelections;
        const at = lanes.indexOf(props.selectedPowerSelection) + (key.key === 'ArrowRight' ? 1 : -1);
        if (lanes[at]) { props.selectedPowerSelection = lanes[at]; sync(); }
      });
    };
    render();
    panel.addEventListener('keydown', (key: any) => {
      if (key.key !== 'Escape') return;
      menu.remove();
      if (revert) setTimeout(() => setVersion(startOn62 ? 'gpt-6.2' : '5.6', startOn62 ? 1 : 2), 50);
    });
    menu.append(panel); doc.body.append(menu);
  });
  win.eval(fiberSource); win.eval(domSource);
  return { api: (win as any).CLF_DOM, props, actions, page, setVersion };
}
it('ships the same GPT-5.6 cutoff in the app and the extension', () => {
  const app = readFileSync(new URL('../src/shared/chat-models.ts', import.meta.url), 'utf8');
  expect(shippedDomSource.split(shippedCutoff)).toHaveLength(2);
  expect(app.split(shippedCutoff)).toHaveLength(2);
});
for (const revert of [false, true]) for (const landing of [0, 1, 2])
it(`moves a GPT-5.6 High chat to GPT-6 High (lands on lane ${landing}${revert ? ', provider reverts after close' : ''})`, async () => {
  const f = setup(landing, revert);
  const ok = await f.api.selectModelSettings('gpt-6', 'high');
  expect(ok).toBe(!revert);
  if (revert) {
    expect(f.api.modelSelectionFailureReason()).toBe('selection_changed_after_close');
    expect(f.api.modelSelectionFailureDiagnostic()).toMatch(/;want=gpt-6-thinking\/gpt-6\/high\/.*;last=gpt-5-6-thinking\/gpt-5-6\/high\/.*;url_model=-$/);
  } else {
    expect(f.props.selectedPowerSelection.model).toBe('gpt-6-thinking');
    expect(f.props.selectedPowerSelection.reasoningEffort).toBe('high');
    expect(f.actions[0]).toBe('heading');
    expect(f.actions[1]).toBe('version:gpt-6');
    expect(f.actions.filter(action => action === 'effort').length).toBe(landing === 2 ? 2 : 2 - landing);
  }
}, 30000);
for (const revert of [false, true])
it(`verifies the exact effort when its native click closes the picker${revert ? ', refusing a later provider rollback' : ''}`, async () => {
  const f = setup(2, revert, false, false, Date.now(), true);
  try {
    expect(await f.api.selectModelSettings('gpt-6', 'high')).toBe(!revert);
    expect(f.actions).toEqual(['heading', 'version:gpt-6', 'effort', 'effort', 'effort-click-close']);
    const proof = await f.api.modelSelectionProof('gpt-6', 'high');
    expect(proof.matches).toBe(!revert);
    if (revert) expect(f.api.modelSelectionFailureReason()).toBe('selection_changed_after_close');
    else expect(validExplicitPickerProof({ model: 'gpt-6', reasoningEffort: 'high' }, true, proof)).toBe(true);
  } finally { f.page.window.close(); }
}, 10000);

it('reselects an already-selected Sol High version and effort before granting proof', async () => {
  const f = setup(2, false, false, false, CHATGPT_SOL_RETIREMENT_AT - 60000);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(f.actions).toEqual(['heading', 'version:5.6', 'effort', 'effort']);
  const proof = await f.api.modelSelectionProof('5.6', 'high');
  expect(validExplicitPickerProof({ model: '5.6', reasoningEffort: 'high' }, true, proof, CHATGPT_SOL_RETIREMENT_AT - 60000)).toBe(true);
  expect(validExplicitPickerProof({ model: '5.6', reasoningEffort: 'high' }, true, { ...proof, steps: [] }, CHATGPT_SOL_RETIREMENT_AT - 60000)).toBe(false);
  f.page.window.close();
}, 30000);
it('at the Stockholm cutoff explicitly reselects the preselected GPT-6.2 and exact High effort', async () => {
  const f = setup(1, false, true, false, CHATGPT_SOL_RETIREMENT_AT);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(true);
  expect(f.actions).toEqual(['version:gpt-6.2', 'effort']);
  const proof = await f.api.modelSelectionProof('5.6', 'high');
  expect(proof).toMatchObject({ matches: true, policy: 'provider-preselected', visibleModel: 'gpt-6-2-thinking', visibleEffort: 'high' });
  expect(validExplicitPickerProof({ model: '5.6', reasoningEffort: 'high' }, true, proof, CHATGPT_SOL_RETIREMENT_AT)).toBe(true);
  expect(validExplicitPickerProof({ model: '5.6', reasoningEffort: 'high' }, true, proof, CHATGPT_SOL_RETIREMENT_AT - 1)).toBe(false);
  expect(validExplicitPickerProof({ model: '5.6', reasoningEffort: 'high' }, false, proof, CHATGPT_SOL_RETIREMENT_AT)).toBe(false);
  f.page.window.close();
}, 30000);
for (const landing of [1, 2])
it(`after the cutoff still selects an explicitly requested GPT-6 when ChatGPT preselected GPT-5.6 (lane ${landing})`, async () => {
  const f = setup(landing, false, false, false, CHATGPT_SOL_RETIREMENT_AT);
  expect(await f.api.selectModelSettings('gpt-6', 'high')).toBe(true);
  expect(f.props.selectedPowerSelection.model).toBe('gpt-6-thinking');
  const proof = await f.api.modelSelectionProof('gpt-6', 'high');
  expect(proof).toMatchObject({ matches: true, policy: 'explicit', visibleModel: 'gpt-6-thinking', visibleEffort: 'high' });
  expect(validExplicitPickerProof({ model: 'gpt-6', reasoningEffort: 'high' }, true, proof, CHATGPT_SOL_RETIREMENT_AT)).toBe(true);
  expect(validExplicitPickerProof({ model: 'gpt-6-2', reasoningEffort: 'high' }, true, proof, CHATGPT_SOL_RETIREMENT_AT)).toBe(false);
  f.page.window.close();
}, 30000);
it('after the cutoff refuses a retired preselected model instead of guessing another version', async () => {
  const f = setup(2, false, false, false, CHATGPT_SOL_RETIREMENT_AT);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(false);
  expect(f.api.modelSelectionFailureReason()).toBe('retired_preselected_model');
  expect(f.actions).toEqual([]);
  f.page.window.close();
}, 30000);
it('moves a newly opened GPT-6.2 Medium chat to the explicitly requested GPT-5.6 Sol High without reselecting 6.2', async () => {
  const f = setup(1, false, true);
  const ok = await f.api.selectModelSettings('5.6', 'high');
  expect(ok, String(f.api.modelSelectionFailureReason()) + '; ' + String(f.api.modelSelectionFailureDiagnostic())).toBe(true);
  expect(f.props.selectedPowerSelection.model).toBe('gpt-5-6-thinking');
  expect(f.props.selectedPowerSelection.reasoningEffort).toBe('high');
  expect(f.actions[0]).toBe('version:5.6');
  expect(f.actions.slice(1)).toEqual(['effort']);
}, 30000);
it('refuses Send if GPT-6.2 becomes the provider model again after a GPT-5.6 Sol High selection', async () => {
  const f = setup(1, true, true);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(false);
  expect(f.api.modelSelectionFailureReason()).toBe('selection_changed_after_close');
  expect(f.props.selectedPowerSelection.model).toBe('gpt-6-2-thinking');
  expect(f.props.selectedPowerSelection.reasoningEffort).toBe('medium');
}, 30000);
it('never touches the effort control when the selected version changes between version confirmation and effort selection', async () => {
  const f = setup(1, false, true);
  const post = f.page.window.postMessage.bind(f.page.window);
  let versionRead = false;
  f.page.window.postMessage = (data: any, ...args: any[]) => {
    if (data?.source === 'clf-picker-ask' && f.actions.includes('version:5.6')) {
      if (versionRead) f.setVersion('gpt-6.2', 1);
      else versionRead = true;
    }
    return (post as Function)(data, ...args);
  };
  try {
    expect(await f.api.selectModelSettings('5.6', 'high')).toBe(false);
    expect(f.actions).toEqual(['version:5.6']);
    expect(f.api.modelSelectionFailureReason()).toBe('effort_selection_unconfirmed');
    expect((await f.api.modelSelectionProof('5.6', 'high')).matches).toBe(false);
  } finally { f.page.window.close(); }
}, 30000);
it('never rounds unavailable GPT-5.6 High to Medium or uses the old GPT-6.2 effort before selecting the version', async () => {
  const f = setup(1, false, true, true);
  expect(await f.api.selectModelSettings('5.6', 'high')).toBe(false);
  expect(f.api.modelSelectionFailureReason()).toBe('requested_choice_unavailable');
  expect(f.actions[0]).toBe('version:5.6');
  expect(f.actions).not.toContain('effort');
  expect(f.props.selectedPowerSelection.model).toBe('gpt-6-2-thinking');
  expect(f.props.selectedPowerSelection.reasoningEffort).toBe('medium');
}, 30000);
