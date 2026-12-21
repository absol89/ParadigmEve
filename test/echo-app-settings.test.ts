import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

async function open(status: Record<string, unknown>) {
  const dom = new JSDOM('<div id="echoVisionPane"></div>', { url: 'http://localhost' });
  const echoAppStart = vi.fn(async () => ({ ok: true as const, data: status }));
  const echoAppSetup = vi.fn(async () => ({ ok: true as const, data: status }));
  Object.assign(dom.window, { api: { echoAppStatus: vi.fn(async () => ({ ok: true, data: status })), echoAppStart, echoAppSetup } });
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('localStorage', dom.window.localStorage);
  const { initEchoAppSettings } = await import('../src/renderer/echo-app-settings.js');
  initEchoAppSettings();
  const pane = dom.window.document.getElementById('echoAppPane')!;
  await vi.waitFor(() => expect(pane.querySelector('p')!.textContent).not.toBe(''));
  return { pane, echoAppStart, echoAppSetup, node: <T extends HTMLElement>(id: string): T => dom.window.document.getElementById(id) as T };
}

it('starts Echo only after control is accepted, and says what leaves the computer', async () => {
  const { pane, node, echoAppStart } = await open({ supported: true, installed: true, speech: true, vision: true, archive: 'echo.zip', bytes: 74_063_055 });
  expect(pane.textContent).toContain('screenshots and your request go to the AI provider');
  const start = node<HTMLButtonElement>('echoAppStart');
  expect(start.disabled).toBe(true);
  node<HTMLInputElement>('echoAppAccept').click();
  expect(start.disabled).toBe(false);
  start.click();
  expect(echoAppStart).toHaveBeenCalledWith(true);
});

it('says on macOS and Linux that voice and control are Windows only', async () => {
  const { pane, node } = await open({ supported: false, installed: false, speech: false, vision: false, archive: 'echo.zip', bytes: 74_063_055 });
  expect(pane.textContent).toContain('works only on Windows for now');
  for (const id of ['echoAppSetup', 'echoAppFile', 'echoAppStart', 'echoAppRemove']) expect(node(id).hidden).toBe(true);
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
