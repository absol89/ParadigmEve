import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  acpGrantForWorker,
  acpTextOnlyWorker,
  activateWorkerExecutionPrincipal,
  failAgent,
  finishAgent,
  issueWorkerExecutionPrincipal,
  onExecutorReviveRequest,
  onExecutorSpawnRequest,
  onSwarmChange,
  onSwarmEnd,
  getTeamworkState,
  revokeWorkerExecutionPrincipal,
  snapshotSwarm,
  workerInfo,
  type WorkerSpawn
} from './agents.js';
import { runAntigravityAcp, type AcpPermissionOutcome, type AntigravityAcpRunInput } from './antigravity-acp.js';
import { decideAcpPermission, readAcpProjectTextFile, type AcpEffectKind, type AcpLiveLimits, type AcpProjectGrant } from './antigravity-acp-permissions.js';
import { compareInventories, takeInventory, unapprovedChanges, type InventoryChange } from './antigravity-change-inventory.js';
import { verifyOfficialAntigravityExecutable } from './antigravity-cli-integrity.js';
import { prepareContainment, type ContainmentPlan } from './antigravity-containment.js';
import { confirmDelegateCommand, runProgramsAutoApprove, runProgramsEnabled } from './delegate-approval.js';
import { stageAntigravityRun, type StagedAntigravityRun } from './antigravity-run.js';
import { effectiveCapabilities, getConfig } from './config.js';
import { logInfo, logWarn } from './logger.js';
import { isContained } from './sandbox.js';
import { getSecret } from './secrets.js';
import { admitWorkerExecution, settleWorkerExecution } from './session/recorder.js';

const inFlight = new Map<string, AbortController>();
const inFlightTasks = new Set<Promise<void>>();
const MAX_REPORTED_ITEMS = 40;

function key(runId: string, agentId: string): string {
  return `${runId}:${agentId}`;
}
function failureNote(worker: WorkerSpawn, reason: string, detail = ''): string {
  return `[${worker.id} failed] Antigravity ACP worker stopped: ${reason}.${detail} No ChatGPT, OAuth, or other provider fallback was used.`;
}
function safeReason(error: unknown): string {
  if (!(error instanceof Error)) return 'ANTIGRAVITY_UNKNOWN_FAILURE';
  return /^ANTIGRAVITY_[A-Z0-9_-]+$/.test(error.message)
    ? error.message : 'ANTIGRAVITY_RUNTIME_FAILURE';
}

export interface AntigravityExecutorDeps {
  verifyCli(executable: string): Promise<string>;
  runAcp(input: AntigravityAcpRunInput): Promise<Awaited<ReturnType<typeof runAntigravityAcp>>>;
  apiKey(): Promise<string>;
  containment(scope: Parameters<typeof prepareContainment>[0]): Promise<ContainmentPlan | null>;
  confirmCommand(request: Parameters<typeof confirmDelegateCommand>[0]): Promise<boolean>;
}

const defaultDeps: AntigravityExecutorDeps = {
  verifyCli: verifyOfficialAntigravityExecutable,
  runAcp: runAntigravityAcp,
  apiKey: async () => (await getSecret('antigravityGeminiApiKey'))?.trim() ?? '',
  containment: scope => prepareContainment(scope),
  confirmCommand: confirmDelegateCommand
};

function assertGrantRootApproved(grant: AcpProjectGrant): void {
  const root = getConfig().roots.find(candidate => candidate.name === grant.rootName);
  if (!root || !isContained(root.path, grant.rootPath) || !isContained(grant.rootPath, root.path)) {
    throw new Error('ANTIGRAVITY_PROJECT_GRANT_REVOKED');
  }
}

async function revalidateGrant(grant: AcpProjectGrant): Promise<AcpProjectGrant> {
  assertGrantRootApproved(grant);
  const current = await realpath(grant.projectReal).catch(() => null);
  if (!current || !isContained(current, grant.projectReal) || !isContained(grant.projectReal, current) ||
      !isContained(grant.rootPath, current)) {
    throw new Error('ANTIGRAVITY_PROJECT_GRANT_REVOKED');
  }
  assertGrantRootApproved(grant);
  const config = getConfig();
  const caps = effectiveCapabilities(config);
  const writable = grant.access === 'read-write' && !config.readOnly && caps.edit !== false;
  return writable ? grant : { ...grant, access: 'read-only' };
}

