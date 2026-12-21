/**
 * Session-bound Core tools for an app-owned local chat model.
 *
 * The runtime principal authenticates the in-process model/tool loop only. Tool identity itself
 * is the real ParadigmEve session + conversation, so a local chat is never disguised as a worker.
 */
import type { LocalAgentExecutionPrincipal, LocalAgentTool, LocalAgentToolResult } from './local-agent-runtime.js';
import { localAgentExecutionPrincipalIssued } from './local-agent-runtime.js';
import { createRegistrar, type ToolContext, type ToolResult } from './mcp/kernel.js';
import { emptyEvidence, type CallContext } from './mcp/call-context.js';
import { toolSchemaJson } from './mcp/tool-declarations.js';
import { registerCoreTools } from './mcp/tools-core.js';
import { registerContainedProgramTool } from './mcp/contained-program-tool.js';
import { registerExpensesTool } from './mcp/expenses-tool.js';
import { registerSkillTools } from './mcp/skill-tool.js';
import { registerWorkContextTool } from './mcp/work-context.js';
import { desktopAutomationSupported } from './platform.js';
import { onSwarmChange, statusForCaller } from './agents.js';
import type { ChatProviderRoute } from '../shared/session.js';

const CHAT_LIFECYCLE_ONLY = new Set(['chat_review_plan', 'chat_review_complete', 'chat_review_housekeeping', 'session_finish']);
const DELEGATE_TIMEOUT_MS = 10 * 60_000;

function schemaObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Ollama's llama-server rejects a function schema whose root has oneOf/anyOf but
 * no `properties` object (HTTP 500 before the model can call any tool). Project
 * object unions into a broad object declaration for the local model, retaining
 * discriminator choices. Core's original Zod schema remains the execution-side
 * validator, so a cross-variant or incomplete call still cannot be executed.
 * OpenRouter keeps the exact JSON Schema with its full unions.
 */
function llamaCompatibleSchema(value: Record<string, unknown>): Record<string, unknown> {
  const alternatives = Array.isArray(value.oneOf) ? value.oneOf : Array.isArray(value.anyOf) ? value.anyOf : null;
  if (alternatives?.length && alternatives.every(schemaObject) && alternatives.every(variant => schemaObject(variant.properties))) {
    const variants = alternatives.map(variant => llamaCompatibleSchema(variant));
    const propertyNames = new Set(variants.flatMap(variant => Object.keys(variant.properties as Record<string, unknown>)));
    const properties: Record<string, unknown> = {};
    for (const name of propertyNames) {
      const choices = variants.map(variant => (variant.properties as Record<string, unknown>)[name]).filter(schemaObject)
        .map(choice => llamaCompatibleSchema(choice));
      if (choices.length === 0) continue;
      if (choices.every(choice => JSON.stringify(choice) === JSON.stringify(choices[0]))) {
        properties[name] = choices[0];
        continue;
      }
      const literals = choices.flatMap(choice => typeof choice.const === 'string' ? [choice.const]
        : Array.isArray(choice.enum) && choice.enum.every(item => typeof item === 'string') ? choice.enum : []);
      if (literals.length && literals.length === choices.length) {
        properties[name] = { type: 'string', enum: [...new Set(literals)] };
      } else {
        // This is a hint to the model, not a widening of executable tool arguments.
        // The original registrar still applies the precise discriminated union.
        const types = [...new Set(choices.map(choice => choice.type))];
        properties[name] = types.length === 1 && typeof types[0] === 'string' ? { type: types[0] } : {};
      }
    }
    const required = (variants[0]?.required as string[] | undefined ?? []).filter(name =>
      variants.every(variant => Array.isArray(variant.required) && variant.required.includes(name)));
    return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false };
  }
  if (schemaObject(value.properties)) {
    return {
      ...value,
      properties: Object.fromEntries(Object.entries(value.properties).map(([name, child]) =>
        [name, schemaObject(child) ? llamaCompatibleSchema(child) : child]))
    };
  }
  return value;
}

function localResult(result: ToolResult): LocalAgentToolResult {
  const text: string[] = [];
  let unsupported = false;
  for (const part of result.content) {
    if (part.type === 'text') text.push(part.text);
    else unsupported = true;
  }
  if (unsupported) text.push('LOCAL_AGENT_UNSUPPORTED_RESULT: this tool returned non-text content.');
  return {
    content: text.join('\n').trim() || (result.isError ? 'Tool call failed.' : 'Tool call completed.'),
    isError: result.isError === true || unsupported
  };
}

