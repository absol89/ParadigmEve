import { afterEach, beforeEach, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { makeTempDir, removeTempDir } from './helpers.js';
import { listInputs, resetInputForTests } from '../src/main/session/input.js';
import { initConfigPath, defaultConfig, saveConfig } from '../src/main/config.js';
import { initDurableStore, writeDurableNow, resetDurableForTests } from '../src/main/durable.js';
import { createSession, flushSessions, initSessionStore, resetSessionStoreForTests, sessionsRoot, upsertMessageEvent, appendEvent } from '../src/main/session/store.js';
import { readLocalRecoveryPreview, type LocalRecoveryHostBinding } from '../src/main/session/local-recovery-source.js';
import { matchesLocalRecoveryPreview } from '../src/main/session/local-recovery-packet.js';

let dir: string, owner: LocalRecoveryHostBinding;
const chat = 'current-chat';
const stored = (text: string) => ({ text, chars: text.length, truncated: false });
const authority = () => ({ current: owner, recorded: owner });
const preview = (ids: string[] = []) => readLocalRecoveryPreview(authority, {
  messages: ids.map(id => ({ messageId: id, kind: id.startsWith('a-') ? 'assistant_message' as const : 'user_message' as const })),
  includePlanStep: true
});
beforeEach(async () => {
  dir = await makeTempDir('eve-local-preview-');
  initConfigPath(dir); initDurableStore(dir); initSessionStore(dir);
  await saveConfig(defaultConfig());
  const s = await createSession({ conversationId: chat });
  owner = { sessionId: s.id, conversationId: chat, accountBinding: 'test-account', projectId: null, provider: 'chatgpt', generation: 'test-epoch' };
});
afterEach(async () => { await flushSessions(); resetSessionStoreForTests(); resetInputForTests(); resetDurableForTests(); await removeTempDir(dir); });
it('projects real canonical delivery and finality, not injected fields, assets, HTML or offered text', async () => {
  for (const [messageId, d] of [['u-offered','offered'],['u-receipt','confirmed'],['u-legacy','unknown']] as const)
    await upsertMessageEvent(owner.sessionId, { kind:'user_message', source:'app', time:1, messageId, conversationId:chat,
      inputId: randomUUID(), ...(d==='unknown'?{}:{inputDelivery:d}), authoredText:'Visible human line',
      message:stored('HIDDEN-TRANSPORT'), assets:[] });
  await upsertMessageEvent(owner.sessionId, {kind:'assistant_message',source:'extension',time:2,
    messageId:'a-final', message:stored('Front-facing answer'), renderedHtml:stored('HIDDEN-HTML'), final:true,state:'final'});
  const p = await preview(['u-offered','u-receipt','u-legacy','a-final']);
  expect(p.packet.messages.map(m => m.inputDelivery ?? m.finality)).toEqual(['offered','confirmed','unknown','final']);
  expect(p.packet.messages[0]?.excerpt).toBeNull(); expect(p.packet.messages[2]?.excerpt).toBeNull();
  expect(p.packet.messages[3]?.excerpt?.text).toBe('Front-facing answer');
  expect(JSON.stringify(p)).not.toContain('HIDDEN'); expect(p.packet.coverage.status).toBe('partial');
});
it('invalidates an already selected same-ID assistant on finalization, content edit and loss of source', async () => {
  const change = (text:string, final:boolean) => upsertMessageEvent(owner.sessionId, {kind:'assistant_message',source:'extension',time:1,
    messageId:'a-id',message:stored(text),final,state:final?'final':'streaming'});
  await change('draft output',false); const partial = await preview(['a-id']);
  await change('public answer',true); const done = await preview(['a-id']);
  expect(matchesLocalRecoveryPreview(partial.token,done)).toBe(false);
  await change('corrected answer',true); const edited = await preview(['a-id']);
  expect(matchesLocalRecoveryPreview(done.token,edited)).toBe(false);
  const name = createHash('sha256').update('assistant_message\0a-id').digest('hex')+'.json';
  await fs.writeFile(path.join(sessionsRoot(),owner.sessionId,'messages',name),'{broken');
  const corrupt = await preview(); expect(corrupt.packet.coverage.status).toBe('corrupt');
  expect(corrupt.packet.messages).toEqual([]); expect(matchesLocalRecoveryPreview(edited.token,corrupt)).toBe(false);
});
it('invalidates same-sequence public edits, not changes to unquoted transport or hidden HTML', async ()=>{
  const change = async (kind:string, key:string, patch:(data:Record<string,unknown>)=>void) => {
    const file=path.join(sessionsRoot(),owner.sessionId,'messages',createHash('sha256').update(kind+'\0'+key).digest('hex')+'.json');
    const data=JSON.parse(await fs.readFile(file,'utf8')); patch(data); await fs.writeFile(file,JSON.stringify(data));
  };
  await upsertMessageEvent(owner.sessionId,{kind:'assistant_message',source:'extension',messageId:'a-row',time:1,final:true,state:'final',message:stored('Visible text')});
  await upsertMessageEvent(owner.sessionId,{kind:'user_message',source:'app',messageId:'u-row',time:2,inputId:randomUUID(),
    inputDelivery:'offered',message:stored('UNCONFIRMED-DRAFT')});
  const p=await preview(['a-row']);
  await change('assistant_message','a-row',r=>{r.renderedHtml=stored('private markup');});
  await change('user_message','u-row',r=>{r.message=stored('PRIVATE-TRANSPORT');});
  expect((await preview(['a-row'])).token).toEqual(p.token);
  await change('assistant_message','a-row',r=>{r.message=stored('Corrected public text');});
  const after=await preview(['a-row']); expect(matchesLocalRecoveryPreview(p.token,after)).toBe(false);
  expect(after.packet.messages[0]?.excerpt?.text).toBe('Corrected public text');
});
it('strictly validates both complete owner bindings, including generation, before exposing history', async ()=>{
  await upsertMessageEvent(owner.sessionId,{kind:'assistant_message',source:'extension',time:1,messageId:'a-bound',
    message:stored('HISTORY CANARY'),final:true,state:'final'});
  const selected={note:'manual note',messages:[{kind:'assistant_message' as const,messageId:'a-bound'}]};
  const badBindings: unknown[]=[{...owner,generation:undefined},null,{...owner,generation:''},
    {...owner,generation:123},{...owner,generation:'x y'},{...owner,generation:{toString:()=>owner.generation}},
    {...owner,projectId:undefined},{...owner,accountBinding:undefined},{...owner,provider:undefined},{...owner,provider:'not-a-provider'},
    {...owner,conversationId:undefined},{...owner,sessionId:undefined}];
  for(const broken of badBindings) {
    await expect(readLocalRecoveryPreview(()=>({current:broken as LocalRecoveryHostBinding,recorded:broken as LocalRecoveryHostBinding}),selected))
      .rejects.toThrow('No current recovery owner');
    const p=await readLocalRecoveryPreview(()=>({current:owner,recorded:broken as LocalRecoveryHostBinding}),selected);
    expect(p.packet.origin).toBe('user-note'); expect(p.packet.messages).toEqual([]);
  }
  const different={...owner,generation:'different-generation'};
  expect((await readLocalRecoveryPreview(()=>({current:owner,recorded:different}),selected)).packet.origin).toBe('user-note');
  let calls=0;
  await expect(readLocalRecoveryPreview(()=>++calls===1?authority():{current:owner,recorded:{...owner,generation:undefined} as unknown as LocalRecoveryHostBinding},selected))
    .rejects.toThrow('owner changed');
});

it('returns only the user note when recording is off or historical account proof is unavailable', async () => {
  const opts={note:'My note'};
  for(const historical of [null,{...owner,accountBinding:'other'},{...owner,provider:'other'}]){
    const p=await readLocalRecoveryPreview(()=>({current:owner,recorded:historical}),opts);
    expect(p.packet.origin).toBe('user-note'); expect(p.packet.messages).toEqual([]);
  }
  await saveConfig({...defaultConfig(),sessions:{...defaultConfig().sessions,record:false}});
  expect((await readLocalRecoveryPreview(authority,opts)).packet.coverage.status).toBe('not-recorded');
});
it('shows only exact outbox status, never queued or other-chat text, and does not change the durable ledger', async () => {
  const fixture = (c: string) => ({ id:randomUUID(), sessionId:owner.sessionId, conversationId:c, state:'queued',
    text:'PENDING-SECRET', deliveryText:'CONTROL-SENTINEL', purpose:'user', model:null,reasoningEffort:null,
    createdAt:Date.now(),dueAt:Date.now()+60000, owner:null, mode:'auto' });
  const queued = fixture(chat), alien = fixture('wrong-chat'), sent = {...fixture(chat),state:'sent',historyRecorded:true,stagesApplied:true,
    deliveredAt:Date.now(),messageId:'u-proof',deliveryText:'PENDING-SECRET'};
  await writeDurableNow('session-input',[alien,queued,sent]);
  await listInputs();
  const ledgerFile=path.join(dir,'state','session-input.json'), before=await fs.readFile(ledgerFile);
  await upsertMessageEvent(owner.sessionId,{kind:'user_message', source:'app',time:4,inputId:sent.id,inputDelivery:'confirmed',
    messageId:'u-proof',authoredText:'Exact user-authored text',message:stored('HIDDEN-WRAPPER')});
  const p=await preview(['u-proof']); expect(p.packet.outbox.map(x=>x.id).sort()).toEqual([queued.id,sent.id].sort());
  expect(p.packet.messages[0]?.excerpt?.text).toBe('Exact user-authored text');
  for(const secret of ['PENDING-SECRET','CONTROL-SENTINEL','HIDDEN-WRAPPER',alien.id]) expect(JSON.stringify(p)).not.toContain(secret);
  expect(await fs.readFile(ledgerFile)).toEqual(before);
});
it('refuses changed host scope after awaiting evidence, and never opens a differently bound source', async ()=>{
  let step=0;
  await expect(readLocalRecoveryPreview(()=>++step===1 ? authority() : {current:{...owner,accountBinding:'changed'},recorded:owner}))
    .rejects.toThrow('owner changed');
  const incorrect={...owner,projectId:randomUUID()};
  const p=await readLocalRecoveryPreview(()=>({current:incorrect,recorded:incorrect}),{note:'manual'}); expect(p.packet.origin).toBe('user-note');
});
it('ignores a differently owned Plan; exports the exact active Plan and marks its step historical', async () => {
  const rec=(c:string, label:string)=>({id:randomUUID(),title:'Private Plan title',items:[{id:randomUUID(),text:label,status:'todo'}],
    createdAt:1,updatedAt:2,archivedAt:null,revision:3,provenance:{kind:'plan',sessionId:owner.sessionId,conversationId:c}});
  const a=rec(chat,'Exact step'), b=rec('elsewhere','WRONG-CHAT');
  await writeDurableNow('plans',{version:1,plans:[b,a]});
  const p=await preview(); expect(p.packet.plan).toMatchObject({planId:a.id,revision:3,use:'recorded-plan-not-a-new-order',next:{excerpt:{text:'Exact step'}}});
  expect(JSON.stringify(p)).not.toContain('WRONG-CHAT');
  await writeDurableNow('plans',{version:1,plans:[b]}); expect((await preview()).packet.plan).toBeNull();
});
it('skips damaged journal rows and never treats a scan limit or missing recording as complete', async () => {
  await appendEvent(owner.sessionId,{kind:'session_start',time:1,source:'app',title:'HIDDEN TITLE',conversationId:chat});
  const file=path.join(sessionsRoot(),owner.sessionId,'events.jsonl');
  await fs.appendFile(file,'{damaged\n');
  expect((await preview()).packet.coverage.status).toBe('corrupt');
  await fs.writeFile(file,' '.repeat(400000)+'\n');
  expect((await preview()).packet.coverage.omittedBefore).toBe(true);
  await fs.unlink(file); expect((await preview()).packet.coverage.status).not.toBe('complete');
});