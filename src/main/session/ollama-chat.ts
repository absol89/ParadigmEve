/**
 * Ollama turns for the desktop chat.
 *
 * The composer and outbox stay the single intake: an Ollama turn is an ordinary durable outbox
 * row tagged `provider: 'ollama'`. After it is accepted this driver claims it (the browser and
 * tool transports never do), records the user message through the same receipt path a ChatGPT
 * send uses, and streams the reply into the same session archive. Only the inference transport
 * differs; message ids, attachments, history and the archive are the chat's, not the provider's.
 *
 * A chat that starts here gets a local conversation id (`ollama-…`). It is never opened in a
 * browser; the chat's first ChatGPT turn binds a real ChatGPT conversation to the same session.
 */

import { randomUUID } from 'node:crypto';
import {
  acknowledgeBrowserInput,
  claimLocalInput,
  failBrowserInput,
  isLocalProviderInput,
  listInputs,
  pendingLocalInputs,
  type InputEntry
} from './input.js';
import { appendEvent, createSession, findSessionByConversation, getSession, listAllSessions, setSessionLocalOnly, upsertMessageEvent } from './store.js';
import { assignSessionProject, getSessionProject, projectWorkspace } from '../projects.js';
import { setWorkspaceFor } from '../workspace.js';
import { userTitle } from './title.js';
import { isChatBlocked } from './blocked-chats.js';
import { effectiveCapabilities, getConfig } from '../config.js';
import { logInfo, logWarn } from '../logger.js';
import { remoteOllamaEndpoint, ensureOllamaModel, ollamaModelCapabilities, resolveOllamaEndpoint } from '../ollama-client.js';
import { createLlamaCppAgentModelRuntime, LLAMACPP_ENDPOINT, listLlamaCppModels } from '../llamacpp-client.js';
import { createOllamaAgentModelRuntime } from '../ollama-agent-runtime.js';
import { OPENROUTER_API_BASE, createOpenRouterAgentModelRuntime, openRouterKey, openRouterModelInfo } from '../openrouter-client.js';
import { copilotChatWithIdentity, copilotHealth, copilotRenewalRefusal, listCopilotModels, renewCopilotAuth } from '../copilot-client.js';
import { copilotReadEvealGuide, createCopilotAgentModelRuntime } from '../copilot-agent-runtime.js';
import { bindCopilotConversation, resolveCopilotConversation, stageCopilotSend, unstageCopilotSend, type CopilotSendStage } from '../copilot-conversations.js';
import {
  issueLocalAgentExecutionPrincipal, localAgentExecutionPrincipalIssued, revokeLocalAgentExecutionPrincipal,
  runLocalAgent, type LocalAgentExecutionPrincipal, type LocalAgentMessage, type RunLocalAgentOptions
} from '../local-agent-runtime.js';
import { localChatCoreTools } from '../local-chat-tools.js';
import { runGeminiChatTurn } from '../gemini-orchestrator.js';
import type { ToolContext } from '../mcp/kernel.js';
import { currentCall } from '../mcp/call-context.js';
import type { ContainedProgramAuthority, ContainedProgramToolRuntime } from '../mcp/contained-program-tool.js';
import { goalArmedFor, isGoalDecisionChat } from '../goal.js';
import { archivedTurns, ollamaConversation, ProviderCapabilityError, providerRoute, PROVIDER_ROUTE_LABELS } from './provider-history.js';
import {
  COPILOT_CONVERSATION_PREFIX,
  COPILOT_TURN_PREFIX,
  OLLAMA_CONVERSATION_PREFIX,
  OLLAMA_TURN_PREFIX,
  isDirectProviderConversation,
  type ChatProvider,
  type SessionSummary,
  type StoredText
} from '../../shared/session.js';
import { skillCatalogInstructions } from '../skills.js';
import { injectPinsContext } from '../pins-context.js';
import { expandLocalOpeningContext } from './prompt.js';
import { MAX_CHATGPT_MESSAGE_CHARS } from '../../shared/user-prompt.js';
import path from 'node:path';
import { ensureEvealRunDirectory, EVEAL_SUITE_ROOT, evealSuiteDirectory } from '../eveal-path.js';
import { localModelFetch } from '../local-model-fetch.js';
import type { Root } from '../../shared/types.js';

const MAX_REPLY_INLINE = 256_000;
const SYSTEM_PROMPT_BASE =
  'You are answering one turn of a conversation the user keeps in ParadigmEve. Earlier assistant ' +
  'messages may have been written by ChatGPT or by other models; treat them as this conversation\'s own history. ';

const evealRunRoots = new Map<string, Root>();

/** CopilotEve carries JSON decisions in text. Send a bounded, useful subset of
 * the normal Core catalog; execution still uses the original Core validators. */
const COPILOT_TOOL_NAMES = new Set([
  'work_context', 'read', 'find', 'view_image', 'apply_patch',
  'exec_command', 'write_stdin', 'run_program', 'update_plan', 'file_action', 'video', 'pins',
  'session', 'skills'
]);

function chatToolContext(sessionId?: string): ToolContext {
  const config = getConfig();
  const evealRoot = sessionId ? evealRunRoots.get(sessionId) : null;
  const program = sessionId ? active.get(sessionId)?.program : undefined;
  return {
    ...(program?.live() ? { containedProgramRuntime: program.runtime } : {}),
    roots: evealRoot ? [...config.roots, evealRoot] : config.roots,
    caps: effectiveCapabilities(config),
    readOnly: config.readOnly,
    privacyScreenshots: config.ui.privacyScreenshots,
    sessionTools: config.sessions.record,
    agentTools: config.multiAgent.enabled,
    exposedFinishTool: false
  };
}