async function registerSurface(
  registrar: ReturnType<typeof createRegistrar>,
  programRuntime?: ToolContext['containedProgramRuntime']
): Promise<void> {
  registerCoreTools(registrar);
  if (programRuntime && !registrar.exposedCaps.command) registerContainedProgramTool(registrar, () => programRuntime);
  registerExpensesTool(registrar);
  registerSkillTools(registrar);
  if (desktopAutomationSupported()) {
    if (process.platform === 'win32') {
      const { registerWindowsDesktopTools } = await import('./mcp/tools-desktop-windows.js');
      registerWindowsDesktopTools(registrar);
    } else {
      const { registerMacOSDesktopTools } = await import('./mcp/tools-desktop-macos.js');
      registerMacOSDesktopTools(registrar);
    }
  }
  registerWorkContextTool(registrar);
}

async function waitForWorker(conversationId: string, workerId: string): Promise<LocalAgentToolResult> {
  const completed = (): LocalAgentToolResult | null => {
    try {
      const row = statusForCaller({ conversationId }).state.agents.find(agent => agent.id === workerId);
      if (!row || !['sleeping', 'finished', 'failed'].includes(row.state) || !row.result) return null;
      return {
        content: row.state === 'failed'
          ? `WORKER_FAILED: ${workerId}: ${row.result}`
          : `WORKER_RESULT (${workerId}): ${row.result}`,
        isError: row.state === 'failed'
      };
    } catch {
      return null;
    }
  };
  const now = completed();
  if (now) return now;
  return new Promise(resolve => {
    let settled = false;
    const finish = (result: LocalAgentToolResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      drop();
      resolve(result);
    };
    const drop = onSwarmChange(() => {
      const result = completed();
      if (result) finish(result);
    });
    const timer = setTimeout(() => finish({
      content: `WORKER_STILL_RUNNING: ${workerId} did not finish within 10 minutes. Its work remains in the broker; do not duplicate it automatically.`,
      isError: false
    }), DELEGATE_TIMEOUT_MS);
  });
}

function parentContext(sessionId: string, conversationId: string | null, contentRoute: ChatProviderRoute,
  appChatPrincipal: LocalAgentExecutionPrincipal): CallContext {
  return {
    startedAt: Date.now(),
    transportKey: null,
    agent: null,
    caller: {
      transportKey: null,
      requestId: null,
      conversationId,
      sessionId,
      localPrincipal: null,
      appChatPrincipal,
      contentRoute
    },
    outcome: null,
    evidence: emptyEvidence()
  };
}

