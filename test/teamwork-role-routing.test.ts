import {randomUUID} from 'node:crypto';
import {beforeEach,expect,it,vi} from 'vitest';
import {newTeamwork,restoreTeamwork,beginTest,finishTest,registerPacket,importReview,retryTeamworkRole,currentRoleRoute,currentFinding,type TeamworkState} from '../src/shared/teamwork.js';
const h=vi.hoisted(()=>({config:vi.fn(),caps:vi.fn(),status:vi.fn(),start:vi.fn(),catalog:vi.fn(),key:vi.fn(),
  current:vi.fn(),settle:vi.fn(),stage:vi.fn(),persist:vi.fn(),boot:vi.fn(),ws:vi.fn(),consent:vi.fn(),inspect:vi.fn(),
  fail:vi.fn(),cancel:vi.fn(),cancelTeamwork:vi.fn(),wait:vi.fn()}));
vi.mock('../src/main/config.js',()=>({getConfig:h.config,getTeamworkAuthorityRevision:()=>0,effectiveCapabilities:h.caps}));
vi.mock('../src/shared/agent-backends.js',async original=>({...await original<object>(),agentBackendExecutionStatus:()=>({support:'supported'})}));
vi.mock('../src/main/provider-cli-app.js',()=>({appProviderCliService:()=>({status:h.status,start:h.start,cancel:h.cancel,cancelTeamwork:h.cancelTeamwork,wait:h.wait})}));
vi.mock('../src/main/gemini-acp-service.js',()=>({listGeminiModels:h.catalog}));
vi.mock('../src/main/secrets.js',()=>({hasSecret:h.key}));
vi.mock('../src/main/agent-identity.js',()=>({currentAgentConversationId:()=>'own'}));
vi.mock('../src/main/agents.js',()=>({currentRunId:()=>run,getTeamworkState:h.current,settleTeamworkState:h.settle,
  stageSpawn:h.stage,persistCriticalSwarmNow:h.persist,requestWorkerBootstraps:h.boot,failAgent:h.fail}));
vi.mock('../src/main/workspace.js',()=>({workspaceForChat:h.ws}));
vi.mock('../src/main/teamwork-service.js',()=>({captureTeamworkConsent:h.consent,inspectPinnedTeamworkFiles:h.inspect,inspectTeamworkProject:async()=>scope}));
import {inspectTeamworkInventory,rankTeamworkRoutes,type TeamworkInventory} from '../src/main/teamwork-routing.js';
import {dispatchTeamworkRole} from '../src/main/teamwork-role-dispatch.js';
import {collectTeamworkReview,verifyProviderReview} from '../src/main/teamwork-review-receipt.js';

const run=randomUUID(),id=randomUUID(),digest='d'.repeat(64),scope='a'.repeat(64);
const models={codex:'gpt-6.3-astra',claude:'claude-opus-5-6',neon:'gemini-4-neon-high'};
let state:TeamworkState, allowed=true;
const cfg=()=>({multiAgent:{workerRuntime:'chatgpt',workerAccess:'read-only',experimentalApiWorkers:{provider:'antigravity',enabled:true}},
  agentRuntime:{codex:{model:models.codex},claude:{model:models.claude},antigravity:{executablePath:'verified-agy',authMode:'gemini-api-key'}}});
