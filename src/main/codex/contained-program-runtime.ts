import { createHash, randomUUID } from 'node:crypto';
import { createCommandApprovalCoordinator, type CommandAdmission } from './command-approval-coordinator.js';
import type { CommandApprovalRequest } from './command-approval.js';
import type { ContainedProgramRequest, ContainedProgramResult, ContainedProgramToolRuntime } from '../mcp/contained-program-tool.js';

export interface PreparedProgramSnapshot {
  binding: object;
  preview: {
    program: 'node';
    argv: readonly string[];
    approvedRoot: string;
    cwd: string;
    stagedInputDigests: readonly { relativePath: string; sha256: string }[];
    originalWrites: false;
  };
}

export interface QualifiedSnapshotBackend {
  readonly executable: string;
  readonly executableIdentity: string;
  readonly policyFingerprint: string;
  prepare(command: Pick<ContainedProgramRequest, 'approvedRoot' | 'cwd' | 'files' | 'argv'> & { signal: AbortSignal }): Promise<PreparedProgramSnapshot>;
  dispatch(binding: object, options: { signal: AbortSignal; beforeLaunch: () => Promise<boolean> }): Promise<{
    staging: 'copy';
    exitCode: number;
    stdout: string;
    stderr: string;
    originalWrites: false;
  }>;
  discard(binding: object): Promise<void>;
}

interface Dependencies {
  authority: ContainedProgramToolRuntime['authority'];
  backend: () => QualifiedSnapshotBackend | null;
  autoApprove?: () => boolean;
  decideNative(
    request: CommandApprovalRequest & { network: 'denied' | 'allowed' },
    signal: AbortSignal,
    inputFiles: readonly string[]
  ): Promise<'allow_once' | 'deny'>;
}

export function createContainedProgramRuntime(deps: Dependencies): ContainedProgramToolRuntime {
  let active: AbortController | null = null;
  return {
    authority: () => deps.backend() ? deps.authority() : null,
    async execute(command, stillAuthorized): Promise<ContainedProgramResult> {
      const backend = deps.backend();
      if (active || !backend) return { status: 'unavailable' };
      const run = new AbortController();
      active = run;
      let prepared: PreparedProgramSnapshot | null = null;
      let watching = false;
      let autoPolicy: boolean | undefined;
      const authorized = async () => !run.signal.aborted && deps.backend() === backend &&
        (autoPolicy === undefined || autoPolicy === (deps.autoApprove?.() === true)) && await stillAuthorized();
      const guard = setInterval(() => {
        if (watching || run.signal.aborted) return;
        watching = true;
        void authorized().then(ok => { if (!ok) run.abort(); }, () => run.abort()).finally(() => { watching = false; });
      }, 250);
      guard.unref();
      try {
        if (!await authorized()) return { status: 'changed-or-expired' };
        const lease = await backend.prepare({ ...command, signal: run.signal });
        prepared = lease;
        const { preview } = lease;
        if (preview.program !== 'node' || preview.originalWrites !== false ||
            preview.approvedRoot !== command.approvedRoot || preview.cwd !== command.cwd ||
            preview.argv.length !== command.argv.length || !preview.argv.every((arg, index) => arg === command.argv[index]) ||
            preview.stagedInputDigests.length !== command.files.length ||
            !preview.stagedInputDigests.every(({ relativePath, sha256 }, index) =>
              relativePath === command.files[index] && /^[a-f0-9]{64}$/i.test(sha256))) {
          return { status: 'unavailable' };
        }

        const argv: [string, ...string[]] = [backend.executable, ...command.argv];
        const revision = randomUUID();
        const fingerprint = createHash('sha256').update(JSON.stringify([
          backend.policyFingerprint, preview.stagedInputDigests
        ])).digest('hex');
        autoPolicy = deps.autoApprove?.() === true;
        const approvals = createCommandApprovalCoordinator({
          resolveLive: async () => await authorized() ? {
            binding: {
              owner: command.owner, argv, initialInput: null, cwd: command.cwd,
              cwdIdentity: command.cwdIdentity,
              root: { grantId: command.grantName, canonicalPath: command.approvedRoot, identity: command.rootIdentity, revision },
              policy: { backend: 'Windows MXC · offline snapshot', fingerprint }
            },
            executableIdentity: backend.executableIdentity,
            network: 'denied',
            autoApproveScope: autoPolicy ? 'verified-project-only' : null
          } : null,
          showNativeDecision: (request, signal) => deps.decideNative(request, signal, command.files),
          dispatchPinned: (_approved, signal) => backend.dispatch(lease.binding, { signal, beforeLaunch: authorized })
        });
        const outcome: CommandAdmission<ReturnType<QualifiedSnapshotBackend['dispatch']>> =
          await approvals.submit({ argv, cwd: command.cwd, initialInput: null }, run.signal);
        if (!outcome.ok) return { status: outcome.reason };
        const result = await outcome.dispatched;
        if (result.staging !== 'copy' || result.originalWrites !== false || !Number.isInteger(result.exitCode)) {
          return { status: 'unavailable' };
        }
        return { status: 'finished', exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, originalWrites: false };
      } finally {
        clearInterval(guard);
        run.abort();
        try { if (prepared) await backend.discard(prepared.binding); }
        finally { active = null; }
      }
    }
  };
}
