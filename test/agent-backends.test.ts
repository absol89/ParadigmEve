import { describe, expect, it } from 'vitest';
import {
  AGENT_BACKEND_IDS,
  AGENT_BACKEND_LABELS,
  AGENT_EXECUTION_READINESS,
  AGENT_EXECUTION_SUPPORT,
  agentBackendAvailableInBuild,
  agentBackendsForBuild,
  defaultAgentExecutionSettings,
  agentBackendExecutionStatus
} from '../src/shared/agent-backends.js';

describe('agent execution backend contract', () => {
  it('keeps the exact stable ids and user-facing labels', () => {
    expect(AGENT_BACKEND_IDS).toEqual(['gpt-chat', 'gpt-work', 'ollama', 'openrouter', 'custom', 'antigravity', 'llamacpp']);
    expect(AGENT_BACKEND_LABELS).toEqual({
      'gpt-chat': 'GPT Chat',
      'gpt-work': 'GPT Work',
      ollama: 'Ollama',
      openrouter: 'OpenRouter',
      custom: 'Custom OpenAI-compatible',
      antigravity: 'Antigravity ACP (experimental)',
    llamacpp: 'llama.cpp (this computer)'
    });
  });

  it('uses one exact backend capability matrix for debug, dev, and shipping', () => {
    expect(agentBackendsForBuild('debug')).toEqual(['gpt-chat', 'gpt-work', 'ollama', 'openrouter', 'custom', 'antigravity', 'llamacpp']);
    expect(agentBackendsForBuild('dev')).toEqual(agentBackendsForBuild('debug'));
    expect(agentBackendsForBuild('shipping')).toEqual(agentBackendsForBuild('debug'));
    for (const flavor of ['debug', 'dev', 'shipping'] as const) {
      expect(agentBackendAvailableInBuild('gpt-chat', flavor)).toBe(true);
      expect(agentBackendAvailableInBuild('antigravity', flavor)).toBe(true);
      expect(agentBackendAvailableInBuild('llamacpp', flavor)).toBe(true);
    }
  });

  it('defaults every build to GPT Chat, the one worker executor that runs out of the box', () => {
    expect(defaultAgentExecutionSettings()).toEqual({ orchestrator: 'gpt-chat', worker: 'gpt-chat' });
  });

  it('keeps build support separate from runtime readiness', () => {
    expect(AGENT_EXECUTION_SUPPORT).toEqual(['supported', 'unsupported']);
    expect(AGENT_EXECUTION_READINESS).toEqual(['unknown', 'ready', 'unavailable']);
    expect(agentBackendExecutionStatus('gpt-chat')).toEqual({
      backend: 'gpt-chat',
      label: 'GPT Chat',
      support: 'supported',
      readiness: 'unknown',
      reason: null,
      detail: null
    });
  });

  it('keeps Ollama worker execution role-scoped without promoting transport reachability to ready', () => {
    expect(agentBackendExecutionStatus('gpt-work')).toMatchObject({
      support: 'unsupported',
      readiness: 'unavailable',
      reason: 'gpt-work-executor-unavailable'
    });
    expect(agentBackendExecutionStatus('ollama', 'debug', 'worker')).toMatchObject({
      support: 'supported',
      readiness: 'unknown',
      reason: null,
      detail: null
    });
    expect(agentBackendExecutionStatus('ollama', 'debug', 'orchestrator')).toMatchObject({
      support: 'unsupported',
      readiness: 'unavailable',
      reason: 'ollama-orchestrator-unavailable',
      detail: expect.stringContaining('worker executor')
    });
    expect(agentBackendExecutionStatus('custom')).toMatchObject({
      support: 'unsupported',
      readiness: 'unavailable',
      reason: 'custom-agent-runtime-unavailable'
    });
    expect(agentBackendExecutionStatus('antigravity', 'debug', 'worker')).toMatchObject({
      support: 'supported', readiness: 'unknown', reason: null
    });
    expect(agentBackendExecutionStatus('antigravity', 'debug', 'orchestrator')).toMatchObject({
      support: 'unsupported', reason: 'antigravity-orchestrator-unavailable'
    });
  });

  it('offers GPT Chat workers in shipping builds too', () => {
    expect(agentBackendExecutionStatus('gpt-chat', 'shipping')).toMatchObject({ support: 'supported', reason: null });
  });
});
