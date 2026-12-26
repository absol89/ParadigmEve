import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

async function open(status: Record<string, unknown>) {
  const dom = new JSDOM('<div id="echoVisionPane"></div>', { url: 'http://localhost' });
  const echoAppStart = vi.fn(async () => ({ ok: true as const, data: status }));
  const echoAppSetup = vi.fn(async () => ({ ok: true as const, data: status }));
  let planner: { provider: string; model: string; screen?: string; [key: string]: unknown } = { provider: 'chatgpt', model: '', providers: ['chatgpt', 'claude', 'openrouter', 'copilot', 'ollama'], helper: { model: 'gpt-6-thinking', reasoningEffort: 'high' }, claudeKey: false };
  const echoPlannerSet = vi.fn(async (next: { provider: string; model: string; screen?: string }) => { planner = { ...planner, screen: undefined, ...next }; return { ok: true as const, data: planner }; });
  const routerModels = [{ id: 'z/words', name: 'Words', vision: false }, { id: 'anthropic/claude-sonnet-5.6:batch', name: 'Batch', vision: true }, { id: 'anthropic/claude-sonnet-5.6', name: 'Claude Sonnet 5.6', vision: true }];
  const listOpenRouterModels = vi.fn(async () => ({ ok: true as const, data: { hasKey: true, models: routerModels } }));
  const setAnthropicKey = vi.fn(async (value: string) => { planner = { ...planner, claudeKey: value !== '' }; return { ok: true as const, data: {} }; });
  let changed = (): void => {};
  Object.assign(dom.window, { api: { onEchoAppChanged: (listener: () => void) => { changed = listener; }, echoPlannerSet, setAnthropicKey, echoPlannerGet: vi.fn(async () => ({ ok: true, data: planner })),
    listOpenRouterModels,
    listOllamaModels: vi.fn(async () => ({ ok: true, data: [{ id: 'eyes', vision: true, cloud: false }, { id: 'words:cloud', vision: false, cloud: true }] })),
    listCopilotModels: vi.fn(async () => ({ ok: false, error: 'Copilot gateway is not running' })), echoAppStatus: vi.fn(async () => ({ ok: true, data: status })), echoAppStartsWithWindows: vi.fn(async () => ({ ok: true, data: null })), echoAppStart, echoAppSetup } });
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('Option', dom.window.Option);
  vi.stubGlobal('localStorage', dom.window.localStorage);
  const { initEchoAppSettings } = await import('../src/renderer/echo-app-settings.js');
  initEchoAppSettings();
  const pane = dom.window.document.getElementById('echoAppPane')!;
  await vi.waitFor(() => expect(pane.querySelector('p')!.textContent).not.toBe(''));
  const choose = (id: string, value: string): void => {
    const select = dom.window.document.getElementById(id) as HTMLSelectElement;
    select.value = value;
    select.dispatchEvent(new dom.window.Event('change'));
  };
  return { pane, changed: () => changed(), echoAppStart, echoAppSetup, echoPlannerSet, setAnthropicKey, listOpenRouterModels, choose, node: <T extends HTMLElement>(id: string): T => dom.window.document.getElementById(id) as T };
}

it('starts Echo only after control is accepted, and says what leaves the computer', async () => {
  const { pane, node, echoAppStart } = await open({ supported: true, installed: true, speech: true, vision: true, archive: 'echo.zip', bytes: 74_063_055 });
  expect(pane.textContent).toContain('Echo needs no API key');
  expect(pane.textContent).toContain('the window in front including parts you have not scrolled to');
  expect(pane.textContent).toContain('asks once whether it may read files in your folders and close programs');
  expect(pane.textContent).toContain('before it changes files or runs a script');
  expect(pane.textContent).toContain('Echo puts the pointer back after each click and waits while you type');
  await vi.waitFor(() => expect(node('echoPlannerNote').textContent).toContain('ChatGPT gets screenshots'));
  expect(node('echoPlannerNote').textContent).toContain('gpt-6-thinking with high reasoning');
  const start = node<HTMLButtonElement>('echoAppStart');
  expect(start.disabled).toBe(true);
  node<HTMLInputElement>('echoAppAccept').click();
  expect(start.disabled).toBe(false);
  start.click();
  expect(echoAppStart).toHaveBeenCalledWith(true);
  await vi.waitFor(() => expect(node('echoAppNote').textContent).toContain('Hold AltGr+Space'));
  echoAppStart.mockResolvedValueOnce({ ok: false, error: 'ECHO_APP_ALREADY_RUNNING' } as never);
  start.click();
  await vi.waitFor(() => expect(node('echoAppNote').textContent).toContain('Echo is already running'));
});

