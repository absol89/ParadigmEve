import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

vi.mock('electron', () => ({ app: { getPath: () => path.join(os.tmpdir(), 'eve-freefall-setup-test') } }));

const {
  PARAKEET_FILES, PARAKEET_MODEL, PARAKEET_REVISION, freefallModelDirectory,
  freefallSetupStatus, selectFreefallRelease, downloadVerifiedFile,
  downloadLatestFreefall, cancelFreefallDownload
} = await import('../src/main/freefall-setup.js');

const folders: string[] = [];
afterEach(async () => { await Promise.all(folders.splice(0).map(folder => rm(folder, { force: true, recursive: true }))); });
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const assetName = 'Freefall-windows-x64.msi';
function release(bytes: Uint8Array) {
  return {
    tag_name: 'v0.3.0', draft: false, prerelease: false,
    assets: [{ name: assetName, size: bytes.length, digest: `sha256:${sha(bytes)}`,
      browser_download_url: `https://github.com/walidboulanouar/freefall/releases/download/v0.3.0/${assetName}` }]
  };
}
describe('optional Freefall C10 setup, without installing/executing external code', () => {
  it('pins real 25-language Freefall-compatible Parakeet model files and the default Freefall folder', () => {
    expect(PARAKEET_REVISION).toBe('676e7dfc730a954fba4463b3c03611ab513fa273');
    expect(PARAKEET_FILES).toHaveLength(4);
    expect(PARAKEET_FILES.reduce((n, file) => n + file.size, 0)).toBe(670480073);
    expect(PARAKEET_FILES.every(file => /^[a-f0-9]{64}$/.test(file.sha256))).toBe(true);
    expect(freefallModelDirectory('/home/tester')).toBe(path.join('/home/tester', '.freefall', 'models', PARAKEET_MODEL));
  });

  it('reports absent model/CLI without fetching a release or launching programs', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'eve-freefall-test-')); folders.push(root);
    const result = await freefallSetupStatus(root, 'linux', 'x64');
    expect(result.model).toBe('missing');
    expect(result.supported).toBe(true);
    expect(result.modelPath).toBe(path.join(root, '.freefall', 'models', PARAKEET_MODEL));
  });

  it('recognizes the official Windows Freefall command entrypoint without launching it', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'eve-freefall-program-files-')); folders.push(root);
    const executable = path.join(root, 'Freefall', 'freefall.cmd');
    await mkdir(path.dirname(executable), { recursive: true });
    await writeFile(executable, '@echo off\r\n');
    const previousProgramFiles = process.env.ProgramFiles;
    const previousPath = process.env.PATH;
    try {
      process.env.ProgramFiles = root;
      process.env.PATH = '';
      const state = await freefallSetupStatus(root, 'win32', 'x64');
      expect(state.executable).toBe(executable);
      expect(state.model).toBe('missing');
    } finally {
      if (previousProgramFiles === undefined) delete process.env.ProgramFiles;
      else process.env.ProgramFiles = previousProgramFiles;
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });

  it('refuses forged or unsigned release metadata and unsupported platforms', () => {
    const bytes = new Uint8Array(1200);
    const good = release(bytes);
    expect(selectFreefallRelease(good, 'win32', 'x64').version).toBe('0.3.0');
    expect(() => selectFreefallRelease({ ...good, prerelease: true }, 'win32', 'x64')).toThrow();
    expect(() => selectFreefallRelease({ ...good, assets: [{ ...good.assets[0], digest: '' }] }, 'win32', 'x64')).toThrow();
    expect(() => selectFreefallRelease({ ...good, assets: [{ ...good.assets[0], browser_download_url: 'https://evil.example/Freefall.msi' }] }, 'win32', 'x64')).toThrow();
    expect(() => selectFreefallRelease(good, 'darwin', 'arm64')).toThrow('FREEFALL_PLATFORM_UNSUPPORTED');
  });

  it('downloads the latest release only when explicitly called; checks SHA and reuses a verified cache', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'eve-freefall-download-')); folders.push(dir);
    const bytes = new Uint8Array(1300).fill(7);
    const raw = release(bytes);
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) =>
      String(url).includes('api.github.com')
        ? new Response(JSON.stringify(raw), { status: 200 })
        : new Response(bytes, { status: 200 })) as unknown as typeof fetch;
    const first = await downloadLatestFreefall(fetchImpl, 'win32', 'x64', dir);
    expect(first.version).toBe('0.3.0');
    expect(first.sha256).toBe(sha(bytes));
    expect(new Uint8Array(await readFile(first.path))).toEqual(bytes);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const second = await downloadLatestFreefall(fetchImpl, 'win32', 'x64', dir);
    expect(second.path).toBe(first.path);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(cancelFreefallDownload()).toBe(false);
  });

  it('cancels the installer action while release metadata is still loading', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'eve-freefall-cancel-')); folders.push(dir);
    const fetchImpl = vi.fn((_url: RequestInfo | URL, options?: RequestInit): Promise<Response> =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
      }));
    const operation = downloadLatestFreefall(fetchImpl, 'win32', 'x64', dir);
    expect(cancelFreefallDownload()).toBe(true);
    await expect(operation).rejects.toThrow('cancelled');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(cancelFreefallDownload()).toBe(false);
    expect(await readdir(dir)).toEqual([]);
  });

  it('does not expose a failed payload: hash mismatch and dangerous redirect both fail closed', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'eve-freefall-corrupt-')); folders.push(dir);
    const dst = path.join(dir, 'Freefall-windows-x64.msi');
    const original = new Uint8Array(1400).fill(9);
    const badFetch = vi.fn(async () => new Response(new Uint8Array(1400), { status: 200 })) as unknown as typeof fetch;
    await expect(downloadVerifiedFile(dst, 'https://github.com/walidboulanouar/freefall/releases/download/v0.3.0/Freefall-windows-x64.msi',
      { size: original.length, sha256: sha(original) }, badFetch)).rejects.toThrow('FREEFALL_DOWNLOAD_HASH_MISMATCH');
    expect(await readdir(dir)).toEqual([]);
    const redirect = vi.fn(async () => new Response(null, { status: 302,
      headers: { location: 'http://127.0.0.1:8000/admin' } })) as unknown as typeof fetch;
    await expect(downloadVerifiedFile(dst, 'https://github.com/walidboulanouar/freefall/releases/download/v0.3.0/Freefall-windows-x64.msi',
      { size: original.length, sha256: sha(original) }, redirect)).rejects.toThrow('FREEFALL_DOWNLOAD_HOST_REFUSED');
    expect(await readdir(dir)).toEqual([]);
  });

  it('accepts only documented GitHub asset hosts after HTTPS redirects', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'eve-freefall-hf-cdn-')); folders.push(dir);
    const payload = new Uint8Array(1400).fill(17);
    const hosts = ['release-assets.githubusercontent.com', 'objects.githubusercontent.com'];
    for (const [index, host] of hosts.entries()) {
      const destination = path.join(dir, `verified-${index}.onnx`);
      const fetchImpl = vi.fn(async (url: RequestInfo | URL) =>
        String(url).startsWith('https://github.com/')
          ? new Response(null, { status: 302, headers: { location: `https://${host}/model` } })
          : new Response(payload, { status: 200 })) as unknown as typeof fetch;
      await downloadVerifiedFile(destination, 'https://github.com/verified/model',
        { size: payload.length, sha256: sha(payload) }, fetchImpl);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(new Uint8Array(await readFile(destination))).toEqual(payload);
    }
    const forged = vi.fn(async () => new Response(null, { status: 302,
      headers: { location: 'https://release-assets.githubusercontent.com.attacker.invalid/model' } })) as unknown as typeof fetch;
    await expect(downloadVerifiedFile(path.join(dir, 'forged.onnx'), 'https://github.com/verified/model',
      { size: payload.length, sha256: sha(payload) }, forged)).rejects.toThrow('FREEFALL_DOWNLOAD_HOST_REFUSED');
    expect(await readdir(dir)).toHaveLength(hosts.length);
  });
});
