import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SwarmState } from '../src/shared/session.js';
import { newTeamwork, registerPacket, beginTest, finishTest, stopForChangedGeneration, type TeamworkState } from '../src/shared/teamwork.js';
import { createAgentPanel } from '../src/renderer/agent-panel.js';
import { createTeamworkControls, teamworkForChat } from '../src/renderer/teamwork-controls.js';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const runId = 'c658b93f-bec3-487b-b53f-9f4b52a56810', id = 'a4d5fa8a-034a-44fc-bded-eb87ea1d5937';
const owner = { runId, conversationId:'current-prime' };
const empty=()=>newTeamwork(runId,id);
const registered=()=>registerPacket(empty(), {
  scope:'a'.repeat(64),digest:'b'.repeat(64),workdir:'/projects/fixture',inputs:['test.cjs'],script:'test.cjs'
});
function settled():TeamworkState {
  return finishTest(beginTest(registered()), {id,scope:'a'.repeat(64),digest:'b'.repeat(64),exitCode:0,approval:'run-once',at:10});
}
let dom:JSDOM;
beforeEach(()=>{dom=new JSDOM('<main></main><button></button>');Object.assign(globalThis,{document:dom.window.document});});
afterEach(()=>dom.window.close());
function setup() {
  const api={start:vi.fn(async()=>empty()),cancel:vi.fn(async()=>null),review:vi.fn(async()=>null),copy:vi.fn(async(_text:string)=>true)};
  const controls=createTeamworkControls(api); document.body.append(controls.node);
  const show=(state:TeamworkState|null)=>controls.show({owner,state});
  const button=(name:string)=>[...controls.node.querySelectorAll('button')].find(e=>e.textContent===name)!;
  return {api,...controls,showState:show,button};
}
it('offers teamwork only in the selected, uniquely matched active Prime run',()=>{
  const prime={role:'prime',conversationId:owner.conversationId,runId};
  const swarm={enabled:true,currentAgentConversationId:owner.conversationId,agents:[prime]} as SwarmState;
  expect(teamworkForChat(owner.conversationId,swarm)).toEqual({owner,state:null});
  expect(teamworkForChat('worker',swarm)).toBeNull();
  expect(teamworkForChat(null,swarm)).toBeNull();
  expect(teamworkForChat(owner.conversationId,{...swarm,enabled:false})).toEqual({unavailable:true,conversationId:owner.conversationId});
  expect(teamworkForChat(owner.conversationId,{...swarm,agents:[...swarm.agents,...swarm.agents]})).toBeNull();
  expect(teamworkForChat(owner.conversationId,{...swarm,teamwork:{...empty(),runId:id}})).toBeNull();
  const parked=stopForChangedGeneration({...empty(),runId:id},runId);
  expect(teamworkForChat(owner.conversationId,{...swarm,teamwork:parked})).toEqual({owner,state:parked});
});
it('keeps classic chats unchanged and requires an explicit start in the existing worker panel',async()=>{
  const api={start:vi.fn(async()=>empty()),cancel:vi.fn(),review:vi.fn(),copy:vi.fn()};
  const toggle=document.querySelector('button')!,host=document.querySelector('main')!;
  const panel=createAgentPanel({host,toggle,teamwork:api,load:async()=>null,render:()=>[],openMain:vi.fn(),lifecycle:()=>'working'});
  panel.update('unrelated',[],null);toggle.click();
  const details=host.querySelector('details')!;expect(details.hidden).toBe(true);
  panel.update('parent',[],{owner,state:null});toggle.click();
  expect(details.open).toBe(false);details.open=true;
  expect(details.textContent).toContain('imported by hand');expect(details.textContent).toContain('Not reported');
  const unavailable={unavailable:true as const,conversationId:owner.conversationId};
  panel.update('parent',[],unavailable);expect(details.textContent).toContain('start one in this Prime chat');
  expect(details.querySelector('button')).toBeNull();
  panel.update('parent',[],{owner,state:null});
  expect(api.start).not.toHaveBeenCalled(); const start=details.querySelector('button')!;
  start.click();start.click();expect(api.start).toHaveBeenCalledExactlyOnceWith(owner,null);
  await Promise.resolve();
  expect(details.textContent).toContain('Ask Prime');expect(api.review).not.toHaveBeenCalled();
});
it('only enables imported verdicts after real passing receipt and uses the exact candidate and revision',async()=>{
  const c=setup();c.showState(registered());expect(c.node.querySelector('textarea')).toBeNull();
  const inFlight=beginTest(registered());c.showState(inFlight);expect(c.node.querySelector('textarea')).toBeNull();
  c.button('Cancel').click();expect(c.api.cancel).toHaveBeenCalledExactlyOnceWith(owner,inFlight);
  const s=settled();c.showState(s);
  expect(c.node.textContent).toContain('run-once');expect(c.node.textContent).toContain(s.test!.id);
  const input=c.node.querySelector('textarea')!;expect(c.button('Record a pass').disabled).toBe(true);
  input.value='<iframe>independent review</iframe>';input.dispatchEvent(new dom.window.Event('input'));
  c.showState({...s});expect(c.node.querySelector('textarea')).toBe(input);expect(c.node.querySelector('iframe')).toBeNull();
  expect(c.node.textContent).toContain("Only the review's SHA-256 digest is saved.");
  expect(c.api.copy).not.toHaveBeenCalled();
  c.button('Copy').click();expect(c.api.copy).toHaveBeenCalledExactlyOnceWith(input.value);
  await Promise.resolve();expect(c.button('Copied ✓')).toBeTruthy();
  c.button('Request changes').click();
  expect(c.api.review).toHaveBeenCalledExactlyOnceWith(owner,s,{role:'integration',candidateDigest:s.packet!.digest,review:input.value,verdict:'repair'});
});
it('does not apply an old result after navigation or allow an old review to cross generations',async()=>{
  const c=setup(),s=settled();c.showState(s);
  const field=c.node.querySelector('textarea')!;field.value='review';field.dispatchEvent(new dom.window.Event('input'));
  const old=c.button('Record a pass');c.show({owner:{runId:id,conversationId:'other'},state:null});
  old.click();expect(c.api.review).not.toHaveBeenCalled();expect(c.node.textContent).not.toContain('Test receipt');
  let done!:(state:TeamworkState)=>void;c.api.start.mockImplementationOnce(()=>new Promise(resolve=>{done=resolve;}));
  c.button('Start').click();c.show(null);done(empty());await Promise.resolve();expect(c.node.hidden).toBe(true);
});
it('offers only a fresh start after a parked run revives and refuses its old controls',async()=>{
  const c=setup(),old=settled();c.showState(old);
  const oldCancel=c.button('Cancel');
  const field=c.node.querySelector('textarea')!;
  field.value='previous review';field.dispatchEvent(new dom.window.Event('input'));
  const oldPass=c.button('Record a pass'),oldCopy=c.button('Copy');
  const nextRun='e01ef48d-4629-48a5-b1e3-1d3de6225447';
  const nextOwner={...owner,runId:nextRun};
  const parked=stopForChangedGeneration(old,nextRun);
  const projection=(active:boolean):SwarmState=>({enabled:true,currentAgentConversationId:owner.conversationId,agents:active?[{role:'prime',...nextOwner}]:[],teamwork:parked}) as SwarmState;
  c.show(teamworkForChat(owner.conversationId,projection(false)));expect(c.node.querySelector('button')).toBeNull();
  c.show(teamworkForChat(owner.conversationId,projection(true)));
  expect(c.node.textContent).toContain('The previous workflow is closed.');
  expect([...c.node.querySelectorAll('button')].map(b=>b.textContent)).toEqual(['Start']);
  expect(c.node.querySelector('textarea')).toBeNull();expect(c.node.textContent).not.toContain('Test receipt');
  oldCancel.click();oldPass.click();oldCopy.click();
  expect(c.api.cancel).not.toHaveBeenCalled();expect(c.api.review).not.toHaveBeenCalled();expect(c.api.copy).not.toHaveBeenCalled();
  const next=newTeamwork(nextRun,'63745aa5-3957-47a2-8584-63ebb43e1295',parked.revision+1);
  c.api.start.mockResolvedValueOnce(next);
  c.button('Start').click();
  expect(c.api.start).toHaveBeenCalledExactlyOnceWith(nextOwner,{id:parked.id,revision:parked.revision});
  await Promise.resolve();expect(c.node.textContent).toContain('Ask Prime');
  c.show(teamworkForChat(owner.conversationId,projection(true)));
  expect(c.node.textContent).toContain('Ask Prime');expect(c.node.textContent).not.toContain('previous workflow is closed');
});

it('translates all literal Teamwork copy with the same placeholders in every non-English locale',()=>{
  const dir=join(process.cwd(),'src','renderer','locales');
  const source=readFileSync(join(process.cwd(),'src','renderer','teamwork-controls.ts'),'utf8');
  const keys=[...new Set([...source.matchAll(/\bt\("([^"]+)"/g)].map(m=>m[1]!))];
  const places=(s:string)=>[...s.matchAll(/\{\d+\}/g)].map(m=>m[0]).sort();
  const catalogs=readdirSync(dir).filter(f=>f.endsWith('.json'));expect(catalogs).toHaveLength(32);
  for(const name of catalogs) {
    const catalog=JSON.parse(readFileSync(join(dir,name),'utf8')) as Record<string,string>;
    for(const key of keys) { expect(catalog[key],name+': '+key).toBeTruthy();expect(places(catalog[key]!)).toEqual(places(key)); }
  }
});
