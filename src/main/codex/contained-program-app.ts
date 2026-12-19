import { currentAgentConversationId } from '../agent-identity.js';
import { getConfig } from '../config.js';
import { currentCall } from '../mcp/call-context.js';
import type { ContainedProgramAuthority } from '../mcp/contained-program-tool.js';
import { inboundToolEvidence, inboundRequestId } from '../mcp/inbound.js';
import { requestCorrelation } from '../session/correlation.js';
import { sessionIdForConversation } from '../session/recorder.js';
import { selfMaintenanceRoots } from '../self-maintenance.js';
import { createContainedProgramRuntime, type QualifiedSnapshotBackend } from './contained-program-runtime.js';
import { createElectronCommandApprovalPresenter } from './command-approval-native.js';
import type { BrowserWindow } from 'electron';

function exactPrimeSession(): string | null {
  const caller = currentCall()?.caller;
  const prime = currentAgentConversationId();
  if (!caller?.requestId || !prime || caller.conversationId !== prime || caller.attributionSource ||
      caller.providerSessionAnchor || caller.localPrincipal || caller.appChatPrincipal ||
      !inboundToolEvidence() || inboundRequestId() !== caller.requestId) return null;
  const proof = requestCorrelation(caller.requestId);
  if (!proof || proof.providerSessionAnchor || proof.conversationId !== prime ||
      !caller.sessionId || proof.sessionId !== caller.sessionId ||
      sessionIdForConversation(prime) !== proof.sessionId) return null;
  return proof.sessionId;
}

export function createAppContainedProgramRuntime(
  backend: () => QualifiedSnapshotBackend | null,
  activeWindow: () => BrowserWindow | null
) {
  function authority(): ContainedProgramAuthority | null {
    const config = getConfig();
    if (config.readOnly || !config.containedProgramsEnabled || !config.roots.length) return null;
    const sessionId = exactPrimeSession();
    if (!sessionId) return null;
    return {
      generation: config,
      roots: config.roots,
      managedRoots: selfMaintenanceRoots(),
      owner: { sessionId, runId: null, workerId: null }
    };
  }
  return createContainedProgramRuntime({
    authority,
    backend,
    autoApprove: () => Boolean(authority() && getConfig().containedProgramsAutoApprove === true),
    decideNative: createElectronCommandApprovalPresenter(owner =>
      authority()?.owner.sessionId === owner.sessionId ? activeWindow() : null)
  });
}
