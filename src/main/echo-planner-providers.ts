import { app } from 'electron';
import { createHash } from 'node:crypto';
import { DEFAULT_ECHO_PLANNER_SETTINGS, ECHO_PLANNER_LABELS, type EchoPlannerSettings } from '../shared/echo-planner.js';
import { DEFAULT_GEMINI_CHAT_MODEL_ID } from '../shared/gemini-chat-model.js';
import { runAntigravityAcp } from './antigravity-acp.js';
import { antigravityOAuthProfileRoot } from './antigravity-acp-policy.js';
import { verifyOfficialAntigravityExecutable } from './antigravity-cli-integrity.js';
import { createReadyRuns } from './antigravity-ready.js';
import { stageAntigravityRun } from './antigravity-run.js';
import { browserPresent } from './bridge.js';
import { askClaude } from './claude-planner.js';
import { getChatModels } from './chat-models.js';
import { getConfig } from './config.js';
import { copilotChat, copilotHealth, copilotRenewalRefusal, listCopilotModels, renewCopilotAuth } from './copilot-client.js';
import { ensureCopilotGateway } from './copilot-gateway.js';
import { EchoPlannerError, echoPlannerImage, type EchoPlannerPrompt, type EchoPlannerRoute } from './echo-planner.js';
import { goalRequestTimeoutMs } from './goal.js';
import { configuredChatModelRequest } from '../shared/chat-models.js';
import { captureGeminiAuthorization } from './gemini-authorization.js';
import { geminiOAuthVerifiedAt } from './gemini-acp-service.js';
import { createLlamaCppAgentModelRuntime, listLlamaCppModels, LLAMACPP_ENDPOINT } from './llamacpp-client.js';
import type { GeminiAuthMode } from '../shared/session.js';
import type { LocalAgentMessage, LocalAgentModelRuntime } from './local-agent-runtime.js';
import { localModelFetch } from './local-model-fetch.js';
import { createOllamaAgentModelRuntime } from './ollama-agent-runtime.js';
import { ensureOllamaModel, ollamaModelCapabilities, resolveOllamaEndpoint } from './ollama-client.js';
import { logInfo } from './logger.js';
import { createOpenRouterAgentModelRuntime, OPENROUTER_API_BASE, openRouterKey, openRouterModelInfo } from './openrouter-client.js';
import { getSecret } from './secrets.js';
import { requestBrowserDecision } from './session/input.js';
import { providerRoute } from './session/provider-history.js';
import { paradigmeEveBrowserWindowOpen } from './setup-assistant.js';

const TIMEOUT_MS = 180_000;
const CHATGPT_MAX_TIMEOUT_MS = 300_000;
const EXTENSION_CHECK_MS = 500;
export const EXTENSION_OPEN_WAIT_MS = 20_000;
export const EXTENSION_START_WAIT_MS = 60_000;
export const UPLOAD_RETRY_MS = 3_600_000;
const UPLOAD_FAILED = 'Attachment upload was not confirmed';

let uploadsPausedUntil = 0;
export const chatGptLooksFree = (): boolean => {
  const catalog = getChatModels();
  return catalog.state === 'ready' && catalog.nativeDefault === true && !catalog.error && !catalog.models.length;
};
export const retryChatGptScreenshots = (): void => { uploadsPausedUntil = 0; };
export function chatGptWithoutScreenshots(): 'free' | 'upload-failed' | null {
  if (chatGptLooksFree() && echoPlannerSettings().screen !== 'screenshots') return 'free';
  return Date.now() < uploadsPausedUntil ? 'upload-failed' : null;
}

export const echoPlannerSettings = (): EchoPlannerSettings => getConfig().echoPlanner ?? DEFAULT_ECHO_PLANNER_SETTINGS;

export function echoChatGptHelperSelection() {
  const settings = getConfig().goal;
  const model = configuredChatModelRequest(settings?.helperModel);
  return { model, reasoningEffort: model ? settings.helperReasoning ?? 'high' : null };
}