async function chatSystemPrompt(direct: boolean, skillsAvailable: boolean): Promise<string> {
  const config = getConfig();
  const base = SYSTEM_PROMPT_BASE + (direct
    ? 'Use the available ParadigmEve tools whenever they are useful. Tool results are authoritative; never invent a result. Answer the newest user message when the requested work is complete.'
    : 'You do not have direct filesystem/computer tools. When the request needs tool execution, use delegate_worker and wait for its result. Do not pretend you performed delegated work yourself.');
  if (!skillsAvailable) return base;
  const catalog = await skillCatalogInstructions({ platform: process.platform, capabilities: effectiveCapabilities(config) }).catch(() => '');
  return catalog ? `${base}\n\n${catalog}` : base;
}

/** The Thread context each local chat's opening message activated, so later turns keep the same one. */
const openings = new Map<string, string>();

/**
 * What the opening message's `%Thread` / `#Quilt` references activate, as ChatGPT gets it in its
 * opening message. Local chats are rebuilt from the archive every turn and long ones are trimmed
 * from the oldest message, so the context rides in the system prompt instead of the first turn.
 */
async function openingContext(sessionId: string, entry: InputEntry, route: ReturnType<typeof providerRoute>, toolNames: readonly string[]): Promise<string> {
  // Cache only activation, never route-specific expansion (which may contain native paths).
  let activated = openings.get(sessionId);
  if (activated === undefined) {
    const opening = (await archivedTurns(sessionId)).find((turn) => turn.role === 'user');
    if (!opening?.text.trim()) return '';
    const quiltId = opening.contextQuiltId ?? (opening.inputId === entry.id ? entry.contextQuiltId : undefined);
    try {
      const injected = await injectPinsContext(opening.text, { maxChars: MAX_CHATGPT_MESSAGE_CHARS, maxBytes: Infinity },
        quiltId ? { quiltId } : {});
      activated = injected === opening.text ? '' : injected;
      openings.set(sessionId, activated);
    } catch (error) {
      logWarn(`session ${sessionId}: opening Thread context unavailable: ${(error as Error).message}`);
      return '';
    }
  }
  // A remote turn must not inherit the previous local turn's extra filesystem root either.
  evealRunRoots.delete(sessionId);
  // Only a model on this computer may see a native path: it names the user's account.
  const onThisComputer = route === 'ollama-local' || route === 'llamacpp-local';
  let expanded = !activated ? '' : await expandLocalOpeningContext(activated, {
    inline: true,
    fileTools: toolNames.includes('read'),
    nativePath: onThisComputer
  });
  if (toolNames.includes('read') && expanded.includes('# EVE-Al suite') && (onThisComputer || route === 'copilot')) {
    const session = await getSession(sessionId);
    const run = session ? await ensureEvealRunDirectory(sessionId, session.startedAt) : null;
    if (run) {
      evealRunRoots.set(sessionId, run.root);
      expanded += [
        '',
        '# This EVE-Al run output',
        `ParadigmEve already created this session's unique output folder: ${run.virtual}`,
        ...(onThisComputer ? [`Native path: ${run.native}`] : []),
        'Use that exact folder for every run artifact. Do not ask the user to create, choose or confirm another output path.',
        `Run every command with workdir ${run.virtual}; in a command, ${run.virtual} also means that folder. Never use the suite or another ParadigmEve folder as workdir: both are protected and the command is refused.`,
        onThisComputer
          ? `To copy a suite folder into the run with a command, read it by its native path from there, for example, for the probe kit: New-Item -ItemType Directory probe; Copy-Item -Recurse '${path.join(evealSuiteDirectory(), 'fixtures', 'probe-kit')}' '${path.join('probe', 'work')}'`
          : `To copy a suite folder into the run with a command, name it by its suite path; ParadigmEve resolves it. For example, for the probe kit: New-Item -ItemType Directory probe; Copy-Item -Recurse /${EVEAL_SUITE_ROOT}/fixtures/probe-kit probe/work`,
        'When EVEAL.md links to a relative suite path such as `tasks/pitfalls.md`, read it relative to `/paradigmeve-eveal`.'
      ].join('\n');
    }
  }
  return !activated ? '' : [
    '# Context ParadigmEve activated when this chat opened',
    'The opening message referenced a Thread or Quilt. ParadigmEve\'s context for it follows and ends with that opening message. Follow it for this chat; the newest user message stays authoritative.',
    expanded
  ].join('\n\n');
}

interface ChatProgram {
  principal: LocalAgentExecutionPrincipal;
  conversationId: string;
  route: ReturnType<typeof providerRoute>;
  model: string;
  runtime: ContainedProgramToolRuntime;
  authority: ContainedProgramAuthority;
  live(): boolean;
}
interface LocalTurn { turnId: string; controller: AbortController; program?: ChatProgram }
const active = new Map<string, LocalTurn>();
/** One queue per chat (fresh chats queue by input id): turns in one chat never overlap. */
const chains = new Map<string, Promise<unknown>>();
let changed: () => void = () => undefined;


/** The running Ollama turn in this session, if any. */
export function localTurnFor(sessionId: string): string | null {
  return active.get(sessionId)?.turnId ?? null;
}

