import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let dom: JSDOM;
const api = {
  freefallStatus: vi.fn(),
  freefallDownload: vi.fn(),
  freefallDownloadParakeet: vi.fn(),
  freefallImportParakeet: vi.fn(),
  freefallCancelDownload: vi.fn(),
  writeClipboard: vi.fn()
};
const button = (name: string) => dom.window.document.querySelector<HTMLButtonElement>('[data-voice="' + name + '"]')!;
const status = () => dom.window.document.querySelector('[data-voice="freefallStatus"]')?.textContent;
beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  dom = new JSDOM('<div class="app-topbar"></div>', { url: 'https://local.test/' });
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  Object.defineProperty(dom.window, 'api', { value: api });
  (await import('../src/renderer/local-voice-lab.js')).initLocalVoiceLab(vi.fn());
  dom.window.document.querySelector('dialog')!.setAttribute('open', '');
});
afterEach(() => {
  dom.window.close();
  vi.unstubAllGlobals();
});

it('imports only on an explicit click, serializes the actions and shows the verified cache', async () => {
  expect(api.freefallImportParakeet).not.toHaveBeenCalled();
  expect(api.freefallDownloadParakeet).not.toHaveBeenCalled();
  api.freefallImportParakeet.mockResolvedValue({ ok: true, data: { path: '/test/model-cache', bytes: 42 } });
  button('parakeetImport').click();
  expect(api.freefallImportParakeet).toHaveBeenCalledTimes(1);
  expect(button('parakeetImport').disabled).toBe(true);
  expect(button('parakeetDownload').disabled).toBe(true);
  button('freefallCancel').click();
  expect(api.freefallCancelDownload).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(status()).toContain('Parakeet v3 files verified in /test/model-cache'));
  expect(button('parakeetImport').disabled).toBe(false);
  expect(button('freefallCancel').disabled).toBe(true);
  expect(api.freefallDownloadParakeet).not.toHaveBeenCalled();
});

it('treats a dismissed archive picker as a no-op, not an import success', async () => {
  api.freefallImportParakeet.mockResolvedValue({ ok: true, data: null });
  api.freefallStatus.mockResolvedValue({ ok: false, error: 'test status' });
  button('parakeetImport').click();
  await vi.waitFor(() => expect(api.freefallStatus).toHaveBeenCalledTimes(1));
  expect(status()).not.toContain('files verified');
  expect(button('freefallCopy').disabled).toBe(true);
  expect(button('parakeetImport').disabled).toBe(false);
});


it('downloads Parakeet on click, keeps status from overwriting the result, and copies the extracted cache path', async () => {
  let finishCheck!: (result: { ok: false; error: string }) => void;
  api.freefallStatus.mockReturnValue(new Promise(resolve => { finishCheck = resolve; }));
  button('freefallCheck').click();
  api.freefallDownloadParakeet.mockResolvedValue({ ok: true, data: { path: '/test/model-cache', bytes: 42 } });
  button('parakeetDownload').click();
  expect(api.freefallDownloadParakeet).toHaveBeenCalledTimes(1);
  expect(api.freefallImportParakeet).not.toHaveBeenCalled();
  expect(button('freefallCheck').disabled).toBe(true);
  await vi.waitFor(() => expect(status()).toContain('Parakeet v3 files verified in /test/model-cache'));
  finishCheck({ ok: false, error: 'stale result' });
  await Promise.resolve();
  expect(status()).not.toContain('stale result');
  expect(button('freefallCopy').disabled).toBe(false);
  api.writeClipboard.mockResolvedValue({ ok: true, data: true });
  button('freefallCopy').click();
  expect(api.writeClipboard).toHaveBeenCalledWith('/test/model-cache');
  await vi.waitFor(() => expect(status()).toContain('Copied path: /test/model-cache'));
});

it('explains unavailable platforms and does not offer actions that cannot succeed', async () => {
  api.freefallStatus.mockResolvedValue({ ok: true, data: { supported: false,
    message: 'External Freefall setup is currently offered only on Windows x64 and Linux x64.' } });
  button('freefallCheck').click();
  await vi.waitFor(() => expect(status()).toContain('only on Windows x64 and Linux x64'));
  for (const action of ['freefallDownload', 'parakeetDownload', 'parakeetImport']) {
    expect(button(action).disabled).toBe(true);
    button(action).click();
  }
  expect(api.freefallDownload).not.toHaveBeenCalled();
  expect(api.freefallDownloadParakeet).not.toHaveBeenCalled();
  expect(api.freefallImportParakeet).not.toHaveBeenCalled();
});

it('copies the verified separate installer path and reports clipboard errors', async () => {
  const path = '/test/Freefall-windows-x64.msi';
  api.freefallDownload.mockResolvedValue({ ok: true, data: { path, version: '0.3.0' } });
  button('freefallDownload').click();
  await vi.waitFor(() => expect(status()).toContain('Nothing was launched.'));
  api.writeClipboard.mockRejectedValue(new Error('clipboard unavailable'));
  button('freefallCopy').click();
  expect(api.writeClipboard).toHaveBeenCalledWith(path);
  await vi.waitFor(() => expect(status()).toContain('Could not copy the path.'));
});
