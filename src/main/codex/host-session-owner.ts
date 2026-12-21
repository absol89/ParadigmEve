import type { CommandApprovalOwner } from './command-approval.js';

export interface HostSessionOwner extends CommandApprovalOwner {
  readonly conversationId: string;
  readonly workerEpoch: string | null;
  readonly grantRevision: string;
}

function present(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function complete(owner: HostSessionOwner): boolean {
  if (!present(owner.sessionId) ||
      !present(owner.conversationId) ||
      !present(owner.grantRevision)) return false;

  if (owner.workerId === null) {
    return owner.workerEpoch === null &&
      (owner.runId === null || present(owner.runId));
  }
  return present(owner.workerId) && present(owner.workerEpoch) &&
    present(owner.runId);
}

export function sameHostSessionOwner(
  expected: HostSessionOwner,
  live: HostSessionOwner | null
): boolean {
  return live !== null && complete(expected) && complete(live) &&
    expected.sessionId === live.sessionId &&
    expected.conversationId === live.conversationId &&
    expected.runId === live.runId &&
    expected.workerId === live.workerId &&
    expected.workerEpoch === live.workerEpoch &&
    expected.grantRevision === live.grantRevision;
}
