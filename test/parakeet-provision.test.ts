import { afterEach, expect, it, vi } from 'vitest';
import { createReadStream } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

vi.mock('electron', () => ({ app: { getPath: () => path.join(os.tmpdir(), 'eve-freefall-setup-test') } }));
const { PARAKEET_ARCHIVE, cancelFreefallDownload, downloadParakeetV3, freefallModelDirectory,
  freefallSetupStatus, importParakeetV3 } = await import('../src/main/freefall-setup.js');

const homes: string[] = [];
async function newHome() {
  const home = await mkdtemp(path.join(os.tmpdir(), 'eve-parakeet-import-'));
  homes.push(home);
  return home;
}
afterEach(async () => { await Promise.all(homes.splice(0).map(home => rm(home, { force: true, recursive: true }))); });

it('rejects a wrong-size offline archive without publishing any files', async () => {
  const home = await newHome();
  const archive = path.join(home, 'bad.zip');
  await writeFile(archive, 'not a ZIP');
  await expect(importParakeetV3(async () => archive, home, 'win32', 'x64')).rejects.toThrow('PARAKEET_ARCHIVE_SIZE_MISMATCH');
  expect(await readdir(freefallModelDirectory(home))).toEqual([]);
});

it('cancels the picker without writing a model and releases the shared busy gate', async () => {
  const home = await newHome();
  let resolve!: (value: string | null) => void;
  let entered!: () => void;
  const pickerOpen = new Promise<void>(ready => { entered = ready; });
  const result = importParakeetV3(() => {
    entered();
    return new Promise(done => { resolve = done; });
  }, home, 'win32', 'x64');
  await pickerOpen;
  await expect(downloadParakeetV3(vi.fn(), home, 'win32', 'x64')).rejects.toThrow('FREEFALL_DOWNLOAD_ALREADY_RUNNING');
  resolve(null);
  await expect(result).resolves.toBeNull();
  expect(cancelFreefallDownload()).toBe(false);
  expect(await readdir(freefallModelDirectory(home))).toEqual([]);
});

it('fails a bad download from the exact release URL and cleans staging, with no fallback', async () => {
  const home = await newHome();
  const fetchImpl = vi.fn(async () => new Response('short ZIP'));
  await expect(downloadParakeetV3(fetchImpl, home, 'win32', 'x64')).rejects.toThrow('FREEFALL_DOWNLOAD_HASH_MISMATCH');
  expect(fetchImpl.mock.calls).toHaveLength(1);
  expect(fetchImpl).toHaveBeenCalledWith(PARAKEET_ARCHIVE.url, expect.objectContaining({ redirect: 'manual' }));
  expect(await readdir(freefallModelDirectory(home))).toEqual([]);
});

it('does not replace mismatched files already owned by the user', async () => {
  const home = await newHome();
  const folder = freefallModelDirectory(home);
  await mkdir(folder, { recursive: true });
  const conflict = path.join(folder, 'config.json');
  await writeFile(conflict, 'user file');
  const picker = vi.fn();
  await expect(importParakeetV3(picker, home, 'win32', 'x64')).rejects.toThrow('PARAKEET_EXISTING_MODEL_CONFLICT:config.json');
  expect(picker).not.toHaveBeenCalled();
  expect(await readFile(conflict, 'utf8')).toBe('user file');
});

it('aborts an in-progress archive transfer and releases the shared gate', async () => {
  const home = await newHome();
  let started!: () => void;
  const fetching = new Promise<void>(resolve => { started = resolve; });
  const fetchImpl = vi.fn(async (_url: RequestInfo | URL, options?: RequestInit) => {
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Uint8Array.of(0));
        options?.signal?.addEventListener('abort', () => controller.error(new Error('cancelled')), { once: true });
        started();
      }
    }));
  });
  const operation = downloadParakeetV3(fetchImpl, home, 'win32', 'x64');
  await fetching;
  expect(cancelFreefallDownload()).toBe(true);
  await expect(operation).rejects.toThrow();
  expect(cancelFreefallDownload()).toBe(false);
  expect(await readdir(freefallModelDirectory(home))).toEqual([]);
});

const fixture = process.env.EVE_VERIFY_PARAKEET_RELEASE_ZIP;
it.runIf(Boolean(fixture))('imports the exact release ZIP and reuses the fully verified cache without fetching', async () => {
  const home = await newHome();
  const result = await importParakeetV3(async () => fixture!, home, 'win32', 'x64');
  expect(result).toEqual({ path: freefallModelDirectory(home), bytes: 670480073 });
  expect((await freefallSetupStatus(home, 'win32', 'x64')).model).toBe('ready');
  expect((await readFile(path.join(result!.path, 'PARADIGMEVE-ATTRIBUTION.txt'), 'utf8'))).toContain('CC BY 4.0');
  expect(await readdir(result!.path)).toHaveLength(5);
  const fetchImpl = vi.fn();
  expect(await downloadParakeetV3(fetchImpl, home, 'win32', 'x64')).toEqual(result);
  expect(fetchImpl).not.toHaveBeenCalled();
}, 60_000);

it.runIf(Boolean(fixture))('streams the exact archive from the download action and publishes verified cache files', async () => {
  const home = await newHome();
  const fetchImpl = vi.fn(async () => new Response(Readable.toWeb(createReadStream(fixture!)) as ReadableStream));
  const result = await downloadParakeetV3(fetchImpl, home, 'win32', 'x64');
  expect(result).toEqual({ path: freefallModelDirectory(home), bytes: 670480073 });
  expect((await freefallSetupStatus(home, 'win32', 'x64')).model).toBe('ready');
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(await readdir(result.path)).toHaveLength(5);
}, 60_000);
