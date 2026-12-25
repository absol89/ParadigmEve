import type { TeamworkState } from '../../shared/teamwork.js';
import type { Caller, CallerSwarmStatus } from '../agents.js';
import { currentRunId, getTeamworkState } from '../agents.js';
import { currentAgentConversationId } from '../agent-identity.js';
import { getConfig } from '../config.js';
import { exactPrimeSession } from '../codex/contained-program-app.js';
import { findSessionByConversation } from '../session/store.js';

type Workflow = Pick<TeamworkState, 'id' | 'runId' | 'revision' | 'phase' | 'pending' | 'packet' | 'test'>;
export function describeTeamwork(settings: boolean, chat: boolean, run: 'live' | 'parked' | 'none', runId: string | null, retained?: Workflow, workers = true) {
  const active = runId && retained?.runId === runId ? retained : null;
  const phase = active?.phase;
  const action = !settings ? 'enable_in_worker_settings' : !workers ? 'enable_workers' : !chat ? 'opt_in_exact_prime_chat' :
    run !== 'live' ? 'await_worker_run' : !active ? 'start_in_agents_panel' :
    active.pending ? 'wait_for_test_receipt_do_not_retry' : phase === 'builder' ? 'register_test_packet' :
    phase === 'integration' && !active.test ? 'run_registered_test' :
    phase === 'integration' ? 'import_independent_integration_review' : phase === 'system' ? 'import_independent_system_review' : 'inspect_terminal_result';
  const ref = (s: Workflow) => ({ id:s.id, revision:s.revision, phase:s.phase });
  return { settings_enabled:settings, workers_enabled:workers, chat_opted_in:chat, worker_run:run,
    workflow:active ? ref(active) : null,
    ...(retained && !active ? { historical_workflow:ref(retained) } : {}), next_action:action };
}

export async function nativeTeamworkStatus(caller: Caller, family: CallerSwarmStatus | null) {
  const id = caller.conversationId;
  if (!id || caller.attributionSource || caller.localPrincipal || currentAgentConversationId() !== id ||
      (family && (family.self.role !== 'prime' || family.self.conversationId !== id))) return null;
  const proof = exactPrimeSession();
  if (!proof) return null;
  const summary = await findSessionByConversation(id, { requireUnique:true }).catch(() => null);
  const runId = family?.runId ?? null;
  if (!summary || summary.id !== proof || currentAgentConversationId() !== id || exactPrimeSession() !== proof ||
      currentRunId(id) !== runId) return null;
  const config = getConfig().multiAgent, pref = summary.teamworkPreference;
  const consent = config.teamworkEnabled === true && config.enabled === true && pref?.enabled === true && pref.conversationId === id && pref.globalGeneration === (config.teamworkGeneration ?? null);
  const retained = family?.state.teamwork;
  const now = runId ? getTeamworkState(runId) : null;
  if (runId && (now?.id !== retained?.id || now?.revision !== retained?.revision)) return null;
  return describeTeamwork(config.teamworkEnabled === true, consent, runId ? 'live' : family ? 'parked' : 'none', runId, retained, config.enabled === true);
}