const notReady = (message: string): EchoPlannerError => new EchoPlannerError(503, 'not_ready', message);
const plain = ({ system, text }: EchoPlannerPrompt): string => `${system}\n\n${text}`;
const detail = (error: unknown): string => String((error as Error)?.message ?? error).replace(/\s+/g, ' ').slice(0, 300);

async function guarded<T>(label: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    if (signal.aborted || error instanceof EchoPlannerError) throw error;
    throw new EchoPlannerError(502, 'provider_failed', `${label} could not plan this step: ${detail(error)}`);
  }
}

const extensionMissing = (): EchoPlannerError => notReady('The Eve browser extension is not connected, so ChatGPT cannot plan. ' +
  'In the Eve browser, open chrome://extensions, turn on or reload ParadigmEve Companion, accept its permissions, then try again.');

async function extensionConnected(waitMs: number, signal: AbortSignal): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  while (!browserPresent()) {
    if (signal.aborted || Date.now() >= deadline) return false;
    await new Promise(resolve => setTimeout(resolve, EXTENSION_CHECK_MS));
  }
  return true;
}

async function askChatGpt(prompt: string, signal: AbortSignal, options: Parameters<typeof requestBrowserDecision>[2]): Promise<string> {
  if (browserPresent()) return requestBrowserDecision(prompt, signal, options);
  if (await paradigmeEveBrowserWindowOpen() === true && !await extensionConnected(EXTENSION_OPEN_WAIT_MS, signal)) {
    signal.throwIfAborted();
    throw extensionMissing();
  }
  const settled = new AbortController();
  const missing = new AbortController();
  void extensionConnected(EXTENSION_START_WAIT_MS, settled.signal).then(connected => { if (!connected && !settled.signal.aborted) missing.abort(); });
  try { return await requestBrowserDecision(prompt, AbortSignal.any([signal, missing.signal]), options); }
  catch (error) { throw missing.signal.aborted && !signal.aborted ? extensionMissing() : error; }
  finally { settled.abort(); }
}

export function chatGptPlannerFailure(error: unknown): string {
  const code = (error as Error)?.message;
  const cause = (error as { cause?: unknown })?.cause;
  if (typeof cause === 'string' && cause) return `ChatGPT could not plan this step: ${cause}`;
  if (code === 'goal_browser_busy') return 'ChatGPT is still busy with other requests from Eve. Try again in a moment.';
  if (code === 'goal_browser_cancelled') return 'ChatGPT did not take the request. Check that the Eve browser is open and signed in to ChatGPT.';
  return `ChatGPT could not plan this step: ${detail(error)}`;
}

async function completion(runtime: LocalAgentModelRuntime, endpoint: string, model: string, prompt: EchoPlannerPrompt, signal: AbortSignal, cacheInstructions = false): Promise<string> {
  const images = await Promise.all(prompt.images.map(image => echoPlannerImage(image, 'jpeg')));
  const messages: LocalAgentMessage[] = [
    { role: 'system', content: cacheInstructions ? [{ type: 'text', text: prompt.system, cache_control: { type: 'ephemeral' } }] : prompt.system },
    { role: 'user', content: images.length
      ? [...images.map(url => ({ type: 'image_url' as const, image_url: { url } })), { type: 'text' as const, text: prompt.text }]
      : prompt.text }
  ];
  const answer = await runtime.complete({ endpoint, model, messages, tools: [], signal });
  if (answer.type !== 'final') throw new Error('the model asked for a tool instead of answering');
  return answer.content;
}

const readyAntigravity = createReadyRuns({ log: logInfo });
export const stopReadyAntigravity = (): void => readyAntigravity.stop();

