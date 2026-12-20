import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let dom: JSDOM;
const api = {
  getState: vi.fn(),
  freefallStatus: vi.fn(),
  freefallDownload: vi.fn(),
  freefallDownloadParakeet: vi.fn(),
  freefallImportParakeet: vi.fn(),
  freefallCancelDownload: vi.fn(),
  writeClipboard: vi.fn()
};
const button = (name: string) => dom.window.document.querySelector<HTMLButtonElement>('[data-voice="' + name + '"]')!;
const status = () => dom.window.document.querySelector('[data-voice="freefallStatus"]')?.textContent;
const openSettings = vi.fn();
beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  dom = new JSDOM('<div class="app-topbar"></div>', { url: 'https://local.test/' });
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  Object.defineProperty(dom.window, 'api', { value: api });
  (await import('../src/renderer/local-voice-lab.js')).initLocalVoiceLab(openSettings);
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
  expect(dom.window.document.querySelector<HTMLAnchorElement>('[data-voice="freefallReadme"]')?.hidden).toBe(true);
  expect(button('freefallCommandCopy').disabled).toBe(true);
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
  api.freefallStatus.mockResolvedValue({ ok: true, data: {
    supported: true, platform: 'win32', executable: null, model: 'missing',
    modelPath: 'C:/test/model-cache', message: 'preview'
  } });
  button('freefallCheck').click();
  await vi.waitFor(() => expect(button('freefallDownload').disabled).toBe(false));
  api.freefallDownload.mockResolvedValue({ ok: true, data: { path, version: '0.3.0' } });
  button('freefallDownload').click();
  await vi.waitFor(() => expect(status()).toContain('Nothing was launched.'));
  api.writeClipboard.mockRejectedValue(new Error('clipboard unavailable'));
  button('freefallCopy').click();
  expect(api.writeClipboard).toHaveBeenCalledWith(path);
  await vi.waitFor(() => expect(status()).toContain('Could not copy the path.'));
});

it('offers the verified Windows README and a single 8766 client-owned brain dry-run', async () => {
  api.freefallStatus.mockResolvedValue({ ok: true, data: {
    supported: true, platform: 'win32', executable: 'C:/Freefall/freefall-windows.exe',
    model: 'ready', modelPath: 'C:/model-cache', message: 'preview'
  } });
  button('freefallCheck').click();
  const link = dom.window.document.querySelector<HTMLAnchorElement>('[data-voice="freefallReadme"]')!;
  const command = dom.window.document.querySelector<HTMLElement>('[data-voice="freefallCommand"]')!;
  await vi.waitFor(() => expect(link.hidden).toBe(false));
  expect(link.href).toBe('https://github.com/walidboulanouar/freefall/blob/v0.3.0/clients/windows/README.md');
  expect(dom.window.document.querySelector<HTMLElement>('[data-voice="freefallPreview"]')?.hidden).toBe(false);
  const preview = dom.window.document.querySelector<HTMLElement>('[data-voice="freefallPreview"]')!;
  expect(preview.textContent).toContain('leave port 8766 unused');
  expect(preview.textContent).toContain('including optional Freefall HTTP MCP');
  expect(preview.textContent).toContain('starts and verifies its bundled brain');
  expect(preview.textContent).toContain('Prestarting a separate brain skips that ownership check');
  expect(preview.textContent).not.toContain('freefall-brain.cmd');
  expect(preview.querySelectorAll('.freefall-command')).toHaveLength(1);
  expect(command.textContent).toContain('ws://127.0.0.1:8766/v1/session');
  expect(command.textContent).not.toContain('8765');
  expect(command.textContent).toContain('--mode dry-run --private notepad --text');
  expect(command.textContent).not.toContain('--stt');
  expect(dom.window.document.querySelector('[data-voice="freefallSessionResult"]')?.textContent)
    .toContain('speech runtime is not verified');
  api.writeClipboard.mockResolvedValue({ ok: true, data: true });
  button('freefallCommandCopy').click();
  await vi.waitFor(() => expect(api.writeClipboard).toHaveBeenCalledWith(command.textContent));
  await vi.waitFor(() => expect(dom.window.document.querySelector('[data-voice="freefallSessionCopyFeedback"]')?.textContent)
    .toContain('Copied to clipboard.'));
  expect(dom.window.document.querySelector('[data-voice="freefallBrain"]')).toBeNull();
  expect(api.freefallDownload).not.toHaveBeenCalled();
});

