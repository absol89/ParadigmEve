import { BUILD_FLAVOR, type BuildFlavor } from './build-flavor.js';

/** Stable product vocabulary for agent execution backends. */
export const AGENT_BACKEND_IDS = ['gpt-chat', 'gpt-work', 'ollama', 'openrouter', 'custom', 'antigravity', 'llamacpp'] as const;
export type AgentBackendId = (typeof AGENT_BACKEND_IDS)[number];

/** Exact labels shown anywhere this backend vocabulary is presented. */
export const AGENT_BACKEND_LABELS = {
  'gpt-chat': 'GPT Chat',
  'gpt-work': 'GPT Work',
  ollama: 'Ollama',
  openrouter: 'OpenRouter',
  custom: 'Custom OpenAI-compatible',
  antigravity: 'Antigravity ACP (experimental)',
  llamacpp: 'llama.cpp (this computer)'
} as const satisfies Record<AgentBackendId, string>;

/**
 * Product capability policy for each compiled build flavor. This is also the renderer's
 * visibility authority: a backend absent here must not be offered by that flavor.
 */
export const AGENT_BACKENDS_BY_BUILD_FLAVOR = {
  debug: ['gpt-chat', 'gpt-work', 'ollama', 'openrouter', 'custom', 'antigravity', 'llamacpp'],
  dev: ['gpt-chat', 'gpt-work', 'ollama', 'openrouter', 'custom', 'antigravity', 'llamacpp'],
  shipping: ['gpt-chat', 'gpt-work', 'ollama', 'openrouter', 'custom', 'antigravity', 'llamacpp']
} as const satisfies Record<BuildFlavor, readonly AgentBackendId[]>;

export function agentBackendsForBuild(flavor: BuildFlavor = BUILD_FLAVOR): readonly AgentBackendId[] {
  return AGENT_BACKENDS_BY_BUILD_FLAVOR[flavor];
}

export function agentBackendAvailableInBuild(
  backend: AgentBackendId,
  flavor: BuildFlavor = BUILD_FLAVOR
): boolean {
  return (agentBackendsForBuild(flavor) as readonly AgentBackendId[]).includes(backend);
}

export interface AgentExecutionSettings {
  orchestrator: AgentBackendId;
  worker: AgentBackendId;
}

/** Dedicated local-agent runtime settings. Kept separate from Goal/Loop provider inference. */
export interface AgentRuntimeSettings {
  ollama: {
    endpoint: string;
    model: string;
    /** Direct chat may run Core tools itself; false exposes only worker delegation. */
    chatDirectTools?: boolean;
  };
  /** OpenRouter workers: the exact model id. The key is the one Settings stores for Goal. */
  openrouter?: {
    model: string;
  };
  antigravity?: {
    executablePath: string;
    shell?: 'off' | 'contained';
    authMode?: 'oauth-personal' | 'gemini-api-key';
  };
  codex?: { model: string; reasoningEffort?: ProviderCliEffort };
  claude?: { model: string; reasoningEffort?: ProviderCliEffort };
}

export const PROVIDER_CLI_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
export const PROVIDER_CLI_EFFORTS=['none','minimal','low','medium','high','xhigh','max','ultra'] as const;
export type ProviderCliEffort=typeof PROVIDER_CLI_EFFORTS[number];
export function cliEffortSupported(provider:'codex'|'claude',effort:unknown):effort is ProviderCliEffort {
  return typeof effort==='string' && (provider==='codex'?['none','minimal','low','medium','high','xhigh','ultra']:['low','medium','high','xhigh','max']).includes(effort);
}

/** Local Ollama daemon. It also serves `<model>:cloud` models once the user ran `ollama signin`. */
export const OLLAMA_LOCAL_ENDPOINT = 'http://127.0.0.1:11434/v1';
/** Direct Ollama Cloud. Requires an Ollama API key in secure storage. */
export const OLLAMA_CLOUD_ENDPOINT = 'https://ollama.com/v1';

/** A blank Ollama endpoint means the local daemon. */
export const DEFAULT_AGENT_RUNTIME_SETTINGS: AgentRuntimeSettings = {
  ollama: { endpoint: '', model: '', chatDirectTools: true },
  openrouter: { model: '' },
  antigravity: { executablePath: '', shell: 'off' },
  codex: { model: '' },
  claude: { model: '' }
};

export function defaultAgentExecutionSettings(): AgentExecutionSettings {
  return { orchestrator: 'gpt-chat', worker: 'gpt-chat' };
}

export const DEFAULT_AGENT_EXECUTION_SETTINGS: AgentExecutionSettings = defaultAgentExecutionSettings();

/**
 * Build support answers whether this app contains a real agent executor for the backend.
 * Runtime readiness is separate and may only become `ready` from execution-specific evidence.
 * A reachable inference endpoint or model catalogue is never that evidence.
 */