async function runPlanner(chosen: { cli: string; authMode: GeminiAuthMode; model: string; apiKey: string },
  task: Promise<string>, signal: AbortSignal, onPrompt: () => void): Promise<string> {
  const { cli, authMode, model, apiKey } = chosen;
  const staged = await stageAntigravityRun({
    purpose: 'orchestrator', cli, projectReal: null, authMode, signal,
    ...(authMode === 'oauth-personal' ? { oauthProfileRoot: antigravityOAuthProfileRoot(app.getPath('userData')) } : {}),
    verifyCli: verifyOfficialAntigravityExecutable,
    apiKey: async () => apiKey
  });
  try {
    return (await runAntigravityAcp({ launch: staged.launch, authMethod: authMode, model, task,
      onPrompt: () => { signal.throwIfAborted(); onPrompt(); },
      signal, requireMode: 'default', turnTimeoutMs: TIMEOUT_MS })).final;
  } finally { await staged.remove().catch(() => undefined); }
}

export async function echoPlannerRoute(signal: AbortSignal): Promise<EchoPlannerRoute> {
  const { provider, model, screen } = echoPlannerSettings();
  const pictures = screen !== 'text';
  const label = ECHO_PLANNER_LABELS[provider];
  if (!model && provider !== 'chatgpt' && provider !== 'claude' && provider !== 'antigravity') throw notReady(`Choose ${/^[AEIOU]/.test(label) ? 'an' : 'a'} ${label} model for Echo in Eve's settings.`);
  const base = { provider, label: model ? `${label} ${model}` : label, images: false, timeoutMs: TIMEOUT_MS };

  if (provider === 'chatgpt') {
    const helper = echoChatGptHelperSelection();
    return { ...base, label, images: pictures && chatGptWithoutScreenshots() === null, timeoutMs: Math.min(goalRequestTimeoutMs('chatgpt', helper), CHATGPT_MAX_TIMEOUT_MS),
      ask: async (prompt, active) => {
        const images = await Promise.all(prompt.images.map(async (image, index) => ({ name: `screen-${index + 1}.webp`, dataUrl: await echoPlannerImage(image, 'webp') })));
        return askChatGpt(plain(prompt), active, { lifetime: 'temporary-planner', images, ...helper })
          .catch(error => {
            const cause = (error as { cause?: unknown })?.cause;
            if (!active.aborted && images.length && typeof cause === 'string' && cause.startsWith(UPLOAD_FAILED)) {
              uploadsPausedUntil = Date.now() + UPLOAD_RETRY_MS;
              throw new EchoPlannerError(409, 'text_mode_required', `ChatGPT did not take the screenshot, so Echo works without screenshots for an hour. ${cause}`);
            }
            throw error;
          })
          .catch(error => { throw active.aborted || error instanceof EchoPlannerError ? error : new EchoPlannerError(502, 'provider_failed', chatGptPlannerFailure(error)); });
      } };
  }

  if (provider === 'claude') {
    const key = (await getSecret('anthropicApiKey'))?.trim();
    if (!key) throw notReady('Claude needs an Anthropic API key. Add it in Eve\'s Echo settings.');
    return { ...base, label, images: pictures, ask: (prompt, active) => askClaude(key, prompt, active, logInfo) };
  }

  if (provider === 'openrouter') {
    const key = (await openRouterKey())?.trim();
    if (!key) throw notReady('OpenRouter needs its API key. Add it in Eve under Settings → Agents & automation → API provider.');
    const runtime = createOpenRouterAgentModelRuntime(key);
    return { ...base, images: pictures && (await openRouterModelInfo(model))?.vision === true, ask: (prompt, active) => guarded(label, active, () =>
      completion(runtime, OPENROUTER_API_BASE, model, prompt, active, model.startsWith('anthropic/'))) };
  }

  if (provider === 'antigravity') {
    const antigravity = getConfig().agentRuntime.antigravity;
    const cli = antigravity?.executablePath.trim() ?? '';
    if (!cli) throw notReady('Antigravity is not set up. Set it up under Settings → Agents & automation.');
    const authMode = antigravity?.authMode ?? 'gemini-api-key';
    const authorization = captureGeminiAuthorization();
    const changed = (): boolean => authorization.signal.aborted ||
      echoPlannerSettings().provider !== 'antigravity' || echoPlannerSettings().model !== model ||
      getConfig().agentRuntime.antigravity?.executablePath.trim() !== cli ||
      (getConfig().agentRuntime.antigravity?.authMode ?? 'gemini-api-key') !== authMode;
    return { ...base, ask: (prompt, active) => guarded(label, active, async () => {
      if (changed()) throw notReady('Antigravity settings or authorization changed. Try this step again with the current settings.');
      const verifiedAt = authMode === 'oauth-personal' ? await geminiOAuthVerifiedAt() : null;
      const apiKey = authMode === 'gemini-api-key' ? (await getSecret('antigravityGeminiApiKey'))?.trim() ?? '' : '';
      if (changed()) throw notReady('Antigravity settings or authorization changed. Try this step again with the current settings.');
      if (authMode === 'oauth-personal' && verifiedAt === null) {
        stopReadyAntigravity();
        throw notReady('Sign in to Antigravity in Eve first.');
      }
      if (authMode === 'gemini-api-key' && !apiKey) {
        stopReadyAntigravity();
        throw notReady('Add your Antigravity API key in Eve first.');
      }
      const chosen = { cli, authMode, model: model || DEFAULT_GEMINI_CHAT_MODEL_ID, apiKey };
      const identity = JSON.stringify([cli, authMode, chosen.model, authorization.generation, verifiedAt,
        apiKey ? createHash('sha256').update(apiKey).digest('hex') : null]);
      return readyAntigravity.ask(identity, plain(prompt), AbortSignal.any([active, authorization.signal]),
        (task, signal, onPrompt) => runPlanner(chosen, task, AbortSignal.any([signal, authorization.signal]), onPrompt));
    }) };
  }

  if (provider === 'copilot') {
    if (process.platform !== 'win32') throw notReady('Microsoft Copilot works only on Windows.');
    await guarded(label, signal, async () => {
      await ensureCopilotGateway();
      const health = await copilotHealth();
      if (!health.authenticated && health.accountType === 'unknown') throw notReady('Microsoft Copilot is not signed in. Connect it in Eve first.');
      if (!health.authenticated) {
        const { state } = await renewCopilotAuth();
        if (state !== 'ready') throw notReady(copilotRenewalRefusal(state));
      }
      if (!(await listCopilotModels()).some(row => row.id === model)) throw notReady('The chosen Copilot model is not available. Choose another one in Eve\'s settings.');
    });
    return { ...base, ask: (prompt, active) => guarded(label, active, () => copilotChat(model, [{ role: 'user', content: plain(prompt) }], active)) };
  }

  if (provider === 'llamacpp') {
    const available = await guarded(label, signal, () => listLlamaCppModels(localModelFetch));
    if (!available.some(row => row.id === model)) throw notReady('The chosen model is not loaded in llama.cpp. Start llama-server with it, or choose another one in Eve\'s settings.');
    return { ...base, ask: (prompt, active) => guarded(label, active, () =>
      completion(createLlamaCppAgentModelRuntime(localModelFetch), LLAMACPP_ENDPOINT, model, prompt, active)) };
  }

  const endpoint = resolveOllamaEndpoint();
  if (!endpoint) throw notReady('The Ollama address in Eve\'s settings is not valid.');
  await guarded(label, signal, () => ensureOllamaModel(model));
  const capabilities = await ollamaModelCapabilities(model);
  const native = providerRoute({ id: 'ollama', model }, endpoint) !== 'ollama-cloud';
  return { ...base, images: pictures && capabilities?.includes('vision') === true, ask: (prompt, active) => guarded(label, active, () =>
    completion(createOllamaAgentModelRuntime(localModelFetch, { native }), endpoint, model, prompt, active)) };
}
