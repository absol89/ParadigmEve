import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it('shows the licence notice and downloads only after it is accepted', async () => {
  const dom = new JSDOM('<h2>Transcription</h2><div id="transcriptionPane"></div>', { url: 'http://localhost' });
  const status = { supported: true, requirement: 'Needs 8 GB', revision: 'a'.repeat(40), cardLicense: 'apache-2.0',
    modelBytes: 5_026_714_400, projectorBytes: 1_095_113_184, folder: 'x', runtime: 'missing', model: 'missing',
    downloading: null, server: 'stopped', device: null, vram: 'unknown' };
  const echoVisionDownload = vi.fn(async () => ({ ok: false as const, error: 'ECHO_VISION_LOW_VRAM' }));
  Object.assign(dom.window, { api: { echoVisionStatus: vi.fn(async () => ({ ok: true, data: status })), echoVisionDownload } });
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('localStorage', dom.window.localStorage);
  const { initEchoVisionSettings } = await import('../src/renderer/echo-vision-settings.js');
  initEchoVisionSettings();
  const node = <T extends HTMLElement>(id: string): T => dom.window.document.getElementById(id) as T;
  await vi.waitFor(() => expect(node('echoVisionNotice').textContent).toContain('non-commercial'));
  expect(node('echoVisionNotice').textContent).toContain('5.0 GB');
  const download = node<HTMLButtonElement>('echoVisionDownload');
  expect(download.disabled).toBe(true);
  download.click();
  expect(echoVisionDownload).not.toHaveBeenCalled();
  node<HTMLInputElement>('echoVisionAccept').click();
  expect(download.disabled).toBe(false);
  download.click();
  expect(echoVisionDownload).toHaveBeenCalledWith(true, status.revision, false);
  await vi.waitFor(() => expect(node('echoVisionProgress').textContent).toContain('8 GB'));
  dom.window.close();
});
