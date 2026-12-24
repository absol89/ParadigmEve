import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  gitExe, gitSha, isProjectShell, npmSha, projectArguments,
  shellExecutable, type ProjectProgram
} from './windows-project-command.js';
import { createCommandApprovalCoordinator, type CommandAdmission } from './command-approval-coordinator.js';
import { TEMPORARY_OUTSIDE_GRANT, type CommandApprovalBinding, type CommandApprovalRequest } from './command-approval.js';
import { nativeCommandDetail, type NativeApprovalRequest } from './command-approval-native.js';
import { MAX_KEPT_FILE_BYTES, MAX_KEPT_TOTAL_BYTES, type ContainedProgramRequest, type ContainedProgramResult, type ContainedProgramToolRuntime,
  type KeptOutput, type NotKeptOutput } from '../mcp/contained-program-tool.js';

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
  prepare(command: Pick<ContainedProgramRequest, 'approvedRoot' | 'cwd' | 'files' | 'argv' | 'keep'> & { signal: AbortSignal }): Promise<PreparedProgramSnapshot>;
  dispatch(binding: object, options: { signal: AbortSignal; beforeLaunch: () => Promise<boolean> }): Promise<{
    staging: 'copy';
    exitCode: number;
    stdout: string;
    stderr: string;
    originalWrites: false;
    kept?: readonly KeptOutput[];
    notKept?: readonly NotKeptOutput[];
  }>;
  discard(binding: object): Promise<void>;
}

function validKept(keep: readonly string[] | undefined, kept: unknown, notKept: unknown): boolean {
  if (!keep) return kept === undefined && notKept === undefined;
  if (!Array.isArray(kept) || !Array.isArray(notKept)) return false;
  const names = [...kept, ...notKept].map(item => (item as { name?: unknown })?.name);
  if (new Set(names).size !== names.length || !names.every(name => typeof name === 'string' && keep.includes(name))) return false;
  let total = 0;
  for (const item of kept as KeptOutput[]) {
    if (!(item.bytes instanceof Uint8Array) || item.bytes.byteLength > MAX_KEPT_FILE_BYTES || !/^[a-f0-9]{64}$/i.test(item.sha256) ||
        createHash('sha256').update(item.bytes).digest('hex') !== item.sha256.toLowerCase()) return false;
    total += item.bytes.byteLength;
  }
  return total <= MAX_KEPT_TOTAL_BYTES;
}