export function currentChatProgramAuthority(): ContainedProgramAuthority | null {
  const context = currentCall();
  const caller = context?.caller;
  if (!caller?.sessionId || !caller.appChatPrincipal || caller.localPrincipal || caller.requestId !== null ||
      caller.transportKey !== null || caller.attributionSource || caller.providerSessionAnchor ||
      context?.agent?.startsWith('worker-')) return null;
  const program = active.get(caller.sessionId)?.program;
  return program && program.principal === caller.appChatPrincipal && program.conversationId === caller.conversationId &&
    program.route === caller.contentRoute && program.live() ? program.authority : null;
}

function runChatAgent(turn: LocalTurn, options: RunLocalAgentOptions) {
  const program = turn.program;
  if (!program) return runLocalAgent(options);
  return runLocalAgent({ ...options, runtime: {
    async complete(request) {
      const sendsOutput = request.messages.some(message =>
        message.role === 'tool' && message.name === 'run_program' && !message.isError);
      if (sendsOutput && (options.principal !== program.principal || request.model !== program.model ||
          !await program.authority.appTurn!.revalidate())) {
        throw new ProviderCapabilityError('Program output withheld because the chat changed. Do not repeat the operation.');
      }
      return options.runtime.complete(request);
    }
  } });
}

/** Stops exactly this running Ollama turn. The partial reply stays in the archive. */
export function stopLocalTurn(sessionId: string, turnId: string): boolean {
  const turn = active.get(sessionId);
  if (!turn || turn.turnId !== turnId) return false;
  turn.controller.abort(new Error('stopped'));
  return true;
}

export function stopAllLocalTurns(): Promise<void> {
  for (const turn of active.values()) turn.controller.abort(new Error('stopped'));
  return Promise.allSettled([...chains.values()]).then(() => undefined);
}

function stored(text: string): StoredText {
  if (text.length <= MAX_REPLY_INLINE) return { text, truncated: false, chars: text.length };
  return { text: `${text.slice(0, MAX_REPLY_INLINE)}\n…[${text.length - MAX_REPLY_INLINE} more characters not stored]`, truncated: true, chars: text.length };
}

async function sessionFor(entry: InputEntry, conversationId: string, provider: ChatProvider): Promise<string> {
  if (entry.sessionId) return entry.sessionId;
  const existing = await findSessionByConversation(conversationId, { requireUnique: true });
  if (existing) return existing.id;
  const created = await createSession({
    conversationId,
    title: userTitle(entry.text, entry.text),
    titleSource: 'fallback',
    origin: { kind: 'desktop', fromSessionId: null, agentId: null, task: '' },
    provider
  });
  if (entry.projectId) await assignSessionProject(created.id, entry.projectId);
  if (entry.localOnly) await setSessionLocalOnly(created.id, true);
  return created.id;
}

/** Claims, records and answers one accepted Ollama row. Rows are handled one at a time. */
export function deliverLocalInput(entry: InputEntry): Promise<void> {
  const key = entry.sessionId ?? entry.id;
  const next = (chains.get(key) ?? Promise.resolve()).then(() => run(entry));
  const settled = next.catch(() => undefined);
  chains.set(key, settled);
  void settled.then(() => { if (chains.get(key) === settled) chains.delete(key); });
  return next;
}

async function run(entry: InputEntry): Promise<void> {
  if (!isLocalProviderInput(entry) || !entry.model) return;
  const ownerName = entry.provider === 'copilot' ? 'copilot-gateway' : 'ollama-local';
  const prefix = entry.provider === 'copilot' ? COPILOT_CONVERSATION_PREFIX : OLLAMA_CONVERSATION_PREFIX;
  const provider: ChatProvider = {
    id: entry.provider === 'openrouter' ? 'openrouter'
      : entry.provider === 'llamacpp' ? 'llamacpp'
        : entry.provider === 'copilot' ? 'copilot'
          : entry.provider === 'gemini' ? 'gemini'
            : 'ollama',
    model: entry.model,
    ...(entry.provider === 'copilot' ? { transport: entry.copilotTransport ?? 'gateway' as const } : {}),
    ...(entry.provider === 'gemini' && entry.reasoningEffort ? { reasoningEffort: entry.reasoningEffort } : {}),
    ...(entry.provider === 'ollama' && entry.ollamaEndpoint ? { ollamaEndpoint: entry.ollamaEndpoint } : {}),
    ...(entry.provider === 'ollama' && entry.ollamaThink !== undefined ? { think: entry.ollamaThink } : {}),
    ...(entry.provider === 'ollama' && entry.ollamaNumCtx !== undefined ? { numCtx: entry.ollamaNumCtx } : {})
  };
  if (!getConfig().sessions.record) {
    // Without the archive there is no history to give the model, and no place for its reply.
    await claimAndFail(entry, provider.id === 'copilot'
      ? 'Copilot chats need session recording. Turn recording on in Settings and send again.'
      : 'Ollama chats need session recording. Turn recording on in Settings and send again.');
    return;
  }
  const owner = entry.sessionId ? await getSession(entry.sessionId) : null;
  if (entry.sessionId && !owner?.conversationId) {
    await claimAndFail(entry, 'This chat has no conversation to continue. Start a new chat.');
    return;
  }
  const conversationId = owner?.conversationId ??
    (entry.state === 'browser' && entry.owner === ownerName && entry.conversationId ? entry.conversationId : prefix + randomUUID());
  const claimed = await claimLocalInput(entry.id, ownerName, conversationId);
  if (!claimed) return;

  let sessionId: string;
  try {
    sessionId = await sessionFor(claimed, conversationId, provider);
    const messageId = (provider.id === 'copilot' ? 'copilot-user:' : 'ollama-user:') + claimed.id;
    if (!await acknowledgeBrowserInput(claimed.id, ownerName, conversationId, messageId)) {
      throw new Error('The message could not be recorded in this chat.');
    }
  } catch (error) {
    await failBrowserInput(claimed.id, ownerName, (error as Error).message);
    changed();
    return;
  }
  changed();
  await answer(sessionId, claimed, provider);
}

