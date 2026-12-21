import { randomUUID } from 'node:crypto';

export const TEMPORARY_OUTSIDE_GRANT = '!temporary-outside-approved-folders';

export interface CommandApprovalOwner {
  readonly sessionId: string;
  readonly runId: string | null;
  readonly workerId: string | null;
}

export interface CommandApprovalBinding {
  readonly owner: CommandApprovalOwner;
  readonly argv: readonly [executable: string, ...args: string[]];
  readonly initialInput: string | null;
  readonly cwd: string;
  readonly cwdIdentity: string;
  readonly root: {
    readonly grantId: string;
    readonly canonicalPath: string;
    readonly identity: string;
    readonly revision: string;
  };
  readonly policy: {
    readonly backend: string;
    readonly fingerprint: string;
  };
}

export interface CommandApprovalRequest {
  readonly id: string;
  readonly expiresAt: number;
  readonly binding: CommandApprovalBinding;
}

type TrustedDecision = 'allow_once' | 'deny';
type Entry = { request: CommandApprovalRequest; key: string; approved: boolean };

const REQUEST_TTL_MS = 120_000;
const MAX_PENDING = 32;

function ownerKey(owner: CommandApprovalOwner): string {
  return JSON.stringify([owner.sessionId, owner.runId, owner.workerId]);
}

function bindingKey(binding: CommandApprovalBinding): string {
  const { owner, argv, initialInput, cwd, cwdIdentity, root, policy } = binding;
  return JSON.stringify([
    ownerKey(owner), argv, initialInput, cwd, cwdIdentity, root.grantId, root.canonicalPath, root.identity,
    root.revision, policy.backend, policy.fingerprint
  ]);
}

function identified(binding: CommandApprovalBinding): boolean {
  const { owner, argv, cwd, cwdIdentity, root, policy } = binding;
  return (
    !!owner.sessionId &&
    (owner.runId === null || !!owner.runId) &&
    (owner.workerId === null || (!!owner.workerId && !!owner.runId)) &&
    !!argv[0] &&
    !!cwd && !!cwdIdentity &&
    !!root.grantId && !!root.canonicalPath && !!root.identity && !!root.revision &&
    !!policy.backend && !!policy.fingerprint
  );
}

function freezeBinding(binding: CommandApprovalBinding): CommandApprovalBinding {
  return Object.freeze({
    owner: Object.freeze({ ...binding.owner }),
    argv: Object.freeze([...binding.argv]) as CommandApprovalBinding['argv'],
    initialInput: binding.initialInput,
    cwd: binding.cwd,
    cwdIdentity: binding.cwdIdentity,
    root: Object.freeze({ ...binding.root }),
    policy: Object.freeze({ ...binding.policy })
  });
}

export function createCommandApprovalLifecycle(now: () => number = () => performance.now()) {
  const entries = new Map<string, Entry>();

  function dropWhere(matches: (entry: Entry) => boolean): number {
    let count = 0;
    for (const [id, entry] of entries) {
      if (!matches(entry)) continue;
      entries.delete(id);
      count++;
    }
    return count;
  }

  function live(id: string): Entry | undefined {
    const entry = entries.get(id);
    if (!entry || now() < entry.request.expiresAt) return entry;
    entries.delete(id);
    return undefined;
  }

  return {
    request(binding: CommandApprovalBinding): CommandApprovalRequest | null {
      const current = now();
      dropWhere(entry => entry.request.expiresAt <= current);
      if (!identified(binding) || entries.size >= MAX_PENDING) return null;
      const snapshot = freezeBinding(binding);
      const request = Object.freeze({ id: randomUUID(), expiresAt: current + REQUEST_TTL_MS, binding: snapshot });
      entries.set(request.id, { request, key: bindingKey(snapshot), approved: false });
      return request;
    },

    resolveTrustedDecision(id: string, observed: CommandApprovalBinding, decision: TrustedDecision): boolean {
      const entry = live(id);
      if (!entry) return false;
      if (entry.key !== bindingKey(observed)) {
        entries.delete(id);
        return false;
      }
      if (decision === 'deny') return entries.delete(id);
      if (decision !== 'allow_once' || entry.approved) return false;
      entry.approved = true;
      return true;
    },

    consume(id: string, current: CommandApprovalBinding): boolean {
      const entry = live(id);
      if (!entry) return false;
      if (entry.key !== bindingKey(current)) {
        entries.delete(id);
        return false;
      }
      return entry.approved && entries.delete(id);
    },

    cancel(id: string): boolean {
      return entries.delete(id);
    },

    cancelOwner(owner: CommandApprovalOwner): number {
      const key = ownerKey(owner);
      return dropWhere(entry => ownerKey(entry.request.binding.owner) === key);
    },

    revokeRoot(grantId: string): number {
      return dropWhere(entry => entry.request.binding.root.grantId === grantId);
    }
  };
}
