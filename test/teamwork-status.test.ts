import { beforeEach, expect, it, vi } from 'vitest';
import { newTeamwork, type TeamworkState } from '../src/shared/teamwork.js';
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
  h.config.mockReturnValue({multiAgent:{enabled:true,teamworkEnabled:true,teamworkGeneration:'generation'}});
});
it('distinguishes a missing family, a parked family, chat opt-in and explicit native Start', async () => {
  expect(await nativeTeamworkStatus(caller,null)).toMatchObject({worker_run:'none',workflow:null,next_action:'await_worker_run'});
  const stored=newTeamwork(run,id);
  expect(await nativeTeamworkStatus(caller,fixture(null,stored))).toMatchObject({worker_run:'parked',workflow:null,historical_workflow:{id},next_action:'await_worker_run'});
  h.run.mockReturnValue(run);
  expect(await nativeTeamworkStatus(caller,fixture(run))).toEqual({settings_enabled:true,workers_enabled:true,chat_opted_in:true,worker_run:'live',workflow:null,next_action:'start_in_agents_panel'});
  h.config.mockReturnValue({multiAgent:{enabled:true,teamworkEnabled:true,teamworkGeneration:'other'}});
  expect(await nativeTeamworkStatus(caller,fixture(run))).toMatchObject({chat_opted_in:false,next_action:'opt_in_exact_prime_chat'});
  h.config.mockReturnValue({multiAgent:{enabled:false,teamworkEnabled:true,teamworkGeneration:'generation'}});
  expect(await nativeTeamworkStatus(caller,fixture(run))).toMatchObject({workers_enabled:false,chat_opted_in:false,next_action:'enable_workers'});
  h.config.mockReturnValue({multiAgent:{enabled:true,teamworkEnabled:false}});
  expect(await nativeTeamworkStatus(caller,fixture(run))).toMatchObject({settings_enabled:false,next_action:'enable_in_worker_settings'});
});
it('does not turn a sleeping role or a documentary PASS into a native result', async () => {
  const started=newTeamwork(run,id); h.run.mockReturnValue(run); h.current.mockReturnValue(started);
  expect(await nativeTeamworkStatus(caller,fixture(run,started))).toMatchObject({workflow:{id,phase:'builder',revision:started.revision},next_action:'register_test_packet'});
  expect(describeTeamwork(true,true,'live',run,{...started,phase:'integration',pending:true}).next_action).toBe('wait_for_test_receipt_do_not_retry');
  h.current.mockReturnValue({...started,revision:started.revision+1});
  expect(await nativeTeamworkStatus(caller,fixture(run,started))).toBeNull();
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
