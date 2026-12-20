import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { createCommandApprovalCoordinator, type CommandAdmission } from './command-approval-coordinator.js';
import type { CommandApprovalBinding, CommandApprovalRequest } from './command-approval.js';
import { nativeCommandDetail, type NativeApprovalRequest } from './command-approval-native.js';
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

export interface PreparedUnsandboxedProgram {
  binding: object;
  preview: {
    program: 'node';
    argv: readonly string[];
    approvedRoot: string;
    cwd: string;
    inputDigests: readonly { relativePath: string; sha256: string }[];
    originalWrites: true;
  };
}

export interface UnsandboxedProgramBackend {
  readonly mode: 'unsandboxed';
  readonly executable: string;
  readonly executableIdentity: string;
  readonly policyFingerprint: string;
  prepare(command: Pick<ContainedProgramRequest, 'approvedRoot' | 'cwd' | 'files' | 'argv'> & { signal: AbortSignal }): Promise<PreparedUnsandboxedProgram>;
  dispatch(binding: object, options: { signal: AbortSignal; beforeLaunch: () => Promise<boolean> }): Promise<{
    staging: 'direct';
    exitCode: number;
    stdout: string;
    stderr: string;
    originalWrites: true;
  }>;
  discard(binding: object): Promise<void>;
}

interface Dependencies {
  authority: ContainedProgramToolRuntime['authority'];
  backend: () => QualifiedSnapshotBackend | null;
  autoApprove?: () => boolean;
  decideNative(
    request: CommandApprovalRequest & { network: 'denied' | 'allowed'; outputRecipient?: string },
    signal: AbortSignal,
    inputFiles: readonly string[]
  ): Promise<'allow_once' | 'deny'>;
}

interface UnsandboxedDependencies {
  authority: ContainedProgramToolRuntime['authority'];
  backend: () => UnsandboxedProgramBackend | null;
  autoApprove?: () => boolean;
  decideNative(
    request: NativeApprovalRequest,
    signal: AbortSignal
  ): Promise<'allow_once' | 'deny'>;
}

export function createContainedProgramRuntime(deps: Dependencies): ContainedProgramToolRuntime {
  let active: AbortController | null = null;
  return {
    mode: () => 'contained',
    authority: () => deps.backend() ? deps.authority() : null,
    async execute(command, stillAuthorized, appTurn): Promise<ContainedProgramResult> {
      const backend = deps.backend();
      if (active || !backend || appTurn?.signal.aborted ||
          (appTurn && !appTurn.outputRecipient.trim())) return { status: 'unavailable' };
      const run = new AbortController();
      const signal = appTurn ? AbortSignal.any([run.signal, appTurn.signal]) : run.signal;
      active = run;
      let prepared: PreparedProgramSnapshot | null = null;
      const discard = async () => {
        if (!prepared) return;
        const { binding } = prepared;
        prepared = null;
        await backend.discard(binding);
      };
      let watching = false;
      let autoPolicy: boolean | undefined;
      const automatic = () => !appTurn && deps.autoApprove?.() === true;
      const current = () => !signal.aborted && deps.backend() === backend &&
        (autoPolicy === undefined || autoPolicy === automatic());
      const authorized = async () => current() && await stillAuthorized() && current();
      const guard = setInterval(() => {
        if (watching || signal.aborted) return;
        watching = true;
        void authorized().then(ok => { if (!ok) run.abort(); }, () => run.abort()).finally(() => { watching = false; });
      }, 250);
      guard.unref();
      try {
        if (!await authorized()) return { status: 'changed-or-expired' };
        const lease = await backend.prepare({ ...command, signal });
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
          backend.policyFingerprint, preview.stagedInputDigests,
          ...(appTurn ? [appTurn.outputRecipient] : [])
        ])).digest('hex');
        autoPolicy = automatic();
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
          showNativeDecision: async (request, promptSignal) => {
            if (appTurn && (!await authorized() || promptSignal.aborted)) return 'deny';
            return deps.decideNative(
              appTurn ? { ...request, outputRecipient: appTurn.outputRecipient } : request,
              promptSignal, command.files
            );
          },
          dispatchPinned: (_approved, signal) => backend.dispatch(lease.binding, { signal, beforeLaunch: authorized })
        });
        const outcome: CommandAdmission<ReturnType<QualifiedSnapshotBackend['dispatch']>> =
          await approvals.submit({ argv, cwd: command.cwd, initialInput: null }, signal);
        if (!outcome.ok) return { status: outcome.reason };
        const result = await outcome.dispatched;
        await discard();
        if (!result || result.staging !== 'copy' || result.originalWrites !== false ||
            !Number.isSafeInteger(result.exitCode) || typeof result.stdout !== 'string' ||
            typeof result.stderr !== 'string' || !await authorized().catch(() => false)) {
          return { status: 'result-withheld' };
        }
        return { status: 'finished', staging: 'copy', exitCode: result.exitCode,
          stdout: result.stdout, stderr: result.stderr, originalWrites: false };
      } finally {
        clearInterval(guard);
        run.abort();
        try { await discard(); }
        finally { active = null; }
      }
    }
  };
}

