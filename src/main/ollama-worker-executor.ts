/**
 * Production executor for one-shot Ollama and OpenRouter workers.
 *
 * The durable broker owns worker identity/lifecycle. This module owns only the process-local
 * model/tool loop for workers whose frozen backend is `ollama`. There is deliberately no
 * provider conversation to revive: a completed local worker is terminal, and a process restart
 * fails any in-flight local worker visibly instead of inventing a resumable transcript.
 */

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
import { effectiveCapabilities, getConfig } from './config.js';
import { localAgentCoreTools } from './local-agent-tools.js';
import { LocalAgentAuthorizationRequired, runLocalAgent } from './local-agent-runtime.js';
import { createOllamaAgentModelRuntime } from './ollama-agent-runtime.js';
import { ensureOllamaModel, resolveOllamaEndpoint } from './ollama-client.js';
import { OPENROUTER_API_BASE, createOpenRouterAgentModelRuntime, openRouterKey, openRouterModelInfo } from './openrouter-client.js';
import { LLAMACPP_ENDPOINT, createLlamaCppAgentModelRuntime, listLlamaCppModels } from './llamacpp-client.js';
import { localModelFetch } from './local-model-fetch.js';
import { logInfo, logWarn } from './logger.js';
import { providerRoute } from './session/provider-history.js';
import type { ToolContext } from './mcp/kernel.js';
import { skillCatalogInstructions } from './skills.js';

const inFlight = new Map<string, AbortController>();

function key(runId: string, agentId: string): string {
  return `${runId}:${agentId}`;
}

function coreContext(worker: WorkerSpawn): ToolContext {
  const config = getConfig();
  const readOnly = config.readOnly || worker.workerAccess !== 'read-write';
  return {
    roots: config.roots,
    caps: effectiveCapabilities({ ...config, readOnly }),
    readOnly,
    privacyScreenshots: config.ui.privacyScreenshots,
    // Local workers must never gain the broker itself and recursively create another worker.
    agentTools: false,
    sessionTools: false,
    exposedFinishTool: false
  };
}

type LocalWorkerBackend = 'ollama' | 'openrouter' | 'llamacpp';
const backendName = (backend: LocalWorkerBackend): string => backend === 'openrouter' ? 'OpenRouter' : backend === 'llamacpp' ? 'llama.cpp' : 'Ollama';

function failureNote(worker: WorkerSpawn, reason: string, backend: LocalWorkerBackend = 'ollama'): string {
  return `[${worker.id} failed] ${backendName(backend)} worker execution failed before it could report a result: ${reason}. ` +
    'No fallback backend was used.';
}

