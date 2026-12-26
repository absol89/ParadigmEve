import { beforeEach, expect, it, vi } from 'vitest';
import { newTeamwork,registerPacket,beginTest,finishTest,reserveTeamworkRole,recordTeamworkRole,requireManualTeamworkReview,importReview,restoreTeamwork,type TeamworkState } from '../src/shared/teamwork.js';
import type { CallerSwarmStatus } from '../src/main/agents.js';

const h = vi.hoisted(() => ({proof:vi.fn(), selected:vi.fn(), find:vi.fn(), run:vi.fn(), current:vi.fn(), config:vi.fn()}));
vi.mock('../src/main/agents.js', () => ({currentRunId:h.run, getTeamworkState:h.current}));
vi.mock('../src/main/config.js', () => ({getConfig:h.config}));
vi.mock('../src/main/agent-identity.js', () => ({currentAgentConversationId:h.selected}));
vi.mock('../src/main/codex/contained-program-app.js', () => ({exactPrimeSession:h.proof}));
vi.mock('../src/main/session/store.js', () => ({findSessionByConversation:h.find}));
import { describeTeamwork, nativeTeamworkStatus } from '../src/main/mcp/teamwork-status.js';

const id='41f33be4-ce6c-4a14-99eb-a33324349970', run='3cd04f4e-4e8d-4c12-9886-047a45f7a464';
const catalog = {id:'session',teamworkPreference:{enabled:true, conversationId:'own', globalGeneration:'generation'}};
const caller = {conversationId:'own'};
const fixture = (runId: string | null, teamwork?: TeamworkState): CallerSwarmStatus => ({
  self:{role:'prime',conversationId:'own'}, runId, state:{teamwork}
} as CallerSwarmStatus);
beforeEach(() => {
  vi.resetAllMocks(); h.run.mockReturnValue(null); h.current.mockReturnValue(null); h.proof.mockReturnValue('session');
  h.find.mockResolvedValue(catalog); h.selected.mockReturnValue('own');
  h.config.mockReturnValue({multiAgent:{enabled:true,teamworkGeneration:'generation'}});
});
it('distinguishes a missing family, a parked family, chat opt-in and explicit native Start', async () => {
  expect(await nativeTeamworkStatus(caller,null)).toMatchObject({worker_run:'none',workflow:null,next_action:'submit_user_task_in_prime_app'});
  const stored=newTeamwork(run,id);
  expect(await nativeTeamworkStatus(caller,fixture(null,stored))).toMatchObject({worker_run:'parked',workflow:null,historical_workflow:{id},next_action:'submit_user_task_in_prime_app'});
  h.run.mockReturnValue(run);
  expect(await nativeTeamworkStatus(caller,fixture(run))).toEqual({workers_enabled:true,chat_opted_in:true,worker_run:'live',workflow:null,next_action:'start_in_agents_panel'});
  h.config.mockReturnValue({multiAgent:{enabled:true,teamworkGeneration:'other'}});
  expect(await nativeTeamworkStatus(caller,fixture(run))).toMatchObject({chat_opted_in:false,next_action:'opt_in_exact_prime_chat'});
  h.config.mockReturnValue({multiAgent:{enabled:false,teamworkGeneration:'generation'}});
  expect(await nativeTeamworkStatus(caller,fixture(run))).toMatchObject({workers_enabled:false,chat_opted_in:false,next_action:'enable_workers'});
  h.config.mockReturnValue({multiAgent:{enabled:true,teamworkEnabled:false}});
  expect(await nativeTeamworkStatus(caller,fixture(run))).toMatchObject({workers_enabled:true,chat_opted_in:false,next_action:'opt_in_exact_prime_chat'});
});
it('does not turn a sleeping role or a documentary PASS into a native result', async () => {
  const started=newTeamwork(run,id); h.run.mockReturnValue(run); h.current.mockReturnValue(started);
  expect(await nativeTeamworkStatus(caller,fixture(run,started))).toMatchObject({workflow:{id,phase:'builder',revision:started.revision},next_action:'register_test_packet'});
  expect(describeTeamwork(true,true,'live',run,{...started,phase:'integration',pending:true}).next_action).toBe('wait_for_test_receipt_do_not_retry');
  h.current.mockReturnValue({...started,revision:started.revision+1});
  expect(await nativeTeamworkStatus(caller,fixture(run,started))).toBeNull();
});
it('distinguishes planned roles, dispatch custody, and actual test or review evidence', () => {
  const routes = {builder:{provider:'codex',model:'astra'},integration:{provider:'antigravity',model:'neon'},
    system:{provider:'unavailable',model:null}} as const;
  const active = newTeamwork(run,id,1,routes,'ready');
  const status = (state:TeamworkState) => describeTeamwork(true,true,'live',run,state);
  expect(status(active)).toMatchObject({next_action:'dispatch_provider_role',workflow:{role_routes:routes,gemini_route_status:'ready'}});
  for (const [state,action] of [['reserved','inspect_reserved_dispatch_do_not_retry'],['blocked','inspect_blocked_dispatch_do_not_retry'],
    ['launched','collect_provider_result_then_register_test_packet']] as const) {
    const roleDispatch={role:'builder',attempt:active.attempt,state} as const;
    expect(status({...active,roleDispatch})).toMatchObject({next_action:action,workflow:{role_dispatch:roleDispatch}});
  }
  expect(status({...active,phase:'integration'}).next_action).toBe('run_registered_test');
  expect(status({...active,phase:'integration',pending:true}).next_action).toBe('wait_for_test_receipt_do_not_retry');
  expect(status({...active,phase:'system'}).next_action).toBe('use_explicit_external_handoff_then_import_independent_system_review');
  expect(describeTeamwork(false,false,'parked',null,active)).not.toHaveProperty('role_routes');
});
it('requires a human retry for known no-launch and directs qualified reviews to collection or explicit manual import',()=>{
  const routes={builder:{provider:'codex',model:'astra'},integration:{provider:'claude',model:'opus'},system:{provider:'codex',model:'astra'}} as const;
  const s=newTeamwork(run,id,1,routes,'no-model'),status=(state:TeamworkState)=>describeTeamwork(true,true,'live',run,state);
  expect(status(recordTeamworkRole(reserveTeamworkRole(s),null,'busy')).next_action).toBe('await_human_retry_role');
  const digest='d'.repeat(64),scope='a'.repeat(64);
  const tested=finishTest(beginTest(registerPacket(s,{workdir:'/p/demo',script:'proof.mjs',inputs:['proof.mjs'],digest,scope})),
    {id,digest,scope,exitCode:0,approval:'run-once',at:1});
  const launched=recordTeamworkRole(reserveTeamworkRole(tested),run);
  expect(status(launched).next_action).toBe('collect_verified_provider_review');
  expect(status(requireManualTeamworkReview(launched)).next_action).toBe('import_independent_integration_review');
});
it('preserves actual repair context after reload but exposes it only to exact Prime status',async()=>{
  const routes={builder:{provider:'codex',model:'astra'},integration:{provider:'claude',model:'opus'},system:{provider:'unavailable',model:null}} as const;
  const start=newTeamwork(run,id,1,routes);
  const scope='a'.repeat(64),candidateDigest='b'.repeat(64),reviewDigest='c'.repeat(64);
  const packet={workdir:'/projects/test',inputs:['proof.cjs'],script:'proof.cjs',digest:candidateDigest,scope};
  const admitted=beginTest(registerPacket(start,packet));
  const tested=finishTest(admitted,{id,scope,digest:candidateDigest,exitCode:0,approval:'run-once',at:10});
  const finding='Counter changed while the critical section was held. Recheck under concurrent inputs.';
  const revised=importReview(tested,{role:'integration',candidateDigest,reviewDigest,source:'user-imported',verdict:'repair'},finding);
  const restored=restoreTeamwork(JSON.parse(JSON.stringify(revised)),run)!;
  expect(restored).toMatchObject({attempt:2,phase:'builder',test:null,repairs:[{findings:finding}]});
  h.run.mockReturnValue(run);h.current.mockReturnValue(restored);
  const status=await nativeTeamworkStatus(caller,fixture(run,restored));
  expect(status).toMatchObject({next_action:'dispatch_provider_role',workflow:{attempt:2,phase:'builder',
    repair_context:{attempt:1,reason:'review-request',candidate_digest:candidateDigest,review_digest:reviewDigest,
      untrusted_review_findings:finding}}});
  expect(status?.workflow).not.toHaveProperty('role_dispatch');
  expect(await nativeTeamworkStatus({conversationId:'foreign'},fixture(run,restored))).toBeNull();
  expect(await nativeTeamworkStatus({...caller,attributionSource:'installation_prime'},fixture(run,restored))).toBeNull();
  h.run.mockReturnValue(null);
  expect(await nativeTeamworkStatus(caller,fixture(null,restored))).toMatchObject({workflow:null,historical_workflow:{
    id,repair_context:{untrusted_review_findings:finding}},next_action:'submit_user_task_in_prime_app'});
});
it('withholds native status for workers, shared callers, stale exact proof, ambiguous sessions and changed runs',async () => {
  expect(await nativeTeamworkStatus({...caller,attributionSource:'installation_prime'},null)).toBeNull();
  expect(await nativeTeamworkStatus({conversationId:'other'},null)).toBeNull();
  const worker=fixture(null);worker.self.role='worker';
  expect(await nativeTeamworkStatus(caller,worker)).toBeNull();
  expect(h.find).not.toHaveBeenCalled();
  h.proof.mockReturnValueOnce('session').mockReturnValueOnce(null);
  expect(await nativeTeamworkStatus(caller,null)).toBeNull();
  h.find.mockResolvedValueOnce(null);
  expect(await nativeTeamworkStatus(caller,null)).toBeNull();
  h.run.mockReturnValue(run);
  expect(await nativeTeamworkStatus(caller,null)).toBeNull();
});