async function claimAndFail(entry: InputEntry, reason: string): Promise<void> {
  const copilot = entry.provider === 'copilot';
  const conversationId = entry.conversationId ?? (copilot ? COPILOT_CONVERSATION_PREFIX : OLLAMA_CONVERSATION_PREFIX) + randomUUID();
  const owner = copilot ? 'copilot-gateway' : 'ollama-local';
  if (await claimLocalInput(entry.id, owner, conversationId)) await failBrowserInput(entry.id, owner, reason);
  changed();
}

export function businessWorkerRefusal(): string | null {
  const config = getConfig();
  const multi = config.multiAgent;
  const runtime = multi.workerRuntime === 'api' ? multi.experimentalApiWorkers?.provider : multi.workerRuntime;
  const model = multi.experimentalApiWorkers?.provider === runtime ? multi.experimentalApiWorkers?.model?.trim() ?? '' : '';
  const endpoint = resolveOllamaEndpoint(config.agentRuntime.ollama.endpoint);
  if (runtime === 'ollama' && model && endpoint && providerRoute({ id: 'ollama', model }, endpoint) === 'ollama-local') return null;
  if (runtime === 'llamacpp' && model) return null;
  return 'COPILOT_BUSINESS_LOCAL_WORKERS_ONLY: a work Microsoft Copilot account may start only workers that run on this computer ' +
    '(Ollama with a local model, or llama.cpp). Cloud workers such as Gemini, ChatGPT or OpenRouter are not available to it; ' +
    'connect other services through your IT department. No worker was created.';
}

async function attachedGrant(projectId: string, roots: readonly Root[]) {
  const project = await projectWorkspace(projectId).catch(() => null);
  if (!project) return null;
  const grants = roots.filter(root => project.virtual === '/' + root.name &&
    path.relative(root.path, project.real) === '');
  return grants.length === 1 ? grants[0] : null;
}

const providerName = (provider: ChatProvider): string => provider.id === 'openrouter' ? 'OpenRouter'
  : provider.id === 'llamacpp' ? 'llama.cpp'
    : provider.id === 'copilot' ? 'Microsoft Copilot'
      : provider.id === 'gemini' ? 'Gemini'
        : 'Ollama';

async function issueChatPrincipal(
  sessionId: string, entry: InputEntry, provider: ChatProvider, turn: LocalTurn,
  backend: LocalAgentExecutionPrincipal['backend'], endpoint: string, offerPrograms: boolean
): Promise<LocalAgentExecutionPrincipal> {
  const conversationId = entry.conversationId;
  const route = providerRoute(provider, endpoint);
  if (!conversationId || entry.provider !== provider.id || entry.model !== provider.model ||
      (entry.sessionId && entry.sessionId !== sessionId)) throw new Error('CHAT_INPUT_CHANGED');
  const lookup = () => findSessionByConversation(conversationId, { requireUnique: true });
  const matches = (session: SessionSummary | null) => !!session && session.id === sessionId &&
    session.conversationId === conversationId && session.activeTurnId === turn.turnId &&
    session.provider?.id === provider.id && session.provider.model === provider.model &&
    session.provider.ollamaEndpoint === provider.ollamaEndpoint &&
    (provider.id !== 'copilot' || (session.provider.transport ?? 'gateway') === provider.transport) &&
    providerRoute(session.provider) === route &&
    (!session.localOnly || route === 'ollama-local' || route === 'llamacpp-local') &&
    active.get(sessionId) === turn && !turn.controller.signal.aborted && getConfig().sessions.record;
  const recordedInputMatches = async () => {
    const user = (await archivedTurns(sessionId, { fullText: false })).findLast(row => row.role === 'user');
    return user?.inputId === entry.id && user.model === provider.model && user.route === route;
  };
  const session = await lookup();
  if (!session || !matches(session) || !await recordedInputMatches()) {
    throw new Error('CHAT_TURN_NOT_RECORDED: the current recorded input and provider could not be verified.');
  }

  const config = getConfig();
  const projectId = session.projectId;
  const eligible = () => offerPrograms && getConfig() === config && config.containedProgramsEnabled === true &&
    !config.readOnly && config.sessions.record && !isChatBlocked(conversationId) && isDirectProviderConversation(conversationId) && session.origin?.kind === 'desktop' &&
    (entry.purpose === undefined || entry.purpose === 'user') && !entry.finishOwner && !entry.objective &&
    (!entry.automation || entry.automation === 'off') && !goalArmedFor(conversationId) && !isGoalDecisionChat(conversationId) &&
    provider.model === provider.model.trim() && providerRoute(provider) === route &&
    (route === 'copilot' && provider.transport === 'gateway' || route === 'llamacpp-local' ||
     route === 'openrouter' && config.agentRuntime.ollama.chatDirectTools !== false ||
     route === 'ollama-local' && config.agentRuntime.ollama.chatDirectTools !== false && resolveOllamaEndpoint() === endpoint);
  const candidate = projectId && eligible() ? (await import('../connection.js')).getContainedProgramRuntime() : null;
  const runtime = candidate?.mode?.() === 'contained' ? candidate : null;
  const root = runtime && projectId ? await attachedGrant(projectId, config.roots) : null;
  if (projectId && !matches(await lookup())) throw new Error('CHAT_TURN_CHANGED');
  const principal = Object.freeze(issueLocalAgentExecutionPrincipal({ backend, runId: `chat:${sessionId}`, agentId: turn.turnId }));
  if (runtime && root && projectId && eligible()) {
    const live = () => active.get(sessionId) === turn && !turn.controller.signal.aborted &&
      turn.program?.principal === principal && localAgentExecutionPrincipalIssued(principal) && eligible();
    const revalidate = async () => {
      if (!live() || await attachedGrant(projectId, config.roots) !== root) return false;
      const current = await lookup();
      return !!current && current.projectId === projectId && current.origin?.kind === 'desktop' &&
        matches(current) && await recordedInputMatches() && live();
    };
    turn.program = {
      principal, conversationId, route, model: provider.model, runtime, live,
      authority: {
        generation: config, roots: [root], owner: { sessionId, runId: turn.turnId, workerId: null },
        appTurn: { signal: turn.controller.signal, outputRecipient: `${PROVIDER_ROUTE_LABELS[route]} (${provider.model})`, revalidate }
      }
    };
  }
  return principal;
}

