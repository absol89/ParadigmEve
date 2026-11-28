
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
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
import { antigravityGeminiSettings, describeAntigravityAcpLaunch } from './antigravity-acp-policy.js';
import { runAntigravityAcp } from './antigravity-acp.js';
import { verifyOfficialAntigravityExecutable } from './antigravity-cli-integrity.js';
import { getConfig } from './config.js';
import { logInfo, logWarn } from './logger.js';
import { getSecret } from './secrets.js';

const inFlight = new Map<string, AbortController>();

function key(runId: string, agentId: string): string {
  return `${runId}:${agentId}`;
}
function failureNote(worker: WorkerSpawn, reason: string): string {
  return `[${worker.id} failed] Antigravity ACP worker stopped: ${reason}. No ChatGPT, OAuth, or other provider fallback was used.`;
}
function safeReason(error: unknown): string {
  if (!(error instanceof Error)) return 'ANTIGRAVITY_UNKNOWN_FAILURE';
  return /^ANTIGRAVITY_[A-Z0-9_-]+$/.test(error.message)
    ? error.message : 'ANTIGRAVITY_RUNTIME_FAILURE';
}

async function execute(worker: WorkerSpawn): Promise<void> {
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
  let workDir: string | null = null;
  const startedAt = Date.now();
  try {
    const config = getConfig();
    if (config.readOnly === false) {
      logInfo(`multi-agent: ${worker.id} Antigravity ACP pilot uses a disposable workspace`);
    }
    if (worker.model !== null && worker.model.trim()) {
      throw new Error('ANTIGRAVITY_MODEL_SELECTION_NOT_IMPLEMENTED');
    }
    const cli = config.agentRuntime.antigravity?.executablePath.trim() ?? '';
    const expectedCliHash = await verifyOfficialAntigravityExecutable(cli);
    if (controller.signal.aborted) throw new Error('ANTIGRAVITY_ABORTED');

    workDir = await mkdtemp(path.join(tmpdir(), 'paradigmeve-acp-worker-'));
    const stagedCli = path.join(workDir, 'agy.exe');
    await copyFile(cli, stagedCli);
    if (await verifyOfficialAntigravityExecutable(stagedCli) !== expectedCliHash) {
      throw new Error('ANTIGRAVITY_CLI_CHANGED_DURING_VERIFICATION');
    }
    const profileRoot = path.join(workDir, 'profile');
    const settingsDirectory = path.join(profileRoot, '.gemini', 'antigravity-cli');
    const cwd = path.join(workDir, 'workspace');
    await mkdir(settingsDirectory, { recursive: true });
    await mkdir(path.join(profileRoot, 'Temp'), { recursive: true });
    await mkdir(path.join(profileRoot, 'AppData', 'Roaming'), { recursive: true });
    await mkdir(path.join(profileRoot, 'AppData', 'Local'), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await writeFile(path.join(settingsDirectory, 'settings.json'),
      JSON.stringify(antigravityGeminiSettings()) + '\n', { mode: 0o600 });
    const apiKey = (await getSecret('antigravityGeminiApiKey'))?.trim() ?? '';
    if (!apiKey) throw new Error('ANTIGRAVITY_EXPLICIT_API_KEY_REQUIRED');
    if (controller.signal.aborted) throw new Error('ANTIGRAVITY_ABORTED');
    const launch = describeAntigravityAcpLaunch({
      purpose: 'delegated-worker',
      executable: stagedCli,
      cwd,
      profileRoot,
      auth: { method: 'gemini-api-key', apiKey },
      baseEnvironment: process.env
    });
    const result = await runAntigravityAcp({
      launch,
      task:
        'You are an experimental ParadigmEve ACP worker. Work in read-only analysis mode. ' +
        'Do not edit files, run commands, open browsers, access private data, or start subagents. ' +
        'If your task needs those operations, say so in your response. ' +
        'Report only actual findings to your owning manager or Prime.\n\n' + worker.task,
      signal: controller.signal
    });
    const finished = finishAgent({ localPrincipal: principal }, result.final);
    logInfo(`multi-agent: ${worker.id} completed Antigravity ACP worker (${Date.now() - startedAt} ms); state=${finished.info.state}`);
  } catch (error) {
    const reason = safeReason(error);
    const failed = failAgent(worker.id, reason, failureNote(worker, reason), { revivable: false }, worker.runId);
    if (failed) logWarn(`multi-agent: ${worker.id} Antigravity ACP worker failed: ${reason}`);
  } finally {
    revokeWorkerExecutionPrincipal(principal);
    if (inFlight.get(runKey) === controller) inFlight.delete(runKey);
    if (workDir) {
      await rm(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(
        () => logWarn(`multi-agent: ${worker.id} Antigravity disposable workspace cleanup was deferred`)
      );
    }
  }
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
