import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  acpGrantForWorker,
  activateWorkerExecutionPrincipal,
  failAgent,
  finishAgent,
  issueWorkerExecutionPrincipal,
  onExecutorReviveRequest,
  onExecutorSpawnRequest,
  revokeWorkerExecutionPrincipal,
  snapshotSwarm,
  type WorkerSpawn
} from './agents.js';
import { runAntigravityAcp, type AcpPermissionOutcome, type AntigravityAcpRunInput } from './antigravity-acp.js';
import { decideAcpPermission, type AcpLiveLimits, type AcpProjectGrant } from './antigravity-acp-permissions.js';
import { compareInventories, takeInventory, unapprovedChanges, type InventoryChange } from './antigravity-change-inventory.js';
import { verifyOfficialAntigravityExecutable } from './antigravity-cli-integrity.js';
import { prepareContainment, type ContainmentPlan } from './antigravity-containment.js';
import { stageAntigravityRun, type StagedAntigravityRun } from './antigravity-run.js';
import { effectiveCapabilities, getConfig } from './config.js';
import { logInfo, logWarn } from './logger.js';
import { isContained } from './sandbox.js';
import { getSecret } from './secrets.js';
import { admitWorkerExecution, settleWorkerExecution } from './session/recorder.js';

const inFlight = new Map<string, AbortController>();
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

/** Test seam: replaces the provider transport and CLI identity checks, nothing else. */
export interface AntigravityExecutorDeps {
  verifyCli(executable: string): Promise<string>;
  runAcp(input: AntigravityAcpRunInput): Promise<Awaited<ReturnType<typeof runAntigravityAcp>>>;
  apiKey(): Promise<string>;
  containment(scope: Parameters<typeof prepareContainment>[0]): Promise<ContainmentPlan | null>;
}

const defaultDeps: AntigravityExecutorDeps = {
  verifyCli: verifyOfficialAntigravityExecutable,
  runAcp: runAntigravityAcp,
  apiKey: async () => (await getSecret('antigravityGeminiApiKey'))?.trim() ?? '',
  containment: scope => prepareContainment(scope)
};

/**
 * The grant is re-checked when work begins (spec §3): the root must still be approved at the
 * same place and the project must still resolve to the same canonical folder inside it.
 * Current settings may narrow the grant to read-only; nothing here can widen it.
 */