export const AGENT_EXECUTION_SUPPORT = ['supported', 'unsupported'] as const;
export type AgentExecutionSupport = (typeof AGENT_EXECUTION_SUPPORT)[number];
export const AGENT_EXECUTION_READINESS = ['unknown', 'ready', 'unavailable'] as const;
export type AgentExecutionReadiness = (typeof AGENT_EXECUTION_READINESS)[number];

export const AGENT_EXECUTION_UNAVAILABLE_REASONS = [
  'backend-excluded-by-build-flavor',
  'gpt-work-executor-unavailable',
  'ollama-orchestrator-unavailable',
  'ollama-worker-config-invalid',
  'ollama-agent-runtime-unavailable',
  'openrouter-orchestrator-unavailable',
  'openrouter-worker-config-invalid',
  'antigravity-orchestrator-unavailable',
  'custom-agent-runtime-unavailable'
] as const;
export type AgentExecutionUnavailableReason = (typeof AGENT_EXECUTION_UNAVAILABLE_REASONS)[number];

export interface AgentBackendExecutionStatus {
  backend: AgentBackendId;
  label: (typeof AGENT_BACKEND_LABELS)[AgentBackendId];
  support: AgentExecutionSupport;
  readiness: AgentExecutionReadiness;
  reason: AgentExecutionUnavailableReason | null;
  detail: string | null;
}

/**
 * Executor availability for one selected backend. Build-flavor exclusion is checked first;
 * an included backend may still be unavailable because its executor is not implemented yet.
 */
export function agentBackendExecutionStatus(
  backend: AgentBackendId,
  flavor: BuildFlavor = BUILD_FLAVOR,
  role: 'orchestrator' | 'worker' = 'worker'
): AgentBackendExecutionStatus {
  if (!agentBackendAvailableInBuild(backend, flavor)) {
    return {
      backend,
      label: AGENT_BACKEND_LABELS[backend],
      support: 'unsupported',
      readiness: 'unavailable',
      reason: 'backend-excluded-by-build-flavor',
      detail: `${AGENT_BACKEND_LABELS[backend]} agent execution is excluded from ${flavor} builds.`
    };
  }
  if (backend === 'gpt-chat') {
    return {
      backend,
      label: AGENT_BACKEND_LABELS[backend],
      support: 'supported',
      readiness: 'unknown',
      reason: null,
      detail: null
    };
  }
  if (backend === 'gpt-work') {
    return {
      backend,
      label: AGENT_BACKEND_LABELS[backend],
      support: 'unsupported',
      readiness: 'unavailable',
      reason: 'gpt-work-executor-unavailable',
      detail: 'GPT Work is allowed by this build flavor, but its agent executor is not implemented yet.'
    };
  }
  if (backend === 'ollama') {
    if (role === 'worker') {
      return {
        backend,
        label: AGENT_BACKEND_LABELS[backend],
        support: 'supported',
        readiness: 'unknown',
        reason: null,
        detail: null
      };
    }
    return {
      backend,
      label: AGENT_BACKEND_LABELS[backend],
      support: 'unsupported',
      readiness: 'unavailable',
      reason: 'ollama-orchestrator-unavailable',
      detail:
        'Ollama is available as a worker executor, but ParadigmEve still requires the owning agent/orchestrator to run through ChatGPT.'
    };
  }
  if (backend === 'openrouter' || backend === 'llamacpp') {
    if (role === 'worker') {
      return { backend, label: AGENT_BACKEND_LABELS[backend], support: 'supported', readiness: 'unknown', reason: null, detail: null };
    }
    return {
      backend,
      label: AGENT_BACKEND_LABELS[backend],
      support: 'unsupported',
      readiness: 'unavailable',
      reason: 'openrouter-orchestrator-unavailable',
      detail: `${AGENT_BACKEND_LABELS[backend]} is available as a worker executor, but the owning agent/orchestrator still runs through ChatGPT.`
    };
  }
  if (backend === 'antigravity') {
    if (role === 'worker') {
      return { backend, label: AGENT_BACKEND_LABELS[backend], support: 'supported', readiness: 'unknown', reason: null, detail: null };
    }
    return {
      backend, label: AGENT_BACKEND_LABELS[backend], support: 'unsupported', readiness: 'unavailable',
      reason: 'antigravity-orchestrator-unavailable',
      detail: 'Antigravity ACP can run only as an explicitly selected experimental one-shot worker; Prime remains in ChatGPT.'
    };
  }
  return {
    backend,
    label: AGENT_BACKEND_LABELS[backend],
    support: 'unsupported',
    readiness: 'unavailable',
    reason: 'custom-agent-runtime-unavailable',
    detail: 'No custom OpenAI-compatible agent executor/runtime is implemented yet.'
  };
}
