import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TeamworkConsentEpoch } from '../src/shared/teamwork.js';
import type { SwarmState } from '../src/shared/session.js';
import { newTeamwork, registerPacket, beginTest, finishTest, cancelTeamworkState, stopForChangedGeneration, type TeamworkState } from '../src/shared/teamwork.js';
import { createAgentPanel } from '../src/renderer/agent-panel.js';
import { createComposerTeamwork, createTeamworkControls, projectTeamwork, teamworkForChat } from '../src/renderer/teamwork-controls.js';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const runId = 'c658b93f-bec3-487b-b53f-9f4b52a56810', id = 'a4d5fa8a-034a-44fc-bded-eb87ea1d5937';
const owner = { runId, conversationId:'current-prime' };
const epoch:TeamworkConsentEpoch = {globalGeneration:'gate-one',chatGeneration:'chat-one'};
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
  const show=(state:TeamworkState|null)=>controls.show({owner,state,epoch});
  const button=(name:string)=>[...controls.node.querySelectorAll('button')].find(e=>e.textContent===name)!;
  return {api,...controls,showState:show,button};
}
it('offers teamwork only in the selected, uniquely matched active Prime run',()=>{
  const prime={role:'prime',conversationId:owner.conversationId,runId};
  const swarm={enabled:true,currentAgentConversationId:owner.conversationId,agents:[prime]} as SwarmState;
  expect(teamworkForChat(owner.conversationId,swarm,epoch)).toEqual({owner,state:null,epoch});
  expect(teamworkForChat('worker',swarm,epoch)).toBeNull();
  expect(teamworkForChat(null,swarm,epoch)).toBeNull();
  expect(teamworkForChat(owner.conversationId,{...swarm,enabled:false},epoch)).toEqual({unavailable:true,conversationId:owner.conversationId});
  expect(teamworkForChat(owner.conversationId,{...swarm,agents:[...swarm.agents,...swarm.agents]},epoch)).toBeNull();
  expect(teamworkForChat(owner.conversationId,{...swarm,teamwork:{...empty(),runId:id}},epoch)).toBeNull();
  const parked=stopForChangedGeneration({...empty(),runId:id},runId);
  expect(teamworkForChat(owner.conversationId,{...swarm,teamwork:parked},epoch)).toEqual({owner,state:parked,epoch});
});
it('keeps classic chats unchanged and requires an explicit start in the existing worker panel',async()=>{
  const api={start:vi.fn(async()=>empty()),cancel:vi.fn(),review:vi.fn(),copy:vi.fn()};
  const toggle=document.querySelector('button')!,host=document.querySelector('main')!;
  const panel=createAgentPanel({host,toggle,teamwork:api,load:async()=>null,render:()=>[],openMain:vi.fn(),lifecycle:()=>'working'});
  panel.update('unrelated',[],null);toggle.click();
  const details=host.querySelector('details')!;expect(details.hidden).toBe(true);
  panel.update('parent',[],{owner,state:null,epoch});toggle.click();
  expect(details.open).toBe(false);details.open=true;
  expect(details.querySelector('.teamwork-summary-state')?.textContent).toBe('No workflow has started for this run.');
  expect(details.querySelector('.teamwork-workflow-id')).toBeNull();
  expect(details.textContent).toContain('imported by hand');expect(details.textContent).toContain('Not reported');
  const unavailable={unavailable:true as const,conversationId:owner.conversationId};
  panel.update('parent',[],unavailable);expect(details.textContent).toContain('start one in this Prime chat');
  expect(details.querySelector('button')).toBeNull();
  panel.update('parent',[],{owner,state:null,epoch});
  expect(api.start).not.toHaveBeenCalled(); const start=details.querySelector('button')!;
  start.click();start.click();expect(api.start).toHaveBeenCalledExactlyOnceWith(owner,null,epoch);
  await Promise.resolve();
  expect(details.textContent).toContain('Ask Prime');
  expect(details.querySelector('.teamwork-summary-state')?.textContent).toBe('Build candidate');
  expect(details.querySelector('.teamwork-workflow-id')?.textContent).toBe('Workflow ID: '+id);
  expect(api.review).not.toHaveBeenCalled();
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
  expect(c.api.review).toHaveBeenCalledExactlyOnceWith(owner,s,{role:'integration',candidateDigest:s.packet!.digest,review:input.value,verdict:'repair'},epoch);
});
it('does not apply an old result after navigation or allow an old review to cross generations',async()=>{
  const c=setup(),s=settled();c.showState(s);
  const field=c.node.querySelector('textarea')!;field.value='review';field.dispatchEvent(new dom.window.Event('input'));
  const old=c.button('Record a pass');c.show({owner:{runId:id,conversationId:'other'},state:null,epoch});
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
  c.show(teamworkForChat(owner.conversationId,projection(false),epoch));expect(c.node.querySelector('button')).toBeNull();
  c.show(teamworkForChat(owner.conversationId,projection(true),epoch));
  expect(c.node.textContent).toContain('The previous workflow is closed.');
  expect(c.node.querySelector('.teamwork-workflow-id')).toBeNull();
  expect([...c.node.querySelectorAll('button')].map(b=>b.textContent)).toEqual(['Start']);
  expect(c.node.querySelector('textarea')).toBeNull();expect(c.node.textContent).not.toContain('Test receipt');
  oldCancel.click();oldPass.click();oldCopy.click();
  expect(c.api.cancel).not.toHaveBeenCalled();expect(c.api.review).not.toHaveBeenCalled();expect(c.api.copy).not.toHaveBeenCalled();
  const next=newTeamwork(nextRun,'63745aa5-3957-47a2-8584-63ebb43e1295',parked.revision+1);
  c.api.start.mockResolvedValueOnce(next);
  c.button('Start').click();
  expect(c.api.start).toHaveBeenCalledExactlyOnceWith(nextOwner,{id:parked.id,revision:parked.revision},epoch);
  await Promise.resolve();expect(c.node.textContent).toContain('Ask Prime');
  c.show(teamworkForChat(owner.conversationId,projection(true),epoch));
  expect(c.node.textContent).toContain('Ask Prime');expect(c.node.textContent).not.toContain('previous workflow is closed');
});