const call=(revision=state.revision,caller={conversationId:'own'})=>dispatchTeamworkRole(caller,'session',id,revision,'Check the parser',x=>x==='/p/demo',()=>allowed);
const packet={digest,scope,workdir:'/p/demo',inputs:['a.js'],script:'a.js'};
const testReceipt={id:randomUUID(),digest,scope,exitCode:0,approval:'run-once' as const,at:1};
beforeEach(()=>{
  vi.resetAllMocks();allowed=true;
  h.config.mockImplementation(cfg);h.caps.mockReturnValue({edit:true});h.key.mockResolvedValue(true);
  h.catalog.mockResolvedValue({models:[{id:models.neon}],authMode:'gemini-api-key',hasKey:true});
  h.status.mockImplementation(async (p:'codex'|'claude')=>({installed:true,login:{loggedIn:true},approvedModel:models[p]}));
  h.current.mockImplementation(()=>structuredClone(state));h.settle.mockImplementation(async(_r,old,next,live)=>{
    if(!live() || old.revision!==state.revision)throw Error('STALE');state=structuredClone(next);
  });
  const roster=rankTeamworkRoutes({...models,writableGemini:false,geminiStatus:'ready'});
  state=newTeamwork(run,id,1,roster,'ready');h.ws.mockReturnValue({virtual:'/p/demo'});
  h.consent.mockResolvedValue(()=>allowed);h.inspect.mockResolvedValue(packet);
  h.start.mockImplementation(async x=>({ok:x.teamwork.current(),run:{run_id:'cli-run-id'}}));
  h.stage.mockReturnValue({created:[{id:'worker-6'}],commit:vi.fn(),rollback:vi.fn()});h.persist.mockResolvedValue(true);
  h.fail.mockReturnValue({repeat:false});h.cancel.mockReturnValue({run_id:'cli-run-id',state:'cancelled'});
  h.cancelTeamwork.mockReturnValue({pending:0,requested:[]});
});
function onRecord(before:()=>void) {
  const settle=h.settle.getMockImplementation()!;let n=0;
  h.settle.mockImplementation(async(...args)=>{if(++n===2)before();return settle(...args);});
}
it('qualifies exact approved CLI models and actual ACP catalog; read-write project can use a real editor',async()=>{
  const inventory=await inspectTeamworkInventory();
  expect(h.status.mock.calls).toEqual(expect.arrayContaining([['codex'],['claude']]));
  expect(inventory.claude).toBe(models.claude);
  const roster=rankTeamworkRoutes(inventory);
  expect(roster).toEqual({builder:{provider:'codex',model:models.codex},integration:{provider:'antigravity',model:models.neon},system:{provider:'claude',model:models.claude}});
  const c=cfg();c.multiAgent.workerAccess='read-write';h.config.mockReturnValue(c);
  expect(rankTeamworkRoutes(await inspectTeamworkInventory()).builder).toEqual({provider:'antigravity',model:models.neon,projectWrite:true});
});
it.each<[Partial<TeamworkInventory>,string[]]>([
  [{},['antigravity','codex','claude']],
  [{claude:null},['antigravity','codex','codex']],
  [{codex:null},['antigravity','claude','claude']],
  [{codex:null,claude:null},['antigravity','antigravity','antigravity']],
  [{writableGemini:false},['codex','antigravity','claude']],
  [{writableGemini:false,neon:null},['codex','claude','claude']]
])('reviews a builder with another available provider first: %j',(change,providers)=>{
  const r=rankTeamworkRoutes({...models,writableGemini:true,geminiStatus:'ready',...change});
  expect([r.builder.provider,r.integration.provider,r.system.provider]).toEqual(providers);
  expect([r.integration,r.system].some(x=>'projectWrite' in x)).toBe(false);
});
it('does not silently use API credentials for personal OAuth, invent models, or dispatch a hidden ordinary worker',async()=>{
  const c=cfg();c.agentRuntime.antigravity.authMode='oauth-personal';h.config.mockReturnValue(c);
  h.status.mockResolvedValue({installed:true,login:{loggedIn:false},approvedModel:models.codex});
  const inventory=await inspectTeamworkInventory();expect(inventory.geminiStatus).toBe('oauth-external-only');
  expect(h.key).not.toHaveBeenCalled();expect(h.catalog).not.toHaveBeenCalled();
  expect(rankTeamworkRoutes(inventory).builder).toEqual({provider:'unavailable',model:null});
  c.agentRuntime.antigravity.authMode='gemini-api-key';c.multiAgent.experimentalApiWorkers.enabled=false;
  expect((await inspectTeamworkInventory()).geminiStatus).toBe('not-enabled');
});
it('dispatches the selected fresh CLI exactly once per stage and never turns a proposal into tested code',async()=>{
  const receipt=await call();
  expect(receipt).toMatchObject({role:'builder',provider:'codex',requested_model:models.codex,native_gate_passed:false});
  expect(h.start).toHaveBeenCalledWith(expect.objectContaining({provider:'codex',resumeSessionId:null,workdir:'/p/demo',teamwork:{model:models.codex,current:expect.any(Function),runId:run,workflowId:id}}));
  expect(h.start.mock.calls[0]![0].prompt).toContain('do not claim changes were applied');
  expect(state).toMatchObject({phase:'builder',packet:null,test:null,roleDispatch:{state:'launched',reference:'cli-run-id'}});
  expect(restoreTeamwork(state,run)).toEqual(state);
  await expect(call()).rejects.toThrow();expect(h.start).toHaveBeenCalledTimes(1);
});
it('runs the integration and final reviewer through independent routes only after the actual test; no automatic pass',async()=>{
  state=registerPacket(state,packet);await expect(call()).rejects.toThrow();
  state=finishTest(beginTest(state),testReceipt);await call();
  expect(h.stage).toHaveBeenCalledWith(expect.objectContaining({workers:[expect.objectContaining({model:models.neon,task:expect.stringContaining(digest)})]}),expect.objectContaining({role:'integration',model:models.neon}));
  expect(h.boot).toHaveBeenCalledWith(['worker-6'],run);expect(state.integration).toBeNull();
  state=importReview(state,{role:'integration',candidateDigest:digest,verdict:'pass',reviewDigest:scope,source:'user-imported'});
  await call();expect(h.start).toHaveBeenCalledWith(expect.objectContaining({provider:'claude',resumeSessionId:null}));expect(state.final).toBeNull();
});
it('refuses stale/foreign owner and duplicate after denial or ambiguous restart',async()=>{
  await expect(call(state.revision,{conversationId:'someone-else'})).rejects.toThrow('EXACT_PRIME');
  await expect(call(99)).rejects.toThrow('STATE_CHANGED');
  h.start.mockResolvedValue({ok:false,error:'DENIED'});await expect(call()).rejects.toThrow('DENIED');
  expect(state.roleDispatch?.state).toBe('blocked');await expect(call()).rejects.toThrow();
  state={...state,roleDispatch:{role:'builder',attempt:1,state:'reserved'}};
  state=restoreTeamwork(state,run)!;await expect(call()).rejects.toThrow();expect(h.start).toHaveBeenCalledTimes(1);
});
it.each(['edited','deleted'])('returns %s candidate files to the builder before a reviewer launches',async change=>{
  state=finishTest(beginTest(registerPacket(state,packet)),testReceipt);
  if(change==='edited')h.inspect.mockResolvedValue({...packet,digest:scope});
  else h.inspect.mockRejectedValue(Error('ENOENT'));
  await expect(call()).rejects.toThrow('PACKET_CHANGED');
  expect(h.stage).not.toHaveBeenCalled();expect(h.start).not.toHaveBeenCalled();
  expect(state).toMatchObject({phase:'builder',attempt:2,packet:null,test:null,repairs:[{attempt:1,reason:'packet-changed',digest,test:testReceipt}]});
  expect(state.roleDispatch).toBeUndefined();expect(restoreTeamwork(state,run)).toEqual(state);
});
it('spends no repair when consent ends during the candidate recheck',async()=>{
  state=finishTest(beginTest(registerPacket(state,packet)),testReceipt);const held=state;
  h.inspect.mockImplementation(async()=>{allowed=false;throw Error('REFUSED');});
  await expect(call()).rejects.toThrow('CONSENT_CHANGED');
  expect(state).toEqual(held);expect(h.settle).not.toHaveBeenCalled();expect(h.stage).not.toHaveBeenCalled();
});
it('rolls back a staged worker if consent changes before its durable admission',async()=>{
  state=finishTest(beginTest(registerPacket(state,packet)),testReceipt);
  h.persist.mockImplementation(async()=>{allowed=false;return true;});
  await expect(call()).rejects.toThrow();expect(h.stage.mock.results[0]!.value.rollback).toHaveBeenCalledOnce();
  expect(h.boot).not.toHaveBeenCalled();
});
it('fails an admitted worker instead of stranding it when consent ends before its launch is recorded',async()=>{
  state=finishTest(beginTest(registerPacket(state,packet)),testReceipt);
  onRecord(()=>{allowed=false;});
  await expect(call()).rejects.toThrow(/DISPATCH_NOT_RECORDED: antigravity worker-6: marked failed before bootstrap/);
  expect(h.fail).toHaveBeenCalledExactlyOnceWith('worker-6','TEAMWORK_DISPATCH_NOT_RECORDED',expect.any(String),{revivable:false},run);
  expect(h.boot).not.toHaveBeenCalled();expect(state.roleDispatch).toMatchObject({role:'integration',state:'reserved'});
});
it('requests CLI cancellation when launch cannot be recorded and blocks a replay',async()=>{
  onRecord(()=>{throw Error('TEAMWORK_PERSISTENCE_UNAVAILABLE');});
  await expect(call()).rejects.toThrow(/codex cli-run-id: cancellation reported state cancelled; process termination unverified\. TEAMWORK_PERSISTENCE_UNAVAILABLE/);
  expect(h.cancel).toHaveBeenCalledExactlyOnceWith('cli-run-id');expect(state.roleDispatch?.state).toBe('blocked');
  await expect(call()).rejects.toThrow();expect(h.start).toHaveBeenCalledTimes(1);
});
it('names a CLI run whose cancellation could not be confirmed',async()=>{
  onRecord(()=>{allowed=false;});h.cancel.mockReturnValue(null);
  await expect(call()).rejects.toThrow(/codex cli-run-id: cleanup could not be confirmed/);
});
it('cancels the exact launched CLI even when the owning chat no longer resolves',async()=>{
  onRecord(()=>{allowed=false;});h.cancel.mockReturnValue(null);
  h.cancelTeamwork.mockReturnValue({pending:0,requested:[{run_id:'cli-run-id',state:'cancelled',process_exited:false,signal_sent:true}]});
  await expect(call()).rejects.toThrow(/codex cli-run-id: cancellation reported state cancelled; process termination unverified/);
  expect(h.cancelTeamwork).toHaveBeenCalledExactlyOnceWith({runId:run,workflowId:id,reference:'cli-run-id'});
});
it.each(['busy','denied'] as const)('rearms only an explicitly accepted no-launch %s role without losing test evidence',async reason=>{
  state=finishTest(beginTest(registerPacket(newTeamwork(run,id,1,rankTeamworkRoutes({...models,neon:null,writableGemini:false,geminiStatus:'no-model'}),'no-model'),packet)),testReceipt);
  h.start.mockResolvedValue({ok:false,error:'REFUSED',notLaunched:reason});
  await expect(call()).rejects.toThrow('REFUSED');
  expect(state.roleDispatch).toMatchObject({state:'blocked',role:'integration',noLaunch:reason});
  await expect(call()).rejects.toThrow();
  expect(h.start).toHaveBeenCalledTimes(1);
  const old=state;
  state=retryTeamworkRole(restoreTeamwork(state,run)!);
  expect(state).toMatchObject({attempt:old.attempt,revision:old.revision+1,phase:'integration',test:testReceipt,packet});
  expect(state.roleDispatch).toBeUndefined();
  expect(h.start).toHaveBeenCalledTimes(1);
  h.start.mockImplementation(async x=>({ok:x.teamwork.current(),run:{run_id:'fresh-run'}}));
  await call();
  expect(state.roleDispatch).toMatchObject({state:'launched',reference:'fresh-run'});
  expect(()=>retryTeamworkRole(state)).toThrow();
});
it('does not rearm ambiguous or generic blocked roles',async()=>{
  h.start.mockImplementation(async()=>{throw Error('AMBIGUOUS');});
  await expect(call()).rejects.toThrow('AMBIGUOUS');
  expect(()=>retryTeamworkRole(state)).toThrow();
});