export function createUnsandboxedProgramRuntime(deps: UnsandboxedDependencies): ContainedProgramToolRuntime {
  let active: AbortController | null = null;
  return {
    mode: () => 'unsandboxed',
    authority: () => deps.backend() ? deps.authority() : null,
    async execute(command, stillAuthorized): Promise<ContainedProgramResult> {
      const backend = deps.backend();
      if (active || !backend) return { status: 'unavailable' };
      const run = new AbortController();
      active = run;
      let prepared: PreparedUnsandboxedProgram | null = null;
      let watching = false;
      let autoPolicy: boolean | undefined;
      const permissionIsLive = () => !run.signal.aborted && deps.backend() === backend &&
        (autoPolicy === undefined || autoPolicy === (deps.autoApprove?.() === true));
      const authorized = async () => permissionIsLive() && await stillAuthorized() && permissionIsLive();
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
        if (preview.program !== 'node' || preview.originalWrites !== true ||
            preview.approvedRoot !== command.approvedRoot || preview.cwd !== command.cwd ||
            preview.argv.length !== command.argv.length || !preview.argv.every((arg, index) => arg === command.argv[index]) ||
            preview.inputDigests.length !== command.files.length ||
            !preview.inputDigests.every(({ relativePath, sha256 }, index) =>
              relativePath === command.files[index] && /^[a-f0-9]{64}$/i.test(sha256))) {
          return { status: 'unavailable' };
        }

        const argv: [string, ...string[]] = [backend.executable, path.join(command.cwd, command.argv[0]), ...command.argv.slice(1)];
        const revision = randomUUID();
        const fingerprint = createHash('sha256').update(JSON.stringify([
          backend.policyFingerprint, preview.inputDigests
        ])).digest('hex');
        autoPolicy = deps.autoApprove?.() === true;
        const binding: CommandApprovalBinding = {
          owner: command.owner, argv, initialInput: null, cwd: command.cwd,
          cwdIdentity: command.cwdIdentity,
          root: { grantId: command.grantName, canonicalPath: command.approvedRoot, identity: command.rootIdentity, revision },
          policy: { backend: 'Windows unsandboxed (runs as Windows user)', fingerprint }
        };
        if (!autoPolicy && nativeCommandDetail({ id: '', expiresAt: 0, binding, network: 'allowed', unsandboxed: true }) === null) {
          return { status: 'approval-details-too-long' };
        }
        const approvals = createCommandApprovalCoordinator({
          resolveLive: async () => await authorized() ? {
            binding,
            executableIdentity: backend.executableIdentity,
            network: 'allowed',
            autoApproveScope: autoPolicy ? 'explicit-unsandboxed-user-opt-in' : null
          } : null,
          showNativeDecision: (request, signal) => deps.decideNative({ ...request, unsandboxed: true }, signal),
          dispatchPinned: (_approved, signal) => backend.dispatch(lease.binding, { signal, beforeLaunch: authorized })
        });
        const outcome: CommandAdmission<ReturnType<UnsandboxedProgramBackend['dispatch']>> =
          await approvals.submit({ argv, cwd: command.cwd, initialInput: null }, run.signal);
        if (!outcome.ok) return { status: outcome.reason };
        const result = await outcome.dispatched;
        if (!await authorized()) return { status: 'changed-or-expired' };
        if (result.staging !== 'direct' || result.originalWrites !== true || !Number.isInteger(result.exitCode)) {
          return { status: 'unavailable' };
        }
        return {
          status: 'finished',
          staging: 'direct',
          exitCode: result.exitCode,
          stdout: result.stdout,
          stderr: result.stderr,
          originalWrites: true
        };
      } finally {
        clearInterval(guard);
        run.abort();
        try { if (prepared) await backend.discard(prepared.binding); }
        finally { active = null; }
      }
    }
  };
}