function toggleFixture(withRun = true) {
  const config = { enabled:true, teamworkEnabled:true, teamworkGeneration:'fixture-gate-one' };
  const session = { id:'session', conversationId:owner.conversationId, origin:null, teamworkPreference:undefined as {conversationId:string;enabled:boolean;generation:string;globalGeneration:string|null} | undefined };
  const swarm = { enabled:true, currentAgentConversationId:owner.conversationId, agents:withRun?[{role:'prime',...owner}]:[] } as SwarmState;
  const current = () => projectTeamwork(session, swarm, config);
  let revision=0;
  const api = {
    current, start:vi.fn(async () => empty()), cancel:vi.fn(async () => ({...empty(),phase:'cancelled' as const})),
    save:vi.fn(async (_owner: {sessionId:string; conversationId:string}, enabled:boolean, expected:TeamworkConsentEpoch):Promise<TeamworkConsentEpoch|null> => {
      if (JSON.stringify(expected)!==JSON.stringify(current().epoch)) return null;
      session.teamworkPreference={conversationId:owner.conversationId, enabled, generation:'fixture-'+ ++revision,globalGeneration:config.teamworkGeneration};
      return current().epoch;
    }), refresh:vi.fn(async()=>{}), stale:vi.fn()
  };
  const input=document.createElement('input'); input.type='checkbox';
  const label=document.createElement('label'), desc=document.createElement('span');
  label.append(input);document.body.append(label,desc);
  const c=createComposerTeamwork(input,label,desc,api);c.paint();
  return {api,input,label,desc,paint:c.paint,swarm,session,current,config,gate:(v:boolean)=>{config.teamworkEnabled=v;config.teamworkGeneration+='+';c.paint();}};
}
it('defaults off, refuses wrong chats and has one native checkbox in the real mic-to-gear gap',()=>{
  const shell=new JSDOM(readFileSync(join(process.cwd(),'src/renderer/index.html'),'utf8'));
  try {
    const doc=shell.window.document, label=doc.querySelector('#composerTeamworkLabel')!;
    expect(label.closest('.composer-middle')?.previousElementSibling?.id).toBe('chatMic');
    expect(label.closest('.composer-middle')?.nextElementSibling?.querySelector('#composerSettings')).toBeTruthy();
    expect(label.querySelector('input[type=checkbox]:not([checked])')).toBeTruthy();
    expect(label.textContent).toBe('Eve Teamwork');
    expect(doc.querySelector('#teamworkEnabled')?.closest('.pane')?.previousElementSibling?.textContent).toBe('Workers and ChatGPT models');
  } finally {shell.window.close();}
  const f=toggleFixture();
  f.gate(false);expect(f.input.disabled).toBe(true);expect(f.input.checked).toBe(false);expect(f.desc.textContent).toBe('Settings → Agents & automation → Workers and ChatGPT models → Eve Teamwork');
  f.gate(true);expect(f.input.disabled).toBe(false);expect(f.input.checked).toBe(false);
  f.config.enabled=false;f.swarm.enabled=false;f.paint();f.input.click();
  expect(f.input.disabled).toBe(true);expect(f.desc.textContent).toContain('Enable workers');expect(f.api.save).not.toHaveBeenCalled();
  f.config.enabled=true;f.swarm.enabled=true;f.paint();
  f.session.conversationId='not-prime';f.paint();f.input.click();
  expect(f.input.disabled).toBe(true);expect(f.api.save).not.toHaveBeenCalled();expect(f.current().panel).toBeNull();
});
it('arms without a run, carries no opt-in to a different Prime and never launches on render',async()=>{
  const f=toggleFixture(false),expected=f.current().epoch;f.input.click();await vi.waitFor(()=>expect(f.input.checked).toBe(true));
  expect(f.api.save).toHaveBeenCalledExactlyOnceWith({sessionId:'session',conversationId:owner.conversationId},true,expected);
  expect(f.desc.textContent).toBe('Waiting for a worker run');expect(f.desc.classList.contains('sr-only')).toBe(false);
  f.swarm.retainedHistory=true;f.paint();expect(f.desc.textContent).toBe('Waiting for a worker run');
  f.swarm.currentAgentRunParked=true;f.paint();
  expect(f.desc.textContent).toBe('Sub-agent history · Paused · Waiting for a worker run');
  expect(f.current().panel).toMatchObject({unavailable:true,reason:'parked'});
  delete f.swarm.currentAgentRunParked;
  f.swarm.agents=toggleFixture().swarm.agents;f.paint();f.paint();expect(f.api.start).not.toHaveBeenCalled();
  f.session.conversationId='different';f.swarm.currentAgentConversationId='different';f.paint();expect(f.input.checked).toBe(false);
});
it('starts exactly once on an explicit check with a live run; off never changes ordinary workers',async()=>{
  const f=toggleFixture();f.input.click();f.input.click();await vi.waitFor(()=>expect(f.input.checked).toBe(true));
  expect(f.api.start).toHaveBeenCalledExactlyOnceWith(owner,null,f.current().epoch);expect(f.api.cancel).not.toHaveBeenCalled();
  f.swarm.teamwork=empty();f.paint();f.input.click();await vi.waitFor(()=>expect(f.input.checked).toBe(false));
  expect(f.api.cancel).toHaveBeenCalledExactlyOnceWith(owner,f.swarm.teamwork);
  expect(f.swarm.agents).toHaveLength(1);
});
it('does not start a later owner after a delayed preference save; a failed cancellation preserves the opt-in',async()=>{
  const f=toggleFixture();let finish!:(v:TeamworkConsentEpoch|null)=>void;f.api.save.mockImplementationOnce(()=>new Promise(r=>{finish=r;}));
  f.input.click();f.session.conversationId='changed';f.paint();finish(epoch);await vi.waitFor(()=>expect(f.api.refresh).toHaveBeenCalled());expect(f.api.start).not.toHaveBeenCalled();
  f.session.conversationId=owner.conversationId;f.session.teamworkPreference={conversationId:owner.conversationId,enabled:true,generation:'g',globalGeneration:f.config.teamworkGeneration};
  f.swarm.teamwork=empty();f.paint();f.api.cancel.mockRejectedValueOnce(new Error('stale'));
  f.input.click();await vi.waitFor(()=>expect(f.api.stale).toHaveBeenCalled());
  expect(f.api.save).toHaveBeenCalledTimes(1);expect(f.input.checked).toBe(true);
});
it('allows only exact cancel on a live C1 workflow while Teamwork is off',()=>{
  const f=toggleFixture(), c=setup();f.swarm.teamwork=settled();f.gate(false);c.show(f.current().panel);
  expect(c.node.querySelector('textarea')).toBeNull();expect([...c.node.querySelectorAll('button')].map(b=>b.textContent)).toEqual(['Cancel']);
  expect(c.node.textContent).toContain('Integration review');expect(c.node.textContent).toContain('Test receipt');expect(c.node.textContent).toContain('run-once');
  c.button('Cancel').click();expect(c.api.cancel).toHaveBeenCalledWith(owner,f.swarm.teamwork);
  f.swarm.teamwork=cancelTeamworkState(settled());c.show(f.current().panel);
  expect(c.node.textContent).toContain('Test receipt');expect(c.node.querySelector('button')).toBeNull();
});