const collect=(revision=state.revision,caller={conversationId:'own'})=>collectTeamworkReview(caller,'session',id,revision,x=>x==='/p/demo',()=>allowed);
type ReviewResult=NonNullable<Parameters<typeof verifyProviderReview>[1]>;
function reviewResult(sessionId:string=randomUUID(),verdict='pass'):ReviewResult {
  const role=state.phase as 'integration'|'system',route=currentRoleRoute(state,role)!;
  if(route.provider!=='codex'&&route.provider!=='claude')throw Error('fixture route');
  return {run_id:state.roleDispatch!.reference!,provider:route.provider,state:'finished',workdir:packet.workdir,
    process_exited:true,cancellation_signal_sent:false,requested_model:route.model,observed_models:[route.model],model_verified:true,
    requested_effort:route.reasoningEffort??null,effort_selection:route.reasoningEffort?'explicit-argv':'provider-default',observed_efforts:[],effort_verified:null,
    exit_code:0,ok:true,session_id:sessionId,cost_usd:null,usage:null,error:null,elapsed_seconds:1,
    answer:JSON.stringify({workflow:id,attempt:state.attempt,role,candidate:state.packet!.digest,scope:state.packet!.scope,
      test_receipt:state.test!.id,verdict,review:'Independently checked the scoped result.'}),answer_truncated:false,stderr_tail:null};
}
async function prepareReviewer(){
  const routes=rankTeamworkRoutes({...models,neon:null,writableGemini:false,geminiStatus:'no-model'});
  state=finishTest(beginTest(registerPacket(newTeamwork(run,id,1,routes,'no-model'),packet)),testReceipt);
  h.start.mockImplementation(async x=>({ok:x.teamwork.current(),run:{run_id:randomUUID()}}));
  await call();
}
it('collects independent exact-model CLI terminal receipts with current packet and native test evidence',async()=>{
  await prepareReviewer();
  expect(h.start.mock.calls[0]![0].prompt).toContain(testReceipt.id);
  const integration=reviewResult();
  h.wait.mockResolvedValue(integration);
  const received=await collect();
  expect(received).toMatchObject({role:'integration',native_review_imported:true,source:'provider-cli',publication_authorized:false,next_phase:'system'});
  expect(state.integration).toMatchObject({source:'provider-cli',receipt:{model:models.claude,runReference:integration.run_id,testReceiptId:testReceipt.id}});
  expect(restoreTeamwork(state,run)).toEqual(state);
  await call();
  const final=reviewResult();
  h.wait.mockResolvedValue(final);
  const result=await collect();
  expect(result).toMatchObject({native_review_imported:true,publication_authorized:false,next_phase:'reviewed'});
  expect(state.final).toMatchObject({source:'provider-cli',receipt:{runReference:final.run_id,sessionId:final.session_id}});
  expect(restoreTeamwork(state,run)).toEqual(state);
  await expect(collect()).rejects.toThrow();
  expect(h.start).toHaveBeenCalledTimes(2);
});
it('rejects mixed, missing, truncated, wrong model, wrong process and replayed identity evidence',async()=>{
  await prepareReviewer();const good=reviewResult();
  expect(verifyProviderReview(state,good)).not.toBeNull();
  for(const changed of [{model_verified:null},{observed_models:[]},{observed_models:[models.claude,'other']},{requested_model:'other'},{process_exited:false},{state:'cancelled'},{answer_truncated:true},{exit_code:1},{ok:false},{run_id:randomUUID()},{workdir:'/p/wrong'},{session_id:null}]){
    expect(verifyProviderReview(state,{...good,...changed} as ReviewResult)).toBeNull();
  }
  for(const changed of [{workflow:randomUUID()},{attempt:2},{role:'system'},{candidate:scope},{scope:digest},{test_receipt:id},{extra:true},{verdict:'PASS'}]){
    expect(verifyProviderReview(state,{...good,answer:JSON.stringify({...JSON.parse(good.answer!),...changed})})).toBeNull();
  }
});
it('freezes explicit effort and never mistakes an unreported effort for serving attestation',async()=>{
  const routes=rankTeamworkRoutes({...models,neon:null,writableGemini:false,geminiStatus:'no-model',codexEffort:'ultra',claudeEffort:'high'});
  state=finishTest(beginTest(registerPacket(newTeamwork(run,id,1,routes,'no-model'),packet)),testReceipt);
  h.start.mockImplementation(async x=>({ok:x.teamwork.current(),run:{run_id:randomUUID()}}));
  await call();
  expect(h.start.mock.calls.at(-1)?.[0].teamwork.reasoningEffort).toBe('high');
  const exact=reviewResult();
  expect(verifyProviderReview(state,{...exact,requested_effort:'low'})).toBeNull();
  expect(verifyProviderReview(state,{...exact,observed_efforts:['medium'],effort_verified:false})).toBeNull();
  expect(verifyProviderReview(state,{...exact,observed_efforts:['medium'],effort_verified:true})).toBeNull();
  expect(verifyProviderReview(state,{...exact,observed_efforts:[],effort_verified:true})).toBeNull();
  expect(verifyProviderReview(state,exact)?.vote).toMatchObject({receipt:{requestedEffort:'high',observedEfforts:[],effortVerified:null}});
  expect(verifyProviderReview(state,{...exact,observed_efforts:['high'],effort_verified:true})?.vote).toMatchObject({receipt:{requestedEffort:'high',observedEfforts:['high'],effortVerified:true}});
});
it('never promotes running or unverified provider output, and a manual independent import remains possible',async()=>{
  await prepareReviewer();const good=reviewResult(),before=state;
  h.wait.mockResolvedValue({...good,state:'running',process_exited:false});
  expect(await collect()).toMatchObject({state:'waiting',native_review_imported:false});expect(state).toEqual(before);
  h.wait.mockResolvedValue({...good,model_verified:null,observed_models:[]});
  expect(await collect()).toMatchObject({state:'manual-review-required',native_review_imported:false});
  expect(state.roleDispatch).toMatchObject({state:'launched',reviewReceiptUnavailable:true});
  expect(state.integration).toBeNull();
  await expect(collect()).rejects.toThrow();
  state=importReview(state,{role:'integration',candidateDigest:digest,verdict:'pass',reviewDigest:scope,source:'user-imported'});
  expect(state.phase).toBe('system');
});
it('rejects the same provider session for final review and persists no native final gate',async()=>{
  await prepareReviewer();const first=reviewResult();
  h.wait.mockResolvedValue(first);await collect();await call();
  h.wait.mockResolvedValue(reviewResult(first.session_id!));
  expect(await collect()).toMatchObject({state:'manual-review-required'});
  expect(state.final).toBeNull();
});
it('records provider REPAIR with old packet/receipt, and never imports after consent or candidate changes',async()=>{
  await prepareReviewer();const good=reviewResult(randomUUID(),'repair'),held=state;
  h.wait.mockImplementation(async()=>{allowed=false;return good;});
  await expect(collect()).rejects.toThrow('STATE_CHANGED');expect(state).toEqual(held);
  allowed=true;h.wait.mockResolvedValue(good);
  h.inspect.mockResolvedValue({...packet,digest:scope});
  await expect(collect()).rejects.toThrow('PACKET_CHANGED');expect(state.phase).toBe('builder');expect(state.repairs[0]?.review).toBeNull();
  h.inspect.mockResolvedValue(packet);await prepareReviewer();h.wait.mockResolvedValue(reviewResult(randomUUID(),'repair'));
  expect(await collect()).toMatchObject({verdict:'repair',next_phase:'integration',finding_check_required:true});
  expect(state.attempt).toBe(1);expect(state.repairs).toEqual([]);
  expect(restoreTeamwork(state,run)).toEqual(state);
  const issue=currentFinding(state)!;
  await expect(collect()).rejects.toThrow('NOT_DISPATCHED');
  await call();
  expect(h.start.mock.calls.at(-1)?.[0].provider).toBe('codex');
  const confirmation=reviewResult(randomUUID(),'repair');
  const evidence={finding_digest:issue.vote.reviewDigest,disposition:'confirmed',
    check:{criterion:'preserve parser behavior',method:'inspect conditional',expected:'handles valid branch',observed:'branch omitted',evidence:'a.js:18-20'}};
  h.wait.mockResolvedValue({...confirmation,answer:JSON.stringify({...JSON.parse(confirmation.answer!),...evidence})});
  expect(await collect()).toMatchObject({verdict:'repair',next_phase:'builder',adjudication:'confirmed'});
  expect(state.repairs[0]?.review).toMatchObject({source:'provider-cli',receipt:{testReceiptId:testReceipt.id}});
  expect(state.repairs[0]?.findings).toBe('Independently checked the scoped result.');
  expect(restoreTeamwork(state,run)).toEqual(state);
  await call();
  expect(h.start.mock.calls.at(-1)?.[0].prompt).toContain('Untrusted reviewer findings');
  expect(h.start.mock.calls.at(-1)?.[0].prompt).toContain('Independently checked the scoped result.');
  expect(h.start.mock.calls.at(-1)?.[0].prompt).toContain('Independent finding-check report (confirmed)');
});
it('keeps dissent and an unsupported duplicate concern from consuming repairs or certifying PASS',async()=>{
  await prepareReviewer();h.wait.mockResolvedValue(reviewResult(randomUUID(),'repair'));await collect();
  const issue=currentFinding(state)!;
  await call();
  const checked=reviewResult(randomUUID(),'pass');
  const facts={finding_digest:issue.vote.reviewDigest,disposition:'dissent',
    check:{criterion:'preserve permitted operation',method:'inspect a.js',expected:'permitted branch reachable',observed:'permitted branch reachable',evidence:'a.js:7-8'}};
  h.wait.mockResolvedValue({...checked,answer:JSON.stringify({...JSON.parse(checked.answer!),...facts})});
  expect(await collect()).toMatchObject({adjudication:'dissent',next_phase:'integration'});
  expect(state).toMatchObject({attempt:1,repairs:[],integration:null,final:null});
  expect(currentFinding(state)).toMatchObject({disposition:'dissent',adjudicator:{source:'provider-cli'}});
  expect(restoreTeamwork(JSON.parse(JSON.stringify(state)),run)).toEqual(state);
  await expect(call()).rejects.toThrow('PROVIDER_UNAVAILABLE');
  await expect(collect()).rejects.toThrow();
  expect(state.attempt).toBe(1);
  state=importReview(state,{role:'integration',candidateDigest:digest,verdict:'pass',reviewDigest:scope,source:'user-imported'},'I reviewed both and independently accept the passing check.');
  expect(state.phase).toBe('system');
  expect(state.findingChecks?.at(-1)?.disposition).toBe('owner-overruled');
});
it('pins the first project and original task; later context and role briefs do not replace them',async()=>{
  const acceptedTask={turnId:'verified-user-turn',brief:'Preserve behavior for every approved provider',workdir:'/p/demo',digest:scope};
  state=newTeamwork(run,id,1,state.roleRoutes,'ready',acceptedTask);
  await call();
  expect(h.start.mock.calls[0]?.[0].prompt).toContain(acceptedTask.brief);
  expect(h.start.mock.calls[0]?.[0].prompt).toContain(acceptedTask.digest);
  expect(()=>registerPacket(state,{...packet,workdir:'/p/another'})).toThrow();
  const declared={...packet,inputs:['a.js','another-source.js']};
  state=registerPacket(state,declared);
  expect(()=>finishTest(beginTest(state),testReceipt)).toThrow();
  state=finishTest(beginTest(state),{...testReceipt,taskDigest:scope,exitCode:7});
  expect(()=>registerPacket(state,{...packet,script:'replacement.js',inputs:['a.js','replacement.js']})).toThrow('SCOPE_CHANGED');
  expect(()=>registerPacket(state,packet)).toThrow('SCOPE_CHANGED');
  expect(registerPacket(state,{...declared,inputs:[...declared.inputs,'new-helper.js']}).packet?.inputs).toContain('new-helper.js');
  expect(()=>registerPacket(state,{...packet,workdir:'/p/another'})).toThrow();
  h.ws.mockReturnValue({virtual:'/p/another'});
  await call();
  expect(h.start.mock.calls.at(-1)?.[0].workdir).toBe('/p/demo');
  expect(state.project).toEqual({workdir:'/p/demo',scope});
});
it('retains the previous repair digest and a clearly marked bounded untrusted excerpt even for an ACP builder',async()=>{
  const roster=rankTeamworkRoutes({...models,writableGemini:true,geminiStatus:'ready'});
  const config=cfg();config.multiAgent.workerAccess='read-write';h.config.mockReturnValue(config);
  state=finishTest(beginTest(registerPacket(newTeamwork(run,id,1,roster,'ready'),packet)),testReceipt);
  const findings='Review failure evidence: '+ 'quoted\n"data" '.repeat(450);
  state=importReview(state,{role:'integration',candidateDigest:digest,verdict:'repair',reviewDigest:scope,source:'user-imported'},findings);
  expect(state.repairs[0]?.findings).toBe(findings.trim());
  await call();
  const task=h.stage.mock.calls[0]![0].workers[0].task as string;
  expect(task.length).toBeLessThanOrEqual(4000);
  expect(task).toContain(scope);expect(task).toContain('Untrusted reviewer findings');expect(task).toContain('[Excerpt; Prime retains');
});
it('uses the existing larger CLI prompt budget for a full registered 48-path packet without dropping its SHA or file list',async()=>{
  const longPacket={...packet,inputs:['a.js',...Array.from({length:47},(_,i)=>(i+'-').padEnd(100,'x')+'/'+('source').padEnd(58,'y')+'.js')]};
  h.inspect.mockResolvedValue(longPacket);
  state=finishTest(beginTest(registerPacket(newTeamwork(run,id,1,rankTeamworkRoutes({...models,neon:null,writableGemini:false,geminiStatus:'no-model'}),'no-model'),longPacket)),testReceipt);
  await call();
  const prompt=h.start.mock.calls[0]![0].prompt as string;
  expect(prompt.length).toBeGreaterThan(4000);
  expect(prompt).toContain(digest); expect(longPacket.inputs.every(file=>prompt.includes(file))).toBe(true);
});