it('does not offer to start an Echo that is already running, until it is closed', async () => {
  const status: Record<string, unknown> = { supported: true, installed: true, speech: true, vision: true, archive: 'echo.zip', bytes: 1 };
  const { pane, node, echoAppStart } = await open(status);
  const start = node<HTMLButtonElement>('echoAppStart');
  node<HTMLInputElement>('echoAppAccept').click();
  echoAppStart.mockResolvedValueOnce({ ok: true, data: { ...status, running: true } });
  start.click();
  await vi.waitFor(() => expect(start.textContent).toBe('Echo is running'));
  expect(start.disabled).toBe(true);
  pane.dispatchEvent(new window.Event('pointerenter'));
  await vi.waitFor(() => expect(start.textContent).toBe('Start Echo'));
  expect(start.disabled).toBe(false);
});

it('follows Echo by itself when it starts or closes, also while a step is still going', async () => {
  const status: Record<string, unknown> = { supported: true, installed: true, speech: true, vision: true, archive: 'echo.zip', bytes: 1 };
  const { changed, node, echoAppStart } = await open(status);
  const start = node<HTMLButtonElement>('echoAppStart');
  node<HTMLInputElement>('echoAppAccept').click();
  const { echoAppStatus } = (window as unknown as { api: { echoAppStatus: ReturnType<typeof vi.fn> } }).api;
  const now = (running: boolean) => echoAppStatus.mockResolvedValue({ ok: true, data: { ...status, running } });
  now(true);
  changed();
  await vi.waitFor(() => expect(start.textContent).toBe('Echo is running'));
  now(false);
  changed();
  await vi.waitFor(() => expect(start.textContent).toBe('Start Echo'));
  expect(start.disabled).toBe(false);
  now(true);
  window.dispatchEvent(new window.Event('focus'));
  await vi.waitFor(() => expect(start.textContent).toBe('Echo is running'));
  now(false);
  window.dispatchEvent(new window.Event('focus'));
  await vi.waitFor(() => expect(start.disabled).toBe(false));
  let finish = (_: unknown): void => {};
  echoAppStart.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }) as never);
  start.click();
  changed();
  expect(start.disabled).toBe(true);
  finish({ ok: true, data: { ...status, running: true } });
  await vi.waitFor(() => expect(start.disabled).toBe(false));
  expect(start.textContent).toBe('Start Echo');
});

it.each([true, false])('offers to restart an Echo that is not connected (restart works: %s)', async works => {
  const dom = new JSDOM('<div class="notices"></div>', { url: 'http://localhost' });
  const echoAppRestart = vi.fn(async () => works ? { ok: true, data: {} } : { ok: false, error: 'ECHO_APP_RUNNING' });
  Object.assign(dom.window, { api: { echoAppUnconnected: vi.fn(async () => ({ ok: true, data: true })), echoAppRestart } });
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('localStorage', dom.window.localStorage);
  const { initEchoNotice } = await import('../src/renderer/echo-app-settings.js');
  initEchoNotice();
  const node = <T extends HTMLElement>(id: string): T => dom.window.document.getElementById(id) as T;
  expect(node('echoNotice').hidden).toBe(true);
  await vi.waitFor(() => expect(node('echoNotice').hidden).toBe(false));
  expect(node('echoNotice').textContent).toContain('not connected to Eve');
  expect(echoAppRestart).not.toHaveBeenCalled();
  node('echoNoticeRestart').click();
  await vi.waitFor(() => expect(node('echoNotice').textContent).toContain(works ? 'Echo was started' : 'Echo is still running'));
  expect(node('echoNoticeRestart').hidden).toBe(works);
  node('echoNoticeClose').click();
  expect(node('echoNotice').hidden).toBe(true);
});

it('says on macOS and Linux that voice and control are Windows only', async () => {
  const { pane, node } = await open({ supported: false, installed: false, speech: false, vision: false, archive: 'echo.zip', bytes: 74_063_055 });
  expect(pane.textContent).toContain('works only on Windows for now');
  for (const id of ['echoAppSetup', 'echoAppFile', 'echoAppStart', 'echoAppRemove']) expect(node(id).hidden).toBe(true);
  expect(node('echoPlanner').hidden).toBe(true);
});

it('downloads the pinned build, or takes a file the user already has', async () => {
  const { pane, node, echoAppSetup } = await open({ supported: true, installed: false, speech: true, vision: true, archive: 'echo.zip', bytes: 74_063_055 });
  expect(pane.textContent).toContain('74 MB');
  node('echoAppSetup').click();
  expect(echoAppSetup).toHaveBeenLastCalledWith('download');
  await vi.waitFor(() => expect(node<HTMLButtonElement>('echoAppFile').disabled).toBe(false));
  node('echoAppFile').click();
  expect(echoAppSetup).toHaveBeenLastCalledWith('file');
});