export interface PreparedUnsandboxedProgram {
  binding: object;
  preview: {
    program: 'node' | ProjectProgram;
    shellSha?: string;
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
  prepare(command: Pick<ContainedProgramRequest, 'approvedRoot' | 'cwd' | 'files' | 'argv' | 'project'> & { signal: AbortSignal }): Promise<PreparedUnsandboxedProgram>;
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
      if (active || !backend || command.project || appTurn?.signal.aborted ||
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

        const packet = command.expectedPacketDigest === undefined ? undefined : createHash('sha256')
          .update(JSON.stringify(preview.stagedInputDigests.map(file => [file.relativePath, file.sha256.toLowerCase()]))).digest('hex');
        if (packet !== command.expectedPacketDigest) return { status: 'changed-or-expired' };
        const argv: [string, ...string[]] = [backend.executable, ...command.argv];
        const revision = randomUUID();
        const fingerprint = createHash('sha256').update(JSON.stringify([
          backend.policyFingerprint, preview.stagedInputDigests, command.keep ?? null,
          ...(appTurn ? [appTurn.outputRecipient] : [])
        ])).digest('hex');
        autoPolicy = automatic();
        const approvals = createCommandApprovalCoordinator({
          resolveLive: async () => await authorized() ? {
            binding: {
              owner: command.owner, argv, initialInput: null, cwd: command.cwd,
              cwdIdentity: command.cwdIdentity,
              root: { grantId: command.grantName, canonicalPath: command.approvedRoot, identity: command.rootIdentity, revision },
              policy: { backend: command.keep ? `Windows MXC · offline snapshot · keeps new files: ${command.keep.join(', ')}` : 'Windows MXC · offline snapshot', fingerprint }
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
            typeof result.stderr !== 'string' || !validKept(command.keep, result.kept, result.notKept) ||
            !await authorized().catch(() => false)) {
          return { status: 'result-withheld' };
        }
        return { status: 'finished', staging: 'copy', approval: outcome.approval, exitCode: result.exitCode,
          ...(packet ? { verifiedPacket: { id: revision, digest: packet } } : {}),
          stdout: result.stdout, stderr: result.stderr, originalWrites: false,
          ...(command.keep ? { kept: result.kept, notKept: result.notKept } : {}) };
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
      const outside = command.grantName === TEMPORARY_OUTSIDE_GRANT;
      if (active || !backend || command.keep || (outside &&
          (!isProjectShell(command.project) || command.owner.workerId !== null ||
           command.owner.runId !== null || command.approvedRoot !== command.cwd ||
           command.rootIdentity !== command.cwdIdentity))) return { status: 'unavailable' };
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
        if (preview.program !== (command.project ?? 'node') || preview.originalWrites !== true ||
            preview.approvedRoot !== command.approvedRoot || preview.cwd !== command.cwd ||
            preview.argv.length !== command.argv.length || !preview.argv.every((arg, index) => arg === command.argv[index]) ||
            preview.inputDigests.length !== command.files.length ||
            !preview.inputDigests.every(({ relativePath, sha256 }, index) =>
              relativePath === command.files[index] && /^[a-f0-9]{64}$/i.test(sha256))) {
          return { status: 'unavailable' };
        }

        const program = command.project;
        const shell = isProjectShell(program);
        const git = program === 'git';
        const identity = shell ? preview.shellSha : git ? gitSha : backend.executableIdentity;
        if (!identity || (shell && !/^[a-f0-9]{64}$/i.test(identity))) return { status: 'unavailable' };
        const argv: [string, ...string[]] = program
          ? [shell ? shellExecutable(program) : git ? gitExe : backend.executable, ...projectArguments(program, command.argv)]
          : [backend.executable, path.join(command.cwd, command.argv[0]), ...command.argv.slice(1)];
        const revision = randomUUID();
        const fingerprint = createHash('sha256').update(JSON.stringify([
          backend.policyFingerprint, preview.program, preview.inputDigests, command.project === 'npm' ? npmSha : null, outside
        ])).digest('hex');
        autoPolicy = deps.autoApprove?.() === true;
        const binding: CommandApprovalBinding = {
          owner: command.owner, argv, initialInput: null, cwd: command.cwd,
          cwdIdentity: command.cwdIdentity,
          root: { grantId: command.grantName, canonicalPath: command.approvedRoot, identity: command.rootIdentity, revision },
          policy: {
            backend: shell
              ? `Windows unsandboxed / ${program} (runs as Windows user)`
              : 'Windows unsandboxed (runs as Windows user)',
            fingerprint
          }
        };
        if ((shell || !autoPolicy) && nativeCommandDetail({ id: '', expiresAt: 0, binding, network: 'allowed', unsandboxed: true }) === null) {
          return { status: 'approval-details-too-long' };
        }
        const approvals = createCommandApprovalCoordinator({
          resolveLive: async () => await authorized() ? {
            binding,
            executableIdentity: identity,
            network: 'allowed',
            autoApproveScope: !outside && !shell && autoPolicy ? 'explicit-unsandboxed-user-opt-in' : null
          } : null,
          showNativeDecision: (request, signal) => deps.decideNative({ ...request, unsandboxed: true }, signal),
          dispatchPinned: (_approved, signal) => backend.dispatch(lease.binding, { signal, beforeLaunch: authorized })
        });
        const outcome: CommandAdmission<ReturnType<UnsandboxedProgramBackend['dispatch']>> =
          await approvals.submit({ argv, cwd: command.cwd, initialInput: null }, run.signal);
        if (!outcome.ok) return { status: outcome.reason };
        const result = await outcome.dispatched.catch(() => null);
        if (!result || !await authorized()) return { status: 'result-withheld' };
        if (result.staging !== 'direct' || result.originalWrites !== true || !Number.isInteger(result.exitCode)) {
          return { status: 'unavailable' };
        }
        return {
          status: 'finished',
          staging: 'direct',
          approval: outcome.approval,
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
