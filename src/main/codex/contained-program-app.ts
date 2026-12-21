import { currentAgentConversationId } from '../agent-identity.js';
import { agentForCaller, isHeartbeatReviewWorkerCaller, workerAccessForCaller } from '../agents.js';
import { effectiveCapabilities, getConfig } from '../config.js';
import { currentCall } from '../mcp/call-context.js';
import type { ContainedProgramAuthority } from '../mcp/contained-program-tool.js';
import { inboundToolEvidence, inboundRequestId } from '../mcp/inbound.js';
import { requestCorrelation } from '../session/correlation.js';
import { isChatBlocked } from '../session/blocked-chats.js';
import { sessionIdForConversation } from '../session/recorder.js';
import { selfMaintenanceRoots } from '../self-maintenance.js';
import {
  createContainedProgramRuntime,
  createUnsandboxedProgramRuntime,
  type QualifiedSnapshotBackend,
  type UnsandboxedProgramBackend
} from './contained-program-runtime.js';
import { createElectronCommandApprovalPresenter } from './command-approval-native.js';

export function exactPrimeSession(): string | null {
  return exactConversationSession(currentAgentConversationId());
}

export function exactProgramCaller(): { sessionId: string; workerId: string | null } | null {
  const prime = exactPrimeSession();
  if (prime) return { sessionId: prime, workerId: null };
  const caller = currentCall()?.caller;
  if (!caller?.conversationId || isHeartbeatReviewWorkerCaller(caller) || workerAccessForCaller(caller) !== 'read-write') return null;
  const workerId = agentForCaller(caller);
  const sessionId = exactConversationSession(caller.conversationId);
  return workerId && sessionId ? { sessionId, workerId } : null;
}

function exactConversationSession(expected: string | null): string | null {
  const caller = currentCall()?.caller;
  if (!caller?.requestId || !expected || isChatBlocked(expected) || caller.conversationId !== expected || caller.attributionSource ||
      caller.providerSessionAnchor || caller.localPrincipal || caller.appChatPrincipal ||
      !inboundToolEvidence() || inboundRequestId() !== caller.requestId) return null;
  const proof = requestCorrelation(caller.requestId);
  if (!proof || proof.providerSessionAnchor || proof.conversationId !== expected ||
      !caller.sessionId || proof.sessionId !== caller.sessionId ||
      sessionIdForConversation(expected) !== proof.sessionId) return null;
  return proof.sessionId;
}

export function createAppContainedProgramRuntime(
  backend: () => QualifiedSnapshotBackend | null,
  chatAuthority?: () => ContainedProgramAuthority | null
) {
  function authority(): ContainedProgramAuthority | null {
    const config = getConfig();
    if (config.readOnly || !config.containedProgramsEnabled || config.unsandboxedProgramsEnabled || !config.roots.length) return null;
    if (currentCall()?.caller.appChatPrincipal) {
      const chat = chatAuthority?.();
      if (!config.sessions.record || !chat?.appTurn || chat.appTurn.signal.aborted ||
          chat.generation !== config || chat.roots.length !== 1 || !config.roots.includes(chat.roots[0]!)) return null;
      return { ...chat, managedRoots: selfMaintenanceRoots() };
    }
    const sessionId = exactPrimeSession();
    if (!sessionId) return null;
    return {
      generation: config,
      roots: config.roots,
      managedRoots: selfMaintenanceRoots(),
      owner: { sessionId, runId: null, workerId: null },
      create: effectiveCapabilities(config).create !== false
    };
  }
  return createContainedProgramRuntime({
    authority,
    backend,
    autoApprove: () => Boolean(!currentCall()?.caller.appChatPrincipal &&
      authority() && getConfig().containedProgramsAutoApprove === true),
    decideNative: createElectronCommandApprovalPresenter(owner => {
      const live = authority()?.owner;
      return Boolean(live && live.sessionId === owner.sessionId && live.runId === owner.runId &&
        live.workerId === owner.workerId);
    })
  });
}

export function createAppUnsandboxedProgramRuntime(
  backend: () => UnsandboxedProgramBackend | null,
  decideNative?: Parameters<typeof createUnsandboxedProgramRuntime>[0]['decideNative']
) {
  function authority(): ContainedProgramAuthority | null {
    const config = getConfig();
    if (config.readOnly || !config.unsandboxedProgramsEnabled || !config.roots.length) return null;
    const sessionId = exactPrimeSession();
    if (!sessionId) return null;
    return {
      generation: config,
      roots: config.roots,
      managedRoots: selfMaintenanceRoots(),
      owner: { sessionId, runId: null, workerId: null }
    };
  }
  return createUnsandboxedProgramRuntime({
    authority,
    backend,
    autoApprove: () => Boolean(authority() && getConfig().unsandboxedProgramsAutoApprove === true),
    decideNative: decideNative ?? createElectronCommandApprovalPresenter(owner =>
      authority()?.owner.sessionId === owner.sessionId)
  });
}
