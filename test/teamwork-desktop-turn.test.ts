import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {makeTempDir,removeTempDir} from './helpers.js';
vi.mock('electron',()=>({app:{getPath:()=>'',getVersion:()=>'0.0.0',getAppPath:()=>process.cwd(),isPackaged:false},shell:{openExternal:async()=>undefined},clipboard:{readText:()=>''}}));
vi.mock('../src/main/connection.js',async original=>({...await original<typeof import('../src/main/connection.js')>(),connect:async()=>{},getStatus:()=>({state:'connected'}),onStatusChange:()=>()=>{}}));
vi.mock('../src/main/bridge.js',async original=>({...await original<typeof import('../src/main/bridge.js')>(),startBridge:async()=>9876}));
vi.mock('../src/main/browser-startup.js',()=>({wakeBrowserUrl:async()=>{},resetBrowserStartupForTests:()=>{}}));
const {initConfigPath,saveConfig,getConfig,defaultConfig}=await import('../src/main/config.js');
const {initDurableStore,flushDurable,resetDurableForTests,writeDurableNow,readDurableStrict}=await import('../src/main/durable.js');
const {initSessionStore,createSession,setSessionTeamworkPreference,resetSessionStoreForTests,rebindSession}=await import('../src/main/session/store.js');
const {resetAgentsForTests,onSwarmPersistNow,snapshotSwarm}=await import('../src/main/agents.js');
const {restoreAgentIdentity,resetAgentIdentityForTests}=await import('../src/main/agent-identity.js');
const {resetInputForTests,enqueueInput,pendingBrowserInputs}=await import('../src/main/session/input.js');
const {beginDesktopTeamwork}=await import('../src/main/teamwork-desktop-turn.js');
const {reserveEchoInput,createEchoPrimeHandoff}=await import('../src/main/echo-prime-handoff.js');
const {offerToolInput,listInputs,cancelInput}=await import('../src/main/session/input.js');
const {sendDesktopInput,cancelDesktopInput}=await import('../src/main/session/start-input.js');
let dir:string;
beforeEach(async()=>{
  dir=await makeTempDir('eve-desktop-teamwork-');
  initConfigPath(dir);initDurableStore(dir);initSessionStore(dir);
  const c=defaultConfig();await saveConfig({...c,multiAgent:{...c.multiAgent,enabled:true}});
  resetAgentsForTests();resetInputForTests();resetAgentIdentityForTests();
  onSwarmPersistNow(snapshot=>writeDurableNow('teamwork-fixture-swarm',snapshot));
});
afterEach(async()=>{
  resetInputForTests();resetAgentIdentityForTests();resetAgentsForTests();resetSessionStoreForTests();
  await flushDurable();resetDurableForTests();await removeTempDir(dir);
});
async function owner(){
  const chat=randomUUID(), session=await createSession({conversationId:chat,title:'Disposable exact Prime'});
  restoreAgentIdentity({version:1,conversationId:chat});
  const epoch=await setSessionTeamworkPreference(session.id,chat,true,{globalGeneration:getConfig().multiAgent.teamworkGeneration!,chatGeneration:null},()=>true);
  return {chat,session,epoch};
}
it('admitted voice turn creates a real native workflow from zero workers, without inventing a builder launch or test receipt',async()=>{
  const {chat,session,epoch}=await owner(),inputId=randomUUID(),text='Check this disposable fixture.';
  const proof={sessionId:session.id,conversationId:chat,target:'Exact Prime',providerStamp:'chatgpt',consentStamp:epoch.chatGeneration!};
  const handoff=createEchoPrimeHandoff({owner:async()=>proof,notify:()=>{},reserve:id=>reserveEchoInput(join(dir,'voice-reservations'),id)});
  const propose=await handoff.bind(new AbortController().signal,session.id);
  await propose({kind:'final-user-transcript',inputId,text});
  expect(snapshotSwarm()?.activeRuns??[]).toHaveLength(0);
  const accepted=await handoff.accept(inputId,text,session.id);
  const input={id:inputId,text,sessionId:session.id,mode:'auto' as const,dueAt:Date.now(),model:null,reasoningEffort:null};
  const reserve=(id:string)=>reserveEchoInput(join(dir,'teamwork-reservations'),id);
  const row=await sendDesktopInput(input,accepted.current,entry=>beginDesktopTeamwork(entry,{conversationId:chat,expected:epoch},reserve));
  const started=row.teamworkAdmission!;expect(started.state).toBe('settled');
  expect(started.id,JSON.stringify(started)).toMatch(/^[a-f0-9-]{36}$/);
  const runs=snapshotSwarm()?.activeRuns??[];
  expect(runs).toHaveLength(1);
  expect(runs[0]?.agents).toHaveLength(1);
  expect(runs[0]?.teamwork).toMatchObject({id:started.id,phase:'builder',task:{turnId:row.id,brief:text},packet:null,test:null});
  expect(runs[0]?.teamwork?.roleDispatch).toBeFalsy();
  const persisted=await readDurableStrict<NonNullable<ReturnType<typeof snapshotSwarm>>>('teamwork-fixture-swarm');
  expect(persisted?.activeRuns?.[0]?.teamwork).toEqual(runs[0]!.teamwork);
  expect(await cancelDesktopInput(row.id)).toBe(false); // delivering the text is not the whole active operation
  await expect(cancelDesktopInput(row.id,true)).rejects.toThrow('TEAMWORK_CANCEL_WORKFLOW_FIRST');
  const separate=await createSession({conversationId:randomUUID(),title:'Another unrelated conversation'});
  const unrelated=await enqueueInput({...input,sessionId:separate.id,id:randomUUID(),text:'Separate ordinary message'});
  expect(await cancelDesktopInput(unrelated.id)).toBe(true);
  expect(snapshotSwarm()?.activeRuns?.[0]?.teamwork).toMatchObject({id:started.id,phase:'builder'});
  expect((await beginDesktopTeamwork(row,{conversationId:chat,expected:epoch},reserve)).blocker).toBe('TEAMWORK_INPUT_ALREADY_RESERVED');
  await expect(enqueueInput(input,undefined,{current:accepted.current})).rejects.toThrow('ECHO_PRIME_INPUT_ALREADY_RESERVED');
  // Normal queued inputs may follow compaction, but consent to an exact Echo target never does.
  const next=randomUUID();await rebindSession(session.id,chat,next);
  restoreAgentIdentity({version:1,conversationId:next});
  expect((await pendingBrowserInputs()).find(e=>e.id===row.id)).toBeUndefined();
  restoreAgentIdentity({version:1,conversationId:chat});
  const {cancelTeamwork}=await import('../src/main/teamwork-service.js');
  await cancelTeamwork(runs[0]!.runId,started.id!,started.revision!);
  expect(await cancelDesktopInput(row.id)).toBe(true);
});
it('does not create a family or use a saved user turn after opt-out or for a different target',async()=>{
  const {chat,session,epoch}=await owner();
  const row=await enqueueInput({id:randomUUID(),text:'User turn',sessionId:session.id,mode:'auto',dueAt:Date.now(),model:null,reasoningEffort:null});
  await setSessionTeamworkPreference(session.id,chat,false,epoch,()=>true);
  const reserve=vi.fn(async()=>true);
  expect((await beginDesktopTeamwork(row,{conversationId:chat,expected:epoch},reserve)).blocker).toBe('TEAMWORK_CHAT_OPT_IN_REQUIRED');
  expect((await beginDesktopTeamwork(row,{conversationId:randomUUID(),expected:epoch},reserve)).blocker).toBe('TEAMWORK_USER_TURN_REQUIRED');
  expect(reserve).not.toHaveBeenCalled();expect(snapshotSwarm()?.activeRuns??[]).toHaveLength(0);
});
it('fences the durable fresh row until native admission, and never invokes admission on a prior ordinary ID',async()=>{
  const {chat,session}=await owner(), args={id:randomUUID(),text:'Held',sessionId:session.id,mode:'auto' as const,dueAt:Date.now(),model:null,reasoningEffort:null};
  await enqueueInput(args);
  const retro=vi.fn(async()=>({blocker:'unexpected'}));
  await sendDesktopInput(args,undefined,retro);expect(retro).not.toHaveBeenCalled();
  await cancelInput(args.id);
  let release!:()=>void;
  const held=new Promise<void>(r=>{release=r;}), admit=vi.fn(async()=>{await held;return {blocker:'TEAMWORK_PROVIDER_UNAVAILABLE'};});
  const id=randomUUID(), insert=sendDesktopInput({...args,id,text:'New task'},undefined,admit);
  try{
    await vi.waitFor(()=>expect(admit).toHaveBeenCalledOnce(),{timeout:1000});
    const disk=await readDurableStrict<Array<{id:string;teamworkAdmission?:{state:string}}>>('session-input');
    expect(disk?.find(r=>r.id===id)?.teamworkAdmission?.state).toBe('pending');
    expect(await cancelDesktopInput(id)).toBe(false);
    await expect(cancelDesktopInput(id,true)).rejects.toThrow('TEAMWORK_ADMISSION_PENDING');
    expect((await pendingBrowserInputs()).some(x=>x.id===id)).toBe(false);
    expect((await offerToolInput(session.id,chat,'test-request',Date.now())).messages.some(x=>x.text.includes('New task'))).toBe(false);
    const other=await createSession({conversationId:randomUUID(),title:'Unrelated session'});
    const otherId=randomUUID();await enqueueInput({...args,sessionId:other.id,id:otherId,text:'Unrelated ordinary turn'});
    expect((await pendingBrowserInputs()).some(x=>x.id===otherId)).toBe(true);
  }finally{release();await insert;}
  expect((await listInputs()).find(x=>x.id===id)).toMatchObject({text:'New task',teamworkAdmission:{state:'settled',blocker:'TEAMWORK_PROVIDER_UNAVAILABLE'}});
  expect(snapshotSwarm()?.activeRuns??[]).toHaveLength(0);
});
it('preserves a row held across a crash without replaying native admission or fabricating a receipt',async()=>{
  const {chat,session}=await owner(),id=randomUUID(),args={id,text:'Keep this accepted turn.',sessionId:session.id,mode:'auto' as const,dueAt:Date.now(),model:null,reasoningEffort:null};
  const base=await enqueueInput(args);
  await writeDurableNow('session-input',[{...base,teamworkAdmission:{state:'pending'}}]);
  resetInputForTests();
  const row=(await listInputs()).find(x=>x.id===id)!;
  expect(row).toMatchObject({state:'queued',text:args.text,owner:null,teamworkAdmission:{state:'settled',blocker:'TEAMWORK_START_UNCONFIRMED'}});
  expect(row.offeredAt).toBeUndefined();expect(row.teamworkAdmission?.id).toBeUndefined();
  const retry=vi.fn(async()=>({blocker:'unexpected'}));
  await sendDesktopInput(args,undefined,retry);expect(retry).not.toHaveBeenCalled();
  expect((await pendingBrowserInputs()).filter(x=>x.id===id)).toEqual([{id,conversationId:chat}]);
});