it('shows repair instructions and keeps Start hidden when the pinned cache is damaged', async () => {
  const { node } = await open({ supported: true, installed: false, repairNeeded: true, speech: true, vision: true, archive: 'echo.zip', bytes: 1 });
  expect(node('echoAppNote').textContent).toContain('Echo needs repair.');
  expect(node('echoAppStart').hidden).toBe(true);
  expect(node('echoAppSetup').hidden).toBe(false);
  expect(node('echoAppFile').hidden).toBe(false);
});

it('asks for an Anthropic key only for Claude, says it costs money, and never shows the key again', async () => {
  const { node, choose, setAnthropicKey, echoPlannerSet } = await open({ supported: true, installed: true, speech: true, vision: true, archive: 'echo.zip', bytes: 1 });
  await vi.waitFor(() => expect(node('echoPlannerNote').textContent).toContain('ChatGPT gets screenshots'));
  const key = node<HTMLInputElement>('echoPlannerKey');
  expect(key.closest('label')!.hidden).toBe(true);
  choose('echoPlannerProvider', 'claude');
  await vi.waitFor(() => expect(key.closest('label')!.hidden).toBe(false));
  expect(echoPlannerSet).toHaveBeenCalledWith({ provider: 'claude', model: '' });
  expect(node('echoPlannerModel').closest('label')!.hidden).toBe(true);
  expect(node('echoPlannerNote').textContent).toContain('charges each step to your API key');
  expect(key.type).toBe('password');
  expect(node('echoPlannerKeyRemove').hidden).toBe(true);
  key.value = ' made-up ';
  key.dispatchEvent(new window.Event('change'));
  await vi.waitFor(() => expect(node('echoPlannerKeyRemove').hidden).toBe(false));
  expect(setAnthropicKey).toHaveBeenLastCalledWith('made-up');
  expect(key.value).toBe('');
  node('echoPlannerKeyRemove').click();
  await vi.waitFor(() => expect(node('echoPlannerKeyRemove').hidden).toBe(true));
  expect(setAnthropicKey).toHaveBeenLastCalledWith('');
});

it('offers OpenRouter models with Sonnet first and none chosen, once a key is saved in Eve', async () => {
  const { node, choose, listOpenRouterModels } = await open({ supported: true, installed: true, speech: true, vision: true, archive: 'echo.zip', bytes: 1 });
  await vi.waitFor(() => expect(node('echoPlannerNote').textContent).toContain('ChatGPT gets screenshots'));
  listOpenRouterModels.mockResolvedValueOnce({ ok: true, data: { hasKey: false, models: [] } });
  choose('echoPlannerProvider', 'openrouter');
  await vi.waitFor(() => expect(node('echoPlannerNote').textContent).toContain('Add your OpenRouter key'));
  node('echoPlanner').dispatchEvent(new window.Event('pointerenter'));
  const model = node<HTMLSelectElement>('echoPlannerModel');
  await vi.waitFor(() => expect([...model.options].map(option => option.value)).toEqual(['', 'anthropic/claude-sonnet-5.6', 'z/words']));
  expect(model.value).toBe('');
  choose('echoPlannerModel', 'anthropic/claude-sonnet-5.6');
  await vi.waitFor(() => expect(node('echoPlannerNote').textContent).toContain('This model can see'));
  expect(node('echoPlannerNote').textContent).toContain('charges each step to the key saved in Eve');
});

it('lets the user choose what Echo sends of the screen, and rules out pictures where they cannot work', async () => {
  const { node, choose, echoPlannerSet } = await open({ supported: true, installed: true, speech: true, vision: true, archive: 'echo.zip', bytes: 1 });
  const screen = node<HTMLSelectElement>('echoPlannerScreen');
  await vi.waitFor(() => expect([...screen.options].map(option => option.value)).toEqual(['', 'screenshots', 'text']));
  expect(screen.value).toBe('');
  choose('echoPlannerScreen', 'text');
  expect(echoPlannerSet).toHaveBeenLastCalledWith({ provider: 'chatgpt', model: '', screen: 'text' });
  await vi.waitFor(() => expect(node('echoPlannerNote').textContent).toContain('It gets no screenshots'));
  expect(node('echoPlannerNote').textContent).toContain('a minute or more per step');
  choose('echoPlannerProvider', 'ollama');
  expect(echoPlannerSet).toHaveBeenLastCalledWith({ provider: 'ollama', model: '', screen: 'text' });
  await vi.waitFor(() => expect(node<HTMLSelectElement>('echoPlannerModel').options).toHaveLength(3));
  choose('echoPlannerScreen', '');
  expect(echoPlannerSet).toHaveBeenLastCalledWith({ provider: 'ollama', model: '' });
  await vi.waitFor(() => expect(screen.value).toBe(''));
  choose('echoPlannerModel', 'words:cloud');
  await vi.waitFor(() => expect(screen.options[1]!.disabled).toBe(true));
  expect(screen.options[1]!.textContent).toContain('not possible');
  choose('echoPlannerModel', 'eyes');
  await vi.waitFor(() => expect(screen.options[1]!.disabled).toBe(false));
});

