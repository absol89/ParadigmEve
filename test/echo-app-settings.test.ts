import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

async function open(status: Record<string, unknown>) {
  const dom = new JSDOM('<div id="echoVisionPane"></div>', { url: 'http://localhost' });
  const echoAppStart = vi.fn(async () => ({ ok: true as const, data: status }));
  const echoAppSetup = vi.fn(async () => ({ ok: true as const, data: status }));
  let planner = { provider: 'chatgpt', model: '', providers: ['chatgpt', 'copilot', 'ollama'], helper: { model: 'gpt-6-thinking', reasoningEffort: 'high' } };
  const echoPlannerSet = vi.fn(async (next: { provider: string; model: string }) => { planner = { ...planner, ...next }; return { ok: true as const, data: planner }; });
  Object.assign(dom.window, { api: { echoPlannerSet, echoPlannerGet: vi.fn(async () => ({ ok: true, data: planner })),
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
  return { pane, echoAppStart, echoAppSetup, echoPlannerSet, choose, node: <T extends HTMLElement>(id: string): T => dom.window.document.getElementById(id) as T };
}

it('starts Echo only after control is accepted, and says what leaves the computer', async () => {
  const { pane, node, echoAppStart } = await open({ supported: true, installed: true, speech: true, vision: true, archive: 'echo.zip', bytes: 74_063_055 });
  expect(pane.textContent).toContain('Echo needs no API key');
  expect(pane.textContent).toContain('read the text of the page or document in front');
  expect(pane.textContent).toContain('list the file names in your folders');
  expect(pane.textContent).toContain('before it changes files or runs a script');
  expect(pane.textContent).toContain('a small nudge does not count');
  await vi.waitFor(() => expect(node('echoPlannerNote').textContent).toContain('ChatGPT gets screenshots'));
  expect(node('echoPlannerNote').textContent).toContain('gpt-6-thinking with high reasoning');
  const start = node<HTMLButtonElement>('echoAppStart');
  expect(start.disabled).toBe(true);
  node<HTMLInputElement>('echoAppAccept').click();
  expect(start.disabled).toBe(false);
  start.click();
  expect(echoAppStart).toHaveBeenCalledWith(true);
  await vi.waitFor(() => expect(node('echoAppNote').textContent).toContain('turn on Live conversation'));
  echoAppStart.mockResolvedValueOnce({ ok: false, error: 'ECHO_APP_ALREADY_RUNNING' } as never);
  start.click();
  await vi.waitFor(() => expect(node('echoAppNote').textContent).toContain('Echo is already running'));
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