async function execute(worker: WorkerSpawn, backend: LocalWorkerBackend = 'ollama'): Promise<void> {
  const runKey = key(worker.runId, worker.id);
  if (inFlight.has(runKey)) return;

  const controller = new AbortController();
  const startedAt = Date.now();
  inFlight.set(runKey, controller);
  const principal = issueWorkerExecutionPrincipal(worker.runId, worker.id);
  if (!principal || principal.backend !== backend || !activateWorkerExecutionPrincipal(principal)) {
    inFlight.delete(runKey);
    const reason = `The broker could not issue and activate exact ${backendName(backend)} worker authority.`;
    failAgent(
      worker.id,
      reason,
      failureNote(worker, reason, backend),
      { revivable: false },
      worker.runId
    );
    return;
  }

  try {
    const settings = getConfig().agentRuntime.ollama;
    // The broker froze this model at admission. Never let subsequent Settings edits retarget
    // an already-authorized worker to a different provider model.
    const model = worker.model?.trim() || '';
    let routerKey: string | null = null;
    let toolsSupported = true;
    if (backend === 'openrouter') {
      routerKey = (await openRouterKey())?.trim() || null;
      if (!routerKey) throw new Error('OpenRouter needs an API key: add it in Settings → Agents & automation → API provider.');
      toolsSupported = (await openRouterModelInfo(model))?.tools ?? true;
    } else if (backend === 'llamacpp') {
      if (!(await listLlamaCppModels(localModelFetch)).some(row => row.id === model)) {
        throw new Error(`llama.cpp is not serving the model this worker was assigned (${model}). Start llama-server with that model; no other model was used.`);
      }
    } else {
      await ensureOllamaModel(model);
    }
    const endpoint = backend === 'openrouter' ? OPENROUTER_API_BASE : backend === 'llamacpp' ? LLAMACPP_ENDPOINT : resolveOllamaEndpoint(settings.endpoint) ?? settings.endpoint;
    const route = backend === 'llamacpp' ? 'llamacpp-local' as const : providerRoute({ id: backend === 'openrouter' ? 'openrouter' : 'ollama', model }, endpoint);
    const tools = toolsSupported ? localAgentCoreTools(() => coreContext(worker), principal, route) : [];
    const skillCatalog = toolsSupported ? await skillCatalogInstructions({
      platform: process.platform,
      capabilities: effectiveCapabilities(getConfig())
    }).catch(() => '') : '';
    const result = await runLocalAgent({
      backend,
      principal,
      endpoint,
      model,
      system:
        'You are a bounded ParadigmEve worker. Complete only the task you were given. ' +
        'Use the available local tools when useful, never invent tool results, and return a concise factual result to the owning agent. ' +
        'You cannot create workers of your own.' + (skillCatalog ? `\n\n${skillCatalog}` : ''),
      task: worker.task,
      tools,
      runtime: routerKey ? createOpenRouterAgentModelRuntime(routerKey)
        : backend === 'llamacpp' ? createLlamaCppAgentModelRuntime(localModelFetch) : createOllamaAgentModelRuntime(localModelFetch),
      signal: controller.signal,
      ...(toolsSupported ? {} : { allowNoTools: true })
    });
    const finished = finishAgent({ localPrincipal: principal }, result.final);
    logInfo(
      `multi-agent: ${worker.id} completed in ${backendName(backend)} runtime (${result.turns} turn(s), ${result.toolCalls} tool call(s), ${Date.now() - startedAt} ms); state=${finished.info.state}`
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const approval = error instanceof LocalAgentAuthorizationRequired;
    const failed = failAgent(
      worker.id,
      reason,
      approval
        ? `[${worker.id} awaiting authorization] ${backendName(backend)} worker stopped at ${error.toolName}. ` +
          'Prime must review the requested action and decide whether to create a new authorized assignment. ' +
          'No approval was inferred and no tool call was replayed.'
        : failureNote(worker, reason, backend),
      { revivable: false },
      worker.runId
    );
    if (failed) logWarn(`multi-agent: ${worker.id} ${backendName(backend)} execution failed: ${reason}`);
  } finally {
    revokeWorkerExecutionPrincipal(principal);
    if (inFlight.get(runKey) === controller) inFlight.delete(runKey);
  }
}

/**
 * Registers the Ollama executor after broker restore. Registration replays invited workers that
 * were durably accepted before a crash. Workers that had already started cannot be resumed
 * because the model transcript is process-local, so retire those exact rows visibly first.
 */
export function startOllamaWorkerExecutor(): () => void {
  const snapshot = snapshotSwarm();
  for (const run of snapshot?.activeRuns ?? []) {
    for (const row of run.agents) {
      if ((row.backend !== 'ollama' && row.backend !== 'openrouter' && row.backend !== 'llamacpp') || row.info.role !== 'worker') continue;
      if (!['active', 'waking', 'detached'].includes(row.info.state)) continue;
      failAgent(
        row.info.id,
        `ParadigmEve restarted while this one-shot ${backendName(row.backend)} worker was running, so its model transcript cannot be resumed.`,
        `[${row.info.id} failed] ParadigmEve restarted while this one-shot ${backendName(row.backend)} worker was running. ` +
          'Its model transcript is intentionally not reconstructed; spawn a replacement if the task is still needed.',
        { revivable: false },
        run.runId
      );
    }
  }

  const dropSpawn = onExecutorSpawnRequest('ollama', (workers) => {
    for (const worker of workers) void execute(worker, 'ollama');
  });
  const dropLlamaSpawn = onExecutorSpawnRequest('llamacpp', (workers) => {
    for (const worker of workers) void execute(worker, 'llamacpp');
  });
  const dropLlamaRevive = onExecutorReviveRequest('llamacpp', (revivals) => {
    for (const revival of revivals) {
      failAgent(
        revival.id,
        'llama.cpp workers are one-shot and cannot be revived after completion.',
        `[${revival.id} failed] This llama.cpp worker cannot be revived because local worker transcripts are one-shot. Spawn a new worker instead.`,
        { revivable: false },
        revival.runId
      );
    }
  });
  const dropRouterSpawn = onExecutorSpawnRequest('openrouter', (workers) => {
    for (const worker of workers) void execute(worker, 'openrouter');
  });
  const dropRouterRevive = onExecutorReviveRequest('openrouter', (revivals) => {
    for (const revival of revivals) {
      failAgent(
        revival.id,
        'OpenRouter workers are one-shot and cannot be revived after completion.',
        `[${revival.id} failed] This OpenRouter worker cannot be revived because its transcript is one-shot. Spawn a new worker instead.`,
        { revivable: false },
        revival.runId
      );
    }
  });
  const dropRevive = onExecutorReviveRequest('ollama', (revivals) => {
    for (const revival of revivals) {
      failAgent(
        revival.id,
        'Ollama workers are one-shot and cannot be revived after completion.',
        `[${revival.id} failed] This Ollama worker cannot be revived because local worker transcripts are one-shot. Spawn a new worker instead.`,
        { revivable: false },
        revival.runId
      );
    }
  });

  return () => {
    dropSpawn();
    dropRevive();
    dropRouterSpawn();
    dropRouterRevive();
    dropLlamaSpawn();
    dropLlamaRevive();
    for (const controller of inFlight.values()) controller.abort();
    inFlight.clear();
  };
}

export function resetOllamaWorkerExecutorForTests(): void {
  for (const controller of inFlight.values()) controller.abort();
  inFlight.clear();
}
