import { createHash } from 'node:crypto';
import { currentRunId, primeForOwnedConversation } from '../agents.js';
import { captureTeamworkConsent, getTeamworkState, admitTeamworkTest, recordTeamworkTest, blockTeamworkTest } from '../teamwork-service.js';
import type { ProgramApprovalDecision } from '../codex/command-approval-coordinator.js';
import { currentCall } from './call-context.js';

export async function openTeamworkProgramGate(selection: { id: string; revision: number }, actual: {
  workdir: string; grantName: string; rootIdentity: string; cwdIdentity: string;
  sessionId: string; script: string; inputs: readonly string[];
}) {
  const caller = currentCall()?.caller;
  const chat = caller?.conversationId;
  if (!chat || !caller?.requestId || caller.directProofMissing || caller.sessionId !== actual.sessionId || caller.attributionSource ||
      caller.providerSessionAnchor || caller.localPrincipal || caller.appChatPrincipal ||
      primeForOwnedConversation(chat) !== chat) return null;
  const runId = currentRunId(chat);
  if (!runId) return null;
  const state = getTeamworkState(runId);
  const scope = createHash('sha256').update(JSON.stringify([
    actual.grantName, actual.rootIdentity, actual.cwdIdentity
  ])).digest('hex');
  const packet = state?.packet;
  if (!state || state.id !== selection.id || state.revision !== selection.revision || state.phase !== 'integration' ||
      !packet || packet.hostCommandDigest || packet.scope !== scope || packet.workdir !== actual.workdir || packet.script !== actual.script ||
      packet.inputs.length !== actual.inputs.length || !packet.inputs.every((file, i) => file === actual.inputs[i])) return null;
  const isAllowed = await captureTeamworkConsent(runId, actual.sessionId);
  const admitted = await admitTeamworkTest(runId, state, isAllowed);
  const samePendingOwner = () => {
    const now = getTeamworkState(runId);
    return primeForOwnedConversation(chat) === chat && currentRunId(chat) === runId &&
      now?.id === admitted.id && now.revision === admitted.revision;
  };
  const current=()=>isAllowed() && samePendingOwner();
  return {
    digest: packet.digest, current,
    record: async (id: string, exitCode: number, decision: ProgramApprovalDecision) => {
      if (!current() || !Number.isSafeInteger(exitCode) ||
          (decision !== 'native-allow-once' && decision !== 'auto-approved')) throw new Error('TEAMWORK_TEST_STALE');
      await recordTeamworkTest(runId, admitted, { id, scope, digest: packet.digest, mode: 'contained', exitCode,
        approval: decision === 'native-allow-once' ? 'run-once' : 'auto-approved', at: Date.now() }, isAllowed);
    },
    block: async(reason: 'denied' | 'unknown') => {
      if(samePendingOwner())await blockTeamworkTest(runId,admitted,reason,samePendingOwner);
    }
  };
}
