import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { it, expect } from 'vitest';
const domSource = readFileSync(new URL('../extension/chatgpt-dom.js', import.meta.url), 'utf8');
const fiberSource = readFileSync(new URL('../extension/fiber.js', import.meta.url), 'utf8');
function setup(landing: number, revert: boolean) {
  const page = new JSDOM('<form data-chatgpt-composer><div contenteditable="true" role="textbox" id="prompt-textarea"></div><button type="button" data-codex-intelligence-trigger>Select ChatGPT model</button><button type="submit">Send</button></form>', { url: 'https://chatgpt.com/?clf=w30&reasoning_effort=high#clf=w30', runScripts: 'outside-only' });
  const win = page.window, doc = win.document;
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
  const options = [{ id: 'gpt-6', label: 'GPT-6', selected: false }, { id: '5.6', label: '5.6', selected: true }];
  const props: any = { powerSelections: g56, selectedPowerSelection: g56[2], modelListConfig: { options }, modelSelectionDisabled: false };
  const trigger = doc.querySelector<HTMLElement>('[data-codex-intelligence-trigger]')!;
  const sync = () => trigger.setAttribute('data-selected-reasoning-effort', props.selectedPowerSelection.reasoningEffort);
  sync();
  const fiber = { memoizedProps: props, return: null };
  (trigger as any).__reactFiber$test = fiber;
  const setVersion = (id: string, lane: number) => {
    for (const o of options) o.selected = o.id === id;
    props.powerSelections = id === 'gpt-6' ? g6 : g56;
    props.selectedPowerSelection = props.powerSelections[lane]; sync();
  };
  trigger.addEventListener('keydown', (event: any) => {
    if (event.key !== 'Enter' || doc.querySelector('[data-model-picker-view]')) return;
    const menu = doc.createElement('div'); menu.setAttribute('role', 'menu');
    const panel = doc.createElement('div'); panel.setAttribute('data-model-picker-view', '');
    (panel as any).__reactFiber$test = fiber;
    const render = () => {
      panel.innerHTML = '<div role="menuitem" data-model-picker-view-toggle></div><div role="menuitem" aria-keyshortcuts="ArrowLeft ArrowRight"></div>';
      panel.querySelector('[data-model-picker-view-toggle]')!.addEventListener('click', () => {
        panel.innerHTML = '';
        for (const o of options) {
          const row = doc.createElement('div'); row.setAttribute('role', 'menuitemradio'); row.textContent = o.label;
          row.addEventListener('keydown', (k: any) => { if (k.key === 'Enter') { setVersion(o.id, landing); render(); } });
          panel.append(row);
        }
      });
      panel.querySelector('[aria-keyshortcuts]')!.addEventListener('keydown', (key: any) => {
        const lanes = props.powerSelections;
        const at = lanes.indexOf(props.selectedPowerSelection) + (key.key === 'ArrowRight' ? 1 : -1);
        if (lanes[at]) { props.selectedPowerSelection = lanes[at]; sync(); }
      });
    };
    render();
    panel.addEventListener('keydown', (key: any) => {
      if (key.key !== 'Escape') return;
      menu.remove();
      if (revert) setTimeout(() => setVersion('5.6', 2), 50);
    });
    menu.append(panel); doc.body.append(menu);
  });
  win.eval(fiberSource); win.eval(domSource);
  return { api: (win as any).CLF_DOM, props };
}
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
  }
}, 30000);