function liveLimits(proof: string | null): AcpLiveLimits {
  const config = getConfig();
  const caps = effectiveCapabilities(config);
  return {
    globalReadOnly: config.readOnly,
    editCapability: caps.edit !== false,
    commandCapability: runProgramsEnabled(config),
    shellContainmentProofId: proof
  };
}

function workerPrompt(task: string, grant: AcpProjectGrant | null, shell: string): string {
  if (!grant) {
    return 'You are an experimental ParadigmEve ACP worker. Work in read-only analysis mode. ' +
      'Do not edit files, run commands, open browsers, access private data, or start subagents. ' +
      'If your task needs those operations, say so in your response. ' +
      'Report only actual findings to your owning manager or Prime.\n\n' + task;
  }
  const access = grant.access === 'read-write'
    ? 'You may edit files inside this project folder. Every edit asks ParadigmEve for permission; edits outside it are refused.'
    : 'You may read and search this project folder only. Edits are refused.';
  return `You are a ParadigmEve coding worker. Your working directory is the project ${grant.projectVirtual}. ${access} ` +
    `${shell} To inspect files or check existence, use ACP fs/read_text_file with an absolute path inside the project: ` +
    `either the native path under the ACP session's cwd or Eve's virtual ${grant.projectVirtual}/... spelling, ` +
    'or your native read/search tools; a missing-file error means the file does not exist. ' +
    'Do not use PowerShell Test-Path, shell, terminal, scripts, or commands for file discovery when commands are refused. ' +
    'If a shell request is refused, continue using file-reading and editing tools without retrying that command. ' +
    'Network access, package installs, publishing and files outside the project are refused. ' +
    'If a necessary action is refused and no permitted method can complete it, state exactly what you need and why. ' +
    'Do not edit .git internals; .git/config and credential files cannot be read. Files over 1 MiB need a narrower method. Finish with a short report of what you changed and what you verified.\n\n' + task;
}

function relativeList(root: string, paths: readonly string[]): string {
  const shown = paths.slice(0, MAX_REPORTED_ITEMS).map(real => path.relative(root, real).split(path.sep).join('/') || '.');
  return shown.join(', ') + (paths.length > MAX_REPORTED_ITEMS ? ` (+${paths.length - MAX_REPORTED_ITEMS} more)` : '');
}

function changeList(changes: readonly InventoryChange[]): string {
  const shown = changes.slice(0, MAX_REPORTED_ITEMS).map(change => `${change.change} ${change.path}`);
  return shown.join('; ') + (changes.length > MAX_REPORTED_ITEMS ? ` (+${changes.length - MAX_REPORTED_ITEMS} more)` : '');
}

