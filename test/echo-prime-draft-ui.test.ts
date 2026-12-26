import {afterEach,expect,it,vi} from 'vitest';
import {JSDOM} from 'jsdom';
import {createPrimeDraftReview} from '../src/renderer/echo-prime-draft.js';
import {setLanguage,t} from '../src/renderer/i18n.js';
const orig=globalThis.document;let dom:JSDOM;
afterEach(()=>{setLanguage('en');Object.assign(globalThis,{document:orig});dom.window.close();});
it('keeps unsent authored text, target and button authority when the draft panel repaints in a different language',async()=>{
  dom=new JSDOM('<main><form></form></main>');Object.assign(globalThis,{document:dom.window.document});
  const owner={id:'one',chat:'exact-prime'},draft={inputId:'id',sessionId:owner.id,conversationId:owner.chat,target:'Exact Eve',text:'<b>Not HTML</b> {0}'};
  let busy=false;
  const ui={owner:()=>owner,busy:()=>busy,peek:vi.fn(async()=>draft),send:vi.fn(),dismiss:vi.fn(),edit:vi.fn(()=>true)};
  const panel=createPrimeDraftReview(document.querySelector('form')!,ui);await panel.refresh();
  const element=document.querySelector('section')!,raw=element.querySelector('pre')!,btn=element.querySelector('button')!;
  expect(raw.textContent).toBe(draft.text);expect(raw.querySelector('b')).toBeNull();expect(btn.textContent).toBe('Send');
  setLanguage('sv-SE');expect(btn.textContent).toBe(t('Send'));expect(btn.textContent).not.toBe('Send');expect(raw.textContent).toBe(draft.text);
  // JS-created clicks are not a confirmation. This is not a claim about a physical user's click.
  for(const a of element.querySelectorAll('button'))a.click();
  expect(ui.send).not.toHaveBeenCalled();expect(ui.edit).not.toHaveBeenCalled();expect(ui.dismiss).not.toHaveBeenCalled();
  busy=true;panel.paint();expect(btn.disabled).toBe(true);expect(element.querySelector('p')?.textContent).toBe(t('Your draft was kept. Clear it to accept the Echo draft.'));
  owner.chat='new-target';panel.paint();expect(element.hidden).toBe(true);
});