async function answer(sessionId: string, entry: InputEntry, provider: ChatProvider): Promise<void> {
  const turnId = (provider.id === 'copilot' ? COPILOT_TURN_PREFIX : OLLAMA_TURN_PREFIX) + entry.id;
  const controller = new AbortController();
  const turn: LocalTurn = { turnId, controller };
  active.set(sessionId, turn);
  const startedAt = Date.now();
  const messageId = (provider.id === 'copilot' ? 'copilot-reply:' : 'ollama-reply:') + entry.id;
  let reply = '';
  let written = '';
  let pending: Promise<unknown> = Promise.resolve();
  const write = (state: 'streaming' | 'final') => {
    const text = reply;
    const operation = pending.then(async () => {
      await upsertMessageEvent(sessionId, {
        time: startedAt,
        source: 'app',
        kind: 'assistant_message',
        turnId,
        messageId,
        provider,
        message: stored(text),
        state,
        final: state === 'final'
      });
      written = text;
    });
    pending = operation.catch((error: Error) => logWarn(`session ${sessionId}: ${providerName(provider)} reply write failed: ${error.message}`));
    return operation;
  };
  try {
    const detail = provider.id === 'gemini' && provider.reasoningEffort
      ? `${providerName(provider)} · ${provider.model} · ${provider.reasoningEffort}`
      : `${providerName(provider)} · ${provider.model}`;
    await appendEvent(sessionId, { time: startedAt, source: 'app', kind: 'turn_start', turnId, detail });
    changed();
    if (provider.id === 'copilot') {
      let health = await copilotHealth();
      // /health reports whether the *cached access token* is fresh, not whether an older
      // account can refresh itself. Preserve that gateway-owned recovery path for known
      // accounts; refuse only a completely unknown, unsigned-in installation promptly.
      if (!health.authenticated && health.accountType === 'unknown') {
        throw new ProviderCapabilityError('Microsoft Copilot gateway has no known signed-in account. Authorize the local Copilot gateway, then send again.');
      }
      // Renew an expired token here, before anything is staged or sent: a sign-in Microsoft
      // will not renew silently is then a plain refusal and never an uncertain send.
      if (!health.authenticated) {
        const renewal = await renewCopilotAuth();
        if (renewal.state !== 'ready') throw new ProviderCapabilityError(copilotRenewalRefusal(renewal.state));
        health = renewal.health;
      }
      const models = await listCopilotModels();
      if (!models.some((row) => row.id === provider.model)) {
        throw new ProviderCapabilityError('This Microsoft Copilot model is not available from the local gateway. Open Copilot, refresh the model list, and choose one of the advertised models.');
      }
      if (!health.accountFingerprint) {
        throw new ProviderCapabilityError('COPILOT_IDENTITY_UNVERIFIED: the gateway did not prove which Microsoft account owns this chat. Update the Copilot gateway before continuing.');
      }
      const turns = await archivedTurns(sessionId);
      const currentUser = [...turns].reverse().find((turn) => turn.role === 'user');
      if (!currentUser) throw new ProviderCapabilityError('This Copilot chat has no user message to answer.');
      if (currentUser.images.length || currentUser.files.length) {
        throw new ProviderCapabilityError('Microsoft Copilot gateway text chat cannot receive Eve attachments yet. The files stay in this chat; remove them or use ChatGPT/Ollama for this turn.');
      }
      const session = await getSession(sessionId);
      const eveConversationId = session?.conversationId;
      if (!eveConversationId) throw new ProviderCapabilityError('This Copilot chat has no durable Eve conversation identity.');
      // Existing C11 chats cannot be joined safely: those builds discarded every
      // Microsoft id. Never claim that a fresh upstream chat continues an old one.
      const legacyCopilotTurn = turns.some(turn => turn.role === 'assistant' && turn.route === 'copilot');
      // The gateway itself has no function calling. Eve owns the tool catalog,
      // execution principal and finite call/turn loop; Copilot only chooses a
      // validated structured request and receives the verified result.
      const principal = await issueChatPrincipal(sessionId, entry, provider, turn,
        'custom', 'http://127.0.0.1:8000', true);
      try {
        let readEvealGuide = false;
        const tools = (await localChatCoreTools({
          getContext: () => chatToolContext(sessionId),
          getRelativeReadRoot: () => evealRunRoots.has(sessionId) ? '/paradigmeve-eveal' : null,
          principal,
          sessionId,
          conversationId: entry.conversationId,
          route: 'copilot',
          mode: 'direct'
        })).filter(tool => COPILOT_TOOL_NAMES.has(tool.name) ||
          (tool.name === 'agents' && (health.accountType === 'consumer' || health.accountType === 'organization'))).map(tool =>
          tool.name === 'agents' && health.accountType === 'organization' ? {
            ...tool,
            invoke: async (args: unknown, toolPrincipal: typeof principal) => {
              const refusal = (args as { action?: unknown } | null)?.action === 'spawn' ? businessWorkerRefusal() : null;
              return refusal ? { content: refusal, isError: true } : tool.invoke(args, toolPrincipal);
            }
          } : tool.name !== 'read' ? tool : {
            ...tool,
            invoke: async (args: unknown, toolPrincipal: typeof principal) => {
              const result = await tool.invoke(args, toolPrincipal);
              if (copilotReadEvealGuide(args, result)) readEvealGuide = true;
              return result;
            }
          });
        const opening = await openingContext(sessionId, entry, 'copilot', tools.map(tool => tool.name));
        const system = await chatSystemPrompt(true, true);
        const { upstreamId, sentThroughInputId, accountFingerprint } = await resolveCopilotConversation(
          sessionId, eveConversationId, health.accountFingerprint, session.chatIds, !legacyCopilotTurn,
          health.accountFingerprintAliases
        ).catch(error => { throw new ProviderCapabilityError((error as Error).message); });
        // Once Microsoft owns the thread, do not re-send every previously delivered
        // user/assistant message. The ledger's dispatch boundary decides what it has
        // seen: a turn proven never dispatched stays in the delta, and an attempted
        // or ambiguous one is never replayed. Chats from before that boundary fall
        // back to the newest turn archived under the Copilot route.
        const boundary = sentThroughInputId ? turns.findIndex(turn => turn.role === 'user' && turn.inputId === sentThroughInputId) : -1;
        const toSend = !upstreamId ? turns
          : boundary >= 0 ? turns.slice(boundary + 1).filter(turn => turn.role === 'user' || turn.route !== 'copilot')
            : turns.slice(turns.slice(0, -1).findLastIndex(turn => turn.route === 'copilot') + 1);
        if (!toSend.includes(currentUser)) throw new ProviderCapabilityError('COPILOT_UPSTREAM_UNCERTAIN: this message may already have reached Microsoft. Send a new message to continue; it was not replayed.');
        let sendStage: CopilotSendStage | null = null;
        const messages: LocalAgentMessage[] = [
          { role: 'system', content: opening ? `${system}\n\n${opening}` : system },
          ...toSend.map(turn => ({ role: turn.role, content: turn.text } as LocalAgentMessage))
        ];
        const result = await runChatAgent(turn, {
          backend: 'custom',
          principal,
          endpoint: 'http://127.0.0.1:8000',
          model: provider.model,
          system: '',
          task: '',
          initialMessages: messages,
          tools,
          runtime: createCopilotAgentModelRuntime(undefined, {
            conversationId: upstreamId,
            accountFingerprint,
            ...(opening.includes('# EVE-Al suite') && !turns.some(turn => turn.role === 'assistant') &&
              tools.some(tool => tool.name === 'read')
              ? { requiredFirstRead: '/paradigmeve-eveal/EVEAL.md' as const } : {}),
            send: copilotChatWithIdentity,
            commit: (requested, returned) =>
              bindCopilotConversation(sessionId, eveConversationId, accountFingerprint, requested, returned),
            stage: async () => {
              sendStage = await stageCopilotSend(sessionId, eveConversationId, accountFingerprint, entry.id);
            },
            unstage: () => unstageCopilotSend(sessionId, eveConversationId, accountFingerprint, sendStage!)
          }),
          signal: controller.signal,
          allowNoTools: true
        });
        if (opening.includes('# EVE-Al suite') && !turns.some(turn => turn.role === 'assistant') &&
            !readEvealGuide) {
          throw new ProviderCapabilityError('Copilot did not successfully read EVEAL.md through Eve. EVE-Al was not started or completed; try again when tool calling is available.');
        }
        reply = result.final;
        logInfo(`session ${sessionId}: Copilot used ${result.toolCalls} verified Eve tool call(s)`);
      } finally {
        revokeLocalAgentExecutionPrincipal(principal);
      }
      if (!reply.trim()) throw new Error(provider.model + ' returned an empty reply.');
      await write('final');
      await appendEvent(sessionId, { time: Date.now(), source: 'app', kind: 'turn_end', turnId, outcome: 'completed' });
      logInfo('session ' + sessionId + ': Microsoft Copilot ' + provider.model + ' answered input ' + entry.id + ' in ' + (Date.now() - startedAt) + ' ms');
      return;
    }
    if (provider.id === 'gemini') {
      reply = await answerWithGemini(sessionId, turnId, provider, controller.signal, (chunk) => {
        reply += chunk;
        void write('streaming');
      });
      if (!reply.trim()) throw new Error('Gemini returned an empty reply.');
      await write('final');
      await appendEvent(sessionId, { time: Date.now(), source: 'app', kind: 'turn_end', turnId, outcome: 'completed' });
      logInfo(`session ${sessionId}: Gemini orchestrator answered input ${entry.id} in ${Date.now() - startedAt} ms`);
      return;
    }
    const settings = getConfig().agentRuntime.ollama;
    if (provider.id === 'ollama' && (!resolveOllamaEndpoint(settings.endpoint) || entry.ollamaEndpoint !== remoteOllamaEndpoint())) {
      throw new ProviderCapabilityError('Ollama endpoint changed or invalid. Select the model again.');
    }
    // OpenRouter: the key Settings stores for Goal, its catalog for image and tool support.
    const routerKey = provider.id === 'openrouter' ? (await openRouterKey())?.trim() || null : null;
    if (provider.id === 'openrouter' && !routerKey) {
      throw new ProviderCapabilityError('OpenRouter needs an API key. Add it in Settings → Agents & automation → API provider, then send again.');
    }
    let vision: boolean | null;
    let toolsSupported = true;
    let programToolsSupported = provider.id !== 'openrouter';
    if (provider.id === 'openrouter') {
      const info = await openRouterModelInfo(provider.model);
      vision = info ? info.vision : null;
      toolsSupported = info ? info.tools : true;
      programToolsSupported = info?.id === provider.model && info.tools === true;
    } else if (provider.id === 'llamacpp') {
      const available = await listLlamaCppModels();
      if (!available.some((row) => row.id === provider.model)) {
        throw new ProviderCapabilityError('This model is not loaded in llama.cpp. Start llama-server with the GGUF, refresh the model picker, and select its advertised id.');
      }
      // Text-only until the local server proves an image-capable model/transport.
      vision = false;
    } else {
      await ensureOllamaModel(provider.model);
      const capabilities = await ollamaModelCapabilities(provider.model);
      vision = capabilities ? capabilities.includes('vision') : null;
    }
    const direct = provider.id === 'llamacpp' || settings.chatDirectTools !== false;
    const backend = provider.id === 'llamacpp' ? 'llamacpp' as const : 'ollama' as const;
    const endpoint = provider.id === 'openrouter' ? OPENROUTER_API_BASE
      : provider.id === 'llamacpp' ? LLAMACPP_ENDPOINT : resolveOllamaEndpoint(settings.endpoint) ?? settings.endpoint;
    const principal = await issueChatPrincipal(sessionId, entry, provider, turn, backend, endpoint,
      direct && programToolsSupported);
    try {
      const tools = !toolsSupported ? [] : await localChatCoreTools({
        getContext: () => chatToolContext(sessionId),
        getRelativeReadRoot: () => evealRunRoots.has(sessionId) ? '/paradigmeve-eveal' : null,
        principal,
        sessionId,
        conversationId: entry.conversationId,
        route: providerRoute(provider, endpoint),
        mode: direct ? 'direct' : 'delegate'
      });
      const opening = await openingContext(sessionId, entry, providerRoute(provider, endpoint), tools.map((tool) => tool.name));
      const threads = [...opening.matchAll(/^# Eve Thread prompt · (.{1,60})$/gmu)].map((match) => match[1]).slice(0, 8);
      logInfo(`session ${sessionId}: ${providerName(provider)} opening context ${threads.length ? `activates ${threads.join(', ')}` : 'activates no Thread'} (${opening.length} chars, ${tools.length} tools)`);
      const system = await chatSystemPrompt(direct, toolsSupported);
      const messages = await ollamaConversation(sessionId, vision, opening ? `${system}\n\n${opening}` : system);
      const result = await runChatAgent(turn, {
        backend,
        principal,
        endpoint,
        model: provider.model,
        system: '',
        task: '',
        initialMessages: messages as LocalAgentMessage[],
        tools,
        // The daemon on this computer gets its native API, the only one that takes a context window.
        runtime: provider.id === 'llamacpp' ? createLlamaCppAgentModelRuntime(localModelFetch)
          : routerKey ? createOpenRouterAgentModelRuntime(routerKey)
          : createOllamaAgentModelRuntime(localModelFetch, {
            native: ['ollama-local', 'ollama-remote'].includes(providerRoute(provider, endpoint)),
            think: provider.think,
            numCtx: provider.numCtx
          }),
        signal: controller.signal,
        allowNoTools: true
      });
      reply = result.final;
      logInfo(`session ${sessionId}: ${providerName(provider)} ${provider.model} local-agent turn used ${result.toolCalls} tool call(s)`);
    } finally {
      revokeLocalAgentExecutionPrincipal(principal);
    }
    if (!reply.trim()) throw new Error(`${provider.model} returned an empty reply.`);
    await write('final');
    await appendEvent(sessionId, { time: Date.now(), source: 'app', kind: 'turn_end', turnId, outcome: 'completed' });
    logInfo(`session ${sessionId}: ${providerName(provider)} ${provider.model} answered input ${entry.id} in ${Date.now() - startedAt} ms`);
  } catch (error) {
    const stopped = controller.signal.aborted;
    await pending;
    if (reply && reply !== written) await write('streaming').catch(() => undefined);
    if (!stopped) {
      const reason = error instanceof ProviderCapabilityError ? error.message : `${providerName(provider)} (${provider.model}) failed: ${(error as Error).message}`;
      await appendEvent(sessionId, { time: Date.now(), source: 'app', kind: 'chat_error', message: { text: reason, truncated: false, chars: reason.length } })
        .catch(() => undefined);
      logWarn(`session ${sessionId}: ${reason}`);
    }
    await appendEvent(sessionId, { time: Date.now(), source: 'app', kind: 'turn_end', turnId, outcome: stopped ? 'stopped' : 'failed' })
      .catch(() => undefined);
  } finally {
    if (active.get(sessionId)?.controller === controller) active.delete(sessionId);
    changed();
  }
}

async function answerWithGemini(sessionId: string, turnId: string, provider: ChatProvider, signal: AbortSignal, onText: (chunk: string) => void): Promise<string> {
  const turns = await archivedTurns(sessionId);
  const currentUser = [...turns].reverse().find((turn) => turn.role === 'user');
  if (!currentUser) throw new ProviderCapabilityError('This Gemini chat has no user message to answer.');
  if (currentUser.images.length || currentUser.files.length) {
    throw new ProviderCapabilityError('The Gemini chat cannot receive Eve attachments yet. The files stay in this chat; remove them or use another provider for this turn.');
  }
  const conversationId = (await getSession(sessionId))?.conversationId ?? null;
  if (!conversationId) throw new ProviderCapabilityError('This Gemini chat has no durable Eve conversation identity.');
  if (!getConfig().agentRuntime.antigravity?.executablePath.trim()) {
    throw new ProviderCapabilityError('Gemini needs the official Antigravity CLI. Set its full path under Settings → Agents & automation, then send again.');
  }
  const project = await getSessionProject(sessionId);
  if (project) setWorkspaceFor(`chat:${conversationId}`, project);
  const principal = issueLocalAgentExecutionPrincipal({ backend: 'antigravity', runId: `chat:${sessionId}`, agentId: turnId });
  try {
    const delegateTools = await localChatCoreTools({
      getContext: () => chatToolContext(sessionId), principal, sessionId, conversationId, route: 'gemini-acp', mode: 'delegate'
    });
    const system = SYSTEM_PROMPT_BASE +
      'You are Gemini running inside ParadigmEve. You may read files in your working directory, but you do not edit files or run commands yourself. ' +
      'When the request needs files changed, commands run or anything verified, call the delegate_worker tool of the paradigmeve MCP server with one clear task and wait for its result. ' +
      'Report only what the worker actually did; never claim work you did not see completed.';
    const history = turns.filter(turn => turn.text.trim()).map(turn => ({ role: turn.role, text: turn.text }));
    const requestedModel = provider.model && provider.model !== 'default' ? provider.model : null;
    return await runGeminiChatTurn({
      sessionId,
      conversationId,
      model: requestedModel,
      reasoningEffort: provider.reasoningEffort ?? null,
      history,
      system,
      principal,
      delegateTools,
      signal,
      onText
    });
  } catch (error) {
    const message = (error as Error).message;
    const diagnostic = (error as { acpDiagnostic?: unknown }).acpDiagnostic;
    if (typeof diagnostic === 'string') logWarn(`session ${sessionId}: Gemini ACP ${message} ${diagnostic}`);
    if (/^(ANTIGRAVITY|GEMINI)_[A-Z0-9_]+$/.test(message)) throw new ProviderCapabilityError(`Gemini stopped: ${message}. Nothing was retried.`);
    throw error;
  } finally {
    revokeLocalAgentExecutionPrincipal(principal);
  }
}

/**
 * Starts the driver. Replays accepted rows that were owed a turn before a restart, and closes
 * any Ollama turn a restart interrupted (its in-process stream cannot be resumed).
 */
export async function startOllamaChatDriver(onChange: () => void): Promise<void> {
  changed = onChange;
  try {
    for (const session of await listAllSessions()) {
      const activeTurnId = session.activeTurnId;
      const localTurn = !!activeTurnId && (activeTurnId.startsWith(OLLAMA_TURN_PREFIX) || activeTurnId.startsWith(COPILOT_TURN_PREFIX));
      if (!localTurn || active.has(session.id)) continue;
      const copilot = activeTurnId.startsWith(COPILOT_TURN_PREFIX);
      const note = copilot
        ? 'ParadigmEve restarted while Microsoft Copilot was answering. The partial reply is kept; send again to continue.'
        : 'ParadigmEve restarted while Ollama was answering. The partial reply is kept; send again to continue.';
      await appendEvent(session.id, { time: Date.now(), source: 'app', kind: 'chat_error', message: { text: note, truncated: false, chars: note.length } });
      await appendEvent(session.id, { time: Date.now(), source: 'app', kind: 'turn_end', turnId: activeTurnId, outcome: 'interrupted' });
    }
  } catch (error) {
    logWarn(`Ollama chat: could not close interrupted turns: ${(error as Error).message}`);
  }
  for (const entry of await pendingLocalInputs()) void deliverLocalInput(entry);
}

/** For callers that only have an id (the IPC send path returns the accepted row). */
export async function deliverLocalInputById(id: string): Promise<void> {
  const entry = (await listInputs()).find((row) => row.id === id);
  if (entry) await deliverLocalInput(entry);
}

export function resetOllamaChatForTests(): void {
  for (const turn of active.values()) turn.controller.abort();
  active.clear();
  chains.clear();
  openings.clear();
  evealRunRoots.clear();
  changed = () => undefined;
}
