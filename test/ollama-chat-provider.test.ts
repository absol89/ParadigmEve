/**
 * The chat owns its history; providers execute turns.
 *
 * End to end through the real IPC send handler, outbox, session store and bridge: an Ollama
 * turn is answered in-process and archived like any other turn, a later ChatGPT turn receives
 * the turns it never saw, switching needs the user's confirmation of that scope, and a
 * local-only chat refuses every provider that is not on this computer.
 */

import { afterAll, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { APP_VERSION, BRIDGE_PROTOCOL } from '../src/main/version.js';

type Handler = (event: unknown, payload: unknown) => Promise<any>;
const handlers = new Map<string, Handler>();
const approval = vi.hoisted(() =>
  vi.fn<(_window: unknown, options: import('electron').MessageBoxOptions) => Promise<{ response: number }>>());
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, handler: Handler) => handlers.set(name, handler), removeHandler: (name: string) => handlers.delete(name) },
  BrowserWindow: class {},
  BaseWindow: class { showInactive() {} isDestroyed() { return false; } destroy() {} },
  clipboard: {}, dialog: { showMessageBox: approval },
  Notification: { isSupported: () => false },
  shell: {}, nativeTheme: { themeSource: 'system' },
  app: { getPath: () => '', getVersion: () => '0.0.0', getAppPath: () => process.cwd(), isPackaged: false },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true, getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (text: string) => Buffer.from(text),
    decryptStringAsync: async (data: Buffer) => ({ result: data.toString(), shouldReEncrypt: false })
  }
}));
vi.mock('../src/main/extension-path.js', () => ({ extensionDir: () => process.cwd() }));
// Local model servers get their own transport (no five-minute header limit); route it through the
// stubbed global fetch below so every request still lands in `ollamaRequests`, and count its calls.
const localModelFetchCalls = vi.hoisted(() => [] as string[]);
vi.mock('../src/main/local-model-fetch.js', () => ({
  localModelFetch: (input: RequestInfo | URL, init?: RequestInit) => {
    localModelFetchCalls.push(String(input));
    return globalThis.fetch(input, init);
  }
}));
// The tool loop is under test here, not native Desktop registration: keep it off on every CI host.
vi.mock('../src/main/platform.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/main/platform.js')>()),
  desktopAutomationSupported: () => false
}));
vi.mock('../src/main/connection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/connection.js')>();
  return { ...actual, connect: async () => {}, getStatus: () => ({ ...actual.getStatus(), state: 'connected' }) };
});
vi.mock('../src/main/browser.js', () => ({ openInPreferredBrowser: async () => 'chrome.exe', isPreferredBrowserRunning: async () => null }));

const { defaultConfig, initConfigPath, saveConfig } = await import('../src/main/config.js');
const { initSecretsPath, setSecret, clearSecret, getSecret } = await import('../src/main/secrets.js');
const { REQUIRED_GATEWAY_BUILD } = await import('../src/main/copilot-client.js');
const { signGatewayReply } = await import('./copilot-gateway-fake.js');
const { initDurableStore, flushDurable, resetDurableForTests, writeDurableNow } = await import('../src/main/durable.js');
const { createSession, flushSessions, getSession, initSessionStore, readAsset, readEvents, readSessionPlan, resetSessionStoreForTests,
  upsertMessageEvent, writeAsset } = await import('../src/main/session/store.js');
const { ArchiveRuntime } = await import('../src/main/archive/archive-runtime.js');
const { registerIpc } = await import('../src/main/ipc.js');
const { bridgePort, startBridge, stopBridge } = await import('../src/main/bridge.js');
const input = await import('../src/main/session/input.js');
const { businessWorkerRefusal, resetOllamaChatForTests } = await import('../src/main/session/ollama-chat.js');
const { configureSelfMaintenanceRuntime, resetSelfMaintenanceRuntimeForTests } = await import('../src/main/self-maintenance.js');
const { createSkill, initSkillStore, resetSkillStoreForTests } = await import('../src/main/skills.js');
const history = await import('../src/main/session/provider-history.js');
const { makeTempDir, removeTempDir } = await import('./helpers.js');

let directory: string;
let bearer: string;
const rendererMainFrame = {};
const rendererWebContents = { send: vi.fn(), mainFrame: rendererMainFrame };
const rendererWindow = {
  isDestroyed: () => false,
  isFocused: () => true,
  isVisible: () => true,
  webContents: rendererWebContents,
};
const rendererEvent = { sender: rendererWebContents, senderFrame: rendererMainFrame };

// ---------------------------------------------------------------- fake Ollama

const realFetch = globalThis.fetch;
const ollamaRequests: Array<{ url: string; body: any; headers: Record<string, string> }> = [];
const llamaCppRequests: Array<{ url: string; body: any; headers: Record<string, string> }> = [];
const copilotRequests: Array<{ url: string; body: any }> = [];
const LFM3 = 'LiquidAI/LFM3-1.7B-GGUF:Q4_K_M';
let replyText = 'Hello from Ollama';
let copilotReply = 'Hello from Copilot';
let copilotReplies: string[] = [];
let copilotAuthenticated = false;
let copilotKnownAccount = false;
let copilotRefreshable = false;
/** What the fake's sign-in renewal ends in when the account is not refreshable. */
let copilotRenewOutcome = 'reauth_required';
let copilotAccountFingerprint = 'a'.repeat(64);
let copilotAccountAliases: string[] = [];
let copilotNextConversation = 1;
let copilotDown = false;
let copilotChatStatus: number | null = null;
let visionModels = new Set<string>(['llava']);
let pulled: string[] = [];
let agentReplies: unknown[] = [];
/** When set, Ollama's chat answer waits for it: proves a send returned before payload work. */
let chatGate: Promise<void> | null = null;
/** No internet: everything except loopback fails as an offline fetch does, and is recorded. */
let offline = false;
const offlineAttempts: string[] = [];
/** An Ollama chat request: native on this computer, OpenAI-compatible for a cloud route. */
const isChat = (url: string): boolean => url.endsWith('/api/chat') || url.endsWith('/v1/chat/completions');
function sse(chunks: string[]): Response {
  const body = chunks.map((chunk) => `data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
function copilotGatewayFake(url: string, init?: RequestInit): Response {
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  copilotRequests.push({ url, body });
  if (url.endsWith('/health')) return Response.json({
    service: 'copilot-eve', status: 'ok', gateway_build: REQUIRED_GATEWAY_BUILD, authenticated: copilotAuthenticated,
    account_fingerprint: copilotAuthenticated || copilotKnownAccount ? copilotAccountFingerprint : null,
    account_fingerprint_aliases: copilotAccountAliases,
    account_type: copilotAuthenticated || copilotKnownAccount ? 'consumer' : 'unknown',
    tenant: copilotAuthenticated || copilotKnownAccount ? 'consumers' : null,
    license_type: null, scenario: null, discovery_complete: copilotAuthenticated,
    models: [{ id: 'copilot', label: 'Auto' }]
  });
  if (url.endsWith('/v1/models')) return Response.json({ data: [{ id: 'copilot', name: 'Auto' }] });
  if (url.endsWith('/v1/auth/renew')) {
    if (copilotRefreshable) copilotAuthenticated = true;
    return Response.json({ auth_state: copilotAuthenticated ? 'ready' : copilotRenewOutcome });
  }
  if (url.endsWith('/v1/chat/completions')) {
    if (copilotChatStatus) return Response.json({ error: { message: `refused ${copilotChatStatus}` } }, { status: copilotChatStatus });
    if (body?.expected_account_fingerprint && body.expected_account_fingerprint !== copilotAccountFingerprint &&
        !copilotAccountAliases.includes(body.expected_account_fingerprint)) {
      return Response.json({ error: { message: 'COPILOT_ACCOUNT_CHANGED' } }, { status: 502 });
    }
    return copilotAuthenticated || copilotRefreshable
      ? Response.json({
        conversation_id: body?.conversation_id ||
          `00000000-0000-4000-8000-${(copilotNextConversation++).toString(16).padStart(12, '0')}`,
        choices: [{ message: { role: 'assistant', content: copilotReplies.shift() ?? copilotReply } }]
      })
      : Response.json({ error: { message: 'sign in required' } }, { status: 401 });
  }
  return new Response('not found', { status: 404 });
}

const fakeFetch = async (resource: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = String(resource instanceof Request ? resource.url : resource);
  // Fail closed: only the test's own bridge is real; any other unmocked host is a bug, never real network.
  if (url.startsWith(`http://127.0.0.1:${bridgePort()}/`)) return realFetch(resource as never, init);
  if (offline && !url.startsWith('http://127.0.0.1:')) {
    offlineAttempts.push(url);
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) });
  }
  if (url.startsWith('https://openrouter.ai/api/v1/')) return openRouterFetch(url, init);
  if (url.startsWith('http://127.0.0.1:8000/')) {
    if (copilotDown) throw new TypeError('fetch failed');
    return signGatewayReply((await getSecret('copilotGatewayKey'))!, init, copilotGatewayFake(url, init));
  }
  if (url === 'http://127.0.0.1:8080/props') return Response.json({ default_generation_settings: { n_ctx: 16384 } });
  if (url.startsWith('http://127.0.0.1:8080/v1/')) {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    llamaCppRequests.push({ url, body, headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)) });
    if (url.endsWith('/models')) return Response.json({ data: [{ id: LFM3 }] });
    if (url.endsWith('/chat/completions')) {
      if (agentReplies.length) return Response.json(agentReplies.shift());
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'Hello from llama.cpp' } }] });
    }
    throw new Error(`unexpected llama.cpp request: ${url}`);
  }
  if (!url.startsWith('http://127.0.0.1:11434/') && !url.startsWith('https://ollama.com/')) throw new Error(`unexpected network request: ${url}`);
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  ollamaRequests.push({ url, body, headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)) });
  if (url.endsWith('/v1/models')) return Response.json({ data: [{ id: 'gemma4:cloud' }, { id: 'llama3.2' }, { id: 'llava' }] });
  // The local app: pulled models only, cloud stubs marked by remote_host.
  if (url === 'http://127.0.0.1:11434/api/tags') return Response.json({ models: [
    { name: 'gemma4:cloud', remote_host: 'https://ollama.com', remote_model: 'gemma4:31b', capabilities: ['completion', 'vision'] },
    { name: 'llama3.2', capabilities: ['completion'] },
    { name: 'llava', capabilities: ['completion', 'vision'] },
    ...pulled.map(name => ({ name, remote_host: 'https://ollama.com', capabilities: ['completion'] }))
  ] });
  // The public cloud catalog, by remote names.
  if (url === 'https://ollama.com/api/tags') return Response.json({ models: [{ name: 'gemma4:31b' }, { name: 'kimi-k3' }, { name: 'mistral-large-3:675b' }] });
  if (url.endsWith('/api/pull')) { pulled.push(body.model); return Response.json({ status: 'success' }); }
  if (url.endsWith('/api/show')) return Response.json({ capabilities: visionModels.has(body.model) ? ['completion', 'vision'] : ['completion'] });
  // The daemon on this computer is asked through its native API, which answers with one message.
  if (url === 'http://127.0.0.1:11434/api/chat') {
    if (chatGate) { const gate = chatGate; ollamaRequests.pop(); await gate; ollamaRequests.push({ url, body, headers: {} }); }
    const choice = agentReplies.length ? (agentReplies.shift() as any).choices[0] : { message: { content: replyText } };
    return Response.json({ message: { role: 'assistant', ...choice.message }, done: true, prompt_eval_count: 120 });
  }
  if (url.endsWith('/v1/chat/completions')) {
    if (chatGate) { const gate = chatGate; ollamaRequests.pop(); await gate; ollamaRequests.push({ url, body, headers: {} }); }
    if (agentReplies.length) return Response.json(agentReplies.shift());
    if (body?.stream === false) return Response.json({ choices: [{ message: { content: replyText } }] });
    return sse([replyText.slice(0, 5), replyText.slice(5)]);
  }
  return new Response('not found', { status: 404 });
};

// ---------------------------------------------------------------- fake OpenRouter

const routerRequests: Array<{ url: string; body: any; headers: Record<string, string> }> = [];
let routerReply = 'Hello from OpenRouter';
let routerChatUnauthorized = false;
async function openRouterFetch(url: string, init?: RequestInit): Promise<Response> {
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  routerRequests.push({ url, body, headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)) });
  if (url === 'https://openrouter.ai/api/v1/key') {
    const bearer = new Headers(init?.headers).get('authorization');
    return bearer && bearer !== 'Bearer or-stripped-test'
      ? Response.json({ data: { label: 'authorized' } })
      : Response.json({ error: { message: 'Missing Authentication header', code: 401 } }, { status: 401 });
  }
  if (url === 'https://openrouter.ai/api/v1/models') return Response.json({ data: [
    { id: 'stepfun/step-5-preview', name: 'StepFun: Step 5 Preview', context_length: 1000000,
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      supported_parameters: ['tools', 'response_format', 'reasoning'], pricing: { prompt: '0', completion: '0' } },
    { id: 'plain/no-tools', name: 'Plain', context_length: 8192,
      architecture: { input_modalities: ['text'], output_modalities: ['text'] }, supported_parameters: [], pricing: { prompt: '0.000001', completion: '0.000002' } },
    { id: 'images/only', name: 'Image maker', architecture: { input_modalities: ['text'], output_modalities: ['image'] }, supported_parameters: [] }
  ] });
  if (url === 'https://openrouter.ai/api/v1/chat/completions') {
    if (routerChatUnauthorized) return Response.json({ error: { message: 'Missing Authentication header', code: 401 } }, { status: 401 });
    if (agentReplies.length) return Response.json(agentReplies.shift());
    return Response.json({ choices: [{ message: { content: routerReply } }] });
  }
  return new Response('not found', { status: 404 });
}