it('keeps earlier per-step results after later errors and copies each error independently', async () => {
  api.freefallStatus.mockResolvedValue({ ok: true, data: {
    supported: true, platform: 'linux', executable: null, model: 'missing',
    modelPath: '/test/missing', message: 'preview'
  } });
  button('freefallCheck').click();
  await vi.waitFor(() => expect(dom.window.document.querySelector('[data-voice="freefallCheckResult"]')?.textContent)
    .toContain('Parakeet cache: Missing'));
  const link = dom.window.document.querySelector<HTMLAnchorElement>('[data-voice="freefallReadme"]')!;
  expect(link.href).toBe('https://github.com/walidboulanouar/freefall/blob/v0.3.0/README.md');
  expect(link.hidden).toBe(false);
  expect(dom.window.document.querySelector<HTMLElement>('[data-voice="freefallPreview"]')?.hidden).toBe(true);
  expect(button('freefallCommandCopy').disabled).toBe(true);
  expect(button('freefallDownload').hidden).toBe(true);
  expect(button('freefallDownload').disabled).toBe(true);
  expect(dom.window.document.querySelector<HTMLElement>('[data-voice="freefallWindowsInstallHint"]')?.hidden).toBe(true);
  api.freefallDownloadParakeet.mockResolvedValue({ ok: false, error: 'network unavailable' });
  button('freefallDownload').click();
  expect(api.freefallDownload).not.toHaveBeenCalled();
  button('parakeetDownload').click();
  await vi.waitFor(() => expect(dom.window.document.querySelector('[data-voice="freefallDownloadResult"]')?.textContent)
    .toContain('network unavailable'));
  expect(dom.window.document.querySelector('[data-voice="freefallCheckResult"]')?.textContent)
    .toContain('Parakeet cache: Missing');
  api.writeClipboard.mockResolvedValue({ ok: true, data: true });
  button('freefallDownloadCopy').click();
  await vi.waitFor(() => expect(api.writeClipboard).toHaveBeenCalledWith('External download stopped: network unavailable'));
});

it('clears a previously offered OS guide and Windows preview when status recheck fails', async () => {
  api.freefallStatus.mockResolvedValueOnce({ ok: true, data: {
    supported: true, platform: 'win32', executable: null, model: 'ready',
    modelPath: 'C:/model-cache', message: 'preview'
  } }).mockRejectedValueOnce(new Error('status offline'));
  const link = dom.window.document.querySelector<HTMLAnchorElement>('[data-voice="freefallReadme"]')!;
  const preview = dom.window.document.querySelector<HTMLElement>('[data-voice="freefallPreview"]')!;
  button('freefallCheck').click();
  await vi.waitFor(() => expect(link.hidden).toBe(false));
  expect(preview.hidden).toBe(false);
  button('freefallCheck').click();
  await vi.waitFor(() => expect(status()).toContain('status offline'));
  expect(link.hidden).toBe(true);
  expect(link.hasAttribute('href')).toBe(false);
  expect(preview.hidden).toBe(true);
  expect(button('freefallDownload').hidden).toBe(true);
  expect(button('freefallCommandCopy').disabled).toBe(true);
  expect(dom.window.document.querySelector('[data-voice="freefallSessionResult"]')?.textContent)
    .not.toContain('Parakeet cache verified.');
});

it('keeps Settings unavailable during an active download without silently cancelling it', async () => {
  let finishImport!: (result: { ok: true; data: { path: string; bytes: number } }) => void;
  api.freefallImportParakeet.mockReturnValue(new Promise(resolve => { finishImport = resolve; }));
  const dialog = dom.window.document.querySelector('dialog')!;
  dialog.close = vi.fn(() => dialog.removeAttribute('open'));
  button('parakeetImport').click();
  expect(button('freefallSettings').disabled).toBe(true);
  expect(button('settings').disabled).toBe(true);
  button('freefallSettings').click();
  button('settings').click();
  expect(openSettings).not.toHaveBeenCalled();
  expect(dialog.close).not.toHaveBeenCalled();
  expect(api.freefallCancelDownload).not.toHaveBeenCalled();
  finishImport({ ok: true, data: { path: '/test/model-cache', bytes: 42 } });
  await vi.waitFor(() => expect(button('freefallSettings').disabled).toBe(false));
  button('freefallSettings').click();
  expect(dialog.close).toHaveBeenCalledOnce();
  expect(openSettings).toHaveBeenCalledOnce();
});

it('displays and copies only encrypted OpenRouter key presence, never the secret', async () => {
  api.getState.mockResolvedValue({ ok: true, data: { hasGoalKey: true } });
  api.freefallStatus.mockResolvedValue({ ok: true, data: {
    supported: true, platform: 'win32', executable: null, model: 'missing',
    modelPath: 'C:/test/freefall-model-cache', message: 'preview'
  } });
  const dialog = dom.window.document.querySelector('dialog')!;
  dialog.showModal = () => { dialog.setAttribute('open', ''); };
  dom.window.document.querySelector<HTMLButtonElement>('.app-topbar button')!.click();
  await vi.waitFor(() => expect(dom.window.document.querySelector('[data-voice="freefallKeyResult"]')?.textContent)
    .toContain('present in Eve encrypted storage'));
  expect(dom.window.document.querySelector('[data-voice="freefallKeyResult"]')?.textContent)
    .toContain('not been shared');
  expect(Object.hasOwn(api, 'setGoalKey')).toBe(false);
  api.writeClipboard.mockResolvedValue({ ok: true, data: true });
  button('freefallKeyCopy').click();
  await vi.waitFor(() => expect(api.writeClipboard).toHaveBeenCalledWith(
    'OpenRouter credential is present in Eve encrypted storage. It has not been shared with Freefall.'));
});
