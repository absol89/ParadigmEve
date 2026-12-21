import {
  createCommandApprovalLifecycle,
  type CommandApprovalBinding,
  type CommandApprovalOwner,
  type CommandApprovalRequest
} from './command-approval.js';

export interface CommandIntent {
  readonly argv: readonly [executable: string, ...args: string[]];
  readonly cwd: string;
  readonly initialInput: string | null;
}

export interface QualifiedCommand {
  readonly binding: CommandApprovalBinding;
  readonly executableIdentity: string;
  readonly network: 'denied' | 'allowed';
  readonly autoApproveScope: 'verified-project-only' | 'explicit-unsandboxed-user-opt-in' | null;
}

interface CoordinatorDependencies<Result> {
  resolveLive(intent: CommandIntent): Promise<QualifiedCommand | null>;
  showNativeDecision(request: CommandApprovalRequest & { readonly network: QualifiedCommand['network'] }, signal: AbortSignal): Promise<'allow_once' | 'deny'>;
  dispatchPinned(command: QualifiedCommand, signal: AbortSignal): Result;
  now?: () => number;
}

export type ProgramApprovalDecision = 'native-allow-once' | 'auto-approved';

export type CommandAdmission<Result> =
  | { readonly ok: true; readonly dispatched: Result; readonly approval: ProgramApprovalDecision }
  | { readonly ok: false; readonly reason: 'unavailable' | 'denied' | 'changed-or-expired' };

function immutableIntent(input: CommandIntent): CommandIntent | null {
  if (!Array.isArray(input.argv) || !input.argv.length || !input.argv[0] ||
      !input.argv.every(arg => typeof arg === 'string') || typeof input.cwd !== 'string' || !input.cwd ||
      (input.initialInput !== null && typeof input.initialInput !== 'string')) return null;
  return Object.freeze({
    argv: Object.freeze([...input.argv]) as CommandIntent['argv'],
    cwd: input.cwd,
    initialInput: input.initialInput
  });
}

function snapshot(resolved: QualifiedCommand): QualifiedCommand {
  const b = resolved.binding;
  return Object.freeze({
    executableIdentity: resolved.executableIdentity,
    network: resolved.network,
    autoApproveScope: resolved.autoApproveScope,
    binding: Object.freeze({
      ...b,
      owner: Object.freeze({ ...b.owner }),
      argv: Object.freeze([...b.argv]) as CommandIntent['argv'],
      root: Object.freeze({ ...b.root }),
      policy: Object.freeze({ ...b.policy })
    })
  });
}

function proofBinding(command: QualifiedCommand): CommandApprovalBinding {
  const b = command.binding;
  return {
    ...b,
    policy: {
      backend: b.policy.backend,
      fingerprint: JSON.stringify([b.policy.fingerprint, command.executableIdentity, command.network, command.autoApproveScope])
    }
  };
}

function qualified(command: QualifiedCommand | null, intent: CommandIntent): command is QualifiedCommand {
  return !!command && !!command.executableIdentity && !!command.binding.policy.fingerprint &&
    (command.network === 'denied' || command.network === 'allowed') &&
    command.binding.initialInput === intent.initialInput &&
    command.binding.argv.length === intent.argv.length &&
    command.binding.argv.slice(1).every((arg, index) => arg === intent.argv[index + 1]);
}

export function createCommandApprovalCoordinator<Result>(deps: CoordinatorDependencies<Result>) {
  const now = deps.now ?? (() => performance.now());
  const lifecycle = createCommandApprovalLifecycle(now);
  const showing = new Map<string, { binding: CommandApprovalBinding; controller: AbortController }>();

  async function submit(input: CommandIntent, cancellation?: AbortSignal): Promise<CommandAdmission<Result>> {
    const intent = immutableIntent(input);
    if (!intent || cancellation?.aborted) return { ok: false, reason: 'unavailable' };
    const initialSignal = cancellation ?? new AbortController().signal;
    const first = await deps.resolveLive(intent).catch(() => null);
    if (initialSignal.aborted || !qualified(first, intent)) return { ok: false, reason: 'unavailable' };
    const launch = snapshot(first);
    const request = lifecycle.request(proofBinding(launch));
    if (!request) return { ok: false, reason: 'unavailable' };
    const revocation = new AbortController();
    const signal = AbortSignal.any([initialSignal, revocation.signal]);
    showing.set(request.id, { binding: launch.binding, controller: revocation });
    const nativeRequest = Object.freeze({ ...request, binding: launch.binding, network: launch.network });
    try {
      const auto = launch.binding.initialInput === null && (
        (launch.autoApproveScope === 'verified-project-only' && launch.network === 'denied') ||
        (launch.autoApproveScope === 'explicit-unsandboxed-user-opt-in' && launch.network === 'allowed')
      );
      if (!auto) {
        const deadline = AbortSignal.timeout(Math.max(1, Math.ceil(request.expiresAt - now())));
        const promptSignal = AbortSignal.any([signal, deadline]);
        const decision = await new Promise<'allow_once' | 'deny'>(resolve => {
          const finishDeny = () => resolve('deny');
          if (promptSignal.aborted) {
            finishDeny();
            return;
          }
          promptSignal.addEventListener('abort', finishDeny, { once: true });
          void Promise.resolve().then(() => promptSignal.aborted
            ? 'deny' : deps.showNativeDecision(nativeRequest, promptSignal))
            .then(resolve, finishDeny)
            .finally(() => promptSignal.removeEventListener('abort', finishDeny));
        });
        if (decision !== 'allow_once') return { ok: false, reason: revocation.signal.aborted ? 'changed-or-expired' : 'denied' };
      }

      if (signal.aborted || now() >= request.expiresAt) return { ok: false, reason: 'changed-or-expired' };
      const refreshed = await deps.resolveLive(intent).catch(() => null);
      if (signal.aborted || !qualified(refreshed, intent)) return { ok: false, reason: 'changed-or-expired' };
      const current = snapshot(refreshed);
      const proof = proofBinding(current);
      if (!lifecycle.resolveTrustedDecision(request.id, proof, 'allow_once') || !lifecycle.consume(request.id, proof)) {
        return { ok: false, reason: 'changed-or-expired' };
      }
      return { ok: true, approval: auto ? 'auto-approved' : 'native-allow-once',
        dispatched: deps.dispatchPinned(current, signal) };
    } finally {
      showing.delete(request.id);
      lifecycle.cancel(request.id);
    }
  }

  return {
    submit,
    cancelOwner(owner: CommandApprovalOwner): number {
      const cancelled = lifecycle.cancelOwner(owner);
      for (const { binding, controller } of showing.values()) {
        const current = binding.owner;
        if (current.sessionId === owner.sessionId && current.runId === owner.runId &&
            current.workerId === owner.workerId) controller.abort();
      }
      return cancelled;
    },
    revokeRoot(grantId: string): number {
      const cancelled = lifecycle.revokeRoot(grantId);
      for (const { binding, controller } of showing.values()) {
        if (binding.root.grantId === grantId) controller.abort();
      }
      return cancelled;
    }
  };
}