export async function localChatCoreTools(input: {
  getContext: () => ToolContext;
  /** Optional virtual base for relative read-only paths supplied by a harness such as `%eveal`. */
  getRelativeReadRoot?: () => string | null;
  principal: LocalAgentExecutionPrincipal;
  sessionId: string;
  conversationId: string | null;
  /** The provider route this loop sends tool results to; recorded as their recipient. */
  route: ChatProviderRoute;
  /** Direct exposes the normal Core surface; delegate exposes only the worker broker. */
  mode: 'direct' | 'delegate';
}): Promise<LocalAgentTool[]> {
  if (!localAgentExecutionPrincipalIssued(input.principal)) return [];
  const initial = input.getContext();
  const definitions: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> = [];
  const registrar = createRegistrar(null, initial, 'core', (name, config) => {
    if (CHAT_LIFECYCLE_ONLY.has(name)) return;
    // Conversational-only local chat still needs the read-only skill loader so natural-language
    // skill selection behaves like browser/direct chat. It must not gain the ordinary local
    // filesystem/computer surface merely because skills are available.
    if (input.mode === 'delegate' && name !== 'skills') return;
    definitions.push({
      name,
      description: config.description,
      inputSchema: input.route === 'ollama-local' || input.route === 'ollama-remote' || input.route === 'llamacpp-local'
        ? llamaCompatibleSchema({ type: 'object', ...toolSchemaJson(config.inputSchema) })
        : { type: 'object', ...toolSchemaJson(config.inputSchema) }
    });
  });
  await registerSurface(registrar, input.mode === 'direct' ? initial.containedProgramRuntime : undefined);

  if (input.mode === 'delegate') {
    const skillTools = definitions.map(definition => ({
      ...definition,
      invoke: async (args: unknown, presentedPrincipal: LocalAgentExecutionPrincipal) => {
        if (presentedPrincipal.runtimeId !== input.principal.runtimeId || !localAgentExecutionPrincipalIssued(presentedPrincipal)) {
          return { content: 'LOCAL_CHAT_CALLER_REJECTED: this local chat runtime is no longer active.', isError: true };
        }
        const live = createRegistrar(null, input.getContext(), 'core');
        await registerSurface(live);
        return localResult(await live.invokeNested(definition.name, args, parentContext(input.sessionId, input.conversationId, input.route, input.principal)));
      }
    }));
    if (!initial.agentTools || !input.conversationId) return skillTools;
    return [...skillTools, {
      name: 'delegate_worker',
      description: 'Delegate one tool-requiring task to a ParadigmEve worker and wait for that exact worker result. Use this instead of performing filesystem, command, or computer actions yourself.',
      inputSchema: {
        type: 'object',
        properties: {
          task: { type: 'string', minLength: 1, maxLength: 4000 },
          label: { type: 'string', minLength: 1, maxLength: 60 },
          model: { type: 'string', minLength: 1, maxLength: 80, description: 'Exact worker model id; omit for app settings.' },
          reasoning_effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh'] },
          scope: { type: 'string', enum: ['project', 'text-only'], description: 'project (default) or text-only (no files).' }
        },
        required: ['task'],
        additionalProperties: false
      },
      invoke: async (args, presentedPrincipal) => {
        if (presentedPrincipal.runtimeId !== input.principal.runtimeId || !localAgentExecutionPrincipalIssued(presentedPrincipal)) {
          return { content: 'LOCAL_CHAT_CALLER_REJECTED: this local chat runtime is no longer active.', isError: true };
        }
        const row = args && typeof args === 'object' ? args as { task?: unknown; label?: unknown; model?: unknown; reasoning_effort?: unknown; scope?: unknown } : {};
        const task = typeof row.task === 'string' ? row.task.trim() : '';
        const label = typeof row.label === 'string' ? row.label.trim() : 'Delegated work';
        const model = typeof row.model === 'string' ? row.model.trim() : undefined;
        const effort = row.reasoning_effort;
        const scope = row.scope;
        if (!task || task.length > 4000 || !label || label.length > 60 || (model !== undefined && (!model || model.length > 80)) ||
            (effort !== undefined && !['low', 'medium', 'high', 'xhigh'].includes(effort as string)) ||
            (scope !== undefined && scope !== 'project' && scope !== 'text-only')) {
          return { content: 'INVALID_ARGUMENTS: delegate_worker requires task (1-4000 chars), optional label (1-60 chars), model (1-80 chars), reasoning_effort (low, medium, high, xhigh) and scope (project, text-only).', isError: true };
        }
        const live = createRegistrar(null, input.getContext(), 'core');
        await registerSurface(live);
        const spawned = await live.invokeNested('agents', {
          action: 'spawn',
          workers: [{ label, task, ...(model ? { model } : {}), ...(effort ? { reasoning_effort: effort } : {}), ...(scope ? { scope } : {}) }]
        }, parentContext(input.sessionId, input.conversationId, input.route, input.principal));
        if (spawned.isError) return localResult(spawned);
        const structured = spawned.structuredContent as { workers?: Array<{ id?: unknown }> } | undefined;
        const workerId = structured?.workers?.[0]?.id;
        if (typeof workerId !== 'string' || !workerId) {
          return { content: 'WORKER_DELEGATION_ERROR: the broker accepted the spawn but returned no worker id.', isError: true };
        }
        return waitForWorker(input.conversationId!, workerId);
      }
    }];
  }

  const normalizeHarnessReadArgs = (name: string, args: unknown): unknown => {
    const base = input.getRelativeReadRoot?.();
    if (!base || !args || typeof args !== 'object') return args;
    const absolute = (value: unknown): unknown => {
      if (typeof value !== 'string' || value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\')) return value;
      return `${base.replace(/\/+$/g, '')}/${value.replace(/^[/\\]+/, '')}`;
    };
    const row = args as Record<string, unknown>;
    if (name === 'read' && Array.isArray(row.paths)) return { ...row, paths: row.paths.map(absolute) };
    if ((name === 'find' || name === 'view_image') && typeof row.path === 'string') return { ...row, path: absolute(row.path) };
    if (name === 'file_action' && (row.op === 'inspect' || row.op === 'read') && typeof row.path === 'string') {
      return { ...row, path: absolute(row.path) };
    }
    return args;
  };

  return definitions.map(definition => ({
    ...definition,
    invoke: async (args, presentedPrincipal) => {
      if (presentedPrincipal !== input.principal || !localAgentExecutionPrincipalIssued(presentedPrincipal)) {
        return { content: 'LOCAL_CHAT_CALLER_REJECTED: this local chat runtime is no longer active.', isError: true };
      }
      const context = input.getContext();
      const live = createRegistrar(null, context, 'core');
      await registerSurface(live, context.containedProgramRuntime);
      if (!localAgentExecutionPrincipalIssued(presentedPrincipal)) return { content: 'LOCAL_CHAT_CALLER_REJECTED', isError: true };
      return localResult(await live.invokeNested(
        definition.name,
        normalizeHarnessReadArgs(definition.name, args),
        parentContext(input.sessionId, input.conversationId, input.route, input.principal)
      ));
    }
  }));
}