it('warns that a Free account runs out of screenshots', async () => {
  const { plannerNote } = await import('../src/renderer/echo-app-settings.js');
  const base = { provider: 'chatgpt' as const, helper: { model: null, reasoningEffort: null }, chatGptFree: true, screen: 'screenshots' as const };
  expect(plannerNote({ ...base, withoutScreenshots: null }, undefined)).toContain('only a few picture uploads. If an upload fails');
  expect(plannerNote({ ...base, withoutScreenshots: 'upload-failed' }, undefined)).toContain('for an hour, because the last picture upload failed');
  expect(plannerNote({ ...base, chatGptFree: false, withoutScreenshots: null }, undefined)).not.toContain('Free account');
});

it('says why ChatGPT plans without screenshots', async () => {
  const { plannerNote } = await import('../src/renderer/echo-app-settings.js');
  const note = (withoutScreenshots: 'free' | 'upload-failed' | null) => plannerNote({ provider: 'chatgpt', helper: { model: null, reasoningEffort: null }, withoutScreenshots }, undefined);
  expect(note('free')).toContain('looks like a Free account');
  expect(note('upload-failed')).toContain('the last picture upload failed');
  for (const reason of ['free', 'upload-failed'] as const) {
    expect(note(reason)).toContain('Echo Vision describes the screen');
    expect(note(reason)).not.toContain('gets screenshots');
  }
  expect(note(null)).toContain('ChatGPT gets screenshots');
});

it('says for each planner what it receives and saves the choice', async () => {
  const { node, choose, echoPlannerSet } = await open({ supported: true, installed: true, speech: true, vision: true, archive: 'echo.zip', bytes: 74_063_055 });
  await vi.waitFor(() => expect(node('echoPlannerNote').textContent).not.toBe(''));
  expect(node('echoPlannerModel').closest('label')!.hidden).toBe(true);
  choose('echoPlannerProvider', 'ollama');
  await vi.waitFor(() => expect(node<HTMLSelectElement>('echoPlannerModel').options).toHaveLength(3));
  expect(echoPlannerSet).toHaveBeenLastCalledWith({ provider: 'ollama', model: '' });
  choose('echoPlannerModel', 'eyes');
  await vi.waitFor(() => expect(node('echoPlannerNote').textContent).toContain('gets screenshots'));
  expect(node('echoPlannerNote').textContent).toContain('shares the graphics card');
  choose('echoPlannerModel', 'words:cloud');
  await vi.waitFor(() => expect(node('echoPlannerNote').textContent).toContain('gets no screenshots'));
  expect(node('echoPlannerNote').textContent).toContain("Ollama's servers");
  choose('echoPlannerProvider', 'copilot');
  await vi.waitFor(() => expect(node('echoPlannerNote').textContent).toContain('Copilot gateway is not running'));
});

it('offers the voice only when it is missing, and downloads it only after the licence is accepted', async () => {
  const status = { supported: true, installed: true, speech: true, vision: true, voice: false, voiceRevision: 'r1', archive: 'echo.zip', bytes: 74_000_000 };
  const { node } = await open(status);
  const echoVoiceDownload = vi.fn(async () => ({ ok: true as const, data: { ...status, voice: true } }));
  Object.assign((window as unknown as { api: object }).api, { echoVoiceDownload });
  await vi.waitFor(() => expect(node('echoAppVoice').hidden).toBe(false));
  const download = node<HTMLButtonElement>('echoAppVoiceDownload');
  expect(download.disabled).toBe(true);
  expect(node('echoAppVoice').textContent).toContain('Open RAIL-M');
  expect(node('echoAppVoice').querySelector<HTMLElement>('[data-link]')!.dataset.link).toContain('Supertonic-3-NOTICE.txt');
  node<HTMLInputElement>('echoAppVoiceAccept').click();
  expect(download.disabled).toBe(false);
  download.click();
  await vi.waitFor(() => expect(node('echoAppVoiceNote').textContent).toContain('Echo has its voice'));
  expect(echoVoiceDownload).toHaveBeenCalledWith(true, 'r1');
  expect(node('echoAppVoice').firstElementChild!.hasAttribute('hidden')).toBe(true);
});