async function revalidateGrant(grant: AcpProjectGrant): Promise<AcpProjectGrant> {
  const config = getConfig();
  const root = config.roots.find(candidate => candidate.name === grant.rootName);
  if (!root || !isContained(root.path, grant.rootPath) || !isContained(grant.rootPath, root.path)) {
    throw new Error('ANTIGRAVITY_PROJECT_GRANT_REVOKED');
  }
  const current = await realpath(grant.projectReal).catch(() => null);
  if (!current || !isContained(current, grant.projectReal) || !isContained(grant.projectReal, current) ||
      !isContained(grant.rootPath, current)) {
    throw new Error('ANTIGRAVITY_PROJECT_GRANT_REVOKED');
  }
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
    commandCapability: caps.command !== false,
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
    `${shell} Network access, package installs, publishing and files outside the project are refused. ` +
    'If a refused action is needed, stop and state exactly what you need and why, so a human can decide. ' +
    'Do not edit .git internals. Finish with a short report of what you changed and what you verified.\n\n' + task;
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
  let staged: StagedAntigravityRun | null = null;
  const startedAt = Date.now();
  const receipts = new Map<string, string>();
  // Set once the project was inventoried, so a failed turn still reports what it changed.
  let changedSoFar: (() => Promise<string>) | null = null;
  try {
    const config = getConfig();
    if (worker.model !== null && worker.model.trim()) {
      throw new Error('ANTIGRAVITY_MODEL_SELECTION_NOT_IMPLEMENTED');
    }
    const issued = acpGrantForWorker(worker.runId, worker.id);
    if (!issued && worker.workerAccess === 'read-write') throw new Error('ANTIGRAVITY_PROJECT_GRANT_MISSING');
    const grant = issued ? await revalidateGrant(issued) : null;
    staged = await stageAntigravityRun({
      purpose: grant ? 'project-worker' : 'delegated-worker',
      cli: config.agentRuntime.antigravity?.executablePath.trim() ?? '',
      projectReal: grant?.projectReal ?? null,
      verifyCli: deps.verifyCli, apiKey: deps.apiKey, signal: controller.signal
    });
    let launch = staged.launch;

    // Shell is opt-in and only ever approved behind a containment proof from this machine.
    const shellWanted = grant?.access === 'read-write' && config.agentRuntime.antigravity?.shell === 'contained';
    const containment = shellWanted && grant ? await deps.containment({
      platform: process.platform, projectReal: grant.projectReal, runDir: staged.workDir
    }) : null;
    if (containment) launch = containment.wrap(launch);
    const shellNote = !grant || grant.access !== 'read-write' ? 'Shell commands are refused.'
      : containment ? 'Recognised project commands (tests, builds, git status/diff) may be approved; other commands are refused.'
      : 'Shell commands are refused on this computer; if you need one run, say exactly which command and why.';

    const before = grant ? await takeInventory(grant.projectReal) : null;
    if (grant && before) {
      changedSoFar = async () => {
        const changes = compareInventories(before, await takeInventory(grant.projectReal));
        return changes.length ? ` Project files changed before it stopped: ${changeList(changes)}.` : ' No project files changed.';
      };
    }
    const approvedPaths: string[] = [];
    const blocked: string[] = [];
    let commandsApproved = 0;
    const decidePermission = async (request: { requestId: string | number; toolCall: unknown; options: unknown }): Promise<AcpPermissionOutcome> => {
      if (controller.signal.aborted) return { outcome: 'cancelled' };
      const decision = await decideAcpPermission(request.toolCall, request.options, grant, liveLimits(containment?.proofId ?? null));
      if (!decision.allow) {
        blocked.push(`${decision.summary} [${decision.reason}]`);
        return decision.outcome;
      }
      if (decision.kind !== 'read' && decision.kind !== 'search') {
        // R-02: the durable intent precedes the approval that lets the provider act.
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
          blocked.push(`${decision.summary} [${admitted.reason}]`);
          return { outcome: 'cancelled' };
        }
        // A second approval for a call that already holds a receipt keeps the first receipt.
        if (!receipts.has(toolCallId)) receipts.set(toolCallId, admitted.id);
        if (decision.kind === 'execute') commandsApproved++;
        // Only an approved write covers a later observed change; a read approval never does.
        else approvedPaths.push(...decision.approvedPaths);
      }
      return decision.outcome;
    };
    const settle = (toolCallId: string, state: 'completed' | 'unknown') => {
      const receipt = receipts.get(toolCallId);
      if (!receipt) return;
      receipts.delete(toolCallId);
      void settleWorkerExecution(receipt, state).catch(() => logWarn(`multi-agent: ${worker.id} ACP receipt settle deferred`));
    };

    const result = await deps.runAcp({
      launch,
      task: workerPrompt(worker.task, grant, shellNote),
      signal: controller.signal,
      ...(grant ? {
        decidePermission,
        requireMode: 'default' as const,
        // A failed native call may have changed part of its target, so its outcome stays unknown.
        onToolCall: call => {
          if (call.status === 'completed') settle(call.toolCallId, 'completed');
          else if (call.status === 'failed') settle(call.toolCallId, 'unknown');
        }
      } : {})
    });

    let report = result.final;
    if (grant && before) {
      const after = await takeInventory(grant.projectReal);
      const changes = compareInventories(before, after);
      const unexpected = grant.access === 'read-write' ? unapprovedChanges(grant.projectReal, changes, approvedPaths) : changes;
      // An approved contained command (a build, a test run) may legitimately write in the project,
      // so with one its unattributed in-project changes are listed rather than treated as a breach.
      const commandWritten = commandsApproved > 0 && containment ? unexpected : [];
      if (unexpected.length && !commandWritten.length) {
        const reason = 'ANTIGRAVITY_UNAPPROVED_CHANGE_OBSERVED';
        failAgent(worker.id, reason, failureNote(worker, reason,
          ` Files changed in ${grant.projectVirtual} without an Eve approval: ${changeList(unexpected)}. ` +
          'Nothing was reverted; review these files before using the result.'), { revivable: false }, worker.runId);
        logWarn(`multi-agent: ${worker.id} Antigravity worker changed ${unexpected.length} unapproved path(s)`);
        return;
      }
      const lines = [
        '',
        `[Eve verification · project ${grant.projectVirtual} · ${grant.access}]`,
        changes.length && !commandWritten.length ? `Changed files (each approved by Eve): ${changeList(changes)}` : '',
        commandWritten.length ? `Changed files: ${changeList(changes)}. Of these, ${changeList(commandWritten)} were not named by an approved edit and were written by approved commands or by an unannounced edit.` : '',
        changes.length ? '' : 'No project files changed.',
        approvedPaths.length ? `Approved native file operations covered: ${relativeList(grant.projectReal, [...new Set(approvedPaths)])}` : '',
        commandsApproved ? `Approved project commands: ${commandsApproved} (contained by ${containment?.kind}).` : '',
        blocked.length ? `Refused and not run (${blocked.length}): ${blocked.slice(0, MAX_REPORTED_ITEMS).join('; ')}` : '',
        after.complete && before.complete ? '' : 'Verification incomplete: the project is larger than Eve inventories; unlisted changes are possible.',
        before.skipped.length ? `Not inventoried: ${before.skipped.slice(0, 10).join(', ')}.` : '',
        'Edits outside the project are refused when the CLI asks; an edit made without asking is detected only inside the project.'
      ].filter(Boolean);
      report = `${result.final}\n${lines.join('\n')}`;
    }
    const finished = finishAgent({ localPrincipal: principal }, report);
    logInfo(`multi-agent: ${worker.id} completed Antigravity ACP worker (${Date.now() - startedAt} ms); state=${finished.info.state}`);
  } catch (error) {
    const reason = safeReason(error);
    const changed = changedSoFar ? await changedSoFar().catch(() => ' Project changes could not be checked.') : '';
    const failed = failAgent(worker.id, reason, failureNote(worker, reason, changed), { revivable: false }, worker.runId);
    if (failed) logWarn(`multi-agent: ${worker.id} Antigravity ACP worker failed: ${reason}`);
  } finally {
    // Any approved effect without a reported outcome is unknown, never retried.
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

/** Test-only entry: one exact worker through the real broker, with a fake provider. */
export function executeAntigravityWorkerForTests(worker: WorkerSpawn, deps: Partial<AntigravityExecutorDeps>): Promise<void> {
  return execute(worker, { ...defaultDeps, ...deps });
}

export function startAntigravityWorkerExecutor(): () => void {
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
    for (const worker of workers) void execute(worker);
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
  };
}
