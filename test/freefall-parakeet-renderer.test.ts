import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let dom: JSDOM;
const api = {
  freefallStatus: vi.fn(),
  freefallDownload: vi.fn(),
  freefallDownloadParakeet: vi.fn(),
  freefallImportParakeet: vi.fn(),
  freefallCancelDownload: vi.fn()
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