async function execute(worker: WorkerSpawn, deps: AntigravityExecutorDeps = defaultDeps): Promise<void> {
  const runKey = key(worker.runId, worker.id);
  if (inFlight.has(runKey)) return;
  const controller = new AbortController();
  inFlight.set(runKey, controller);
  const principal = issueWorkerExecutionPrincipal(worker.runId, worker.id);
  if (!principal || principal.backend !== 'antigravity' || !activateWorkerExecutionPrincipal(principal)) {
    inFlight.delete(runKey);
    const reason = 'ANTIGRAVITY_BROKER_AUTHORITY_REQUIRED';
    failAgent(worker.id, reason, failureNote(worker, reason), { revivable: false }, worker.runId);
    return;
  }
  const tw=workerInfo(worker.id,worker.runId)?.teamworkAssignment;
  let consent=()=>true;
  const permitted=()=>{
    if(!tw)return true;
    const s=getTeamworkState(worker.runId);
    return consent() && s?.id===tw.workflowId && s.attempt===tw.attempt && s.phase===tw.role &&
      s.roleRoutes?.[tw.role].provider==='antigravity' && s.roleRoutes[tw.role].model===worker.model &&
      s.roleDispatch?.state==='launched' && s.roleDispatch.reference===worker.id;
  };
  const revoked = () => controller.signal.aborted || !getConfig().multiAgent.enabled || !permitted();
  const stopOnWorkerChange = onSwarmChange(() => {
    const state = workerInfo(worker.id, worker.runId)?.state;
    if (!state || !['invited', 'active', 'waking', 'detached'].includes(state) || !permitted()) controller.abort();
  });
  const stopOnRunEnd = onSwarmEnd((_reason, _retired, endedRunId) => {
    if (endedRunId === worker.runId) controller.abort();
  });
  let staged: StagedAntigravityRun | null = null;
  const startedAt = Date.now();
  const receipts = new Map<string, string>();
  let changedSoFar: (() => Promise<string>) | null = null;
  const blocked: string[] = [];
  try {
    if(tw) {
      const {captureTeamworkConsent}=await import('./teamwork-service.js');
      consent=await captureTeamworkConsent(worker.runId,undefined,undefined,'worker');
      if(!permitted())throw new Error('ANTIGRAVITY_TEAMWORK_REVOKED');
    }
    const config = getConfig();
    const issued = acpGrantForWorker(worker.runId, worker.id);
    if (!issued && !acpTextOnlyWorker(worker.runId, worker.id)) throw new Error('ANTIGRAVITY_PROJECT_GRANT_MISSING');
    const grant = issued ? await revalidateGrant(issued) : null;
    staged = await stageAntigravityRun({
      purpose: grant ? 'project-worker' : 'delegated-worker',
      cli: config.agentRuntime.antigravity?.executablePath.trim() ?? '',
      projectReal: grant?.projectReal ?? null,
      verifyCli: deps.verifyCli, apiKey: deps.apiKey, signal: controller.signal
    });
    let launch = staged.launch;

    const shellWanted = grant?.access === 'read-write' && runProgramsEnabled(config);
    const sandbox = shellWanted && grant ? await deps.containment({
      platform: process.platform, projectReal: grant.projectReal, runDir: staged.workDir
    }) : null;
    if (sandbox) launch = sandbox.wrap(launch);
    const containment = sandbox ?? (shellWanted && config.unsandboxedProgramsEnabled === true
      ? { kind: 'windows-host' as const, proofId: 'windows-host' } : null);
    const shellNote = !grant || grant.access !== 'read-write' ? 'Shell commands are refused.'
      : containment ? 'Recognised project commands (tests, builds, git status/diff) may be approved; other commands are refused.'
      : 'Shell commands are unavailable because Eve does not have a qualified approved-folder runner.';

    const before = grant ? await takeInventory(grant.projectReal) : null;
    if (grant && before) {
      changedSoFar = async () => {
        const changes = compareInventories(before, await takeInventory(grant.projectReal));
        return changes.length ? ` Project files changed before it stopped: ${changeList(changes)}.` : ' No project files changed.';
      };
    }
    const approvedPaths: string[] = [];
    let commandsApproved = 0;
    const logDecision = (kind: string, outcome: string) =>
      logInfo(`multi-agent: ${worker.id} ACP permission kind=${kind} decision=${outcome} grant=${grant ? grant.access : 'none'} phase=prompt`);
    const rootApproved = () => {
      if (!grant) return false;
      try { assertGrantRootApproved(grant); return true; } catch { return false; }
    };
    const commandAutoApproved = () => {
      const current = getConfig();
      return containment?.kind === 'windows-host'
        ? !current.readOnly && current.unsandboxedProgramsEnabled === true && current.unsandboxedProgramsAutoApprove === true
        : runProgramsAutoApprove(current);
    };
    const permissionCurrent = (kind: AcpEffectKind, automaticCommand = false): boolean => {
      if (revoked() || !grant || !rootApproved()) return false;
      const current = getConfig(), caps = effectiveCapabilities(current);
      if (kind === 'read') return caps.read !== false;
      if (kind === 'search') return caps.search !== false;
      if (grant.access !== 'read-write' || current.readOnly || caps.edit === false) return false;
      if (kind !== 'execute') return true;
      return !!containment && runProgramsEnabled(current) &&
        (containment.kind !== 'windows-host' || current.unsandboxedProgramsEnabled === true) &&
        (!automaticCommand || commandAutoApproved());
    };
    const denyRevoked = (kind: string, summary?: string): AcpPermissionOutcome => {
      logDecision(kind, 'denied code=ANTIGRAVITY_AUTHORITY_REVOKED');
      blocked.push(`native ${kind} requested${summary ? ` (${summary})` : ''} → denied: ANTIGRAVITY_AUTHORITY_REVOKED`);
      return { outcome: 'cancelled' };
    };
    const decidePermission = async (request: { requestId: string | number; toolCall: unknown; options: unknown }): Promise<AcpPermissionOutcome> => {
      if (revoked() || (grant && !rootApproved())) return denyRevoked('permission');
      const decision = await decideAcpPermission(request.toolCall, request.options, grant, liveLimits(containment?.proofId ?? null));
      if (!decision.allow) {
        logDecision(decision.kind, `denied code=${decision.reason}`);
        blocked.push(`native ${decision.kind} requested${grant ? ` (${decision.summary})` : ''} → denied: ${decision.reason}`);
        return decision.outcome;
      }
      const automaticCommand = decision.kind === 'execute' && commandAutoApproved();
      if (!permissionCurrent(decision.kind, automaticCommand)) return denyRevoked(decision.kind, decision.summary);
      if (decision.kind === 'execute' && !automaticCommand && !(await deps.confirmCommand({
        worker: 'Antigravity worker', command: decision.summary.replace(/^run: /, ''), project: grant!.projectVirtual,
        sandboxed: containment?.kind !== 'windows-host'
      }).catch(() => false))) {
        logDecision(decision.kind, 'denied code=ACP_COMMAND_DENIED_BY_USER');
        blocked.push(`native execute requested (${decision.summary}) → denied: ACP_COMMAND_DENIED_BY_USER`);
        return { outcome: 'cancelled' };
      }
      if (!permissionCurrent(decision.kind, automaticCommand)) return denyRevoked(decision.kind, decision.summary);
      if (decision.kind !== 'read' && decision.kind !== 'search') {
        const toolCallId = typeof (request.toolCall as { toolCallId?: unknown } | null)?.toolCallId === 'string'
          ? (request.toolCall as { toolCallId: string }).toolCallId : `request-${String(request.requestId)}`;
        const admitted = await admitWorkerExecution({
          conversationId: null, sessionId: null, principalKind: 'local-agent',
          workerId: worker.id, runId: worker.runId,
          invocationId: `acp:${grant!.grantId}:${String(request.requestId)}`,
          tool: `antigravity_native_${decision.kind}`,
          args: {
            toolCallId,
            paths: decision.approvedPaths.map(real => createHash('sha256').update(real).digest('hex')),
            ...(decision.kind === 'execute' ? { command: createHash('sha256').update(decision.summary).digest('hex') } : {})
          }
        }).catch(() => ({ accepted: false as const, reason: 'WORKER_RECEIPT_NOT_DURABLE' }));
        if (!admitted.accepted) {
          logDecision(decision.kind, `denied code=${admitted.reason}`);
          blocked.push(`native ${decision.kind} requested (${decision.summary}) → denied: ${admitted.reason}`);
          return { outcome: 'cancelled' };
        }
        if (!permissionCurrent(decision.kind, automaticCommand)) {
          const denied = denyRevoked(decision.kind, decision.summary);
          await settleWorkerExecution(admitted.id, 'refused', 'tool_rejected')
            .catch(() => logWarn(`multi-agent: ${worker.id} ACP receipt settle deferred`));
          return denied;
        }
        if (!receipts.has(toolCallId)) receipts.set(toolCallId, admitted.id);
        if (decision.kind === 'execute') commandsApproved++;
        else approvedPaths.push(...decision.approvedPaths);
      }
      logDecision(decision.kind, 'allowed');
      return decision.outcome;
    };
    const settle = (toolCallId: string, state: 'completed' | 'unknown') => {
      const receipt = receipts.get(toolCallId);
      if (!receipt) return;
      receipts.delete(toolCallId);
      void settleWorkerExecution(receipt, state).catch(() => logWarn(`multi-agent: ${worker.id} ACP receipt settle deferred`));
    };

    if (controller.signal.aborted) throw new Error('ANTIGRAVITY_ABORTED');
    if (!permitted() || !getConfig().multiAgent.enabled) throw new Error('ANTIGRAVITY_AUTHORITY_REVOKED');
    if (grant) assertGrantRootApproved(grant);
    const result = await deps.runAcp({
      launch,
      task: workerPrompt(worker.task, grant, shellNote),
      workerModelPolicy: true,
      model: worker.model,
      reasoningEffort: worker.reasoningEffort,
      signal: controller.signal,
      decidePermission,
      ...(grant ? {
        requireMode: 'default' as const,
        readTextFile: async (file: string, line?: number, limit?: number) => {
          if(!permitted())throw new Error('ANTIGRAVITY_TEAMWORK_REVOKED');
          try {
            if (controller.signal.aborted || !getConfig().multiAgent.enabled || effectiveCapabilities(getConfig()).read === false) throw new Error('ACP_FILE_ACCESS_REFUSED');
            await revalidateGrant(grant);
            const content = await readAcpProjectTextFile(grant, file, line, limit);
            if (controller.signal.aborted || !getConfig().multiAgent.enabled || effectiveCapabilities(getConfig()).read === false) throw new Error('ACP_FILE_ACCESS_REFUSED');
            if (!permitted()) throw new Error('ANTIGRAVITY_TEAMWORK_REVOKED');
            assertGrantRootApproved(grant);
            logDecision('read', 'allowed client-fs');
            return content;
          } catch (error) {
            const code = error instanceof Error && /^ACP_[A-Z_]+$/.test(error.message) ? error.message : 'ACP_FILE_ACCESS_REFUSED';
            logDecision('read', `denied client-fs code=${code}`);
            if (code !== 'ACP_FILE_NOT_FOUND') blocked.push(`client file read → denied: ${code}`);
            throw error;
          }
        },
        onToolCall: call => {
          if (call.status === 'completed') settle(call.toolCallId, 'completed');
          else if (call.status === 'failed') settle(call.toolCallId, 'unknown');
        }
      } : {})
    });
    if (controller.signal.aborted) throw new Error('ANTIGRAVITY_ABORTED');
    if (result.observedModel) {
      logInfo(`multi-agent: ${worker.id} ACP confirmed model=${result.observedModel}${result.observedEffort ? ` effort=${result.observedEffort}` : ''}`);
    }

    let report = result.final;
    if (!grant) {
      report = `${result.final}\n\n[Eve verification · text-only, no files]\n` +
        (blocked.length ? `Refused and not run (${blocked.length}): ${blocked.slice(0, MAX_REPORTED_ITEMS).join('; ')}` : 'No native tool request was made.');
    }
    if (grant && before) {
      const after = await takeInventory(grant.projectReal);
      if (controller.signal.aborted) throw new Error('ANTIGRAVITY_ABORTED');
      const changes = compareInventories(before, after);
      const unexpected = grant.access === 'read-write' ? unapprovedChanges(grant.projectReal, changes, approvedPaths) : changes;
      const commandWritten = commandsApproved > 0 && containment ? unexpected : [];
      if (unexpected.length && !commandWritten.length) {
        const reason = 'ANTIGRAVITY_UNAPPROVED_CHANGE_OBSERVED';
        failAgent(worker.id, reason, failureNote(worker, reason,
          ` Project changes in ${grant.projectVirtual} fell outside recorded worker approvals: ${changeList(unexpected)}. ` +
          'Eve cannot determine who made these changes. The worker result is unverified and nothing was reverted.'), { revivable: false }, worker.runId);
        logWarn(`multi-agent: ${worker.id} Antigravity project changed at ${unexpected.length} path(s) outside recorded worker approvals; writer unknown`);
        return;
      }
      const lines = [
        '',
        `[Eve verification · project ${grant.projectVirtual} · ${grant.access}]`,
        changes.length && !commandWritten.length ? `Changed files (each approved by Eve): ${changeList(changes)}` : '',
        commandWritten.length ? `Changed files: ${changeList(changes)}. Of these, ${changeList(commandWritten)} were not named by an approved edit and were written by approved commands or by an unannounced edit.` : '',
        changes.length ? '' : 'No project files changed.',
        approvedPaths.length ? `Approved native file operations covered: ${relativeList(grant.projectReal, [...new Set(approvedPaths)])}` : '',
        commandsApproved ? `Approved project commands: ${commandsApproved} (${containment?.kind === 'windows-host' ? 'run on Windows without a sandbox' : `contained by ${containment?.kind}`}).` : '',
        blocked.length ? `Refused and not run (${blocked.length}): ${blocked.slice(0, MAX_REPORTED_ITEMS).join('; ')}` : '',
        after.complete && before.complete ? '' : 'Verification incomplete: the project is larger than Eve inventories; unlisted changes are possible.',
        before.skipped.length ? `Not inventoried: ${before.skipped.slice(0, 10).join(', ')}.` : '',
        'Edits outside the project are refused when the CLI asks; an edit made without asking is detected only inside the project.'
      ].filter(Boolean);
      report = `${result.final}\n${lines.join('\n')}`;
    }
    if (controller.signal.aborted) throw new Error('ANTIGRAVITY_ABORTED');
    const finished = finishAgent({ localPrincipal: principal }, report);
    logInfo(`multi-agent: ${worker.id} completed Antigravity ACP worker (${Date.now() - startedAt} ms); state=${finished.info.state}`);
  } catch (error) {
    const reason = controller.signal.aborted ? 'ANTIGRAVITY_ABORTED' : safeReason(error);
    const diagnostic = (error as { acpDiagnostic?: unknown } | null)?.acpDiagnostic;
    if (typeof diagnostic === 'string') logWarn(`multi-agent: ${worker.id} Antigravity ${reason} ${diagnostic}`);
    const changed = changedSoFar ? await changedSoFar().catch(() => ' Project changes could not be checked.') : '';
    const refused = blocked.length ? ` Eve refused (${blocked.length}): ${blocked.slice(0, MAX_REPORTED_ITEMS).join('; ')}.` : '';
    const silent = reason === 'ANTIGRAVITY_EMPTY_ANSWER'
      ? ' Gemini gave no final response. No prompt was replayed; a new assignment may use the approved ACP file reader or native read/search tools without shell commands.' : '';
    const failed = failAgent(worker.id, reason, failureNote(worker, reason, changed + refused + silent), { revivable: false }, worker.runId);
    if (failed) logWarn(`multi-agent: ${worker.id} Antigravity ACP worker failed: ${reason}`);
  } finally {
    stopOnWorkerChange();
    stopOnRunEnd();
    for (const receipt of receipts.values()) {
      await settleWorkerExecution(receipt, 'unknown').catch(() => undefined);
    }
    revokeWorkerExecutionPrincipal(principal);
    if (inFlight.get(runKey) === controller) inFlight.delete(runKey);
    await staged?.remove().catch(
      () => logWarn(`multi-agent: ${worker.id} Antigravity disposable workspace cleanup was deferred`)
    );
  }
}