async function post(route: string, body: unknown) {
  const response = await realFetch(`http://127.0.0.1:${bridgePort()}${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-extension-version': APP_VERSION,
      'x-extension-protocol': String(BRIDGE_PROTOCOL), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() as any };
}

it('limits VPN HTTP to Ollama IP literals and keeps cloud credentials off private servers', async () => {
  const { resolveOllamaEndpoint, ollamaHeaders } = await import('../src/main/ollama-client.js');
  const { normalizeLocalAgentEndpoint } = await import('../src/main/local-agent-runtime.js');
  for (const host of ['100.64.0.1', '100.127.255.254', '[fd7a:115c:a1e0::12]']) {
    const url = 'http://' + host + ':11434';
    expect(resolveOllamaEndpoint(url)).toBe(url + '/v1');
    expect(normalizeLocalAgentEndpoint(url)).toBeNull();
  }
  for (const host of ['100.63.255.255', '100.128.0.1', '100.100.100.100', '100.64.0.1.example.org', 'gpu.ts.net', 'user@100.64.0.1', '100.64.0.1?x', '100.64.0.1#x']) {
    expect(resolveOllamaEndpoint('http://' + host)).toBeNull();
  }
  expect((await ollamaHeaders('https://gpu.example.org/v1')).authorization).toBeUndefined();
});

it('discovers and chats with an exact self-hosted model without Goal or a Cloud catalog', async ({ onTestFinished }) => {
  onTestFinished(() => { vi.stubGlobal('fetch', fakeFetch); });
  const base = defaultConfig();
  const server = 'http://100.77.88.99:11434';
  const ollamaEndpoint = server + '/v1';
  const model = 'team/gpu:Q4_K_M';
  await saveConfig({ ...base, goal: { ...base.goal, enabled: false }, agentRuntime: {
    ...base.agentRuntime, ollama: { ...base.agentRuntime.ollama, endpoint: server }
  } });
  const urls: string[] = [];
  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    expect(url.startsWith(server + '/')).toBe(true);
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    if (url === server + '/api/tags') return Response.json({ models: [
      { name: model }, { name: 'stub', remote_host: 'https://ollama.com' }
    ] });
    return fakeFetch(url.replace(server, 'http://127.0.0.1:11434'), init);
  });
  const result = await handlers.get('ollama:models')!(rendererEvent, undefined);
  expect(result.data).toMatchObject([
    { id: model, route: 'ollama-remote', cloud: false, ollamaEndpoint },
    { id: 'stub', route: 'ollama-cloud', cloud: true }
  ]);
  expect(urls).toEqual([server + '/api/tags']);
  const target = { provider: 'ollama', model, ollamaEndpoint };
  expect((await send({ ...target, localOnly: true })).error).toMatch(/local only/i);
  expect((await send({ ...target, ollamaEndpoint: server + '/wrong' })).ok).toBe(false);
  let sessionId: string | null = null;
  for (let i = 0; i < 2; i++) {
    const id = randomUUID();
    const accepted = await send({ ...target, sessionId, id });
    expect(accepted.ok, accepted.error).toBe(true);
    await inputSent(id);
    sessionId = (await input.listInputs()).find(row => row.id === id)!.deliveredSessionId!;
    await finished(sessionId, 'ollama-turn:' + id);
    expect((await getSession(sessionId))?.provider).toMatchObject({ id: 'ollama', model, ollamaEndpoint });
  }
  expect(urls.filter(url => url === server + '/api/chat')).toHaveLength(2);
  const second = 'https://gpu.example.org/v1';
  await saveConfig({ ...base, agentRuntime: {
    ...base.agentRuntime, ollama: { ...base.agentRuntime.ollama, endpoint: second }
  } });
  expect((await send({ ...target, sessionId })).error).toMatch(/endpoint changed/i);
  expect((await send({ ...target, sessionId, ollamaEndpoint: second })).error).toMatch(/PROVIDER_SWITCH_CONSENT_REQUIRED/);
  expect(ollamaRequests.filter(r => isChat(r.url)).map(r => r.body.model)).toEqual([model, model]);
});

function send(fields: Record<string, unknown>) {
  return handlers.get('sessions:send')!(rendererEvent, {
    id: randomUUID(), sessionId: null, text: 'Hi', mode: 'auto', dueAt: Date.now(), model: null, reasoningEffort: null, automation: 'off',
    ...fields
  });
}

async function finished(sessionId: string, turnId: string) {
  await vi.waitFor(async () => {
    const events = await readEvents(sessionId, { kinds: ['turn_end'] });
    expect(events.some((event) => event.turnId === turnId)).toBe(true);
  }, { timeout: 15_000 });
  return readEvents(sessionId, { kinds: ['user_message', 'assistant_message', 'chat_error', 'turn_end'] });
}

/** IPC accepts a local send before its durable outbox state transitions from browser to sent. */
async function inputSent(id: string): Promise<void> {
  await vi.waitFor(async () => {
    const row = (await input.listInputs()).find((entry) => entry.id === id);
    if (row?.state === 'failed' || row?.state === 'cancelled') {
      throw new Error(`Input ${id} ended as ${row.state}: ${row.error ?? 'no error detail'}`);
    }
    expect(row?.state).toBe('sent');
  }, { timeout: 15_000, interval: 100 });
}

beforeAll(async () => {
  vi.stubGlobal('fetch', fakeFetch);
  directory = await makeTempDir('eve-ollama-chat-');
  configureSelfMaintenanceRuntime({ setLoginStartup: () => undefined, appDataPath: directory });
  initConfigPath(directory); initSecretsPath(directory); initDurableStore(directory); initSessionStore(directory);
  initSkillStore(directory);
  await saveConfig(defaultConfig());
  registerIpc(() => rendererWindow as never, () => undefined);
  await startBridge();
  bearer = (await post('/pair', {})).body.token;
});
beforeEach(async () => {
  resetOllamaChatForTests();
  await writeDurableNow('session-input', []);
  input.resetInputForTests();
  ollamaRequests.length = 0;
  llamaCppRequests.length = 0;
  copilotRequests.length = 0;
  routerRequests.length = 0;
  routerReply = 'Hello from OpenRouter';
  routerChatUnauthorized = false;
  copilotReply = 'Hello from Copilot';
  copilotReplies = [];
  copilotAuthenticated = false;
  copilotKnownAccount = false;
  copilotRefreshable = false;
  copilotRenewOutcome = 'reauth_required';
  copilotAccountFingerprint = 'a'.repeat(64);
  copilotAccountAliases = [];
  copilotNextConversation = 1;
  copilotDown = false;
  copilotChatStatus = null;
  await writeDurableNow('copilot-conversations', { version: 1, entries: [] });
  pulled = [];
  agentReplies = [];
  replyText = 'Hello from Ollama';
  await fs.rm(`${directory}/skills`, { recursive: true, force: true });
  await saveConfig({ ...defaultConfig(), goal: { ...defaultConfig().goal, enabled: false } });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await stopBridge(); await flushDurable(); resetSessionStoreForTests(); resetDurableForTests();
  resetSkillStoreForTests();
  resetSelfMaintenanceRuntimeForTests();
  await removeTempDir(directory);
});

it('rejects a provider send from another renderer or non-main frame before enqueuing or requesting a model', async () => {
  const handler = handlers.get('sessions:send')!;
  const id = randomUUID();
  const request = { id, sessionId: null, text: 'Not authorized by the main renderer', mode: 'auto',
    dueAt: Date.now(), provider: 'ollama', model: 'llama3.2', reasoningEffort: null, automation: 'off' };
  for (const event of [
    { sender: rendererWebContents },
    { sender: rendererWebContents, senderFrame: {} },
    { sender: { ...rendererWebContents }, senderFrame: rendererMainFrame }
  ]) {
    expect(await handler(event, request)).toEqual({ ok: false, error: 'IPC request was not sent by the active ParadigmEve window.' });
  }
  expect((await input.listInputs()).some(row => row.id === id)).toBe(false);
  expect(ollamaRequests).toEqual([]);
  expect(llamaCppRequests).toEqual([]);
  expect(routerRequests).toEqual([]);
  expect(copilotRequests).toEqual([]);
});

it('answers a fresh Ollama chat in-process and archives both turns with provider provenance', async () => {
  const id = randomUUID();
  const accepted = await send({ id, provider: 'ollama', model: 'llama3.2', text: 'What is 2+2?' });
  expect(accepted.ok, accepted.error).toBe(true);

  await inputSent(id);
  const row = (await input.listInputs()).find((entry) => entry.id === id)!;
  expect(row.conversationId).toMatch(/^ollama-/);
  const session = (await getSession(row.deliveredSessionId!))!;
  expect(session).toMatchObject({ conversationId: row.conversationId, provider: { id: 'ollama', model: 'llama3.2' } });

  const events = await finished(session.id, `ollama-turn:${id}`);
  expect(events.find((event) => event.kind === 'user_message')).toMatchObject({ inputId: id, provider: { id: 'ollama', model: 'llama3.2' } });
  expect(events.find((event) => event.kind === 'assistant_message')).toMatchObject({
    final: true, state: 'final', provider: { id: 'ollama', model: 'llama3.2' }, message: { text: 'Hello from Ollama' }
  });
  expect(events.find((event) => event.kind === 'turn_end')).toMatchObject({ outcome: 'completed' });

  const chat = ollamaRequests.find((request) => isChat(request.url))!;
  expect(chat.url).toBe('http://127.0.0.1:11434/api/chat');
  // Ollama's default window is often 4k tokens; the request names one large enough instead.
  expect(chat.body.options.num_ctx).toBeGreaterThanOrEqual(8192);
  expect(chat.body.model).toBe('llama3.2');
  expect(chat.body.messages.at(-1)).toEqual({ role: 'user', content: 'What is 2+2?' });
  // The local daemon never receives the stored cloud key.
  expect(chat.headers.authorization).toBeUndefined();
  // The browser transport never sees an Ollama row.
  expect(await input.pendingBrowserInputs()).toEqual([]);
});

it('does not mark a provider turn completed if its final archive write fails', async () => {
  const store = await import('../src/main/session/store.js');
  const realWrite = store.upsertMessageEvent;
  const spy = vi.spyOn(store, 'upsertMessageEvent').mockImplementation((sessionId, event, options) => {
    if (event.kind === 'assistant_message' && event.final === true) {
      return Promise.reject(new Error('test final archive write failed'));
    }
    return realWrite(sessionId, event, options);
  });
  try {
    const id = randomUUID();
    expect((await send({ id, provider: 'ollama', model: 'llama3.2', text: 'Keep my answer' })).ok).toBe(true);
    await inputSent(id);
    const sessionId = (await input.listInputs()).find(row => row.id === id)!.deliveredSessionId!;
    const events = await finished(sessionId, `ollama-turn:${id}`);
    expect(events.filter(event => event.kind === 'assistant_message')).toEqual([
      expect.objectContaining({ state: 'streaming', final: false, message: expect.objectContaining({ text: 'Hello from Ollama' }) })
    ]);
    expect(events.find(event => event.kind === 'chat_error')).toMatchObject({
      message: { text: expect.stringContaining('test final archive write failed') }
    });
    expect(events.filter(event => event.kind === 'turn_end')).toEqual([expect.objectContaining({ outcome: 'failed' })]);
    expect(ollamaRequests.filter(request => isChat(request.url))).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
});

it('keeps an explicit Ollama Think choice across turns and restart, changing the native payload', async () => {
  const first = randomUUID();
  expect((await send({ id: first, provider: 'ollama', model: 'llama3.2', ollamaThink: false, text: 'Quick answer' })).ok).toBe(true);
  await inputSent(first);
  const sessionId = (await input.listInputs()).find((row) => row.id === first)!.deliveredSessionId!;
  await finished(sessionId, `ollama-turn:${first}`);
  expect(ollamaRequests.find((row) => row.url.endsWith('/api/chat'))?.body.think).toBe(false);
  expect((await getSession(sessionId))?.provider).toMatchObject({ id: 'ollama', model: 'llama3.2', think: false });

  const second = randomUUID();
  expect((await send({ id: second, sessionId, provider: 'ollama', model: 'llama3.2', ollamaThink: true, text: 'Think again' })).ok).toBe(true);
  await inputSent(second);
  await finished(sessionId, `ollama-turn:${second}`);
  expect(ollamaRequests.filter((row) => row.url.endsWith('/api/chat')).at(-1)?.body.think).toBe(true);
  expect((await getSession(sessionId))?.provider).toMatchObject({ id: 'ollama', model: 'llama3.2', think: true });

  await restartStore();
  expect((await getSession(sessionId))?.provider).toMatchObject({ id: 'ollama', model: 'llama3.2', think: true });
  const archived = await readEvents(sessionId, { kinds: ['user_message', 'assistant_message'] });
  expect(archived.filter((event) => event.kind === 'assistant_message').map((event) => event.provider?.think)).toEqual([false, true]);
});

it('honors an explicit per-chat Ollama context override and persists it across restart', async () => {
  const id = randomUUID();
  expect((await send({ id, provider: 'ollama', model: 'llama3.2', ollamaNumCtx: 24_576, text: 'Bound my context' })).ok).toBe(true);
  await inputSent(id);
  const sessionId = (await input.listInputs()).find((row) => row.id === id)!.deliveredSessionId!;
  await finished(sessionId, `ollama-turn:${id}`);
  expect(ollamaRequests.find((row) => row.url.endsWith('/api/chat'))?.body.options.num_ctx).toBe(24_576);
  expect((await getSession(sessionId))?.provider).toMatchObject({ id: 'ollama', model: 'llama3.2', numCtx: 24_576 });
  await restartStore();
  expect((await getSession(sessionId))?.provider?.numCtx).toBe(24_576);
  const archived = await readEvents(sessionId, { kinds: ['user_message', 'assistant_message'] });
  expect(archived.filter((event) => event.kind === 'assistant_message').map((event) => event.provider?.numCtx)).toEqual([24_576]);
});

it('rejects a context override for non-Ollama providers or an invalid size', async () => {
  expect((await send({ provider: 'llamacpp', model: LFM3, ollamaNumCtx: 24_576 })).error).toMatch(/ollamaNumCtx|Ollama chats/i);
  expect((await send({ provider: 'ollama', model: 'llama3.2', ollamaNumCtx: 1024 })).error).toMatch(/ollamaNumCtx|2048|2048/i);
});

it('rejects a thinking override for non-Ollama providers', async () => {
  const response = await send({ provider: 'llamacpp', model: LFM3, ollamaThink: false });
  expect(response.ok).toBe(false);
  expect(response.error).toMatch(/ollamaThink|Ollama chats/i);
});

it('keeps llama.cpp distinct from Ollama: local-only LFM3, OpenAI tool calls, no credentials or native Ollama APIs', async () => {
  const models = await handlers.get('llamacpp:models')!(rendererEvent, undefined);
  expect(models.data).toEqual([{ id: LFM3 }]);
  expect(history.providerRoute({ id: 'llamacpp', model: LFM3 }, 'https://ollama.com/v1')).toBe('llamacpp-local');
  const id = randomUUID();
  agentReplies = [
    { choices: [{ message: { content: '', tool_calls: [{ id: 'call-1', function: { name: 'session', arguments: '{"action":"search","query":"unlikely"}' } }] } }] },
    { choices: [{ message: { content: 'Hello from llama.cpp after tool' } }] }
  ];
  const accepted = await send({ id, provider: 'llamacpp', model: LFM3, localOnly: true, text: 'Test tool use' });
  expect(accepted.ok, accepted.error).toBe(true);
  await inputSent(id);
  const sessionId = (await input.listInputs()).find(row => row.id === id)!.deliveredSessionId!;
  const events = await finished(sessionId, `ollama-turn:${id}`);
  expect(events.find(e => e.kind === 'assistant_message')).toMatchObject({
    provider: { id: 'llamacpp', model: LFM3 }, final: true, message: { text: 'Hello from llama.cpp after tool' }
  });
  expect((await getSession(sessionId))?.localOnly).toBe(true);
  expect(llamaCppRequests.some(row => row.url.endsWith('/chat/completions'))).toBe(true);
  expect(llamaCppRequests.every(row => row.url.startsWith('http://127.0.0.1:8080/v1/'))).toBe(true);
  expect(llamaCppRequests.every(row => !row.headers.authorization)).toBe(true);
  expect(ollamaRequests).toEqual([]);
  expect((await send({ sessionId, provider: 'openrouter', model: 'stepfun/step-5-preview' })).error).toMatch(/local only/i);
  expect((await history.providerSwitchPreview(sessionId, { id: 'ollama', model: 'llama3.2' })).to).toBe('ollama-local');
});

type SnapshotBackend = import('../src/main/codex/contained-program-runtime.js').QualifiedSnapshotBackend;
const programInput = { workdir: '/approved/child', script: 'probe.mjs', inputs: ['probe.mjs'], args: ['two words'] };
const programCall = { choices: [{ message: { content: '', tool_calls: [
  { id: 'program-1', function: { name: 'run_program', arguments: JSON.stringify(programInput) } }
] } }] };

async function containedChat(cleanup: (fn: () => Promise<void>) => void) {
  const config = await import('../src/main/config.js');
  const connection = await import('../src/main/connection.js');
  const { createAppContainedProgramRuntime } = await import('../src/main/codex/contained-program-app.js');
  const { currentChatProgramAuthority } = await import('../src/main/session/ollama-chat.js');
  const { addProject } = await import('../src/main/projects.js');
  const root = await makeTempDir('eve-program-chat-');
  const child = path.join(root, 'child');
  await fs.mkdir(child);
  await fs.writeFile(path.join(child, 'probe.mjs'), 'console.log("contained")');
  const base = config.getConfig();
  const settings = {
    ...base, containedProgramsEnabled: true, containedProgramsAutoApprove: true, readOnly: false,
    roots: [{ name: 'approved', path: await fs.realpath(root) }],
    agentRuntime: { ...base.agentRuntime, ollama: { ...base.agentRuntime.ollama, chatDirectTools: true } }
  };
  const current = vi.spyOn(config, 'getConfig').mockReturnValue(settings);
  const launched = vi.fn();
  const probe = vi.fn<() => Promise<void>>().mockResolvedValue();
  const backend: SnapshotBackend = {
    executable: 'C:/Trusted/node.exe', executableIdentity: 'node-pin', policyFingerprint: 'offline',
    prepare: vi.fn<SnapshotBackend['prepare']>(async command => ({
      binding: {}, preview: {
        program: 'node', argv: command.argv, approvedRoot: command.approvedRoot, cwd: command.cwd,
        stagedInputDigests: command.files.map(relativePath => ({ relativePath, sha256: 'a'.repeat(64) })),
        originalWrites: false
      }
    })),
    dispatch: vi.fn<SnapshotBackend['dispatch']>(async (_, { signal, beforeLaunch }) => {
      await probe();
      if (!await beforeLaunch() || signal.aborted) throw new Error('refused');
      launched();
      return { staging: 'copy', exitCode: 0, stdout: 'PROGRAM_RESULT', stderr: '', originalWrites: false };
    }),
    discard: vi.fn(async () => {})
  };
  const runtime = createAppContainedProgramRuntime(() => backend, currentChatProgramAuthority);
  const installed = vi.spyOn(connection, 'getContainedProgramRuntime').mockReturnValue(runtime);
  approval.mockReset().mockResolvedValue({ response: 1 });
  cleanup(async () => {
    installed.mockRestore();
    current.mockRestore();
    await removeTempDir(root);
  });
  const project = await addProject(root);
  return { backend, launched, probe, current, settings, installed, projectId: project.id };
}

it('lets a direct Ollama chat use an approved local read tool and feeds the result back to the model', async () => {
  const vault = `${directory}/vault-direct`;
  await fs.mkdir(vault, { recursive: true });
  await fs.writeFile(`${vault}/note.md`, 'VAULT TOOL CONTENT\n', 'utf8');
  const base = defaultConfig();
  await saveConfig({
    ...base,
    roots: [{ name: 'vault', path: vault }],
    capabilities: { ...base.capabilities, read: true },
    agentRuntime: { ollama: { ...base.agentRuntime.ollama, chatDirectTools: true } },
    goal: { ...base.goal, enabled: false }
  });
  agentReplies = [
    { choices: [{ message: { content: '', tool_calls: [{ id: 'read-1', function: { name: 'read', arguments: JSON.stringify({ paths: ['/vault/note.md'] }) } }] } }] },
    { choices: [{ message: { content: 'I read the Vault note.' } }] }
  ];

  const id = randomUUID();
  expect((await send({ id, provider: 'ollama', model: 'llama3.2', text: 'Read the Vault note.' })).ok).toBe(true);
  await inputSent(id);
  const row = (await input.listInputs()).find(entry => entry.id === id)!;
  const session = (await getSession(row.deliveredSessionId!))!;
  const events = await finished(session.id, `ollama-turn:${id}`);
  expect(events.find(event => event.kind === 'assistant_message')).toMatchObject({ message: { text: 'I read the Vault note.' } });

  const chats = ollamaRequests.filter(request => isChat(request.url));
  expect(chats).toHaveLength(2);
  const toolMessage = chats[1]!.body.messages.find((message: any) => message.role === 'tool');
  expect(toolMessage?.content).toContain('VAULT TOOL CONTENT');
});

it.each([
  ['ollama', 'llama3.2', 'ollama-local'],
  ['llamacpp', LFM3, 'llamacpp-local'],
  ['openrouter', 'stepfun/step-5-preview', 'openrouter'],
  ['copilot', 'copilot', 'copilot']
] as const)('runs an approved offline copy for the exact %s turn', async (provider, model, route) => {
  const f = await containedChat(onTestFinished);
  if (provider === 'openrouter') {
    resetOpenRouterCatalogForTests();
    await setSecret('openRouterApiKey', 'or-test-key');
    onTestFinished(async () => { await clearSecret('openRouterApiKey'); });
  }
  if (provider === 'copilot') {
    copilotAuthenticated = true;
    copilotReplies = [
      JSON.stringify({ kind: 'tool_calls', calls: [{ name: 'run_program', arguments: programInput }] }),
      'Done.'
    ];
  } else {
    agentReplies = [programCall, { choices: [{ message: { content: 'Done.' } }] }];
  }
  const sessionId = await sendAndFinish({ provider, model, projectId: f.projectId });
  expect(approval).toHaveBeenCalledOnce();
  const detail = approval.mock.calls[0]![1].detail!;
  expect(detail).toContain(history.PROVIDER_ROUTE_LABELS[route]);
  expect(detail).toContain(model);
  expect(detail).toContain('probe.mjs');
  expect(detail).toContain('Network: Blocked');
  expect(f.backend.prepare).toHaveBeenCalledWith(expect.objectContaining({
    approvedRoot: f.settings.roots[0]!.path, files: ['probe.mjs'], argv: ['probe.mjs', 'two words']
  }));
  expect(f.launched).toHaveBeenCalledOnce();
  expect(f.backend.discard).toHaveBeenCalledOnce();
  const requests = provider === 'copilot' ? copilotSends() : provider === 'openrouter' ? routerRequests.filter(r => isChat(r.url))
    : (provider === 'ollama' ? ollamaRequests : llamaCppRequests).filter(r => isChat(r.url));
  expect(requests).toHaveLength(2);
  const first = requests[0]!.body;
  const toolNames = provider === 'copilot'
    ? first.messages.flatMap((message: { content?: string }) => (message.content ?? '').split('\n')
      .filter(line => line.startsWith('{"name":'))
      .map(line => (JSON.parse(line) as { name: string }).name))
    : first.tools.map((tool: { function: { name: string } }) => tool.function.name);
  expect(toolNames).toContain('run_program');
  expect(toolNames).not.toContain('exec_command');
  expect(toolNames).not.toContain('write_stdin');
  expect(JSON.stringify(requests[1]!.body)).toContain('PROGRAM_RESULT');
  const calls = (await readEvents(sessionId, { kinds: ['tool_call'] })).filter(e => e.kind === 'tool_call');
  expect(calls.map(e => e.call)).toEqual([expect.objectContaining({ tool: 'run_program', contentRecipient: route })]);
});

it('rejects a cloned or separately issued principal and a stale tool closure', async ({ onTestFinished }) => {
  const f = await containedChat(onTestFinished);
  const agent = await import('../src/main/local-agent-runtime.js');
  const results: Array<{ isError?: boolean }> = [];
  let stale!: () => Promise<{ isError?: boolean }>;
  const spy = vi.spyOn(agent, 'runLocalAgent').mockImplementationOnce(async options => {
    const tool = options.tools.find(item => item.name === 'run_program')!;
    const principal = options.principal;
    const other = agent.issueLocalAgentExecutionPrincipal(principal);
    try {
      results.push(await tool.invoke(programInput, { ...principal }));
      results.push(await tool.invoke(programInput, other));
      results.push(await tool.invoke({ ...programInput, sessionId: 'invented' }, principal));
      stale = () => tool.invoke(programInput, principal);
    } finally {
      agent.revokeLocalAgentExecutionPrincipal(other);
    }
    return { final: 'Done.', turns: 1, toolCalls: 0 };
  });
  onTestFinished(() => { spy.mockRestore(); });
  await sendAndFinish({ provider: 'ollama', model: 'llama3.2', projectId: f.projectId });
  results.push(await stale());
  expect(results.map(result => result.isError)).toEqual([true, true, true, true]);
  expect(approval).not.toHaveBeenCalled();
  expect(f.backend.prepare).not.toHaveBeenCalled();
});

it.each(['disabled', 'missing grant', 'other root', 'delegate', 'cloud', 'unknown router', 'unsandboxed runtime'] as const)(
  'withholds contained execution for %s', async (reason) => {
    const f = await containedChat(onTestFinished);
    const target: Record<string, unknown> = { provider: 'ollama', model: 'llama3.2', projectId: f.projectId };
    if (reason === 'disabled') f.current.mockReturnValue({ ...f.settings, containedProgramsEnabled: false });
    if (reason === 'missing grant') delete target.projectId;
    if (reason === 'unsandboxed runtime') {
      f.current.mockReturnValue({ ...f.settings, unsandboxedProgramsEnabled: true, unsandboxedProgramsAutoApprove: true });
      f.installed.mockReturnValue({ mode: () => 'unsandboxed', authority: () => null, execute: f.launched });
    }
    if (reason === 'delegate') f.settings.agentRuntime.ollama.chatDirectTools = false;
    if (reason === 'cloud') target.model = 'gemma4:cloud';
    if (reason === 'unknown router') {
      resetOpenRouterCatalogForTests();
      await setSecret('openRouterApiKey', 'or-test-key');
      onTestFinished(async () => { await clearSecret('openRouterApiKey'); });
      Object.assign(target, { provider: 'openrouter', model: 'unknown/model' });
    }
    if (reason === 'other root') {
      const other = await makeTempDir('eve-unattached-root-');
      onTestFinished(async () => { await removeTempDir(other); });
      await fs.mkdir(path.join(other, 'child'));
      f.settings.roots.push({ name: 'other', path: other });
    }
    const call = structuredClone(programCall);
    if (reason === 'other root') call.choices[0]!.message.tool_calls[0]!.function.arguments =
      JSON.stringify({ ...programInput, workdir: '/other/child' });
    agentReplies = [call, { choices: [{ message: { content: 'Done.' } }] }];
    await sendAndFinish(target);
    const requests = (reason === 'unknown router' ? routerRequests : ollamaRequests).filter(r => isChat(r.url));
    expect(requests.length).toBeGreaterThan(0);
    if (reason !== 'other root') expect(JSON.stringify(requests[0]!.body.tools ?? [])).not.toContain('run_program');
    expect(approval).not.toHaveBeenCalled();
    expect(f.backend.prepare).not.toHaveBeenCalled();
    expect(f.launched).not.toHaveBeenCalled();
  }
);

it.each(['ollama', 'llamacpp'] as const)('makes safe video route discovery available to a tool-capable %s orchestrator', async provider => {
  const base = defaultConfig();
  await saveConfig({
    ...base,
    capabilities: { ...base.capabilities, read: true, command: true },
    agentRuntime: { ...base.agentRuntime, ollama: { ...base.agentRuntime.ollama, chatDirectTools: true } },
    goal: { ...base.goal, enabled: false }
  });
  agentReplies = [
    { choices: [{ message: { content: '', tool_calls: [{ id: 'video-routes-1', function: { name: 'video', arguments: '{"action":"routes"}' } }] } }] },
    { choices: [{ message: { content: 'I can offer a storyboard, but not execute the renderer.' } }] }
  ];
  const model = provider === 'ollama' ? 'llama3.2' : LFM3;
  const sessionId = await sendAndFinish({ provider, model, text: 'Which video creation routes can I use?' });
  const requests = provider === 'ollama' ? ollamaRequests : llamaCppRequests;
  const chats = requests.filter(row => isChat(row.url));
  expect(chats).toHaveLength(2);
  expect(chats[0]!.body.tools.some((tool: any) => tool.function?.name === 'video')).toBe(true);
  expect(chats[0]!.body.tools.some((tool: any) => tool.function?.name === 'exec_command')).toBe(false);
  const routeReply = chats[1]!.body.messages.find((message: any) => message.role === 'tool')?.content as string;
  expect(routeReply).toContain('verify-authorized-video-service-first');
  expect(routeReply).toContain('graphics_mp4_ready');
  expect((await readEvents(sessionId, { kinds: ['assistant_message'] })).at(-1)).toMatchObject({
    message: { text: expect.stringContaining('storyboard') }
  });
});

it('keeps natural-language skills available in conversational local chat without exposing direct filesystem tools', async () => {
  await createSkill('token-insights', '---\nname: token-insights\ndescription: Diagnose context and workflow token pressure.\n---\n\nFULL_LAZY_BODY\n');
  const base = defaultConfig();
  await saveConfig({
    ...base,
    multiAgent: { ...base.multiAgent, enabled: false },
    agentRuntime: { ollama: { ...base.agentRuntime.ollama, chatDirectTools: false } },
    goal: { ...base.goal, enabled: false }
  });

  const id = randomUUID();
  expect((await send({ id, provider: 'ollama', model: 'llama3.2', text: 'Why is this chat compacting so often?' })).ok).toBe(true);
  await inputSent(id);

  // 'sent' means the turn was accepted; its chat payload (skills included) is built afterwards.
  await vi.waitFor(() => expect(ollamaRequests.some(request => isChat(request.url))).toBe(true), { timeout: 5000 });
  const chat = ollamaRequests.find(request => isChat(request.url))!;
  const system = chat.body.messages.find((message: any) => message.role === 'system')?.content ?? '';
  expect(system).toContain('# Available skills');
  expect(system).toContain('token-insights: Diagnose context and workflow token pressure.');
  expect(system).not.toContain('FULL_LAZY_BODY');
  expect(chat.body.tools.map((tool: any) => tool.function?.name)).toEqual(['skills']);
});

it.each(['deny', 'invalid', 'abort', 'route', 'model', 'permission', 'grant'] as const)(
  'does not launch or disclose output after %s during approval', async (change) => {
    const f = await containedChat(onTestFinished);
    const { stopLocalTurn } = await import('../src/main/session/ollama-chat.js');
    const { currentCall } = await import('../src/main/mcp/call-context.js');
    const store = await import('../src/main/session/store.js');
    const lookup = store.findSessionByConversation;
    let changed = false;
    const spy = vi.spyOn(store, 'findSessionByConversation').mockImplementation(async (id, options) => {
      const session = await lookup(id, options);
      if (!changed || !session) return session;
      if (change === 'route') return { ...session, provider: { id: 'openrouter', model: 'llama3.2' } };
      if (change === 'model') return { ...session, provider: { id: 'ollama', model: 'different' } };
      return session;
    });
    onTestFinished(() => { spy.mockRestore(); });
    let stopped = false;
    approval.mockImplementationOnce(async () => {
      changed = true;
      const caller = currentCall()!.caller;
      if (change === 'abort') stopped = stopLocalTurn(caller.sessionId!, caller.appChatPrincipal!.agentId);
      if (change === 'permission') f.current.mockReturnValue({ ...f.settings, containedProgramsEnabled: false });
      if (change === 'grant') f.current.mockReturnValue({ ...f.settings, roots: [] });
      return { response: change === 'deny' ? 0 : change === 'invalid' ? 2 : 1 };
    });
    agentReplies = [programCall, { choices: [{ message: { content: 'Done.' } }] }];
    await sendAndFinish({ provider: 'ollama', model: 'llama3.2', projectId: f.projectId });
    expect(approval).toHaveBeenCalledOnce();
    if (change === 'abort') expect(stopped).toBe(true);
    expect(f.backend.dispatch).not.toHaveBeenCalled();
    expect(f.launched).not.toHaveBeenCalled();
    expect(f.backend.discard).toHaveBeenCalledOnce();
    expect(JSON.stringify(ollamaRequests)).not.toContain('PROGRAM_RESULT');
  }
);

it('rechecks the exact grant after approval at the final backend launch boundary', async ({ onTestFinished }) => {
  const f = await containedChat(onTestFinished);
  f.probe.mockImplementationOnce(async () => {
    f.current.mockReturnValue({ ...f.settings, roots: [] });
  });
  agentReplies = [programCall, { choices: [{ message: { content: 'Done.' } }] }];
  await sendAndFinish({ provider: 'ollama', model: 'llama3.2', projectId: f.projectId });
  expect(approval).toHaveBeenCalledOnce();
  expect(f.backend.dispatch).toHaveBeenCalledOnce();
  expect(f.launched).not.toHaveBeenCalled();
  expect(f.backend.discard).toHaveBeenCalledOnce();
  expect(JSON.stringify(ollamaRequests)).not.toContain('PROGRAM_RESULT');
});

it('builds provider-switch consent from canonical messages without scanning the forensic event journal', async () => {
  const session = await createSession({ title: 'Tool-heavy chat', conversationId: randomUUID() });
  await upsertMessageEvent(session.id, {
    time: 1, source: 'extension', kind: 'user_message', messageId: 'u-canonical',
    message: { text: 'Keep this context.', truncated: false, chars: 18 }
  });
  await upsertMessageEvent(session.id, {
    time: 2, source: 'extension', kind: 'assistant_message', messageId: 'a-canonical',
    message: { text: 'Context retained.', truncated: false, chars: 17 }, final: true, state: 'final'
  });

  const readFile = vi.spyOn(fs, 'readFile');
  try {
    const preview = await history.providerSwitchPreview(session.id, { id: 'ollama', model: 'llama3.2' });
    expect(preview).toMatchObject({ switching: true, messages: 2, images: 0, files: 0 });
    expect(readFile.mock.calls.some(([file]) => String(file).endsWith('events.jsonl'))).toBe(false);
  } finally {
    readFile.mockRestore();
  }
});

it('gives Ollama the ChatGPT history and its images, and refuses an image the model cannot read', async () => {
  const conversationId = randomUUID();
  const session = await createSession({ title: 'Started in ChatGPT', conversationId });
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#f00' } }).png().toBuffer();
  const asset = await writeAsset(session.id, png, 'image/png');
  await upsertMessageEvent(session.id, { time: 1, source: 'extension', kind: 'user_message', messageId: 'u1', message: { text: 'Look at this', truncated: false, chars: 12 }, assets: [asset] });
  await upsertMessageEvent(session.id, { time: 2, source: 'extension', kind: 'assistant_message', messageId: 'a1', message: { text: 'A red square.', truncated: false, chars: 13 }, final: true, state: 'final' });

  // Without the user's confirmation, the switch is refused and nothing is sent.
  const refused = await send({ sessionId: session.id, provider: 'ollama', model: 'llava', text: 'What colour was it?' });
  expect(refused.ok).toBe(false);
  expect(refused.error).toMatch(/PROVIDER_SWITCH_CONSENT_REQUIRED/);

  const preview = await history.providerSwitchPreview(session.id, { id: 'ollama', model: 'llava' });
  expect(preview).toMatchObject({ switching: true, from: 'chatgpt', to: 'ollama-local', messages: 2, images: 1, files: 0 });
  const id = randomUUID();
  const accepted = await send({ id, sessionId: session.id, provider: 'ollama', model: 'llava', text: 'What colour was it?',
    providerConsent: { to: preview.to, messages: preview.messages, images: preview.images, files: preview.files } });
  expect(accepted.ok, accepted.error).toBe(true);
  await finished(session.id, `ollama-turn:${id}`);

  const chat = ollamaRequests.find((request) => isChat(request.url))!;
  const [system, user, assistant, current] = chat.body.messages;
  expect(system.role).toBe('system');
  expect(user.role).toBe('user');
  // Ollama's native API carries images as bare base64 beside the text.
  expect(user.content).toBe('Look at this');
  expect(user.images).toHaveLength(1);
  expect(Buffer.from(user.images[0], 'base64').subarray(1, 4).toString('ascii')).toBe('PNG');
  expect(assistant).toEqual({ role: 'assistant', content: 'A red square.' });
  expect(current).toEqual({ role: 'user', content: 'What colour was it?' });

  // A model without vision cannot be handed a new image: the turn fails clearly, the image stays archived.
  const imageTurn = randomUUID();
  const webp = await sharp(png).webp().toBuffer();
  const sentImage = await send({ id: imageTurn, sessionId: session.id, provider: 'ollama', model: 'llama3.2', text: 'And this one?',
    images: [{ name: 'square.webp', dataUrl: `data:image/webp;base64,${webp.toString('base64')}` }],
    providerConsent: { to: 'ollama-local', messages: 0, images: 0, files: 0 } });
  expect(sentImage.ok, sentImage.error).toBe(true);
  const events = await finished(session.id, `ollama-turn:${imageTurn}`);
  expect(events.filter((event) => event.kind === 'chat_error').at(-1)).toMatchObject({ message: { text: expect.stringContaining('cannot read images') } });
  expect(events.filter((event) => event.kind === 'turn_end').at(-1)).toMatchObject({ outcome: 'failed' });
  expect(events.filter((event) => event.kind === 'user_message').at(-1)?.assets?.length).toBe(1);
});

it('catches ChatGPT up on Ollama turns once, and binds a ChatGPT conversation to an Ollama-started chat', async () => {
  const first = randomUUID();
  expect((await send({ id: first, provider: 'ollama', model: 'llama3.2', text: 'Remember the codeword: tangerine.' })).ok).toBe(true);
  await inputSent(first);
  const row = (await input.listInputs()).find((entry) => entry.id === first)!;
  const sessionId = row.deliveredSessionId!;
  await finished(sessionId, `ollama-turn:${first}`);

  const preview = await history.providerSwitchPreview(sessionId, null);
  expect(preview).toMatchObject({ switching: true, from: 'ollama-local', to: 'chatgpt', messages: 2 });
  const second = randomUUID();
  const accepted = await send({ id: second, sessionId, text: 'What was the codeword?',
    providerConsent: { to: 'chatgpt', messages: preview.messages, images: 0, files: 0 } });
  expect(accepted.ok, accepted.error).toBe(true);

  // An Ollama-started chat opens a fresh ChatGPT conversation for its first ChatGPT turn.
  expect((await input.pendingBrowserInputs()).find((entry) => entry.id === second)).toMatchObject({ conversationId: null });
  const claim = await post('/input/claim', { id: second, owner: 'fresh-page', conversationId: null });
  const delivered = claim.body.input.text as string;
  expect(delivered).toContain('[Context from Eve:');
  expect(delivered).toContain('Remember the codeword: tangerine.');
  expect(delivered).toContain('Assistant (Ollama on this computer · llama3.2):');
  expect(delivered.indexOf('[End of context]')).toBeLessThan(delivered.indexOf('What was the codeword?'));

  const chatgpt = randomUUID();
  expect((await post('/input/ack', { id: second, owner: 'fresh-page', conversationId: chatgpt, messageId: 'native-user' })).body.ok).toBe(true);
  const moved = (await getSession(sessionId))!;
  expect(moved.conversationId).toBe(chatgpt);
  expect(moved.provider).toBeUndefined();
  // ChatGPT has now seen everything: no second catch-up, no switch prompt.
  expect(await history.chatGptCatchUp(sessionId, 50_000, 4)).toBeNull();
  expect((await history.providerSwitchPreview(sessionId, null)).switching).toBe(false);
});

it('keeps explicit provider authorization durable as later ChatGPT and voice-style turns extend the history', async () => {
  const conversationId = randomUUID();
  const session = await createSession({ title: 'Durable provider consent', conversationId });
  await upsertMessageEvent(session.id, { time: 1, source: 'extension', kind: 'user_message', messageId: 'u1',
    message: { text: 'Initial GPT context', truncated: false, chars: 19 } });
  await upsertMessageEvent(session.id, { time: 2, source: 'extension', kind: 'assistant_message', messageId: 'a1',
    message: { text: 'Initial answer', truncated: false, chars: 14 }, final: true, state: 'final' });

  const preview = await history.providerSwitchPreview(session.id, { id: 'ollama', model: 'llama3.2' });
  const local = randomUUID();
  expect((await send({ id: local, sessionId: session.id, provider: 'ollama', model: 'llama3.2', text: 'Ask local',
    providerConsent: { to: preview.to, messages: preview.messages, images: preview.images, files: preview.files } })).ok).toBe(true);
  await finished(session.id, `ollama-turn:${local}`);
  expect((await getSession(session.id))?.providerAuthorizations).toEqual(expect.arrayContaining(['chatgpt', 'ollama-local']));

  // Returning to a route that was already part of the explicitly approved switch needs no new consent.
  const back = randomUUID();
  expect((await send({ id: back, sessionId: session.id, text: 'Back on GPT' })).ok).toBe(true);
  expect((await post('/input/claim', { id: back, owner: 'gpt-page', conversationId })).status).toBe(200);
  expect((await post('/input/ack', { id: back, owner: 'gpt-page', conversationId, messageId: 'gpt-user-back' })).body.ok).toBe(true);
  // More GPT/Voice-like transcript rows change context but do not revoke Ollama's authorization.
  await upsertMessageEvent(session.id, { time: Date.now(), source: 'extension', kind: 'assistant_message', messageId: 'gpt-answer-later',
    message: { text: 'A later GPT/voice answer', truncated: false, chars: 24 }, final: true, state: 'final' });
  await upsertMessageEvent(session.id, { time: Date.now() + 1, source: 'extension', kind: 'user_message', messageId: 'voice-user-later',
    message: { text: 'And a later voice turn', truncated: false, chars: 22 } });

  const authorizations = (await getSession(session.id))!.providerAuthorizations ?? [];
  expect((await history.providerSwitchPreview(session.id, { id: 'ollama', model: 'llama3.2' }, false, authorizations)).switching).toBe(false);
  const localAgain = randomUUID();
  expect((await send({ id: localAgain, sessionId: session.id, provider: 'ollama', model: 'llama3.2', text: 'Use the newer context too' })).ok).toBe(true);
  await finished(session.id, `ollama-turn:${localAgain}`);
});

it('keeps a delayed Ollama response on its original model after the user switches back to ChatGPT', async () => {
  const conversationId = randomUUID();
  const session = await createSession({ title: 'Delayed provider provenance', conversationId });
  await upsertMessageEvent(session.id, { time: 1, source: 'extension', kind: 'user_message', messageId: 'u-delay',
    message: { text: 'Start on GPT', truncated: false, chars: 12 } });
  await upsertMessageEvent(session.id, { time: 2, source: 'extension', kind: 'assistant_message', messageId: 'a-delay',
    message: { text: 'GPT answer', truncated: false, chars: 10 }, final: true, state: 'final' });
  const preview = await history.providerSwitchPreview(session.id, { id: 'ollama', model: 'llama3.2' });

  let release!: () => void;
  chatGate = new Promise<void>(resolve => { release = resolve; });
  replyText = 'Delayed Ollama answer';
  try {
    const local = randomUUID();
    expect((await send({ id: local, sessionId: session.id, provider: 'ollama', model: 'llama3.2', text: 'Take your time',
      providerConsent: { to: preview.to, messages: preview.messages, images: preview.images, files: preview.files } })).ok).toBe(true);
    await inputSent(local);

    // A real app-authored GPT turn may be admitted while the old local request is still in
    // flight. The browser owns that new turn; the delayed local reply keeps its original model.
    const back = randomUUID();
    expect((await send({ id: back, sessionId: session.id, text: 'Continue on GPT meanwhile' })).ok).toBe(true);
    expect((await post('/input/claim', { id: back, owner: 'gpt-page-delay', conversationId })).status).toBe(200);
    const ack = await post('/input/ack', { id: back, owner: 'gpt-page-delay', conversationId, messageId: 'gpt-user-delay' });
    expect(ack.status, JSON.stringify(ack.body)).toBe(200);
    expect(ack.body.ok, JSON.stringify(ack.body)).toBe(true);
    await upsertMessageEvent(session.id, { time: Date.now() + 1, source: 'extension', kind: 'assistant_message', messageId: 'gpt-answer-delay',
      message: { text: 'GPT continued', truncated: false, chars: 13 }, final: true, state: 'final' });
    expect((await getSession(session.id))?.provider).toBeUndefined();

    release();
    const events = await finished(session.id, `ollama-turn:${local}`);
    expect(events.find(event => event.kind === 'assistant_message' && event.messageId === `ollama-reply:${local}`)).toMatchObject({
      provider: { id: 'ollama', model: 'llama3.2' }, message: { text: 'Delayed Ollama answer' }
    });
    // A late reply never becomes the composer's active provider; user-turn provenance owns that.
    expect((await getSession(session.id))?.provider).toBeUndefined();
  } finally {
    chatGate = null;
  }
});

it('authorizes each privacy route independently and never expands consent just because history grew', async () => {
  const session = await createSession({ title: 'Multiple provider routes', conversationId: randomUUID() });
  await upsertMessageEvent(session.id, { time: 1, source: 'extension', kind: 'user_message', messageId: 'u-multi',
    message: { text: 'Shared context', truncated: false, chars: 14 } });
  const localProvider = { id: 'ollama', model: 'llama3.2' } as const;
  const localPreview = await history.providerSwitchPreview(session.id, localProvider);
  await history.admitChatProvider({ sessionId: session.id, provider: 'ollama', model: 'llama3.2',
    providerConsent: { to: localPreview.to, messages: localPreview.messages, images: 0, files: 0 } }, session);
  let stored = (await getSession(session.id))!;
  expect(stored.providerAuthorizations).toEqual(expect.arrayContaining(['chatgpt', 'ollama-local']));

  const cloudProvider = { id: 'ollama', model: 'gemma4:cloud' } as const;
  await expect(history.admitChatProvider({ sessionId: session.id, provider: 'ollama', model: 'gemma4:cloud' }, stored))
    .rejects.toThrow(/PROVIDER_SWITCH_CONSENT_REQUIRED/);
  const cloudPreview = await history.providerSwitchPreview(session.id, cloudProvider, false, stored.providerAuthorizations ?? []);
  await history.admitChatProvider({ sessionId: session.id, provider: 'ollama', model: 'gemma4:cloud',
    providerConsent: { to: cloudPreview.to, messages: cloudPreview.messages, images: 0, files: 0 } }, stored);
  stored = (await getSession(session.id))!;
  expect(stored.providerAuthorizations).toEqual(expect.arrayContaining(['chatgpt', 'ollama-local', 'ollama-cloud']));

  await upsertMessageEvent(session.id, { time: 2, source: 'extension', kind: 'assistant_message', messageId: 'a-multi',
    message: { text: 'Context grew', truncated: false, chars: 12 }, final: true, state: 'final' });
  await expect(history.admitChatProvider({ sessionId: session.id, provider: 'ollama', model: 'llama3.2' }, stored)).resolves.toBeUndefined();
  await expect(history.admitChatProvider({ sessionId: session.id, provider: 'ollama', model: 'gemma4:cloud' }, stored)).resolves.toBeUndefined();
});

it('keeps a local-only chat on this computer and labels cloud models honestly', async () => {
  const session = await createSession({ title: 'Private', conversationId: `ollama-${randomUUID()}` });
  const locked = await handlers.get('sessions:setLocalOnly')!(rendererEvent, { id: session.id, localOnly: true });
  expect(locked.ok, locked.error).toBe(true);
  expect((await send({ sessionId: session.id, provider: 'ollama', model: 'gemma4:cloud' })).error).toMatch(/local only/i);
  expect((await send({ sessionId: session.id })).error).toMatch(/local only/i);

  expect(history.providerRoute({ id: 'ollama', model: 'gemma4:cloud' })).toBe('ollama-cloud');
  expect(history.providerRoute({ id: 'ollama', model: 'gpt-oss:120b-cloud' })).toBe('ollama-cloud');
  expect(history.providerRoute({ id: 'ollama', model: 'llama3.2' })).toBe('ollama-local');
  expect(history.providerRoute({ id: 'ollama', model: 'llama3.2' }, 'https://ollama.com/v1')).toBe('ollama-cloud');

  const models = await handlers.get('ollama:models')!(rendererEvent, undefined);
  expect(models.data).toEqual([
    { id: 'gemma4:cloud', cloud: true, installed: true, vision: true, route: 'ollama-cloud' },
    { id: 'llama3.2', cloud: false, installed: true, vision: false, route: 'ollama-local' },
    { id: 'llava', cloud: false, installed: true, vision: true, route: 'ollama-local' },
    // The cloud catalog under the local app's cloud names; gemma4:31b is already the gemma4:cloud stub.
    { id: 'kimi-k3:cloud', cloud: true, installed: false, route: 'ollama-cloud' },
    { id: 'mistral-large-3:675b-cloud', cloud: true, installed: false, route: 'ollama-cloud' }
  ]);
});

it('pulls a cloud model picked from the catalog before its first turn, never a local model', async () => {
  await handlers.get('ollama:models')!(rendererEvent, undefined);
  const id = randomUUID();
  expect((await send({ id, provider: 'ollama', model: 'kimi-k3:cloud', text: 'Hello cloud' })).ok).toBe(true);
  await inputSent(id);
  const row = (await input.listInputs()).find(entry => entry.id === id)!;
  await finished(row.deliveredSessionId!, `ollama-turn:${id}`);
  expect(pulled).toEqual(['kimi-k3:cloud']);
  expect(ollamaRequests.find(request => isChat(request.url))?.body.model).toBe('kimi-k3:cloud');

  const local = randomUUID();
  expect((await send({ id: local, provider: 'ollama', model: 'llama3.2', text: 'Hello local' })).ok).toBe(true);
  await inputSent(local);
  expect(pulled).toEqual(['kimi-k3:cloud']);
});

it('starts a new chat locked to this computer when Local only is ticked before the first send', async () => {
  expect((await send({ provider: 'ollama', model: 'gemma4:cloud', localOnly: true })).error).toMatch(/model on this computer/);
  const id = randomUUID();
  expect((await send({ id, provider: 'ollama', model: 'llama3.2', localOnly: true, text: 'Private start' })).ok).toBe(true);
  await inputSent(id);
  const session = (await getSession((await input.listInputs()).find(row => row.id === id)!.deliveredSessionId!))!;
  expect(session.localOnly).toBe(true);
  // An existing chat changes the lock in its options, not on a send.
  expect((await send({ sessionId: session.id, provider: 'ollama', model: 'llama3.2', localOnly: true })).ok).toBe(false);
});

it('sends the stored Ollama key only to an HTTPS endpoint', async () => {
  const { ollamaHeaders } = await import('../src/main/ollama-client.js');
  await setSecret('ollamaApiKey', 'test-key-value');
  try {
    expect((await ollamaHeaders('https://ollama.com/v1')).authorization).toBe('Bearer test-key-value');
    expect((await ollamaHeaders('http://127.0.0.1:11434/v1')).authorization).toBeUndefined();
  } finally {
    await clearSecret('ollamaApiKey');
  }
});

it('previews and enqueues a switch on a long cold chat promptly, preparing the Ollama payload only afterwards', async () => {
  const { flushSessions, writeOverflowText } = await import('../src/main/session/store.js');
  const { onLog } = await import('../src/main/logger.js');
  const conversationId = randomUUID();
  const session = await createSession({ title: 'Long GPT chat', conversationId });
  const long = 'x'.repeat(20_000);
  for (let turn = 0; turn < 300; turn++) {
    const at = 1_000 + turn * 10;
    await upsertMessageEvent(session.id, { time: at, source: 'extension', kind: 'user_message', messageId: `u${turn}`,
      message: { text: `Question ${turn}`, truncated: false, chars: 12 },
      ...(turn % 25 === 0 ? { attachments: [{ id: randomUUID(), name: `notes-${turn}.pdf`, size: 1000, mimeType: 'application/pdf' }] } : {}) });
    const overflow = turn % 10 === 0 ? await writeOverflowText(session.id, long) : null;
    await upsertMessageEvent(session.id, { time: at + 5, source: 'extension', kind: 'assistant_message', messageId: `a${turn}`,
      message: overflow ? { text: long.slice(0, 12_000), truncated: true, chars: long.length, assetId: overflow } : { text: `Answer ${turn}`, truncated: false, chars: 9 },
      final: true, state: 'final' });
  }
  // Cold: the chat is not open in this process, as after a restart.
  await flushSessions();
  resetSessionStoreForTests();
  initSessionStore(directory);

  const lines: string[] = [];
  const stopLog = onLog(entry => { if (entry.message.includes('provider-switch timing')) lines.push(entry.message); });
  try {
    const traceId = randomUUID();
    const startedAt = Date.now();
    const preview = await handlers.get('sessions:providerPreview')!(rendererEvent, { id: session.id, provider: { id: 'ollama', model: 'llama3.2' }, traceId });
    const previewMs = Date.now() - startedAt;
    expect(preview.ok, preview.error).toBe(true);
    expect(preview.data).toMatchObject({ switching: true, messages: 600, files: 12 });
    expect(previewMs).toBeLessThan(5_000);
    // Consent counts rows; it never reads the 30 long answers' overflow text.
    expect(lines.find(line => line.includes(`trace=${traceId.slice(0, 8)}`) && line.includes('step=archivedTurns'))).toContain('overflow_reads=0');

    // Hold Ollama's answer: the send must return (durably queued) while the payload is still pending.
    let release!: () => void;
    chatGate = new Promise<void>(resolve => { release = resolve; });
    const id = randomUUID();
    const sendStartedAt = Date.now();
    const accepted = await send({ id, sessionId: session.id, provider: 'ollama', model: 'llama3.2', text: 'Continue here',
      providerConsent: { to: preview.data.to, messages: preview.data.messages, images: preview.data.images, files: preview.data.files } });
    expect(accepted.ok, accepted.error).toBe(true);
    expect(Date.now() - sendStartedAt).toBeLessThan(5_000);
    expect((await input.listInputs()).find(row => row.id === id)).toBeTruthy();
    expect(ollamaRequests.some(request => isChat(request.url) && request.body?.messages)).toBe(false);
    release();
    await finished(session.id, `ollama-turn:${id}`);
    const chat = ollamaRequests.find(request => isChat(request.url))!;
    // The real payload, built after enqueue, does carry the long answers in full.
    expect(chat.body.messages.some((message: { content: unknown }) => typeof message.content === 'string' && message.content.length === long.length)).toBe(true);
  } finally {
    stopLog();
    chatGate = null;
  }
}, 60_000);


/** Restart Eve's session store from disk, as an app restart does. */
async function restartStore() {
  await flushSessions();
  resetSessionStoreForTests();
  initSessionStore(directory);
}

/** Rebuild the acceptance chat from the canonical store, without unrelated test sessions. */
async function rebuildArchive(name: string, sessionId: string) {
  const runtime = new ArchiveRuntime({
    archiveRoot: `${directory}/${name}`, writerVersion: 'acceptance', providerRoute: history.providerRoute,
    source: {
      listSessionIds: async () => [sessionId],
      readSession: async (sessionId) => {
        const summary = await getSession(sessionId);
        return summary ? { summary, events: await readEvents(sessionId) } : null;
      },
      readAsset: async (sessionId, assetId) => await readAsset(sessionId, assetId)
    }
  });
  await runtime.start();
  await runtime.drain();
  await runtime.rebuildDerived();
  return runtime;
}

async function sendAndFinish(fields: Record<string, unknown>) {
  const id = randomUUID();
  const accepted = await send({ id, ...fields });
  expect(accepted.ok, accepted.error).toBe(true);
  await inputSent(id);
  const sessionId = (await input.listInputs()).find((row) => row.id === id)!.deliveredSessionId!;
  await finished(sessionId, `${fields.provider === 'copilot' ? 'copilot-turn' : 'ollama-turn'}:${id}`);
  return sessionId;
}

it('acceptance A: a local Ollama chat stays complete and readable with Eve offline, across a restart and an archive rebuild', async () => {
  offline = true;
  offlineAttempts.length = 0;
  try {
    replyText = 'First offline answer from the local model.';
    const sessionId = await sendAndFinish({ provider: 'ollama', model: 'llama3.2', text: 'Are you there with no internet?' });
    replyText = 'Second offline answer, still local.';
    await sendAndFinish({ sessionId, provider: 'ollama', model: 'llama3.2', text: 'And a second question?' });

    // Only the local daemon was asked; nothing tried to reach the internet.
    expect(ollamaRequests.length).toBeGreaterThan(0);
    expect(ollamaRequests.every((request) => request.url.startsWith('http://127.0.0.1:11434/'))).toBe(true);
    expect(offlineAttempts).toEqual([]);

    await restartStore();
    const rows = (await readEvents(sessionId, { kinds: ['user_message', 'assistant_message'] }))
      .map((event) => event.kind === 'user_message' || event.kind === 'assistant_message'
        ? [event.kind, event.message.text, event.provider ? `${event.provider.id}:${event.provider.model}` : null, event.kind === 'assistant_message' ? event.final : null] : []);
    expect(rows).toEqual([
      ['user_message', 'Are you there with no internet?', 'ollama:llama3.2', null],
      ['assistant_message', 'First offline answer from the local model.', 'ollama:llama3.2', true],
      ['user_message', 'And a second question?', 'ollama:llama3.2', null],
      ['assistant_message', 'Second offline answer, still local.', 'ollama:llama3.2', true]
    ]);
    expect(history.providerRoute({ id: 'ollama', model: 'llama3.2' })).toBe('ollama-local');

    // The archive rebuilds from the local store alone and holds the words, not ids.
    const runtime = await rebuildArchive('archive-offline-local', sessionId);
    try {
      const archived = await runtime.store.readSession(sessionId);
      const texts = archived.events.filter((event) => event.kind === 'user_message' || event.kind === 'assistant_message')
        .map((event) => [event.kind, (event.payload as { text?: string }).text]);
      expect(texts).toEqual([
        ['user_message', 'Are you there with no internet?'],
        ['assistant_message', 'First offline answer from the local model.'],
        ['user_message', 'And a second question?'],
        ['assistant_message', 'Second offline answer, still local.']
      ]);
      expect((await runtime.search('offline answer')).length).toBeGreaterThan(0);
      expect(archived.events.filter((event) => event.kind === 'assistant_message').map((event) => event.provider))
        .toEqual([expect.objectContaining({ provider: 'ollama-local', model: 'llama3.2' }), expect.objectContaining({ provider: 'ollama-local', model: 'llama3.2' })]);
    } finally {
      await runtime.dispose();
    }
    expect(offlineAttempts).toEqual([]);
  } finally {
    offline = false;
  }
}, 60_000);

it('acceptance C: an Ollama Cloud chat is archived locally as cloud and stays readable once the cloud is unreachable', async () => {
  offline = false;
  replyText = 'An answer from Ollama Cloud.';
  const sessionId = await sendAndFinish({ provider: 'ollama', model: 'gemma4:cloud', text: 'Hello cloud' });
  expect(history.providerRoute({ id: 'ollama', model: 'gemma4:cloud' })).toBe('ollama-cloud');
  const reply = (await readEvents(sessionId, { kinds: ['assistant_message'] }))[0];
  expect(reply).toMatchObject({ final: true, provider: { id: 'ollama', model: 'gemma4:cloud' }, message: { text: 'An answer from Ollama Cloud.' } });

  offline = true;
  offlineAttempts.length = 0;
  try {
    await restartStore();
    const runtime = await rebuildArchive('archive-offline-cloud', sessionId);
    try {
      const archived = await runtime.store.readSession(sessionId);
      const assistant = archived.events.find((event) => event.kind === 'assistant_message')!;
      expect((assistant.payload as { text?: string }).text).toBe('An answer from Ollama Cloud.');
      expect(assistant.provider).toMatchObject({ provider: 'ollama-cloud', model: 'gemma4:cloud' });
    } finally {
      await runtime.dispose();
    }
    // Reading the archived cloud chat needs no network at all.
    expect(offlineAttempts).toEqual([]);
  } finally {
    offline = false;
  }
}, 60_000);


const { resetOpenRouterCatalogForTests, verifyOpenRouterKey } = await import('../src/main/openrouter-client.js');

it('verifies a saved OpenRouter key without billing a chat and diagnoses a rejected auth header', async () => {
  await setSecret('openRouterApiKey', 'or-probe-test');
  try {
    const requests: Array<{ url: string; auth: string | null; method: string | undefined }> = [];
    const accepted = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      requests.push({ url: String(input), auth: new Headers(init?.headers).get('authorization'), method: init?.method });
      return Response.json({ data: { label: 'Test' } });
    };
    await expect(verifyOpenRouterKey(accepted as typeof fetch)).resolves.toBeUndefined();
    expect(requests).toEqual([{ url: 'https://openrouter.ai/api/v1/key', auth: 'Bearer or-probe-test', method: undefined }]);
    const rejected = async (): Promise<Response> => Response.json({ error: { message: 'Missing Authentication header' } }, { status: 401 });
    await expect(verifyOpenRouterKey(rejected as typeof fetch)).rejects.toThrow(/401\/403.*VPN\/proxy/i);
  } finally {
    await clearSecret('openRouterApiKey');
  }
  const neverCalled = vi.fn();
  await expect(verifyOpenRouterKey(neverCalled)).rejects.toThrow(/Add an OpenRouter API key/);
  expect(neverCalled).not.toHaveBeenCalled();
});

it('completes OpenRouter-only setup without a ChatGPT tunnel and refuses a stripped key or disabled archive', async () => {
  const complete = handlers.get('setup:completeOpenRouter')!;
  const defaults = defaultConfig();
  await saveConfig({ ...defaults, tunnel: { ...defaults.tunnel, tunnelId: '' } });
  await setSecret('openRouterApiKey', 'or-probe-test');
  try {
    resetOpenRouterCatalogForTests();
    const accepted = await complete(rendererEvent, { model: 'stepfun/step-5-preview' });
    expect(accepted.ok).toBe(true);
    expect(accepted.data.config.onboarding).toEqual({ complete: true, provider: 'openrouter', model: 'stepfun/step-5-preview' });
    expect(routerRequests.filter(row => row.url.endsWith('/key'))).toHaveLength(1);
    expect(routerRequests.some(row => row.url.endsWith('/chat/completions'))).toBe(false);

    await saveConfig({ ...defaults, sessions: { ...defaults.sessions, record: false } });
    const disabled = await complete(rendererEvent, { model: 'stepfun/step-5-preview' });
    expect(disabled.ok).toBe(false);
    expect(disabled.error).toMatch(/session recording/i);
    expect((await import('../src/main/config.js')).getConfig().onboarding?.complete).toBe(false);

    await saveConfig(defaults);
    await setSecret('openRouterApiKey', 'or-stripped-test');
    const rejected = await complete(rendererEvent, { model: 'stepfun/step-5-preview' });
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toMatch(/401\/403/);
    expect((await import('../src/main/config.js')).getConfig().onboarding?.complete).toBe(false);
  } finally {
    await clearSecret('openRouterApiKey');
  }
});

it('verifies a stored OpenRouter key from Settings without sending a model request', async () => {
  const check = handlers.get('openrouter:verifyKey')!;
  await setSecret('openRouterApiKey', 'or-test-key');
  try {
    expect((await check(rendererEvent, undefined)).data).toBe(true);
    expect(routerRequests.filter((row) => row.url.endsWith('/key'))).toHaveLength(1);
    expect(routerRequests.some((row) => row.url.endsWith('/chat/completions'))).toBe(false);
    await setSecret('openRouterApiKey', 'or-stripped-test');
    const refused = await check(rendererEvent, undefined);
    expect(refused.ok).toBe(false);
    expect(refused.error).toMatch(/401\/403/);
    expect(routerRequests.some((row) => row.url.endsWith('/chat/completions'))).toBe(false);
  } finally {
    await clearSecret('openRouterApiKey');
  }
});

it('stops before OpenRouter model usage on 401 preflight and never replays a 401 chat', async () => {
  resetOpenRouterCatalogForTests();
  async function failedChat() {
    const id = randomUUID();
    expect((await send({ id, provider: 'openrouter', model: 'stepfun/step-5-preview' })).ok).toBe(true);
    await inputSent(id);
    const sessionId = (await input.listInputs()).find((row) => row.id === id)!.deliveredSessionId!;
    return finished(sessionId, `ollama-turn:${id}`);
  }
  await setSecret('openRouterApiKey', 'or-stripped-test');
  try {
    const refused = await failedChat();
    expect(refused.find((event) => event.kind === 'chat_error')?.message.text).toMatch(/401\/403/);
    expect(routerRequests.some((row) => row.url.endsWith('/chat/completions'))).toBe(false);

    routerRequests.length = 0;
    await setSecret('openRouterApiKey', 'or-test-key');
    routerChatUnauthorized = true;
    const mismatch = await failedChat();
    expect(mismatch.find((event) => event.kind === 'chat_error')?.message.text).toMatch(/key was accepted.*\/chat\/completions refused/i);
    expect(routerRequests.filter((row) => row.url.endsWith('/chat/completions'))).toHaveLength(1);
    expect(routerRequests.filter((row) => row.url.endsWith('/key'))).toHaveLength(1);
  } finally {
    routerChatUnauthorized = false;
    await clearSecret('openRouterApiKey');
  }
});

it('answers an OpenRouter chat with the stored key and archives it as OpenRouter', async () => {
  resetOpenRouterCatalogForTests();
  await setSecret('openRouterApiKey', 'or-test-key');
  try {
    routerReply = 'Step 5 says hello.';
    const sessionId = await sendAndFinish({ provider: 'openrouter', model: 'stepfun/step-5-preview', text: 'Hello Step 5' });
    const rows = await readEvents(sessionId, { kinds: ['user_message', 'assistant_message'] });
    expect(rows.find((event) => event.kind === 'assistant_message')).toMatchObject({
      final: true, provider: { id: 'openrouter', model: 'stepfun/step-5-preview' }, message: { text: 'Step 5 says hello.' }
    });
    expect(history.providerRoute({ id: 'openrouter', model: 'stepfun/step-5-preview' })).toBe('openrouter');
    const chat = routerRequests.find((request) => request.url.endsWith('/chat/completions'))!;
    expect(new Headers(chat.headers).get('authorization')).toBe('Bearer or-test-key');
    expect(routerRequests.filter((request) => request.url.endsWith('/key'))).toHaveLength(1);
    expect(chat.headers['X-Title']).toBe('ParadigmEve');
    expect(chat.body).toMatchObject({ model: 'stepfun/step-5-preview', stream: false });
    expect(Array.isArray(chat.body.tools) && chat.body.tools.length > 0).toBe(true);
    expect(chat.body.tools.some((tool: any) => tool.function?.name === 'video')).toBe(true);
    expect(chat.body.tools.some((tool: any) => tool.function?.name === 'exec_command')).toBe(false);
    // The key goes to OpenRouter only, never to Ollama.
    expect(ollamaRequests.every((request) => !JSON.stringify(request.headers).includes('or-test-key'))).toBe(true);

    const runtime = await rebuildArchive('archive-openrouter', sessionId);
    try {
      const assistant = (await runtime.store.readSession(sessionId)).events.find((event) => event.kind === 'assistant_message')!;
      expect(assistant.provider).toMatchObject({ provider: 'openrouter', model: 'stepfun/step-5-preview' });
    } finally {
      await runtime.dispose();
    }
  } finally {
    await clearSecret('openRouterApiKey');
  }
});

it('records an OpenRouter output limit as a failed turn, without replay or final assistant message', async () => {
  resetOpenRouterCatalogForTests();
  await setSecret('openRouterApiKey', 'or-test-key');
  try {
    agentReplies = [{ choices: [{ finish_reason: 'length', message: { content: 'truncated provider answer' } }] }];
    const id = randomUUID();
    expect((await send({ id, provider: 'openrouter', model: 'stepfun/step-5-preview' })).ok).toBe(true);
    await inputSent(id);
    const sessionId = (await input.listInputs()).find(row => row.id === id)!.deliveredSessionId!;
    const events = await finished(sessionId, `ollama-turn:${id}`);
    expect(events.filter(event => event.kind === 'turn_end')).toEqual([expect.objectContaining({ outcome: 'failed' })]);
    expect(events.find(event => event.kind === 'chat_error')?.message.text).toContain('OPENROUTER_OUTPUT_LIMIT');
    expect(events.some(event => event.kind === 'assistant_message' && event.final)).toBe(false);
    expect(routerRequests.filter(row => row.url.endsWith('/chat/completions'))).toHaveLength(1);
    expect(routerRequests.filter(row => row.url.endsWith('/key'))).toHaveLength(1);
  } finally {
    await clearSecret('openRouterApiKey');
  }
});

it('asks a model without tool support plainly, and says clearly when the OpenRouter key is missing', async () => {
  resetOpenRouterCatalogForTests();
  await setSecret('openRouterApiKey', 'or-test-key');
  try {
    await sendAndFinish({ provider: 'openrouter', model: 'plain/no-tools', text: 'Plain question' });
    const chat = routerRequests.find((request) => request.url.endsWith('/chat/completions'))!;
    expect(chat.body.tools).toBeUndefined();
  } finally {
    await clearSecret('openRouterApiKey');
  }
  routerRequests.length = 0;
  const id = randomUUID();
  expect((await send({ id, provider: 'openrouter', model: 'stepfun/step-5-preview', text: 'No key yet' })).ok).toBe(true);
  await inputSent(id);
  const sessionId = (await input.listInputs()).find((row) => row.id === id)!.deliveredSessionId!;
  const events = await finished(sessionId, `ollama-turn:${id}`);
  expect(events.find((event) => event.kind === 'chat_error')).toMatchObject({ message: { text: expect.stringContaining('OpenRouter needs an API key') } });
  expect(events.filter((event) => event.kind === 'turn_end').at(-1)).toMatchObject({ outcome: 'failed' });
  expect(routerRequests.some((request) => request.url.endsWith('/chat/completions'))).toBe(false);
});

it('keeps OpenRouter out of local-only chats and asks before handing a chat to it', async () => {
  // A new chat cannot start local only on OpenRouter.
  const refused = await send({ id: randomUUID(), provider: 'openrouter', model: 'stepfun/step-5-preview', text: 'secret', localOnly: true });
  expect(refused.ok).toBe(false);

  const sessionId = await sendAndFinish({ provider: 'ollama', model: 'llama3.2', text: 'A local start' });
  const preview = await history.providerSwitchPreview(sessionId, { id: 'openrouter', model: 'stepfun/step-5-preview' });
  expect(preview).toMatchObject({ switching: true, to: 'openrouter', toLabel: 'OpenRouter' });
  // Without that consent the send is refused.
  const unconsented = await send({ id: randomUUID(), sessionId, provider: 'openrouter', model: 'stepfun/step-5-preview', text: 'Go remote' });
  expect(unconsented.ok).toBe(false);
});

it('treats Microsoft Copilot as a remote provider route and keeps it out of local-only chats', async () => {
  const refused = await send({ id: randomUUID(), provider: 'copilot', model: 'copilot', text: 'secret', localOnly: true });
  expect(refused.ok).toBe(false);

  const sessionId = await sendAndFinish({ provider: 'ollama', model: 'llama3.2', text: 'A local start' });
  const preview = await history.providerSwitchPreview(sessionId, { id: 'copilot', model: 'copilot' });
  expect(preview).toMatchObject({ switching: true, to: 'copilot', toLabel: 'Microsoft Copilot' });
  const unconsented = await send({ id: randomUUID(), sessionId, provider: 'copilot', model: 'copilot', text: 'Go to Copilot' });
  expect(unconsented.ok).toBe(false);
});

it('fails a Copilot turn fast when the gateway is not authenticated and never calls chat completions', async () => {
  const id = randomUUID();
  expect((await send({ id, provider: 'copilot', model: 'copilot', text: 'Hello Copilot' })).ok).toBe(true);
  await inputSent(id);
  const sessionId = (await input.listInputs()).find((row) => row.id === id)!.deliveredSessionId!;
  const events = await finished(sessionId, `copilot-turn:${id}`);
  expect(events.find((event) => event.kind === 'chat_error')).toMatchObject({
    message: { text: expect.stringContaining('Copilot gateway has no known signed-in account') }
  });
  expect(events.filter((event) => event.kind === 'turn_end').at(-1)).toMatchObject({ outcome: 'failed' });
  expect(copilotRequests.some((request) => request.url.endsWith('/health'))).toBe(true);
  expect(copilotRequests.some((request) => request.url.endsWith('/v1/chat/completions'))).toBe(false);
});

it('renews an expired Copilot token silently before the send, with one renewal and one chat request', async () => {
  copilotKnownAccount = true;
  copilotRefreshable = true;
  copilotReply = 'COPILOT_REFRESH_OK';
  const sessionId = await sendAndFinish({ provider: 'copilot', model: 'copilot', text: 'Hello after token expiry' });
  const events = await readEvents(sessionId, { kinds: ['assistant_message', 'turn_end'] });
  expect(events.find((event) => event.kind === 'assistant_message')).toMatchObject({
    provider: { id: 'copilot', model: 'copilot' }, message: { text: 'COPILOT_REFRESH_OK' }
  });
  expect(events.find((event) => event.kind === 'turn_end')).toMatchObject({ outcome: 'completed' });
  const urls = copilotRequests.map((request) => request.url.replace('http://127.0.0.1:8000', ''));
  expect(urls.filter((url) => url === '/v1/auth/renew')).toHaveLength(1);
  expect(urls.filter((url) => url === '/v1/chat/completions')).toHaveLength(1);
  expect(urls.indexOf('/v1/auth/renew')).toBeLessThan(urls.indexOf('/v1/chat/completions'));
});

it.each([
  ['reauth_required', 'COPILOT_REAUTH_REQUIRED'],
  ['offline', 'COPILOT_AUTH_OFFLINE'],
  ['account_mismatch', 'COPILOT_ACCOUNT_CHANGED']
])('refuses a Copilot turn whose sign-in renewal ends in %s before anything is staged or sent', async (outcome, code) => {
  copilotKnownAccount = true;
  copilotRenewOutcome = outcome;
  const id = randomUUID();
  expect((await send({ id, provider: 'copilot', model: 'copilot', text: 'Hello after a long sleep' })).ok).toBe(true);
  await inputSent(id);
  const sessionId = (await input.listInputs()).find((row) => row.id === id)!.deliveredSessionId!;
  const events = await finished(sessionId, `copilot-turn:${id}`);
  const error = events.find((event) => event.kind === 'chat_error') as { message: { text: string } };
  expect(error.message.text).toContain(code);
  expect(error.message.text).toContain('Nothing was sent');
  expect(error.message.text).not.toContain('UNCERTAIN');
  expect(copilotRequests.some((request) => request.url.endsWith('/v1/chat/completions'))).toBe(false);
  // No dispatch boundary was written, so the chat is not fenced as an uncertain send...
  const { copilotConversationForTests } = await import('../src/main/copilot-conversations.js');
  expect(await copilotConversationForTests(sessionId)).toBeNull();

  // ...and once the person has signed in again, the same chat sends both messages exactly once.
  copilotAuthenticated = true;
  copilotReply = 'COPILOT_RECONNECTED_OK';
  const retry = randomUUID();
  expect((await send({ id: retry, sessionId, provider: 'copilot', model: 'copilot', text: 'Second try' })).ok).toBe(true);
  await finished(sessionId, `copilot-turn:${retry}`);
  const chats = copilotRequests.filter((request) => request.url.endsWith('/v1/chat/completions'));
  expect(chats).toHaveLength(1);
  const prompt = String(chats[0]!.body.messages[0].content);
  expect(prompt.split('Hello after a long sleep')).toHaveLength(2);
  expect(prompt).toContain('Second try');
  expect((await readEvents(sessionId, { kinds: ['assistant_message'] })).at(-1)).toMatchObject({ message: { text: 'COPILOT_RECONNECTED_OK' } });
});

it('answers an authenticated Copilot turn through the gateway and archives provider provenance', async () => {
  copilotAuthenticated = true;
  copilotReply = 'COPILOT_E2E_OK';
  const sessionId = await sendAndFinish({ provider: 'copilot', model: 'copilot', text: 'Reply with COPILOT_E2E_OK' });
  const rows = await readEvents(sessionId, { kinds: ['assistant_message', 'turn_end'] });
  expect(rows.find((event) => event.kind === 'assistant_message')).toMatchObject({
    final: true,
    provider: { id: 'copilot', model: 'copilot', transport: 'gateway' },
    message: { text: 'COPILOT_E2E_OK' }
  });
  expect(rows.find((event) => event.kind === 'turn_end')).toMatchObject({ outcome: 'completed' });
  expect(copilotRequests.some((request) => request.url.endsWith('/health'))).toBe(true);
  expect(copilotRequests.some((request) => request.url.endsWith('/v1/models'))).toBe(true);
  expect(copilotRequests.some((request) => request.url.endsWith('/v1/chat/completions'))).toBe(true);
  const firstTurn = copilotRequests.find((request) => request.url.endsWith('/v1/chat/completions'))!;
  expect(JSON.stringify(firstTurn.body)).toContain('video');
});

it('offers the worker broker to a personal Copilot account so it can dispatch Gemini or other workers', async () => {
  const base = defaultConfig();
  await saveConfig({ ...base, multiAgent: { ...base.multiAgent, enabled: true } });
  copilotAuthenticated = true;
  copilotReply = 'COPILOT_AGENTS_OK';
  await sendAndFinish({ provider: 'copilot', model: 'copilot', text: 'Use a worker.' });
  const chat = copilotRequests.find((request) => request.url.endsWith('/v1/chat/completions'))!;
  expect(JSON.stringify(chat.body)).toContain('\\"name\\":\\"agents\\"');
});

it('lets a work Copilot account start only local Ollama workers, never cloud ones', async () => {
  const base = defaultConfig();
  const workers = (workerRuntime: 'ollama' | 'antigravity' | 'chatgpt' | 'openrouter', model: string, endpoint = '') => saveConfig({
    ...base,
    multiAgent: { ...base.multiAgent, enabled: true, workerRuntime,
      experimentalApiWorkers: { enabled: true, provider: workerRuntime === 'ollama' || workerRuntime === 'openrouter' ? workerRuntime : null, model } },
    agentRuntime: { ...base.agentRuntime, ollama: { ...base.agentRuntime.ollama, endpoint } }
  });
  await workers('ollama', 'llama3.2');
  expect(businessWorkerRefusal()).toBeNull();
  await saveConfig({ ...base, multiAgent: { ...base.multiAgent, enabled: true, workerRuntime: 'llamacpp',
    experimentalApiWorkers: { enabled: true, provider: 'llamacpp', model: 'Ternary-Bonsai-2.5-27B-Q2_0.gguf' } } });
  expect(businessWorkerRefusal()).toBeNull();
  for (const [runtime, model, endpoint] of [
    ['ollama', 'gpt-oss:120b-cloud', ''],
    ['ollama', 'llama3.2', 'https://ollama.com/v1'],
    ['antigravity', '', ''],
    ['chatgpt', '', ''],
    ['openrouter', 'some/model', '']
  ] as const) {
    await workers(runtime, model, endpoint);
    expect(businessWorkerRefusal(), `${runtime} ${model} ${endpoint}`).toMatch(/^COPILOT_BUSINESS_LOCAL_WORKERS_ONLY/);
  }
});

it('executes a genuine Eve Core read from a mocked Copilot tool request and returns its result to Copilot', async () => {
  copilotAuthenticated = true;
  copilotReplies = [
    '{"kind":"tool_calls","calls":[{"id":"read-guide","name":"read","arguments":{"paths":["/paradigmeve-eveal/EVEAL.md"]}}]}',
    '{"kind":"final","content":"I received Eve’s verified file-reading result."}'
  ];
  const sessionId = await sendAndFinish({
    provider: 'copilot', model: 'copilot', text: 'Read /paradigmeve-eveal/EVEAL.md with Eve.'
  });
  const events = await readEvents(sessionId, { kinds: ['tool_call', 'assistant_message', 'turn_end'] });
  const calls = events.filter(event => event.kind === 'tool_call').map(event => event.call);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ tool: 'read', contentRecipient: 'copilot', conversationId: expect.stringMatching(/^copilot-/) });
  expect(copilotRequests.filter(request => request.url.endsWith('/v1/chat/completions'))).toHaveLength(2);
  const prompts = copilotRequests.filter(request => request.url.endsWith('/v1/chat/completions'))
    .map(request => JSON.stringify(request.body));
  expect(prompts[1]).toContain('EVE VERIFIED TOOL RESULT');
  expect(events.find(event => event.kind === 'assistant_message')).toMatchObject({
    message: { text: 'I received Eve’s verified file-reading result.' }
  });
  expect(events.find(event => event.kind === 'turn_end')).toMatchObject({ outcome: 'completed' });
  const requests = copilotRequests.filter(row => row.url.endsWith('/v1/chat/completions'));
  expect(requests.map(row => row.body.conversation_id)).toEqual([
    null, '00000000-0000-4000-8000-000000000001'
  ]);
  expect(requests.every(row => row.body.expected_account_fingerprint === copilotAccountFingerprint)).toBe(true);
});

it('continues the same Microsoft chat on the next Eve turn without replaying prior user/assistant messages', async () => {
  copilotAuthenticated = true;
  copilotReply = '{"kind":"final","content":"Copilot confirmed."}';
  const sessionId = await sendAndFinish({
    provider: 'copilot', model: 'copilot', text: 'UNIQUE_FIRST_MESSAGE_NOT_FOR_REPLAY'
  });
  const id = randomUUID();
  expect((await send({ id, sessionId, provider: 'copilot', model: 'copilot',
    text: 'Please continue the same Microsoft conversation.' })).ok).toBe(true);
  await finished(sessionId, `copilot-turn:${id}`);
  const requests = copilotRequests.filter(row => row.url.endsWith('/v1/chat/completions'));
  expect(requests).toHaveLength(2);
  expect(requests.map(row => row.body.conversation_id)).toEqual([
    null, '00000000-0000-4000-8000-000000000001'
  ]);
  const initialPrompt = requests[0]!.body.messages[0].content as string;
  expect(initialPrompt).toContain(`ParadigmEve ${APP_VERSION}`);
  expect(initialPrompt).toContain('"name":"session"');
  expect(initialPrompt).toContain('"name":"skills"');
  expect(initialPrompt).toContain('"name":"update_plan"');
  expect(initialPrompt).toContain('speaker diarization');
  expect(JSON.stringify(requests[1]!.body)).not.toContain('UNIQUE_FIRST_MESSAGE_NOT_FOR_REPLAY');
  expect(requests[1]!.body.messages).toEqual([
    { role: 'user', content: 'Please continue the same Microsoft conversation.' }
  ]);
});

it('refuses to reuse a Copilot session when the gateway account changed, before sending its next chat', async () => {
  copilotAuthenticated = true;
  copilotReply = '{"kind":"final","content":"From the first account."}';
  const sessionId = await sendAndFinish({ provider: 'copilot', model: 'copilot', text: 'First account' });
  copilotAccountFingerprint = 'b'.repeat(64);
  const id = randomUUID();
  expect((await send({ id, sessionId, provider: 'copilot', model: 'copilot',
    text: 'Do not send to the new Microsoft account.' })).ok).toBe(true);
  const events = await finished(sessionId, `copilot-turn:${id}`);
  expect(events.find(event => event.kind === 'chat_error')).toMatchObject({
    message: { text: expect.stringContaining('COPILOT_ACCOUNT_OR_SESSION_CHANGED') }
  });
  expect(copilotRequests.filter(row => row.url.endsWith('/v1/chat/completions'))).toHaveLength(1);
});

it('continues one Microsoft chat after a same-person OAuth-anchor fingerprint refresh, without replaying the first turn', async () => {
  copilotAuthenticated = true;
  copilotReply = '{"kind":"final","content":"From this Microsoft account."}';
  const sessionId = await sendAndFinish({ provider: 'copilot', model: 'copilot', text: 'BEFORE_REFRESH' });
  const first = copilotSends()[0]!;
  expect(first.body.expected_account_fingerprint).toBe('a'.repeat(64));
  copilotAccountFingerprint = 'b'.repeat(64);
  copilotAccountAliases = ['a'.repeat(64)]; // The signed gateway proves this still belongs to its current OID.
  const next = randomUUID();
  expect((await send({ id: next, sessionId, provider: 'copilot', model: 'copilot', text: 'AFTER_REFRESH' })).ok).toBe(true);
  const events = await finished(sessionId, `copilot-turn:${next}`);
  expect(events.filter(event => event.kind === 'chat_error')).toEqual([]);
  const requests = copilotSends();
  expect(requests).toHaveLength(2);
  expect(requests[1]!.body).toMatchObject({
    conversation_id: first.body.conversation_id ?? '00000000-0000-4000-8000-000000000001',
    expected_account_fingerprint: 'a'.repeat(64)
  });
  const delta = JSON.stringify(requests[1]!.body);
  expect(delta).toContain('AFTER_REFRESH');
  expect(delta).not.toContain('BEFORE_REFRESH');
});

it('does not silently create another Microsoft chat when an earlier Eve/C11 Copilot answer has no saved upstream ID', async () => {
  copilotAuthenticated = true;
  copilotReply = '{"kind":"final","content":"First Copilot answer."}';
  const sessionId = await sendAndFinish({ provider: 'copilot', model: 'copilot', text: 'A first answer' });
  // Models an existing C11 chat: its archived assistant text survived, but its
  // Microsoft conversation id was never retained in Eve's durable state.
  await writeDurableNow('copilot-conversations', { version: 1, entries: [] });
  const id = randomUUID();
  expect((await send({ id, sessionId, provider: 'copilot', model: 'copilot',
    text: 'Continue my existing C11 Microsoft chat' })).ok).toBe(true);
  const events = await finished(sessionId, `copilot-turn:${id}`);
  expect(events.find(event => event.kind === 'chat_error')).toMatchObject({
    message: { text: expect.stringContaining('COPILOT_LEGACY_THREAD_ID_LOST') }
  });
  expect(copilotRequests.filter(row => row.url.endsWith('/v1/chat/completions'))).toHaveLength(1);
});

it('starts %eveal through Copilot only after the real Eve EVEAL.md read succeeds', async () => {
  const { initializeDefaultThreads } = await import('../src/main/pins.js');
  await initializeDefaultThreads();
  const base = defaultConfig();
  await saveConfig({
    ...base,
    capabilities: { ...base.capabilities, read: true, browse: true, create: true, edit: true },
    goal: { ...base.goal, enabled: false }
  });
  copilotAuthenticated = true;
  copilotReplies = [
    '{"kind":"tool_calls","calls":[{"name":"read","arguments":{"paths":["/paradigmeve-eveal/EVEAL.md"]}}]}',
    '{"kind":"final","content":"The Eve file-read result is available."}'
  ];
  const sessionId = await sendAndFinish({ provider: 'copilot', model: 'copilot', text: '%eveal' });
  const events = await readEvents(sessionId, { kinds: ['tool_call', 'turn_end'] });
  expect(events.filter(event => event.kind === 'tool_call').map(event => event.call.tool)).toContain('read');
  expect(events.find(event => event.kind === 'turn_end')).toMatchObject({ outcome: 'completed' });
  const prompts = copilotRequests.filter(request => request.url.endsWith('/v1/chat/completions'))
    .map(request => JSON.stringify(request.body));
  expect(prompts[0]).toContain('ACTION REQUIRED BEFORE ANSWERING THE USER');
  expect(prompts[0]).toContain('# This EVE-Al run output');
  expect(prompts[0]).toContain('/eveal-run');
  expect(prompts[1]).toContain('EVE VERIFIED TOOL RESULT');
  expect(prompts[1]).not.toContain('ACTION REQUIRED BEFORE ANSWERING THE USER');
});

const copilotSends = () => copilotRequests.filter(row => row.url.endsWith('/v1/chat/completions'));

it('sends no native path to Copilot in %eveal, and a command can still copy from the suite by its virtual path', async () => {
  const { initializeDefaultThreads } = await import('../src/main/pins.js');
  await initializeDefaultThreads();
  const base = defaultConfig();
  await saveConfig({
    ...base,
    capabilities: { ...base.capabilities, read: true, browse: true, create: true, edit: true },
    goal: { ...base.goal, enabled: false }
  });
  copilotAuthenticated = true;
  copilotReplies = [
    '{"kind":"tool_calls","calls":[{"name":"read","arguments":{"paths":["/paradigmeve-eveal/EVEAL.md"]}}]}',
    '{"kind":"final","content":"Started."}'
  ];
  await sendAndFinish({ provider: 'copilot', model: 'copilot', text: '%eveal' });
  const first = JSON.stringify(copilotSends()[0]!.body);
  expect(first).toContain('# This EVE-Al run output');
  expect(first).toContain('/paradigmeve-eveal/fixtures/probe-kit');
  expect(first).not.toContain('Native path:');
  expect(first).not.toContain('On this computer the same folder is');
  const windowsPath = (value: string) => JSON.stringify(value).slice(1, -1);
  expect(first).not.toContain(windowsPath(path.join(process.cwd(), 'eveal')));
  expect(first).not.toContain(windowsPath(directory));
});

it('returns to the same Microsoft chat after a ChatGPT turn rebinds the session, carrying only what Copilot missed', async () => {
  copilotAuthenticated = true;
  copilotReply = '{"kind":"final","content":"Copilot answer one."}';
  const sessionId = await sendAndFinish({ provider: 'copilot', model: 'copilot', text: 'COPILOT_FIRST_TURN' });

  const toGpt = await history.providerSwitchPreview(sessionId, null);
  const gptInput = randomUUID();
  expect((await send({ id: gptInput, sessionId, text: 'CHATGPT_MIDDLE_TURN',
    providerConsent: { to: 'chatgpt', messages: toGpt.messages, images: 0, files: 0 } })).ok).toBe(true);
  await post('/input/claim', { id: gptInput, owner: 'gpt-page', conversationId: null });
  const chatgpt = randomUUID();
  expect((await post('/input/ack', { id: gptInput, owner: 'gpt-page', conversationId: chatgpt, messageId: 'gpt-user' })).body.ok).toBe(true);
  expect((await getSession(sessionId))!.conversationId).toBe(chatgpt);
  await upsertMessageEvent(sessionId, { time: Date.now(), source: 'extension', kind: 'assistant_message', messageId: 'gpt-answer',
    message: { text: 'CHATGPT_MIDDLE_ANSWER', truncated: false, chars: 21 }, final: true, state: 'final' });

  const back = randomUUID();
  const preview = await history.providerSwitchPreview(sessionId, { id: 'copilot', model: 'copilot' });
  expect((await send({ id: back, sessionId, provider: 'copilot', model: 'copilot', text: 'COPILOT_RETURN_TURN',
    providerConsent: { to: preview.to, messages: preview.messages, images: preview.images, files: preview.files } })).ok).toBe(true);
  const events = await finished(sessionId, `copilot-turn:${back}`);
  expect(events.filter(event => event.kind === 'chat_error')).toEqual([]);
  const requests = copilotSends();
  expect(requests).toHaveLength(2);
  expect(requests[1]!.body.conversation_id).toBe(requests[0] && '00000000-0000-4000-8000-000000000001');
  const delta = JSON.stringify(requests[1]!.body);
  expect(delta).toContain('CHATGPT_MIDDLE_TURN');
  expect(delta).toContain('CHATGPT_MIDDLE_ANSWER');
  expect(delta).toContain('COPILOT_RETURN_TURN');
  expect(delta).not.toContain('COPILOT_FIRST_TURN');
  expect(delta).not.toContain('Copilot answer one.');
});

it('keeps a message the gateway proved it never dispatched in the next Copilot delta', async () => {
  copilotAuthenticated = true;
  copilotReply = '{"kind":"final","content":"Answer."}';
  const sessionId = await sendAndFinish({ provider: 'copilot', model: 'copilot', text: 'DELIVERED_TURN' });
  copilotChatStatus = 429;
  const refused = randomUUID();
  expect((await send({ id: refused, sessionId, provider: 'copilot', model: 'copilot', text: 'CODEWORD_NEVER_SENT' })).ok).toBe(true);
  const events = await finished(sessionId, `copilot-turn:${refused}`);
  expect(events.find(event => event.kind === 'chat_error')).toMatchObject({ message: { text: expect.stringContaining('refused 429') } });
  copilotChatStatus = null;
  copilotRequests.length = 0;
  const next = randomUUID();
  expect((await send({ id: next, sessionId, provider: 'copilot', model: 'copilot', text: 'NEXT_TURN' })).ok).toBe(true);
  await finished(sessionId, `copilot-turn:${next}`);
  const delta = JSON.stringify(copilotSends()[0]!.body);
  expect(delta).toContain('CODEWORD_NEVER_SENT');
  expect(delta).toContain('NEXT_TURN');
  expect(delta).not.toContain('DELIVERED_TURN');
});

it('keeps a message that failed before any send, with the gateway down, in the next Copilot delta', async () => {
  copilotAuthenticated = true;
  copilotReply = '{"kind":"final","content":"Answer."}';
  const sessionId = await sendAndFinish({ provider: 'copilot', model: 'copilot', text: 'DELIVERED_TURN' });
  copilotDown = true;
  const lost = randomUUID();
  expect((await send({ id: lost, sessionId, provider: 'copilot', model: 'copilot', text: 'CODEWORD_GATEWAY_DOWN' })).ok).toBe(true);
  await finished(sessionId, `copilot-turn:${lost}`);
  copilotDown = false;
  copilotRequests.length = 0;
  const next = randomUUID();
  expect((await send({ id: next, sessionId, provider: 'copilot', model: 'copilot', text: 'NEXT_TURN' })).ok).toBe(true);
  await finished(sessionId, `copilot-turn:${next}`);
  expect(JSON.stringify(copilotSends()[0]!.body)).toContain('CODEWORD_GATEWAY_DOWN');
});

it('never replays a message whose send outcome is ambiguous, into the bound Microsoft chat', async () => {
  copilotAuthenticated = true;
  copilotReply = '{"kind":"final","content":"Answer."}';
  const sessionId = await sendAndFinish({ provider: 'copilot', model: 'copilot', text: 'DELIVERED_TURN' });
  copilotChatStatus = 502;
  const uncertain = randomUUID();
  expect((await send({ id: uncertain, sessionId, provider: 'copilot', model: 'copilot', text: 'MAY_HAVE_ARRIVED' })).ok).toBe(true);
  await finished(sessionId, `copilot-turn:${uncertain}`);
  copilotChatStatus = null;
  copilotRequests.length = 0;
  const next = randomUUID();
  expect((await send({ id: next, sessionId, provider: 'copilot', model: 'copilot', text: 'NEXT_TURN' })).ok).toBe(true);
  await finished(sessionId, `copilot-turn:${next}`);
  const delta = JSON.stringify(copilotSends()[0]!.body);
  expect(delta).not.toContain('MAY_HAVE_ARRIVED');
  expect(delta).toContain('NEXT_TURN');
});

it('lets a first Copilot send that was refused before dispatch retry, while an ambiguous one stays fenced', async () => {
  copilotAuthenticated = true;
  copilotReply = '{"kind":"final","content":"Answer."}';
  copilotChatStatus = 429;
  const sessionId = await sendAndFinish({ provider: 'copilot', model: 'copilot', text: 'FIRST_REFUSED' });
  copilotChatStatus = null;
  copilotRequests.length = 0;
  const retry = randomUUID();
  expect((await send({ id: retry, sessionId, provider: 'copilot', model: 'copilot', text: 'SECOND' })).ok).toBe(true);
  const events = await finished(sessionId, `copilot-turn:${retry}`);
  expect(events.filter(event => event.kind === 'turn_end').at(-1)).toMatchObject({ outcome: 'completed' });
  expect(JSON.stringify(copilotSends()[0]!.body)).toContain('FIRST_REFUSED');

  copilotChatStatus = 502;
  const fenced = await sendAndFinish({ provider: 'copilot', model: 'copilot', text: 'AMBIGUOUS_FIRST' });
  copilotChatStatus = null;
  copilotRequests.length = 0;
  const after = randomUUID();
  expect((await send({ id: after, sessionId: fenced, provider: 'copilot', model: 'copilot', text: 'AFTER' })).ok).toBe(true);
  const fencedEvents = await finished(fenced, `copilot-turn:${after}`);
  expect(fencedEvents.filter(event => event.kind === 'chat_error').at(-1)).toMatchObject({
    message: { text: expect.stringContaining('COPILOT_UPSTREAM_UNCERTAIN') }
  });
  expect(copilotSends()).toHaveLength(0);
});

it('does not mark a chat uncertain when its first Copilot prompt is too long to send', async () => {
  copilotAuthenticated = true;
  const sessionId = await sendAndFinish({ provider: 'ollama', model: 'llama3.2', text: 'A short question' });
  await upsertMessageEvent(sessionId, { time: Date.now(), source: 'extension', kind: 'assistant_message', messageId: 'long-answer',
    message: { text: 'A'.repeat(190_000), truncated: false, chars: 190_000 }, final: true, state: 'final' });
  const preview = await history.providerSwitchPreview(sessionId, { id: 'copilot', model: 'copilot' });
  const consent = { to: preview.to, messages: preview.messages, images: preview.images, files: preview.files };
  const tooLong = randomUUID();
  expect((await send({ id: tooLong, sessionId, provider: 'copilot', model: 'copilot', text: 'Too much history', providerConsent: consent })).ok).toBe(true);
  const events = await finished(sessionId, `copilot-turn:${tooLong}`);
  expect(events.filter(event => event.kind === 'chat_error').at(-1)).toMatchObject({ message: { text: expect.stringContaining('COPILOT_CONTEXT_LIMIT') } });
  expect(copilotSends()).toHaveLength(0);
  const again = randomUUID();
  expect((await send({ id: again, sessionId, provider: 'copilot', model: 'copilot', text: 'Again' })).ok).toBe(true);
  const later = await finished(sessionId, `copilot-turn:${again}`);
  expect(later.filter(event => event.kind === 'chat_error').at(-1)).toMatchObject({ message: { text: expect.stringContaining('COPILOT_CONTEXT_LIMIT') } });
});

it('persists a real Eve Plan when Copilot requests update_plan instead of displaying a checklist', async () => {
  copilotAuthenticated = true;
  copilotReplies = [
    '{"kind":"tool_calls","calls":[{"name":"update_plan","arguments":{"plan":[{"step":"Read EVEAL.md","status":"in_progress"},{"step":"Write EVE-Al artifacts","status":"pending"}]}}]}',
    '{"kind":"final","content":"I saved the Plan through Eve."}'
  ];
  const sessionId = await sendAndFinish({
    provider: 'copilot', model: 'copilot', text: 'Create a durable Eve Plan with two steps'
  });
  const plan = await readSessionPlan(sessionId);
  expect(plan).not.toBeNull();
  expect(JSON.stringify(plan)).toContain('Read EVEAL.md');
  expect(JSON.stringify(plan)).toContain('Write EVE-Al artifacts');
  const events = await readEvents(sessionId, { kinds: ['tool_call', 'turn_end'] });
  expect(events.filter(event => event.kind === 'tool_call').map(event => event.call))
    .toEqual([expect.objectContaining({ tool: 'update_plan', contentRecipient: 'copilot' })]);
  expect(events.find(event => event.kind === 'turn_end')).toMatchObject({ outcome: 'completed' });
});

it('does not mark a first-turn Copilot %eveal answer complete when no Eve file tool actually ran', async () => {
  const { initializeDefaultThreads } = await import('../src/main/pins.js');
  await initializeDefaultThreads();
  copilotAuthenticated = true;
  copilotReply = 'I completed EVE-Al and saved the results.';
  const sessionId = await sendAndFinish({ provider: 'copilot', model: 'copilot', text: '%eveal' });
  const events = await readEvents(sessionId, { kinds: ['chat_error', 'turn_end', 'tool_call'] });
  expect(events.filter(event => event.kind === 'tool_call')).toHaveLength(0);
  expect(events.find(event => event.kind === 'chat_error')).toMatchObject({
    message: { text: expect.stringContaining('did not successfully read EVEAL.md') }
  });
  expect(events.find(event => event.kind === 'turn_end')).toMatchObject({ outcome: 'failed' });
});

it('keeps a Copilot attachment local and fails before gateway chat dispatch', async () => {
  copilotAuthenticated = true;
  const { stageInputAttachment } = await import('../src/main/session/input-attachments.js');
  const attachment = await stageInputAttachment({ text: 'PRIVATE_ATTACHMENT_BYTES' }, new Set());
  const id = randomUUID();
  expect((await send({
    id,
    provider: 'copilot',
    model: 'copilot',
    text: 'Please inspect the attachment',
    attachments: [attachment]
  })).ok).toBe(true);
  await inputSent(id);
  const sessionId = (await input.listInputs()).find((row) => row.id === id)!.deliveredSessionId!;
  const events = await finished(sessionId, `copilot-turn:${id}`);
  expect(events.find((event) => event.kind === 'chat_error')).toMatchObject({
    message: { text: expect.stringContaining('cannot receive Eve attachments yet') }
  });
  expect(events.filter((event) => event.kind === 'turn_end').at(-1)).toMatchObject({ outcome: 'failed' });
  expect(copilotRequests.some((request) => request.url.endsWith('/v1/chat/completions'))).toBe(false);
});

it('activates %eveal for a local Ollama chat: its prompt, the suite location and the steps reach the model on every turn', async () => {
  const { initializeDefaultThreads } = await import('../src/main/pins.js');
  await initializeDefaultThreads();
  const base = defaultConfig();
  await saveConfig({
    ...base,
    capabilities: { ...base.capabilities, read: true },
    agentRuntime: { ollama: { ...base.agentRuntime.ollama, chatDirectTools: true } },
    goal: { ...base.goal, enabled: false }
  });
  replyText = 'Starting the Quick reveal.';
  const sessionId = await sendAndFinish({ provider: 'ollama', model: 'llama3.2', text: '%eveal' });
  const systemOf = (request: { body: any }) => request.body.messages.find((message: any) => message.role === 'system')?.content as string;
  const first = systemOf(ollamaRequests.filter(request => isChat(request.url)).at(-1)!);
  expect(first).toContain('# Eve Thread prompt · eveal');
  expect(first).toContain('`/paradigmeve-eveal/EVEAL.md`');
  expect(first).toContain('# EVE-Al Quick reveal');
  // A model on this computer may copy fixtures with a command, so it gets the folder on disk.
  expect(first).toContain(path.join(process.cwd(), 'eveal'));
  expect(first).toContain('/eveal-run');
  expect(first).toContain('Do not ask the user to create, choose or confirm another output path.');
  expect(first).not.toContain('no tool that reads files, so it cannot');
  expect(first).not.toContain('[[PARADIGMEVE_');

  ollamaRequests.length = 0;
  await sendAndFinish({ sessionId, provider: 'ollama', model: 'llama3.2', text: 'Carry on.' });
  const second = systemOf(ollamaRequests.filter(request => isChat(request.url)).at(-1)!);
  expect(second).toContain('# Eve Thread prompt · eveal');

  // An ordinary local chat gets no Thread context.
  ollamaRequests.length = 0;
  await sendAndFinish({ provider: 'ollama', model: 'llama3.2', text: 'What is 2+2?' });
  expect(systemOf(ollamaRequests.filter(request => isChat(request.url)).at(-1)!))
    .not.toContain('# Context ParadigmEve activated');
});

it('keeps an EVE-Al run bound to its session and resolves suite-relative reads into the read-only suite root', async () => {
  const { initializeDefaultThreads } = await import('../src/main/pins.js');
  await initializeDefaultThreads();
  const base = defaultConfig();
  await saveConfig({
    ...base,
    capabilities: { ...base.capabilities, read: true, browse: true, create: true, edit: true },
    agentRuntime: { ollama: { ...base.agentRuntime.ollama, chatDirectTools: true } },
    goal: { ...base.goal, enabled: false }
  });
  agentReplies = [
    { choices: [{ message: { content: '', tool_calls: [{ id: 'suite-read', function: { name: 'read', arguments: JSON.stringify({ paths: ['tasks/pitfalls.md'] }) } }] } }] },
    { choices: [{ message: { content: 'Read the coding task.' } }] }
  ];

  const firstId = randomUUID();
  expect((await send({ id: firstId, provider: 'ollama', model: 'llama3.2', text: '%eveal' })).ok).toBe(true);
  await inputSent(firstId);
  const row = (await input.listInputs()).find(entry => entry.id === firstId)!;
  const sessionId = row.deliveredSessionId!;
  await finished(sessionId, `ollama-turn:${firstId}`);

  const chats = ollamaRequests.filter(request => isChat(request.url));
  const system = chats[0]!.body.messages.find((message: any) => message.role === 'system')?.content as string;
  const runVirtual = system.match(/ParadigmEve already created this session's unique output folder: (\/eveal-run)/)?.[1];
  expect(runVirtual).toBe('/eveal-run');
  expect(chats[1]!.body.messages.find((message: any) => message.role === 'tool')?.content).toContain('# Coding pitfalls');
  const nativeMatch = system.match(/Native path: ([^\n]+)/)?.[1];
  expect(nativeMatch).toBeTruthy();
  const runNative = nativeMatch!;
  expect((await fs.stat(runNative)).isDirectory()).toBe(true);
  expect(runNative.startsWith(path.join(directory, 'eveal-runs') + path.sep)).toBe(true);
  expect(path.basename(runNative)).toMatch(/^eveal-run-/);
  // Commands get a workdir rule and a working copy example with the suite's real path.
  expect(system).toContain('Run every command with workdir /eveal-run');
  expect(system).toContain(`'${path.join(process.cwd(), 'eveal', 'fixtures', 'probe-kit')}' '${path.join('probe', 'work')}'`);
  expect(system).toMatch(/'probe[\\/]work'/);
});

it('re-expands EVE-Al context for each provider route and tool capability without leaking local paths', async () => {
  const { initializeDefaultThreads } = await import('../src/main/pins.js');
  await initializeDefaultThreads();
  resetOpenRouterCatalogForTests();
  await setSecret('openRouterApiKey', 'or-test-key');
  try {
    const sessionId = await sendAndFinish({ provider: 'ollama', model: 'llama3.2', text: '%eveal' });
    const localSystem = ollamaRequests.filter(r => isChat(r.url)).at(-1)!.body.messages[0].content;
    expect(localSystem).toContain(path.join(process.cwd(), 'eveal'));
    const remote = { id: 'openrouter' as const, model: 'plain/no-tools' };
    const preview = await history.providerSwitchPreview(sessionId, remote);
    await sendAndFinish({ sessionId, provider: remote.id, model: remote.model, text: 'Continue remotely',
      providerConsent: { to: preview.to, messages: preview.messages, images: preview.images, files: preview.files } });
    const remoteSystem = routerRequests.filter(r => r.url.endsWith('/chat/completions')).at(-1)!.body.messages[0].content;
    expect(remoteSystem).toContain('This chat has no tool that reads files');
    expect(remoteSystem).not.toContain(path.join(process.cwd(), 'eveal'));
    expect(remoteSystem).not.toContain(directory);
    expect(remoteSystem).not.toContain('# This EVE-Al run output');

    // Switch capabilities without changing the remote route: the stale no-files notice must go.
    await sendAndFinish({ sessionId, provider: 'openrouter', model: 'stepfun/step-5-preview', text: 'Use the available tools' });
    const withTools = routerRequests.filter(r => r.url.endsWith('/chat/completions')).at(-1)!.body.messages[0].content;
    expect(withTools).not.toContain('This chat has no tool that reads files');
    expect(withTools).not.toContain(path.join(process.cwd(), 'eveal'));

    // An originally remote opening also gains the local run root when moved onto this computer.
    const remoteSession = await sendAndFinish({ provider: remote.id, model: remote.model, text: '%eveal' });
    const local = { id: 'ollama' as const, model: 'llama3.2' };
    const back = await history.providerSwitchPreview(remoteSession, local);
    await sendAndFinish({ sessionId: remoteSession, provider: local.id, model: local.model, text: 'Continue locally',
      providerConsent: { to: back.to, messages: back.messages, images: back.images, files: back.files } });
    const backSystem = ollamaRequests.filter(r => isChat(r.url)).at(-1)!.body.messages[0].content;
    expect(backSystem).not.toContain('This chat has no tool that reads files');
    expect(backSystem).toContain('# This EVE-Al run output');
    expect((await fs.stat(backSystem.match(/Native path: ([^\n]+)/)![1])).isDirectory()).toBe(true);
  } finally { await clearSecret('openRouterApiKey'); }
});

it.each(['ollama', 'llamacpp'] as const)('keeps a selected Thread with edited opening text across restore on %s', async provider => {
  const { initializeDefaultThreads, starterThreadEntry } = await import('../src/main/pins.js');
  await initializeDefaultThreads();
  const thread = await starterThreadEntry('eveal');
  expect(thread).toBeTruthy();
  const contextQuiltId = thread!.threadId;
  const model = provider === 'ollama' ? 'llama3.2' : LFM3;
  const sessionId = await sendAndFinish({ provider, model, contextQuiltId, text: 'Run the checks now' });
  const requests = provider === 'ollama' ? ollamaRequests : llamaCppRequests;
  expect(requests.filter(r => isChat(r.url)).at(-1)!.body.messages[0].content).toContain('# This EVE-Al run output');
  // Simulate process cache loss and outbox pruning: the explicit Thread belongs to the archive.
  resetOllamaChatForTests();
  await writeDurableNow('session-input', []);
  input.resetInputForTests();
  await restartStore();
  await sendAndFinish({ sessionId, provider, model, text: 'Continue' });
  expect(requests.filter(r => isChat(r.url)).at(-1)!.body.messages[0].content).toContain('# This EVE-Al run output');
  expect((await history.archivedTurns(sessionId))[0]).toMatchObject({ text: 'Run the checks now', contextQuiltId });
  const rejected = await send({ sessionId, provider, model, contextQuiltId, text: 'Not a fresh opening' });
  expect(rejected.ok).toBe(false);
});

it('tells a remote model without file tools that %eveal needs one, without naming the user\'s disk', async () => {
  const { initializeDefaultThreads } = await import('../src/main/pins.js');
  await initializeDefaultThreads();
  resetOpenRouterCatalogForTests();
  await setSecret('openRouterApiKey', 'or-test-key');
  try {
    await sendAndFinish({ provider: 'openrouter', model: 'plain/no-tools', text: '%eveal' });
    const chat = routerRequests.find((request) => request.url.endsWith('/chat/completions'))!;
    const system = chat.body.messages.find((message: any) => message.role === 'system')?.content as string;
    expect(system).toContain('# Eve Thread prompt · eveal');
    expect(system).toContain('This chat has no tool that reads files');
    expect(system).toContain('# EVE-Al Quick reveal');
    expect(system).not.toContain(process.cwd());
  } finally {
    await clearSecret('openRouterApiKey');
  }
});

// The user's own wording, with and without sentence punctuation after the reference.
it.each(['', '.', '!', '?'].map(end => `Help me get started with %eveal${end}`))(
  'activates %%eveal from the very first input of a fresh local chat (%s) and asks Ollama for a window that fits it',
  async (text) => {
    const { initializeDefaultThreads } = await import('../src/main/pins.js');
    await initializeDefaultThreads();
    const sessionId = await sendAndFinish({ provider: 'ollama', model: 'gemma4:e2b', text });
    const chat = ollamaRequests.filter(request => isChat(request.url)).at(-1)!;
    expect(chat.url).toBe('http://127.0.0.1:11434/api/chat');
    const system = chat.body.messages.find((message: any) => message.role === 'system')?.content as string;
    expect(system).toContain('# Eve Thread prompt · eveal');
    expect(chat.body.messages.at(-1)).toEqual({ role: 'user', content: text });
    // The whole request, tool schemas included, fits the window: nothing is cut from its front.
    const { options, ...rest } = chat.body;
    expect(options.num_ctx).toBeGreaterThan(JSON.stringify(rest).length / 3);
    expect(sessionId).toBeTruthy();
  }
);

it('sends a local Ollama chat through the transport without the five-minute header limit', async () => {
  localModelFetchCalls.length = 0;
  await sendAndFinish({ provider: 'ollama', model: 'gemma4:e2b', text: 'Hello there' });
  expect(localModelFetchCalls).toContain('http://127.0.0.1:11434/api/chat');
});

it('lets a local model read EVEAL.md by its full path and then follow its relative links, but never write into the suite', async () => {
  const projects = `${directory}/projects-eveal`;
  await fs.mkdir(projects, { recursive: true });
  const base = defaultConfig();
  await saveConfig({
    ...base,
    roots: [{ name: 'projects', path: projects }],
    capabilities: { ...base.capabilities, read: true, browse: true, create: true, edit: true },
    agentRuntime: { ollama: { ...base.agentRuntime.ollama, chatDirectTools: true } },
    goal: { ...base.goal, enabled: false }
  });
  const call = (id: string, name: string, args: unknown) =>
    ({ choices: [{ message: { content: '', tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }] } }] });
  // Exactly what gemma4:e2b did: EVEAL.md by its full path, then the relative link it gives.
  agentReplies = [
    call('r1', 'read', { paths: ['/paradigmeve-eveal/EVEAL.md'] }),
    call('r2', 'read', { paths: ['tasks/pitfalls.md'] }),
    { choices: [{ message: { content: 'Read both.' } }] }
  ];
  await sendAndFinish({ provider: 'ollama', model: 'gemma4:e2b', text: 'Help me get started with %eveal' });

  const chats = ollamaRequests.filter(request => isChat(request.url));
  const toolResult = (index: number) => chats[index]!.body.messages.filter((message: any) => message.role === 'tool').at(-1)!.content as string;
  expect(toolResult(1)).toContain('# EVE-Al Quick reveal');
  expect(toolResult(2)).toContain('/paradigmeve-eveal/tasks/pitfalls.md');
  expect(toolResult(2)).not.toMatch(/Unknown root/i);
  // Anything but an inspection tool resolves without the suite: a write there (relative paths now
  // land on it) is refused as read-only and told where to write, never "Unknown root".
  const { resolvePath } = await import('../src/main/sandbox.js');
  const refused = await resolvePath([{ name: 'projects', path: projects }], 'pitfalls.json', { base: '/paradigmeve-eveal', allowMissing: true })
    .then(() => '', (error: Error) => error.message);
  expect(refused).toContain('/paradigmeve-eveal is the read-only EVE-Al suite');
  expect(refused).toContain('/projects');
  expect(refused).not.toMatch(/Unknown root/i);
  // The opening context spells out full suite paths, so the model need not resolve them.
  const system = chats[0]!.body.messages.find((message: any) => message.role === 'system').content as string;
  expect(system).toContain('- /paradigmeve-eveal/tasks/pitfalls.md');
  expect(system).toContain('- /paradigmeve-eveal/fixtures/probe-kit/TASK.md');
});

it('writes and runs in the run folder after a local model has read the suite', async () => {
  const { CONTAINED_PROGRAMS_AVAILABLE } = await import('../src/shared/types.js');
  // Nanbeige on 2026-10-31: once EVEAL.md was read the suite became the chat's workspace, so a
  // patch naming /eveal-run/pitfalls.json in full, and a command with no workdir, were refused as
  // writes into the read-only suite.
  const { initializeDefaultThreads } = await import('../src/main/pins.js');
  await initializeDefaultThreads();
  // Effectful tools stay closed until the native-delegation ledger is known, as at app start.
  const { restoreNativeDelegations } = await import('../src/main/native-delegation.js');
  await restoreNativeDelegations();
  const base = defaultConfig();
  await saveConfig({
    ...base,
    capabilities: { ...base.capabilities, read: true, browse: true, create: true, edit: true, command: true },
    agentRuntime: { ollama: { ...base.agentRuntime.ollama, chatDirectTools: true } },
    goal: { ...base.goal, enabled: false }
  });
  const call = (id: string, name: string, args: unknown) =>
    ({ choices: [{ message: { content: '', tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }] } }] });
  agentReplies = [
    call('r1', 'read', { paths: ['/paradigmeve-eveal/EVEAL.md'] }),
    call('p1', 'apply_patch', { patch: '*** Begin Patch\n*** Add File: /eveal-run/pitfalls.json\n+{"answers": {}}\n*** End Patch' }),
    call('c1', 'exec_command', { cmd: 'node -p "process.cwd()"' }),
    { choices: [{ message: { content: 'Wrote pitfalls.json.' } }] }
  ];
  await sendAndFinish({ provider: 'ollama', model: 'gemma4:e2b', text: 'Help me get started with %eveal' });

  const chats = ollamaRequests.filter(request => isChat(request.url));
  const system = chats[0]!.body.messages.find((message: any) => message.role === 'system').content as string;
  const runNative = system.match(/Native path: ([^\n]+)/)![1]!;
  const toolResult = (index: number) => chats[index]!.body.messages.filter((message: any) => message.role === 'tool').at(-1)!.content as string;
  expect(toolResult(2), toolResult(2)).not.toContain('read-only EVE-Al suite');
  expect(toolResult(2), toolResult(2)).not.toMatch(/rejected|error|refus|disabled/i);
  expect(await fs.readFile(path.join(runNative, 'pitfalls.json'), 'utf8')).toBe('{"answers": {}}\n');
  expect(toolResult(3)).not.toContain('read-only EVE-Al suite');
  if (CONTAINED_PROGRAMS_AVAILABLE) {
    expect(toolResult(3).toLowerCase()).toContain(path.basename(runNative).toLowerCase());
  } else {
    expect(toolResult(3)).toContain('UNKNOWN_TOOL: exec_command is not available');
    expect(chats[0]!.body.tools.some((tool: any) => tool.function?.name === 'exec_command')).toBe(false);
  }
});
