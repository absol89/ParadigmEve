import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { defaultMorningBrief } from '../src/shared/morning-brief.js';
import { setLanguage, t } from '../src/renderer/i18n.js';
import { paintMorningBrief } from '../src/renderer/morning-brief.js';

let dom:JSDOM;
beforeEach(() => {
  dom = new JSDOM('<div id="host"></div>', {url:'https://eve.local/'});
  Object.assign(globalThis,{window:dom.window,document:dom.window.document});
});
afterEach(() => dom.window.close());

it('shows default, edits time and pauses/removes through explicit local actions, then restores', async()=>{
  const send = vi.fn(async () => ({ok:true,data:'changed'}));
  Object.assign(dom.window,{api:{editMorningBrief:send}});
  const refresh = vi.fn(async()=>{});
  const host = document.querySelector<HTMLElement>('#host')!;
  const state = defaultMorningBrief();
  paintMorningBrief(host,state,'Europe/Stockholm',refresh);
  const panel = host.querySelector('details')!;
  expect(panel.querySelector('summary')?.textContent).toContain('08:00 Europe/Stockholm');
  panel.open = true;
  const time = panel.querySelector('input')!;
  time.value='07:15';
  paintMorningBrief(host,state,'Europe/Stockholm',refresh);
  expect(panel.querySelector('input')!.value).toBe('07:15');
  const btn = (label:string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent === label)!;
  btn('Save').click();
  expect(send).toHaveBeenLastCalledWith({state:'enabled',time:'07:15',expectedRevision:0});
  btn('Pause').click(); expect(send).toHaveBeenLastCalledWith({state:'paused',time:'08:00',expectedRevision:0});
  btn('Remove').click(); expect(send).toHaveBeenLastCalledWith({state:'removed',time:'08:00',expectedRevision:0});
  paintMorningBrief(host,{...state,state:'removed',revision:2},'Europe/Stockholm',refresh);
  expect(host.querySelector('input')).toBeNull(); btn('Restore').click();
  expect(send).toHaveBeenLastCalledWith({state:'enabled',time:'08:00',expectedRevision:2});
});

it('refreshes the saved revision after a structured edit conflict while localizing the message', async()=>{
  setLanguage('sv-SE');
  try {
    const host = document.querySelector<HTMLElement>('#host')!;
    const state = defaultMorningBrief();
    const send = vi.fn(async () => ({ok:true,data:'conflict'}));
    Object.assign(dom.window,{api:{editMorningBrief:send}});
    const refresh = vi.fn(async()=>paintMorningBrief(host,{...state,time:'09:15',revision:1},'UTC',async()=>{}));
    paintMorningBrief(host,state,'UTC',refresh);
    Array.from(host.querySelectorAll('button')).find(b => b.textContent === t('Pause'))!.click();
    await new Promise(resolve=>setTimeout(resolve,1));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(host.querySelector('input')?.value).toBe('09:15');
    expect(document.querySelector('.toast')?.textContent).toBe(t('This schedule changed somewhere else. Refresh before saving again.'));
  } finally { setLanguage('en'); }
});

it('renders local evidence as text, distinguishes reported from completed, and discloses bounded results',()=>{
  const host = document.querySelector<HTMLElement>('#host')!;
  const empty = {total:0,rows:[]};
  paintMorningBrief(host,{...defaultMorningBrief(),history:[{
    from:10,through:20,date:'2026-03-27',zone:'UTC',chats:empty,completed:empty,failed:empty,reported:empty,archivedPlans:empty,
    plans:{total:25,rows:[{id:'p1',title:'<img src=x>',status:'waiting',revision:3,next:'Check winch'}]}
  }]},'UTC',async()=>{});
  expect(host.querySelector('img')).toBeNull();
  expect(host.textContent).toContain('Delivered worker reports (0)');
  expect(host.textContent).toContain('Plans (25)');
  expect(host.textContent).toContain('Needs you');
  expect(host.textContent).toContain('1 / 25');
});
