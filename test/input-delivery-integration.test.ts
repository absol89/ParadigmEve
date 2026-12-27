import { GOAL_MARKER_INSTRUCTION } from '../src/shared/goal-templates.js';
import { currentCoreInstructions } from '../src/main/mcp/instructions.js';
import { prependUserPrompt, userPromptText } from '../src/shared/user-prompt.js';
import { finishInstruction } from '../src/shared/finish.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { addProject, assignSessionProject } from '../src/main/projects.js';
import { startExpensesProject } from '../src/main/expenses-project.js';
import { APP_VERSION, BRIDGE_PROTOCOL } from '../src/main/version.js';
import * as browserWake from '../src/main/browser-wake.js';
type Handler = (event: unknown, payload: unknown) => Promise<any>;
const handlers = new Map<string, Handler>();
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, handler: Handler) => handlers.set(name, handler), removeHandler: (name: string) => handlers.delete(name) },
  BrowserWindow: class {}, clipboard: {}, dialog: {}, shell: {}, nativeTheme: { themeSource: 'system' },
  app: { getPath: () => '', getVersion: () => '0.0.0', getAppPath: () => process.cwd(), isPackaged: false },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true, getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (text: string) => Buffer.from(text),
    decryptStringAsync: async (data: Buffer) => ({ result: data.toString(), shouldReEncrypt: false })
  }
}));
vi.mock('../src/main/extension-path.js', () => ({ extensionDir: () => process.cwd() }));
vi.mock('../src/main/connection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/connection.js')>();
  return { ...actual, connect: async () => {}, getStatus: () => ({ ...actual.getStatus(), state: 'connected' }) };
});
vi.mock('../src/main/browser.js', () => ({ openInPreferredBrowser: async () => 'chrome.exe', isPreferredBrowserRunning: async () => null }));
const { defaultConfig, initConfigPath, saveConfig } = await import('../src/main/config.js');
const { initSecretsPath } = await import('../src/main/secrets.js');
const { initDurableStore, flushDurable, resetDurableForTests, writeDurableNow } = await import('../src/main/durable.js');
const { createSession, findSessionByConversation, getSession, rebindSession, initSessionStore, resetSessionStoreForTests } = await import('../src/main/session/store.js');
const { registerIpc } = await import('../src/main/ipc.js');
const { bridgePort, startBridge, stopBridge } = await import('../src/main/bridge.js');
const input = await import('../src/main/session/input.js');
const pins = await import('../src/main/pins.js');
const goal = await import('../src/main/goal.js');
const { makeTempDir, removeTempDir } = await import('./helpers.js');
let directory: string;
let bearer: string;
const pushed = vi.fn();
const rendererMainFrame = {};
const rendererWebContents = { send: pushed, mainFrame: rendererMainFrame };
const rendererWindow = { isDestroyed: () => false, webContents: rendererWebContents };
const rendererEvent = { sender: rendererWebContents, senderFrame: rendererMainFrame };
async function post(route: string, body: unknown) {
  const response = await fetch(`http://127.0.0.1:${bridgePort()}${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-extension-version': APP_VERSION,
      'x-extension-protocol': String(BRIDGE_PROTOCOL), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() as any };
}
beforeAll(async () => {
  directory = await makeTempDir('clf-input-integration-');
  initConfigPath(directory); initSecretsPath(directory); initDurableStore(directory); initSessionStore(directory);
  await saveConfig(defaultConfig());
  registerIpc(() => rendererWindow as never, () => undefined);
  await startBridge();
  const paired = await post('/pair', {});
  expect(paired.status).toBe(200);
  bearer = paired.body.token;
});
beforeEach(async () => {
  await writeDurableNow('session-input', []);
  await writeDurableNow('plugin-refresh', []);
  goal.resetGoalStateForTests(); input.resetInputForTests(); pushed.mockClear();
  await saveConfig({ ...defaultConfig(), goal: { ...defaultConfig().goal, enabled: false } });
});
it('refreshes account models after an owned picker failure without authorizing another tab', async () => {
  const catalog = await import('../src/main/chat-models.js');
  catalog.resetChatModelsForTests();
  const row = await input.enqueueInput({ ...message(null, 'off'), mode: 'auto' });
  await post('/input/claim', { id: row.id, owner: 'picker-page', conversationId: null });
  const failure = { id: row.id, owner: 'foreign-page', error: 'Requested model or reasoning could not be confirmed' };
  expect((await post('/input/fail', failure)).body.ok).toBe(false);
  expect(catalog.pendingChatModelRequest()).toBeNull();
  expect((await post('/input/fail', { ...failure, owner: 'picker-page' })).body.ok).toBe(true);
  expect(catalog.pendingChatModelRequest()).toMatchObject({ allowOpen: false });
  expect(pushed).toHaveBeenCalledWith('chatModels:changed', expect.objectContaining({ state: 'pending' }));
  expect((await input.listInputs()).find(input => input.id === row.id)?.state).toBe('failed');
  catalog.resetChatModelsForTests();
});

it.each([false, true])('collects an exact recorded helper final across document loss (final before ACK: %s)', async finalBeforeAck => {
  const controller = new AbortController();
  const helper = randomUUID();
  await createSession({ title: 'Decision helper', conversationId: helper });
  const answer = input.requestBrowserDecision('Choose the next action', controller.signal, { conversationId: helper });
  void answer.catch(() => undefined);
  try {
    const [row] = await input.listInputs();
    expect((await post('/input/claim', { id: row!.id, owner: 'lost-document', conversationId: helper })).body.input.text).toBe('Choose the next action');
    const final = () => post('/events', { conversationId: helper, events: [
      { kind: 'user_message', messageId: 'decision-user', text: 'Choose the next action', time: Date.now() },
      { kind: 'assistant_message', messageId: 'decision-final', turnId: 'decision-turn', text: '{"next":"continue"}',
        state: 'final', final: true, goalEligible: true, time: Date.now() }
    ] });
    if (finalBeforeAck) expect((await final()).status).toBe(200);
    expect((await post('/input/ack', { id: row!.id, owner: 'lost-document', conversationId: helper, messageId: 'decision-user' })).body.ok).toBe(true);
    if (!finalBeforeAck) expect((await final()).status).toBe(200);
    expect((await input.listInputs()).find(entry => entry.id === row!.id)).toMatchObject({ state: 'sent', response: '{"next":"continue"}' });
    await expect(answer).resolves.toBe('{"next":"continue"}');
    expect(await input.pendingBrowserInputs()).toEqual([]);
  } finally { controller.abort(); await answer.catch(() => undefined); }
});

it('does not pin an idle chat to tool transport because another call is unattributed', async () => {
  const { trackInFlight, emptyEvidence } = await import('../src/main/mcp/call-context.js');
  const conversationId = randomUUID();
  const session = await createSession({ title: 'Completed target', conversationId });
  await post('/events', { conversationId, events: [
    { kind: 'model_selection', model: 'gpt-5.6-sol', time: Date.now() },
    { kind: 'turn_start', turnId: 'completed-before-input', time: Date.now() },
    { kind: 'turn_end', turnId: 'completed-before-input', outcome: 'completed', time: Date.now() }
  ] });
  let row!: import('../src/main/session/input.js').InputEntry;
  await trackInFlight({ startedAt: Date.now(), transportKey: null, agent: null, outcome: null, evidence: emptyEvidence(),
    caller: { requestId: null, transportKey: null, conversationId: null } }, async () => {
    row = await input.enqueueInput({ ...message(session.id, 'off'), mode: 'auto' });
    expect(row.transportIntent).toBeUndefined();
    expect((await input.sessionInputPolicy(session.id)).canInject).toBe(false);
    expect(await input.claimBrowserInput(row.id, 'fresh-document', conversationId)).toBeNull();
  });
  expect(await input.claimBrowserInput(row.id, 'fresh-document', conversationId)).not.toBeNull();
});

it('projects and delivers a direct correction through the real recorder, bridge claim and native receipt', async () => {
  const { sessionControlsFor } = await import('../src/main/bridge.js');
  const conversationId = randomUUID();
  const session = await createSession({ title: 'Tool-free correction', conversationId });
  const time = Date.now();
  await post('/events', { conversationId, events: [
    { kind: 'model_selection', model: 'gpt-5.6-sol', reasoningEffort: 'high', time },
    { kind: 'user_message', messageId: 'plain-user', text: 'Explain the idea without tools', time },
    { kind: 'turn_start', turnId: 'plain-turn', time: time + 1 }
  ] });
  expect(await sessionControlsFor(session.id)).toMatchObject({ canInject: false, canSendDirectly: true });
  const row = await input.enqueueInput({ ...message(session.id, 'off'), mode: 'auto' });
  expect(row.directTurn?.id).toBe('plain-turn');
  const claim = await post('/input/claim', { id: row.id, owner: 'direct-page', conversationId, requiresAuthorization: true });
  expect(claim.body.input).toMatchObject({ id: row.id, directTurn: { id: 'plain-turn' } });
  await post('/events', { conversationId, events: [
    { kind: 'turn_end', turnId: 'plain-turn', outcome: 'stopped', time: time + 2 }
  ] });
  expect((await post('/input/claim', { id: row.id, owner: 'direct-page', conversationId, authorize: true })).body.ok).toBe(true);
  expect((await post('/input/ack', { id: row.id, owner: 'direct-page', conversationId, messageId: 'direct-user' })).body.ok).toBe(true);
  expect((await input.listInputs()).find(entry => entry.id === row.id)).toMatchObject({ state: 'sent', messageId: 'direct-user' });
});

it.each(['different-user', 'streaming', 'cancelled', 'different-chat'])(
  'refuses a recorded helper result with %s evidence', async condition => {
    const controller = new AbortController();
    const helper = randomUUID();
    await createSession({ title: 'Exact helper', conversationId: helper });
    const answer = input.requestBrowserDecision('Choose the next action', controller.signal, { conversationId: helper });
    void answer.catch(() => undefined);
    try {
      const [row] = await input.listInputs();
      await post('/input/claim', { id: row!.id, owner: 'original-document', conversationId: helper });
      await post('/input/ack', { id: row!.id, owner: 'original-document', conversationId: helper, messageId: 'accepted-user' });
      if (condition === 'cancelled') { controller.abort(); await answer.catch(() => undefined); }
      const conversationId = condition === 'different-chat' ? randomUUID() : helper;
      await post('/events', { conversationId, events: [
        { kind: 'user_message', messageId: condition === 'different-user' ? 'foreign-user' : 'accepted-user', text: 'Choose the next action', time: Date.now() },
        { kind: 'assistant_message', messageId: 'candidate-final', turnId: 'candidate-turn', text: 'candidate',
          state: condition === 'streaming' ? 'streaming' : 'final', final: condition !== 'streaming', time: Date.now() }
      ] });
      expect((await input.listInputs()).find(entry => entry.id === row!.id)?.state).toBe(condition === 'cancelled' ? 'cancelled' : 'decision');
    } finally { controller.abort(); await answer.catch(() => undefined); }
  });
it('serves staged attachment bytes only to the exact unsent browser input owner', async () => {
  const { stageInputAttachment } = await import('../src/main/session/input-attachments.js');
  const file = await stageInputAttachment({ text: 'Attachment payload' }, new Set());
  const other = await stageInputAttachment({ text: 'Different input' }, new Set([file.id]));
  const row = await input.enqueueInput({ ...message(null, 'off'), mode: 'auto', attachments: [file] });
  const request = { id: row.id, owner: 'document-one', conversationId: null, attachmentId: file.id, offset: 0 };
  expect((await post('/input/attachment', request)).status).toBe(409);
  await post('/input/claim', { id: row.id, owner: request.owner, conversationId: null, requiresAuthorization: true });
  expect((await post('/input/attachment', { ...request, owner: 'document-two' })).status).toBe(409);
  expect((await post('/input/attachment', { ...request, attachmentId: other.id })).status).toBe(409);
  const suppliedPath = await post('/input/attachment', { ...request, path: 'C:\\not-authorized\\secret.txt' });
  expect(Buffer.from(suppliedPath.body.chunk, 'base64').toString()).toBe('Attachment payload');
  expect(Buffer.from((await post('/input/attachment', request)).body.chunk, 'base64').toString()).toBe('Attachment payload');
  expect((await post('/file/read', { id: row.id, owner: request.owner, path: 'C:\\not-authorized\\secret.txt' })).status).toBe(404);
  expect((await post('/input/claim', { ...request, authorize: true })).body.ok).toBe(true);
  expect((await post('/input/attachment', request)).status).toBe(409);
});
it('revokes a claimed send via IPC, fences pre-send authorization and records a late exact receipt', async () => {
  const row = message(null, 'goal');
  await input.enqueueInput(row as import('../src/main/session/input.js').InputArgs);
  expect((await post('/input/claim', { id: row.id, owner: 'page', conversationId: null })).body.input).toBeTruthy();
  expect((await post('/input/claim', { id: row.id, owner: 'page', conversationId: null, authorize: true })).body.ok).toBe(true);
  expect((await handlers.get('sessions:cancelInput')!(rendererEvent, { id: row.id })).ok).toBe(true);
  expect((await post('/input/claim', { id: row.id, owner: 'page', conversationId: null, authorize: true })).body.ok).toBe(false);
  const conversationId = randomUUID();
  await createSession({ title: 'Late receipt', conversationId });
  expect((await post('/input/ack', { id: row.id, owner: 'page', conversationId, messageId: 'native-late' })).body.ok).toBe(true);
  expect((await input.listInputs())[0]).toMatchObject({ state: 'cancelled', historyRecorded: true, messageId: 'native-late' });
});
it('logs the durable requested model on a rejected explicit proof, not an untrusted browser label', async () => {
  const { getLog } = await import('../src/main/logger.js');
  const row = await input.enqueueInput({ ...message(null, 'off'), mode: 'auto', model: '5.6', reasoningEffort: 'high' });
  const claim = { id: row.id, owner: 'picker-page', conversationId: null };
  expect((await post('/input/claim', { ...claim, requiresAuthorization: true })).body.input).toBeTruthy();
  const reply = await post('/input/claim', { ...claim, authorize: true, modelProof: null,
    pickerRequest: { model: 'untrusted-label', effort: 'low' } });
  expect(reply.body).toEqual({ ok: false, reason: 'picker-proof-refused' });
  expect(getLog().at(-1)?.message).toContain('reason=picker-proof-refused requested=5.6/high');
  expect(getLog().at(-1)?.message).not.toContain('untrusted-label');
  expect((await input.listInputs()).find(entry => entry.id === row.id)?.sendAuthorizedAt).toBeUndefined();
});
it('retires a restart wake through the HTTP authorization boundary after exact resumed work', async () => {
  const { trackInFlight, emptyEvidence } = await import('../src/main/mcp/call-context.js');
  const { getLog } = await import('../src/main/logger.js');
  const conversationId = randomUUID();
  const session = await createSession({ title: 'Interrupted Prime', conversationId });
  const time = Date.now();
  await post('/events', { conversationId, events: [
    { kind: 'model_selection', model: 'gpt-5.6-sol', reasoningEffort: 'high', time },
    { kind: 'turn_start', turnId: 'restart-turn', time }
  ] });
  const row = await input.enqueueInput({ ...message(session.id, 'off'), mode: 'auto',
    text: '[[PARADIGMEVE-AGENT-RESTART-WAKE:v1]] Resume the exact interrupted task' }, undefined, { restartWake: true });
  await input.markRestartRecoveryInput(row.id, 'restart-turn');
  const claim = { id: row.id, owner: 'restart-page', conversationId };
  expect((await post('/input/claim', { ...claim, requiresAuthorization: true })).body.input).toBeTruthy();
  await trackInFlight({ startedAt: Math.max(Date.now(), row.createdAt + 1), transportKey: null, agent: null, outcome: null,
    evidence: emptyEvidence(), caller: { conversationId, requestId: 'resumed-tool', transportKey: null } }, async () => {
    expect((await post('/input/claim', { ...claim, authorize: true })).body).toEqual({ ok: false, reason: 'restart-already-working' });
  });
  expect(getLog().at(-1)?.message).toMatch(/^SEND AUTHORIZATION DEBUG .*reason=restart-already-working requested=native-inherit /);
  expect((await input.listInputs()).find(entry => entry.id === row.id)).toMatchObject({ state: 'cancelled',
    error: expect.stringContaining('already working after the restart') });
  expect((await post('/input/claim', { ...claim, requiresAuthorization: true })).body.input).toBeNull();
});
it('completes only an explicitly temporary planner over HTTP without inventing a conversation id', async () => {
  const controller = new AbortController();
  const answer = input.requestBrowserDecision('Transient plan context', controller.signal, { lifetime: 'temporary-planner' });
  await vi.waitFor(async () => expect(await input.pendingBrowserInputs()).toHaveLength(1));
  const row = (await input.listInputs())[0]!;
  expect((await post('/input/claim', { id: row.id, owner: 'temp-page', conversationId: null, requiresAuthorization: true })).body.input.lifetime).toBe('temporary-planner');
  expect((await post('/input/claim', { id: row.id, owner: 'temp-page', conversationId: null, requiresAuthorization: true })).body.input.text).toBe('Transient plan context');
  expect((await post('/input/ack', { id: row.id, owner: 'temp-page', conversationId: null })).body.ok).toBe(true);
  expect((await post('/input/answer', { id: row.id, owner: 'other-page', conversationId: null, response: 'wrong' })).status).toBe(409);
  expect((await post('/input/answer', { id: row.id, owner: 'temp-page', conversationId: null, response: 'Transient plan answer' })).body.ok).toBe(true);
  expect(await answer).toBe('Transient plan answer');
  expect((await input.listInputs())[0]).toMatchObject({ conversationId: null, deliveredSessionId: null, state: 'sent' });
});
afterAll(async () => {
  await stopBridge(); await flushDurable(); resetSessionStoreForTests(); resetDurableForTests();
  await removeTempDir(directory);
});
const message = (sessionId: string | null, automation: 'off' | 'goal' | 'loop') => ({
  id: randomUUID(), sessionId, automation, text: 'Complete this request', mode: 'auto', dueAt: Date.now(), model: null, reasoningEffort: null
});
it('recovers confirmed text across normal IPC composer admission and native receipt, not unclassified host input', async () => {
  const { readLocalRecoveryPreview } = await import('../src/main/session/local-recovery-source.js');
  const conversationId = randomUUID();
  const session = await createSession({ title: 'Recovery fixture', conversationId });
  const authored = { ...message(session.id,'off'), mode:'auto' as const, text:'Explicit human message' };
  const hostInput = { ...message(session.id,'off'), mode:'auto' as const, text:'INTERNAL WAKE OR GENERATED TEXT',
    purpose:'user', desktopAuthored:true };
  const generated = {...message(session.id,'off'),mode:'auto' as const,text:'GENERATED PLAN STEP',stages:[]};
  const accepted = await handlers.get('sessions:send')!(rendererEvent, authored);
  expect(accepted.ok).toBe(true);
  for (const [request,messageId] of [[authored,'u-authored'],[hostInput,'u-unknown'],[generated,'u-generated']] as const) {
    if(request===hostInput) expect((await input.enqueueInput(hostInput)).purpose).toBeUndefined();
    if(request===generated) {
      const row=await handlers.get('sessions:send')!(rendererEvent,generated);
      expect(row.ok).toBe(true); expect(row.data.purpose).toBeUndefined();
    }
    const owner='recovery-document-'+messageId;
    expect((await post('/input/claim',{id:request.id,owner,conversationId,requiresAuthorization:true})).body.input,messageId).toBeTruthy();
    expect((await post('/input/claim',{id:request.id,owner,conversationId,authorize:true})).body.ok).toBe(true);
    expect((await post('/input/ack',{id:request.id,owner,conversationId,messageId})).body.ok).toBe(true);
    expect((await post('/events',{conversationId,events:[
      {kind:'turn_start',turnId:messageId,time:Date.now()},
      {kind:'turn_end',turnId:messageId,outcome:'completed',time:Date.now()+1}
    ]})).status).toBe(200);
  }
  input.resetInputForTests();
  await input.listInputs();
  const binding = {sessionId:session.id,conversationId,projectId:null,accountBinding:'test-account',generation:'test-generation',provider:'chatgpt'};
  const p = await readLocalRecoveryPreview(()=>({current:binding,recorded:binding}),{
    messages:['u-authored','u-unknown','u-generated'].map(messageId=>({kind:'user_message' as const,messageId}))
  });
  const first=p.packet.messages.find(row=>row.messageId==='u-authored');
  const second=p.packet.messages.find(row=>row.messageId==='u-unknown');
  expect(first).toMatchObject({inputDelivery:'confirmed'});
  expect(second).toMatchObject({inputDelivery:'confirmed',excerpt:null});
  expect(first?.excerpt?.text).toBe(authored.text);
  expect(p.packet.messages.find(row=>row.messageId==='u-generated')).toMatchObject({inputDelivery:'confirmed',excerpt:null});
  expect(JSON.stringify(p)).not.toContain(hostInput.text);
  expect(JSON.stringify(p)).not.toContain(generated.text);
});

it('freezes the complete current prompt for each new chat and leaves the authored input intact', async () => {
  const config = defaultConfig();
  const standing = 'ä 🐱 Complete standing guidance\n'.repeat(100) + 'FINAL_STANDING_MARKER';
  await saveConfig({ ...config, mcp: { ...config.mcp, instructions: standing } });
  const first = await input.enqueueInput({ ...message(null, 'off'), mode: 'auto', text: 'First request' });
  const canonical = await currentCoreInstructions();
  const claim = await input.claimBrowserInput(first.id, 'exact-document', null, true);
  expect(claim?.text).toBe(prependUserPrompt('First request', `[[PARADIGMEVE_INPUT_RECEIPT:${first.id}]]\n\n${canonical}`));
  expect(claim?.text).toContain(standing);
  expect((await input.listInputs()).find(row => row.id === first.id)?.text).toBe('First request');
  await saveConfig({ ...config, mcp: { ...config.mcp, instructions: 'Updated standing guidance' } });
  expect((await input.claimBrowserInput(first.id, 'exact-document', null, true))?.text).toBe(claim?.text);
  await input.cancelInput(first.id);
  const second = await input.enqueueInput({ ...message(null, 'off'), mode: 'auto', text: 'Second request' });
  const next = await input.claimBrowserInput(second.id, 'next-document', null, true);
  expect(next?.text).toBe(prependUserPrompt('Second request', `[[PARADIGMEVE_INPUT_RECEIPT:${second.id}]]\n\n${await currentCoreInstructions()}`));
  expect(userPromptText(next!.text)).toBe('Second request');
});

it('injects durable Thread context selected by legacy quiltId only into the fresh opening prompt and freezes it for retries', async () => {
  const quilt = await pins.createQuilt({ title: 'Before Rename', collectionIds: [] });
  await pins.setQuiltPrompt(quilt.id, 'Lead with the release risk, then give the next concrete action.');
  await pins.createPin({
    kind: 'plan',
    target: { mode: 'existing', quiltId: quilt.id },
    provenance: { planId: randomUUID() },
    title: 'Pinned behavior',
    excerpt: 'Prefer a short ranked answer with concrete reasons.'
  });
  const request = { ...message(null, 'off'), contextQuiltId: quilt.id, text: 'Recommend the next step.' };
  try {
    const accepted = await handlers.get('sessions:send')!(rendererEvent, request);
    expect(accepted.ok).toBe(true);
    expect(accepted.data).toMatchObject({ sessionId: null, contextQuiltId: quilt.id });
    expect(accepted.data.projectId).toBeUndefined();

    await pins.updateQuiltMetadata({ quiltId: quilt.id, title: 'After Rename', collectionNames: [] });
    const claim = await input.claimBrowserInput(request.id, 'quilt-document', null, true);
    const authored = userPromptText(claim!.text)!;
    expect(authored.indexOf('# Eve Thread prompt · After Rename')).toBeLessThan(authored.indexOf('# Eve pinned context'));
    expect(authored).toContain('Lead with the release risk, then give the next concrete action.');
    expect(authored).toContain('# Eve pinned context · Thread "After Rename"');
    expect(authored).toContain('Prefer a short ranked answer with concrete reasons.');
    expect(authored.endsWith(request.text)).toBe(true);

    await pins.updateQuiltMetadata({ quiltId: quilt.id, title: 'Changed After Claim', collectionNames: [] });
    input.resetInputForTests();
    expect((await input.claimBrowserInput(request.id, 'quilt-document', null, true))?.text).toBe(claim!.text);
  } finally {
    await input.cancelInput(request.id).catch(() => false);
    await pins.deleteQuilt(quilt.id);
  }
});

it('delivers the shipped organize prompt without Pins or a model catalog through the browser claim', async () => {
  const { DEFAULT_THREAD_DEFINITIONS } = await import('../src/shared/default-threads.js');
  const definition = DEFAULT_THREAD_DEFINITIONS.find(thread => thread.title === 'organize')!;
  const thread = await pins.createQuilt({ title: definition.title, collectionIds: [] });
  await pins.setQuiltPrompt(thread.id, definition.prompt);
  const request = { ...message(null, 'off'), contextQuiltId: thread.id,
    text: 'Help me get started with %organize.', model: null, reasoningEffort: null };
  try {
    const accepted = await handlers.get('sessions:send')!(rendererEvent, request);
    expect(accepted.ok).toBe(true);
    const claim = await input.claimBrowserInput(request.id, 'organize-document', null, true);
    expect(claim).toMatchObject({ model: null, reasoningEffort: null });
    const authored = userPromptText(claim!.text)!;
    expect(authored).toContain(definition.prompt);
    expect(authored.match(/# Eve Thread prompt · organize/g)).toHaveLength(1);
    expect(authored).toContain('which files or folders should be analyzed');
    expect(authored.endsWith(request.text)).toBe(true);
  } finally {
    await input.cancelInput(request.id).catch(() => false);
    await pins.deleteQuilt(thread.id);
  }
});

it('delivers an explicitly selected empty Thread as opening context without granting project authority', async () => {
  const quilt = await pins.createQuilt({ title: 'Empty Opening', collectionIds: [] });
  const unrelated = await pins.createQuilt({ title: 'Unrelated', collectionIds: [] });
  await pins.createPin({
    kind: 'plan',
    target: { mode: 'existing', quiltId: unrelated.id },
    provenance: { planId: randomUUID() },
    title: 'Unrelated behavior',
    excerpt: 'Never borrow this when Empty Opening has zero Pins.'
  });
  const request = { ...message(null, 'off'), contextQuiltId: quilt.id, text: 'Start with this Thread.' };
  try {
    const accepted = await handlers.get('sessions:send')!(rendererEvent, request);
    expect(accepted.ok).toBe(true);
    expect(accepted.data).toMatchObject({ sessionId: null, contextQuiltId: quilt.id });
    expect(accepted.data.projectId).toBeUndefined();

    const claim = await input.claimBrowserInput(request.id, 'empty-quilt-document', null, true);
    const authored = userPromptText(claim!.text)!;
    expect(authored).toContain('# Eve pinned context · Thread "Empty Opening"');
    expect(authored).toContain('## Thread Empty Opening');
    expect(authored).not.toContain('Unrelated behavior');
    expect(authored).not.toContain('Never borrow this when Empty Opening has zero Pins.');
    expect(authored.endsWith(request.text)).toBe(true);

    input.resetInputForTests();
    expect((await input.claimBrowserInput(request.id, 'empty-quilt-document', null, true))?.text).toBe(claim!.text);
  } finally {
    await input.cancelInput(request.id).catch(() => false);
    await pins.deleteQuilt(quilt.id);
    await pins.deleteQuilt(unrelated.id);
  }
});

it.each(['off', 'goal', 'loop'] as const)('does not repeat setup in an existing chat with %s enabled', async automation => {
  const conversationId = randomUUID();
  const session = await createSession({ title: 'Existing executor', conversationId });
  const row = await input.enqueueInput({ ...message(session.id, automation), mode: 'auto', text: 'Continue the original work' });
  const claim = await input.claimBrowserInput(row.id, 'followup-page', conversationId, true);
  expect(claim?.text).toBe('Continue the original work');
  input.resetInputForTests();
  expect((await input.claimBrowserInput(row.id, 'followup-page', conversationId, true))?.text).toBe(claim?.text);
});

it('delivers only the selected project AGENTS.md, freezes claims across restart, and budgets the Astra appendix before cutting', async () => {
  const folder = path.join(directory, 'project-' + randomUUID());
  await fs.mkdir(folder);
  const file = path.join(folder, 'AGENTS.md');
  await fs.writeFile(file, 'PROJECT_HEAD\n' + 'project instructions\n'.repeat(30000) + '\nPROJECT_TAIL');
  const config = defaultConfig();
  await saveConfig({ ...config, roots: [{ name: 'project', path: folder }], ui: { ...config.ui, finishTool: true } });
  const project = await addProject(folder);
  const request = await input.enqueueInput({ ...message(null, 'off'), mode: 'auto', projectId: project.id,
    model: 'gpt-6-pro', reasoningEffort: 'pro' });
  const claim = await input.claimBrowserInput(request.id, 'project-document', null, true);
  expect(claim!.text.length).toBeLessThanOrEqual(96000);
  expect(claim!.text).toContain(await currentCoreInstructions());
  expect(claim!.text).toContain('PROJECT_HEAD');
  expect(claim!.text).not.toContain('PROJECT_TAIL');
  expect(claim!.text).toContain('Read AGENTS.md yourself');
  expect(userPromptText(claim!.text)).toBe(request.text + '\n\n' + finishInstruction());
  expect((await input.listInputs()).find(row => row.id === request.id)!.text).toBe(request.text);
  await fs.writeFile(file, 'PROJECT_CHANGED');
  input.resetInputForTests();
  expect((await input.claimBrowserInput(request.id, 'project-document', null, true))!.text).toBe(claim!.text);
  await input.cancelInput(request.id);
  const normal = await input.enqueueInput({ ...message(null, 'off'), mode: 'auto' });
  const ordinary = await input.claimBrowserInput(normal.id, 'ordinary-document', null);
  expect(ordinary!.text).not.toMatch(/PROJECT_HEAD|PROJECT_CHANGED|# AGENTS.md instructions for/);
  await input.cancelInput(normal.id);
  const session = await createSession({ title: 'Project follow-up', conversationId: 'project-followup-chat' });
  await assignSessionProject(session.id, project.id);
  const followup = await input.enqueueInput({ ...message(session.id, 'off'), mode: 'auto' });
  const tool = await input.offerToolInput(session.id, session.conversationId, 'project-tool-call', Date.now());
  expect(tool.messages).toHaveLength(1);
  expect(tool.messages[0]!.text).not.toMatch(/PROJECT_CHANGED|PARADIGMEVE_CONTEXT|COS_CONTEXT/);
  expect((await input.listInputs()).find(row => row.id === followup.id)!.deliveryText).toBe(followup.text);
});

it('names a fresh linked %expenses Thread chat thematically instead of accepting a bootstrap-derived provider title', async () => {
  const folder = path.join(directory, 'expenses-' + randomUUID());
  await fs.mkdir(folder);
  const config = defaultConfig();
  await saveConfig({ ...config, roots: [{ name: 'expenses', path: folder }] });
  const project = await startExpensesProject(folder);
  const request = {
    ...message(null, 'off'),
    text: 'Process these receipt photos.',
    contextQuiltId: project.template!.quiltId
  };
  const accepted = await handlers.get('sessions:send')!(rendererEvent, request);
  expect(accepted.ok).toBe(true);
  expect(accepted.data).toMatchObject({ projectId: project.id, contextQuiltId: project.template!.quiltId });

  const owner = 'expenses-thread-page';
  expect((await post('/input/claim', { id: request.id, owner, conversationId: null })).body.input).toBeTruthy();
  const conversationId = randomUUID();
  expect((await post('/input/bind', { id: request.id, owner, conversationId })).body.ok).toBe(true);
  const session = await findSessionByConversation(conversationId, { requireUnique: true });
  expect(session).toMatchObject({ title: '%Expenses chat', titleSource: 'app', projectId: project.id });

  expect((await post('/events', {
    conversationId,
    events: [{ kind: 'conversation_title', time: Date.now(), text: 'Coding Agent Context' }]
  })).status).toBe(200);
  expect((await getSession(session!.id))?.title).toBe('%Expenses chat');

  await input.cancelInput(request.id).catch(() => false);
  const aliasRequest = { ...message(null, 'off'), text: '#expenses summarize the current ledger.' };
  const aliasAccepted = await handlers.get('sessions:send')!(rendererEvent, aliasRequest);
  expect(aliasAccepted.ok).toBe(true);
  expect(aliasAccepted.data).toMatchObject({ projectId: project.id });
});

it.each(['finish', 'after-turn'] as const)('wakes browser delivery after a committed final makes %s input eligible', async mode => {
  const conversationId = randomUUID();
  const session = await createSession({ title: 'Final-boundary wake', conversationId });
  await post('/events', { conversationId, events: [{ kind: 'turn_start', turnId: 'wake-turn', time: Date.now() }] });
  const queued = await input.enqueueInput({ ...message(session.id, 'off'), mode });
  expect(await input.pendingBrowserInputs()).toEqual([]);
  const snapshots: ReturnType<typeof input.pendingBrowserInputs>[] = [];
  const wake = vi.spyOn(browserWake, 'wakeBrowserWork').mockImplementation(() => { snapshots.push(input.pendingBrowserInputs()); });
  try {
    const complete = await post('/events', { conversationId, events: [{ kind: 'turn_end', turnId: 'wake-turn', outcome: 'completed', time: Date.now() + 1 }] });
    expect(complete.status).toBe(200);
    expect(wake).toHaveBeenCalled();
    expect((await Promise.all(snapshots)).some(rows => rows.some(row => row.id === queued.id))).toBe(true);
    // The notification only prompts a read: it must not consume or claim input.
    expect((await input.listInputs()).find(row => row.id === queued.id)?.state).toBe('queued');
    const claim = await input.claimBrowserInput(queued.id, 'checkpoint-page', conversationId, true);
    expect(claim?.text).toBe(queued.text);
  } finally { wake.mockRestore(); }
});
describe('IPC input delivery and Goal control integration', () => {
  it.each([3, 5])('adds the shared %s-minute finish instruction to Astra opening input and excludes other models', async lead => {
    const config = defaultConfig();
    await saveConfig({ ...config, ui: { ...config.ui, finishTool: true, finishLeadMinutes: lead } });
    const request = { ...message(null, 'off'), model: 'gpt-6-pro', reasoningEffort: 'pro' };
    await input.enqueueInput(request as Parameters<typeof input.enqueueInput>[0]);
    const claimed = await input.claimBrowserInput(request.id, 'opening', null);
    expect(userPromptText(claimed!.text)).toBe(request.text + '\n\n' + finishInstruction(lead));
    expect((await input.listInputs()).find(row => row.id === request.id)?.text).toBe(request.text);
    await saveConfig(config);
    input.resetInputForTests();
    expect((await input.listInputs()).find(row => row.id === request.id)?.deliveryText).toBe(claimed?.text);
    await input.cancelInput(request.id);

    const ordinary = message(null, 'off');
    await input.enqueueInput(ordinary as Parameters<typeof input.enqueueInput>[0]);
    expect(userPromptText((await input.claimBrowserInput(ordinary.id, 'disabled', null))!.text)).toBe(ordinary.text);
    await input.cancelInput(ordinary.id);
    await saveConfig({ ...config, ui: { ...config.ui, finishTool: true, finishLeadMinutes: lead } });
    const sol = { ...message(null, 'off'), model: 'gpt-5.6-sol', reasoningEffort: 'high' };
    await input.enqueueInput(sol as Parameters<typeof input.enqueueInput>[0]);
    expect(userPromptText((await input.claimBrowserInput(sol.id, 'sol', null))!.text)).toBe(sol.text);
    await input.cancelInput(sol.id);
    const chat = await createSession({ title: 'Existing native chat', conversationId: randomUUID() });
    const later = message(chat.id, 'off');
    await input.enqueueInput(later as Parameters<typeof input.enqueueInput>[0]);
    expect((await input.claimBrowserInput(later.id, 'later', chat.conversationId))!.text).toBe(later.text);
    await input.cancelInput(later.id);
  });
  it('requires an exact plugin claim and matching schema before a refresh completion', async () => {
    await saveConfig({ ...defaultConfig(), ui: { ...defaultConfig().ui, autoRefreshPlugins: true } });
    const { publishPluginSurface, resetPluginRefreshForTests } = await import('../src/main/plugin-refresh.js');
    resetPluginRefreshForTests();
    const tools = [{ name: 'read', description: 'Read a file', inputSchema: { type: 'object', properties: {} } }];
    publishPluginSurface('core', 'ParadigmEve', 'test', 'Synthetic instructions', tools);
    const requests = (await post('/plugin-refresh', { action: 'pending' })).body.requests;
    expect(requests).toHaveLength(1);
    const identity = { id: requests[0].id, appId: 'asdk_app_synthetic' };
    expect((await post('/plugin-refresh', { ...identity, action: 'claim', connectorName: 'Wrong', tools })).body.ok).toBe(false);
    expect((await post('/plugin-refresh', { ...identity, action: 'claim', connectorName: 'ParadigmEve', tools })).body.ok).toBe(false);
    expect((await post('/plugin-refresh', { ...identity, action: 'claim', connectorName: 'ParadigmEve', tools: [{ ...tools[0], description: 'Old declaration' }] })).body.ok).toBe(true);
    expect((await post('/plugin-refresh', { ...identity, action: 'complete', tools: [] })).body.ok).toBe(false);
    expect((await post('/plugin-refresh', { ...identity, action: 'complete', tools, versionId: 'asdk_app_v_synthetic' })).body.ok).toBe(true);
    resetPluginRefreshForTests();
  });
  it('always enrolls a fresh connector once and treats a changed restart generation as required recovery', async () => {
    const plugin = await import('../src/main/plugin-refresh.js');
    plugin.resetPluginRefreshForTests();
    await writeDurableNow('plugin-refresh', []);
    const tools = [{ name: 'read', description: 'Current declaration', inputSchema: { type: 'object', properties: {} } }];
    plugin.publishPluginSurface('core', 'ParadigmEve', 'test', '', tools);
    const saved = (await plugin.pendingPluginRefreshes())[0]!;
    expect(saved).toBeDefined();
    expect((await post('/plugin-refresh', { action: 'pending' })).body.requests[0].id).toBe(saved.id);
    expect((await post('/status', { openConversations: [] })).body.pluginRefreshRequests).toHaveLength(1);
    const configure = (enabled: boolean) => saveConfig({ ...defaultConfig(), ui: { ...defaultConfig().ui, autoRefreshPlugins: enabled } });
    const claim = { action: 'claim', id: saved.id, appId: 'asdk_app_off_on_test', connectorName: 'ParadigmEve', tools: [{ ...tools[0], description: 'Older declaration' }] };
    expect((await post('/plugin-refresh', claim)).body.ok).toBe(true);
    // A first-enrollment click may report its real result even though maintenance is off.
    expect((await post('/plugin-refresh', { ...claim, action: 'complete', tools })).body.ok).toBe(true);

    // A schema generation that changes across a process restart is recovery work rather than
    // optional live maintenance, so it remains visible while the preference is off.
    plugin.resetPluginRefreshForTests();
    const changedTools = [{ name: 'read', description: 'New declaration', inputSchema: { type: 'object', properties: {} } }];
    plugin.publishPluginSurface('core', 'ParadigmEve', 'test', '', changedTools);
    await configure(false);
    const recovery = (await post('/plugin-refresh', { action: 'pending' })).body.requests;
    expect(recovery).toHaveLength(1);
    expect(recovery[0].required).toBe(true);
    expect((await post('/status', { openConversations: [] })).body.pluginRefreshRequests).toHaveLength(1);
    const changedClaim = { action: 'claim', id: recovery[0].id, appId: 'asdk_app_off_on_test', connectorName: 'ParadigmEve', tools };
    expect((await post('/plugin-refresh', changedClaim)).body.ok).toBe(true);
    const verification = (await post('/plugin-refresh', { action: 'pending' })).body.requests;
    expect(verification).toHaveLength(1);
    expect(verification[0]).toMatchObject({ id: recovery[0].id, appId: 'asdk_app_off_on_test', verifyOnly: true });
    expect((await post('/status', { openConversations: [] })).body.pluginRefreshRequests).toHaveLength(1);
    expect((await post('/plugin-refresh', { ...changedClaim, action: 'complete', tools: changedTools })).body.ok).toBe(true);
    plugin.resetPluginRefreshForTests();
  });
  it('accepts a manual plugin-refresh terminal state and removes it from browser pickup', async () => {
    await saveConfig({ ...defaultConfig(), ui: { ...defaultConfig().ui, autoRefreshPlugins: true } });
    const { publishPluginSurface, resetPluginRefreshForTests } = await import('../src/main/plugin-refresh.js');
    resetPluginRefreshForTests();
    const tools = [{ name: 'read', description: 'Read current', inputSchema: { type: 'object', properties: {} } }];
    const installed = [{ ...tools[0], description: 'Read old' }];
    publishPluginSurface('core', 'ParadigmEve', 'test', 'Synthetic instructions', tools);
    const request = (await post('/plugin-refresh', { action: 'pending' })).body.requests[0];
    const manual = await post('/plugin-refresh', { ...request, appId: 'asdk_app_synthetic', action: 'manual', connectorName: 'ParadigmEve', tools: installed, error: 'Recreate or republish this custom app.' });
    expect(manual.body.ok).toBe(true);
    expect((await post('/plugin-refresh', { action: 'pending' })).body.requests).toEqual([]);
    resetPluginRefreshForTests();
  });
  it.each(['browser', 'tool'] as const)('records %s receipt text and pixels through the real IPC hook', async (transport) => {
    const { default: sharp } = await import('sharp');
    const { readEvents } = await import('../src/main/session/store.js');
    const conversationId = randomUUID();
    const session = await createSession({ title: 'Receipt integration', conversationId });
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#123456' } }).webp({ lossless: true }).toBuffer();
    const dataUrl = `data:image/webp;base64,${bytes.toString('base64')}`;
    const authored = { ...message(session.id, 'off'), images: [{ name: 'example.webp', dataUrl }] };
    expect((await handlers.get('sessions:send')!(rendererEvent, authored)).ok).toBe(true);
    expect((await readEvents(session.id)).filter(event => event.kind === 'user_message')).toHaveLength(0);
    if (transport === 'browser') {
      expect((await post('/input/claim', { id: authored.id, owner: 'exact-page', conversationId })).body.input).toBeDefined();
      expect((await post('/input/ack', { id: authored.id, owner: 'exact-page', conversationId, messageId: 'native-message' })).body.ok).toBe(true);
    } else {
      expect((await input.offerToolInput(session.id, conversationId, 'same-request', 0)).messages).toHaveLength(1);
      await input.offerToolInput(session.id, conversationId, 'same-request', Date.now() + 1);
    }
    const rows = (await readEvents(session.id)).filter(event => event.kind === 'user_message');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ inputId: authored.id, authoredText: authored.text, message: { text: authored.text } });
    const assetId = rows[0]!.kind === 'user_message' ? rows[0]!.assets![0]!.id : '';
    expect((await handlers.get('sessions:image')!(rendererEvent, { id: session.id, assetId })).data).toBe(dataUrl);
    expect((await input.listInputs()).find(row => row.id === authored.id)?.historyRecorded).toBe(true);
  });
  it('publishes only nonce-bound catalog observations through HTTP and pushes completion', async () => {
    const { pendingChatModelRequest, resetChatModelsForTests } = await import('../src/main/chat-models.js');
    resetChatModelsForTests();
    expect((await handlers.get('chatModels:request')!(rendererEvent, {})).data.state).toBe('pending');
    const nonce = pendingChatModelRequest()!.nonce;
    expect(pendingChatModelRequest()!.allowOpen).toBe(false);
    const models = [{ id: 'gpt-observed', label: 'GPT Observed', efforts: ['none', 'medium', 'high', 'xhigh'] }];
    expect((await post('/models', { nonce: randomUUID(), models })).status).toBe(409);
    pushed.mockClear();
    expect((await post('/models', { nonce, models })).body.ok).toBe(true);
    expect((await handlers.get('chatModels:get')!(rendererEvent, {})).data.models).toEqual(models);
    expect(pushed).toHaveBeenCalledWith('chatModels:changed', expect.objectContaining({ state: 'ready', models }));
    expect((await post('/models', { nonce, models })).status).toBe(409);
  });
  it('refreshes a recent native-default-only observation through passive settings IPC without opening a browser', async () => {
    const { requestChatModels, observeChatModels, pendingChatModelRequest, resetChatModelsForTests } =
      await import('../src/main/chat-models.js');
    resetChatModelsForTests();
    requestChatModels();
    const earlier = pendingChatModelRequest()!;
    expect(observeChatModels({ nonce: earlier.nonce, models: null, nativeDefault: true })).toBe(true);
    const refreshed = await handlers.get('chatModels:refreshPassive')!(rendererEvent, {});
    expect(refreshed.data).toMatchObject({ state: 'pending', nativeDefault: true });
    const pending = pendingChatModelRequest()!;
    expect(pending.nonce).not.toBe(earlier.nonce);
    expect(pending.allowOpen).toBe(false);
    const models = [{ id: 'gpt-6', label: 'GPT-6', efforts: ['none', 'medium', 'high'] }];
    expect((await post('/models', { nonce: pending.nonce, models })).body.ok).toBe(true);
    expect((await handlers.get('chatModels:get')!(rendererEvent, {})).data).toMatchObject({
      state: 'ready', nativeDefault: false, models
    });
  });
  it('releases only the expected actual turn through IPC', async () => {
    const conversationId = randomUUID();
    const session = await createSession({ title: 'End turn control', conversationId });
    await saveConfig({ ...defaultConfig(), ui: { ...defaultConfig().ui, finishTool: true } });
    // The extension's accepted observation route owns live activity, not a durable
    // recorder row alone. Exercise that authority before asking IPC for live controls.
    const first = await post('/events', { conversationId,
      events: [{ kind: 'turn_start', turnId: 'first-held-turn', time: Date.now() }] });
    expect(first.status).toBe(200);
    expect(first.body.sessionId).toBe(session.id);
    const current = await handlers.get('sessions:controls')!(rendererEvent, { id: session.id });
    expect(current.data).toMatchObject({ activeTurnId: 'first-held-turn', finishHeld: true });
    expect((await handlers.get('sessions:releaseFinish')!(rendererEvent, { id: session.id, expectedTurnId: 'stale-turn' })).ok).toBe(false);
    const released = await handlers.get('sessions:releaseFinish')!(rendererEvent, { id: session.id, expectedTurnId: 'first-held-turn' });
    expect(released.data.finishHeld).toBe(false);
    const second = await post('/events', { conversationId,
      events: [{ kind: 'turn_start', turnId: 'second-held-turn', time: Date.now() + 1 }] });
    expect(second.status).toBe(200);
    expect(second.body.sessionId).toBe(session.id);
    expect((await handlers.get('sessions:releaseFinish')!(rendererEvent, { id: session.id, expectedTurnId: 'first-held-turn' })).ok).toBe(false);
    expect((await handlers.get('sessions:controls')!(rendererEvent, { id: session.id })).data.finishHeld).toBe(true);
  });
  it('shares selected-chat objectives with the extension and projects objective-only Goal', async () => {
    const conversationId = randomUUID();
    const session = await createSession({ title: 'Objective control', conversationId });
    const call = (name: string, extra = {}) => handlers.get(name)!(rendererEvent, { id: session.id, ...extra });
    await goal.setGoalObjectiveNow(conversationId, 'Legacy objective');
    expect(goal.goalSwitchFor(conversationId)).toMatchObject({ enabled: false, own: false });
    expect((await call('sessions:controls')).data).toMatchObject({ objective: 'Legacy objective', automation: 'goal' });
    const saved = await call('sessions:objective', { text: '  Follow this objective  ', mode: 'loop' });
    expect(saved.ok).toBe(true);
    expect(saved.data).toMatchObject({ objective: 'Follow this objective', automation: 'loop' });
    expect(goal.goalObjectiveFor(conversationId)).toBe('Follow this objective');
    expect(goal.goalSwitchFor(conversationId)).toMatchObject({ enabled: true, mode: 'loop', own: true });
    const extension = await post('/goal/objective', { conversationId, text: 'Updated in browser', mode: 'goal' });
    expect(extension.status).toBe(200);
    expect((await call('sessions:controls')).data).toMatchObject({ objective: 'Updated in browser', automation: 'goal' });
    const destination = randomUUID();
    expect(await rebindSession(session.id, conversationId, destination)).toBe(true);
    expect((await call('sessions:objective', { text: 'Current destination', mode: 'loop' })).data.conversationId).toBe(destination);
    expect(goal.goalObjectiveFor(conversationId)).toBe('Updated in browser');
    const { setChatBlocked } = await import('../src/main/session/blocked-chats.js');
    setChatBlocked(destination, true);
    expect((await call('sessions:objective', { text: 'Forbidden replacement', mode: 'goal' })).error).toBe('chat_blocked');
    expect(goal.goalObjectiveFor(destination)).toBe('Current destination');
    expect((await call('sessions:objective', { text: '', mode: 'goal' })).data).toMatchObject({ objective: '', automation: 'off' });
    expect(goal.goalSwitchFor(destination)).toMatchObject({ enabled: false, mode: 'loop' });
    setChatBlocked(destination, false);
    await goal.registerGoalDecisionChat(destination);
    expect((await call('sessions:objective', { text: 'Not a source', mode: 'goal' })).error).toBe('goal_worker_chat');
  });
  it('controls exact durable sessions and withdraws Goal without sending new input', async () => {
    const id = randomUUID();
    const session = await createSession({ title: 'Controls', conversationId: id });
    const call = (name: string, extra = {}) => handlers.get(name)!(rendererEvent, { id: session.id, ...extra });
    const before = (await input.listInputs()).length;
    expect((await call('sessions:automation', { automation: 'goal' })).data.automation).toBe('goal');
    expect((await call('sessions:automation', { automation: 'loop' })).data.automation).toBe('loop');
    expect((await call('sessions:automation', { automation: 'off' })).data.automation).toBe('off');
    expect((await input.listInputs()).length).toBe(before);
    const destination = randomUUID();
    expect(await rebindSession(session.id, id, destination)).toBe(true);
    expect((await call('sessions:automation', { automation: 'goal' })).data.conversationId).toBe(destination);
    expect(goal.goalSwitchFor(id).enabled).toBe(false);
    for (const channel of ['sessions:controls', 'sessions:automation', 'sessions:compact', 'sessions:cancelCompaction']) {
      expect((await handlers.get(channel)!(rendererEvent, { id: randomUUID(), automation: 'goal' })).ok).toBe(false);
    }
  });
  it('rejects a superseded current attachment before changing either control ledger', async () => {
    const store = await import('../src/main/session/store.js');
    const session = await createSession({ title: 'Superseded control fence', conversationId: randomUUID() });
    const proof = vi.spyOn(store, 'conversationWasSuperseded').mockResolvedValue(true);
    try {
      for (const channel of ['sessions:controls', 'sessions:automation', 'sessions:compact', 'sessions:cancelCompaction']) {
        expect((await handlers.get(channel)!(rendererEvent, channel === 'sessions:automation' ? { id: session.id, automation: 'goal' } : { id: session.id })).error).toBe('conversation_superseded');
      }
      expect(goal.goalSwitchFor(session.conversationId!).own).toBe(false);
    } finally { proof.mockRestore(); }
  });
  it('uses one idempotent continuation ticket and permits cancellation while blocked', async () => {
    const { setChatBlocked } = await import('../src/main/session/blocked-chats.js');
    const conversationId = randomUUID();
    const session = await createSession({ title: 'Compact controls', conversationId });
    const first = await handlers.get('sessions:compact')!(rendererEvent, { id: session.id });
    expect(first.ok).toBe(true);
    expect(first.data.job.token).toBeTruthy();
    const repeated = await handlers.get('sessions:compact')!(rendererEvent, { id: session.id });
    expect(repeated.data.job.token).toBe(first.data.job.token);
    setChatBlocked(conversationId, true);
    expect((await handlers.get('sessions:compact')!(rendererEvent, { id: session.id })).error).toBe('chat_blocked');
    expect((await handlers.get('sessions:automation')!(rendererEvent, { id: session.id, automation: 'goal' })).error).toBe('chat_blocked');
    expect((await handlers.get('sessions:automation')!(rendererEvent, { id: session.id, automation: 'off' })).ok).toBe(true);
    expect((await handlers.get('sessions:cancelCompaction')!(rendererEvent, { id: session.id })).ok).toBe(true);
    setChatBlocked(conversationId, false);
  });
  it('fences durable decision helpers from Goal and compaction after reload', async () => {
    const conversationId = randomUUID();
    const session = await createSession({ title: 'Decision controls', conversationId });
    await goal.registerGoalDecisionChat(conversationId);
    expect((await handlers.get('sessions:controls')!(rendererEvent, { id: session.id })).data.blocked).toBe('worker');
    expect((await handlers.get('sessions:automation')!(rendererEvent, { id: session.id, automation: 'loop' })).error).toBe('worker_goal_disabled');
    expect((await handlers.get('sessions:compact')!(rendererEvent, { id: session.id })).error).toBe('worker_compaction_disabled');
    expect((await handlers.get('sessions:automation')!(rendererEvent, { id: session.id, automation: 'off' })).ok).toBe(true);
  });
  it('prepares fresh offline Goal before global activation and preserves authored enqueue identity', async () => {
    await saveConfig({ ...defaultConfig(), goal: { ...defaultConfig().goal, enabled: false, backend: 'templates' } });
    const request = message(null, 'goal');
    await input.enqueueInput(request as Parameters<typeof input.enqueueInput>[0]);
    const claimed = await input.claimBrowserInput(request.id, 'offline-document', null);
    expect(userPromptText(claimed!.text)).toBe(request.text + GOAL_MARKER_INSTRUCTION);
    expect((await input.enqueueInput(request as Parameters<typeof input.enqueueInput>[0])).text).toBe(request.text);
    expect((await input.listInputs()).find(row => row.id === request.id)?.deliveryText).toBe(claimed?.text);
    await input.cancelInput(request.id);
    for (const automation of ['off', 'loop'] as const) {
      const manual = message(null, automation);
      await input.enqueueInput(manual as Parameters<typeof input.enqueueInput>[0]);
      expect(userPromptText((await input.claimBrowserInput(manual.id, automation, null))!.text)).toBe(manual.text);
      await input.cancelInput(manual.id);
    }
  });
  it('prepares scheduled tool input with the delivery backend and freezes retries across backend changes', async () => {
    const conversationId = randomUUID();
    const session = await createSession({ title: 'Scheduled offline', conversationId });
    const request = { ...message(session.id, 'goal'), dueAt: Date.now() + 60000 };
    await input.enqueueInput(request as Parameters<typeof input.enqueueInput>[0]);
    expect(await input.offerToolInput(session.id, conversationId, 'early', 0)).toEqual({ messages: [], reminder: '' });
    await saveConfig({ ...defaultConfig(), goal: { ...defaultConfig().goal, enabled: false, backend: 'templates' } });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(request.dueAt + 1);
    try {
      const offered = await input.offerToolInput(session.id, conversationId, 'first', 0);
      expect(offered.messages[0]?.text).toContain(request.text + GOAL_MARKER_INSTRUCTION);
      await saveConfig(defaultConfig());
      input.resetInputForTests();
      expect(await input.offerToolInput(session.id, conversationId, 'repeat', 0)).toEqual(offered);
    } finally { clock.mockRestore(); }
  });
  it('enables automation only when an existing chat receives input, retiring its old final', async () => {
    const conversationId = randomUUID();
    const session = await createSession({ title: 'Input integration', conversationId });
    await goal.setGoalSwitchNow(conversationId, 'goal', true);
    await goal.acceptGoalReplyNow({ conversationId, sessionId: session.id, replyId: 'old-final', turnId: 'old-turn', eventSeq: 1, blocked: false });
    const request = message(session.id, 'loop');
    const enqueued = await handlers.get('sessions:send')!(rendererEvent, request);
    expect(enqueued.ok).toBe(true);
    expect(goal.goalSwitchFor(conversationId).mode).toBe('goal');
    expect((await input.offerToolInput(session.id, conversationId, 'tool-request', 0)).messages).toHaveLength(1);
    expect(goal.goalSwitchFor(conversationId)).toMatchObject({ mode: 'loop', enabled: true });
    expect(goal.goalPendingReplyFor(conversationId)).toBeNull();
    await goal.setGoalSwitchNow(conversationId, 'loop', false);
    await input.offerToolInput(session.id, conversationId, 'overlapping-request', 0);
    expect(goal.goalSwitchFor(conversationId).enabled).toBe(false);
  });
  it('binds a new chat through HTTP ACK, applies its choice once, and pushes session change', async () => {
    const request = message(null, 'goal');
    await handlers.get('sessions:send')!(rendererEvent, request);
    const claim = await post('/input/claim', { id: request.id, owner: 'document-owner', conversationId: null });
    expect(claim.body.input.automation).toBe('goal');
    const conversationId = randomUUID();
    const session = await createSession({ title: 'New input', conversationId });
    pushed.mockClear();
    const payload = { id: request.id, owner: 'document-owner', conversationId };
    expect((await post('/input/ack', payload)).body.ok).toBe(true);
    expect(goal.goalSwitchFor(conversationId)).toMatchObject({ enabled: true, mode: 'goal' });
    expect((await input.listInputs()).find(row => row.id === request.id)?.deliveredSessionId).toBe(session.id);
    expect(pushed).toHaveBeenCalledWith('session:changed');
    await goal.setGoalSwitchNow(conversationId, 'goal', false);
    expect((await post('/input/ack', payload)).body.ok).toBe(true);
    expect(goal.goalSwitchFor(conversationId).enabled).toBe(false);
    const wrong = randomUUID();
    expect((await post('/input/ack', { ...payload, conversationId: wrong })).status).toBe(409);
    expect(goal.goalSwitchFor(wrong).own).toBe(false);
  });
  it('retains the opening objective when Off wins before ACK and never overwrites later edits on a mode change', async () => {
    const objective = 'Keep this opening objective while switched off';
    const request = { ...message(null, 'goal'), objective };
    await handlers.get('sessions:send')!(rendererEvent, request);
    await post('/input/claim', { id: request.id, owner: 'off-before-ack', conversationId: null });
    expect(await input.setInputAutomation(request.id, 'off')).toBe(true);
    const conversationId = randomUUID();
    await createSession({ title: 'Off before first receipt', conversationId });
    const ack = { id: request.id, owner: 'off-before-ack', conversationId };
    expect((await post('/input/ack', ack)).body.ok).toBe(true);
    expect(goal.goalObjectiveFor(conversationId)).toBe(objective);
    expect(goal.goalSwitchFor(conversationId)).toMatchObject({ own: true, enabled: false });
    expect(goal.goalArmedFor(conversationId)).toBe(false);
    const saved = await import('../src/main/durable.js');
    expect(JSON.stringify(await saved.readDurable('goal-objectives'))).toContain(objective);
    await goal.setGoalObjectiveNow(conversationId, 'Later edited objective');
    await input.setInputAutomation(request.id, 'off');
    await post('/input/ack', ack);
    expect(goal.goalObjectiveFor(conversationId)).toBe('Later edited objective');
    expect(goal.goalArmedFor(conversationId)).toBe(false);
  });
});

it.each(['auto', 'finish'] as const)('adds one short reminder to every later Astra %s browser send without changing authored text', async mode => {
  const config = defaultConfig();
  await saveConfig({ ...config, ui: { ...config.ui, finishTool: true, finishLeadMinutes: 3 } });
  const conversationId = randomUUID();
  const chat = await createSession({ title: 'Later Astra delivery', conversationId });
  const t = Date.now();
  await post('/events', { conversationId, events: [
    { kind: 'model_selection', model: 'gpt-6-pro', reasoningEffort: 'pro', time: t },
    { kind: 'turn_start', turnId: 'previous-astra', time: t },
    { kind: 'turn_end', turnId: 'previous-astra', outcome: 'completed', time: t + 1000 }
  ] });
  const request = { ...message(chat.id, 'off'), mode, afterTurn: true } as Parameters<typeof input.enqueueInput>[0];
  await input.enqueueInput(request);
  const claimed = await input.claimBrowserInput(request.id, 'later-page', conversationId, true);
  expect(claimed!.text).toBe(request.text + '\n\n' + finishInstruction(3));
  expect(claimed?.text).not.toContain('The user just sent');
  input.resetInputForTests();
  const restored = (await input.listInputs()).find(row => row.id === request.id)!;
  expect(restored.text).toBe(request.text);
  expect(restored.deliveryText).toBe(claimed?.text);
  expect(restored.deliveryText?.split(finishInstruction(3))).toHaveLength(2);
  await input.cancelInput(request.id);
  await saveConfig(config);
});

it('retires a late-confirmed cancelled desktop send after two minutes even as the only managed chat', async () => {
  const conversationId = randomUUID();
  const row = await input.enqueueInput({ ...message(null, 'off'), mode: 'auto' });
  expect((await post('/input/claim', { id: row.id, owner: 'cancelled-send-document', conversationId: null })).status).toBe(200);
  await input.cancelInput(row.id);
  expect((await post('/input/ack', { id: row.id, owner: 'cancelled-send-document', conversationId })).status).toBe(200);
  expect((await input.listInputs()).find(item => item.id === row.id)).toMatchObject({ state: 'cancelled', conversationId, deliveredAt: expect.any(Number) });
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 119_000);
  try {
    const before = (await post('/status', { openConversations: [conversationId] })).body;
    expect(before.managedConversations).toContain(conversationId);
    expect(before.retiredConversations).not.toContain(conversationId);
    clock.mockReturnValue(now + 120_001);
    const after = (await post('/status', { openConversations: [conversationId] })).body;
    expect(after.retiredConversations).toContain(conversationId);
    expect(after.closableConversations).toContain(conversationId);
    const session = await createSession({ conversationId, title: 'Resumed conversation' });
    const previous = (await input.listInputs()).find(item => item.id === row.id)!;
    await writeDurableNow('session-input', [previous, { ...previous, id: randomUUID(), sessionId: session.id,
      state: 'sent', createdAt: now + 121_000, deliveredAt: now + 121_000, historyRecorded: true }]);
    input.resetInputForTests(); clock.mockReturnValue(now + 242_001);
    const resumed = (await post('/status', { openConversations: [conversationId] })).body;
    expect(resumed.retiredConversations).not.toContain(conversationId);
    expect(resumed.closableConversations).not.toContain(conversationId);
  } finally { clock.mockRestore(); }
});

// Ported from Chat On Steroids 2.1.37 (737de925): an answer broke ("Connection interrupted") and was
// reloaded, so the page never took the user's message into the running turn. It was never
// authorized, so it was never sent: keep it for after the turn instead of cancelling it. An
// authorized send may already have landed and is still never requeued.
it('keeps a never-authorized message for a broken running turn for after the turn', async () => {
  const conversationId = randomUUID();
  const session = await createSession({ title: 'Message for a broken turn', conversationId });
  const time = Date.now();
  await post('/events', { conversationId, events: [
    { kind: 'model_selection', model: 'gpt-5.6-sol', reasoningEffort: 'high', time },
    { kind: 'user_message', messageId: 'broken-user', text: 'Inspect the current task', time },
    { kind: 'turn_start', turnId: 'broken-turn', time: time + 1 }
  ] });
  const kept = await input.enqueueInput({ ...message(session.id, 'off'), mode: 'auto' });
  expect(kept.directTurn?.id).toBe('broken-turn');
  expect((await post('/input/claim', { id: kept.id, owner: 'turn-page', conversationId, requiresAuthorization: true })).body.input).toMatchObject({ id: kept.id });
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(Date.now() + 61_000);
    const row = (await input.listInputs()).find(entry => entry.id === kept.id);
    expect(row).toMatchObject({ state: 'queued', mode: 'after-turn', owner: null });
    expect(row?.directTurn).toBeUndefined();
    expect(row?.error).toMatch(/after the running answer/);
  } finally { vi.useRealTimers(); }
});