export function executeAntigravityWorkerForTests(worker: WorkerSpawn, deps: Partial<AntigravityExecutorDeps>): Promise<void> {
  return execute(worker, { ...defaultDeps, ...deps });
}

export function startAntigravityWorkerExecutor(): () => Promise<void> {
  for (const run of snapshotSwarm()?.activeRuns ?? []) {
    for (const row of run.agents) {
      if (row.backend !== 'antigravity' || row.info.role !== 'worker') continue;
      if (!['invited', 'active', 'waking', 'detached'].includes(row.info.state)) continue;
      failAgent(
        row.info.id,
        'ANTIGRAVITY_RESTART_REQUIRES_NEW_ASSIGNMENT',
        `[${row.info.id} failed] Eve restarted during a one-shot Antigravity ACP task. ` +
        'The previous external effect is not replayed; review and spawn a new assignment if needed.',
        { revivable: false }, run.runId
      );
    }
  }
  const dropSpawn = onExecutorSpawnRequest('antigravity', (workers) => {
    for (const worker of workers) {
      const task = execute(worker).finally(() => { inFlightTasks.delete(task); });
      inFlightTasks.add(task);
    }
  });
  const dropRevive = onExecutorReviveRequest('antigravity', (revivals) => {
    for (const revival of revivals) {
      failAgent(
        revival.id,
        'ANTIGRAVITY_ONE_SHOT_WORKER',
        `[${revival.id} failed] Antigravity ACP workers are one-shot; create a new assignment.`,
        { revivable: false }, revival.runId
      );
    }
  });
  return () => {
    dropSpawn();
    dropRevive();
    for (const controller of inFlight.values()) controller.abort();
    inFlight.clear();
    return Promise.allSettled([...inFlightTasks]).then(() => undefined);
  };
}