it('rejects a stale checkbox gesture after a consent epoch rotates, and OFF → ON stays unchecked until a new explicit gesture',async()=>{
  const f=toggleFixture(),before=f.current().epoch;
  f.config.teamworkGeneration='new-gate';
  f.input.click();
  expect(f.api.save).not.toHaveBeenCalled();expect(f.api.stale).toHaveBeenCalledTimes(1);expect(f.input.checked).toBe(false);
  f.input.click();await vi.waitFor(()=>expect(f.input.checked).toBe(true));
  expect(f.api.save).toHaveBeenCalledExactlyOnceWith({sessionId:'session',conversationId:owner.conversationId},true,{...before,globalGeneration:'new-gate'});
  const permitted=f.current().epoch;
  expect(f.api.start).toHaveBeenCalledExactlyOnceWith(owner,null,permitted);
  f.gate(false);f.gate(true);expect(f.input.checked).toBe(false);expect(f.api.start).toHaveBeenCalledTimes(1);
});

it('does not replay Start with a newer epoch while a preference save is pending',async()=>{
  const f=toggleFixture();let settle!:(v:TeamworkConsentEpoch|null)=>void;
  f.api.save.mockImplementationOnce(()=>new Promise(r=>{settle=r;}));
  const expected=f.current().epoch;
  f.input.click();f.gate(false);f.gate(true);settle({...expected,chatGeneration:'old-save'});
  await vi.waitFor(()=>expect(f.api.refresh).toHaveBeenCalledTimes(1));
  expect(f.api.start).not.toHaveBeenCalled();expect(f.input.checked).toBe(false);
});

it('retires captured review/start controls on new consent epoch without replaying the old review',()=>{
  const c=setup(),state=settled();c.showState(state);
  const field=c.node.querySelector('textarea')!;field.value='old review';field.dispatchEvent(new dom.window.Event('input'));
  const oldPass=c.button('Record a pass');
  const next={...epoch,chatGeneration:'chat-two'};
  c.show({owner,state,epoch:next});
  oldPass.click();expect(c.api.review).not.toHaveBeenCalled();expect(c.node.querySelector('textarea')?.value).toBe('');
  c.show({owner,state:null,epoch});
  const oldStart=c.button('Start');c.show({owner,state:null,epoch:next});
  oldStart.click();expect(c.api.start).not.toHaveBeenCalled();
  c.button('Start').click();expect(c.api.start).toHaveBeenCalledExactlyOnceWith(owner,null,next);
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
