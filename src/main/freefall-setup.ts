import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, lstat, mkdir, open, rename, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { app } from 'electron';
import parakeetManifest from '../../scripts/parakeet-bundle-manifest.json';

const FREEFALL_REPO = 'walidboulanouar/freefall';
const RELEASE_API = `https://api.github.com/repos/${FREEFALL_REPO}/releases/latest`;
export const PARAKEET_REVISION = parakeetManifest.revision;
export const PARAKEET_MODEL = parakeetManifest.model;
export const PARAKEET_FILES = parakeetManifest.files;
export const PARAKEET_ARCHIVE = {
  url: 'https://github.com/absol89/ParadigmEve/releases/download/v2.5.1/parakeet-tdt-0.6b-v3-int8-676e7dfc.zip',
  size: 670482185,
  sha256: 'cf183266c1eb4e30ffc95fb1137b802fa50cc3e8c3e3d0455faf9415fc6af19a'
} as const;

const PARAKEET_OFFSETS: Readonly<Record<string, number>> = {
  'config.json': 41,
  'vocab.txt': 211,
  'decoder_joint-model.int8.onnx': 94209,
  'encoder-model.int8.onnx': 18296266
};
type ParakeetEntry = { name: string; offset: number; size: number; sha256: string };
const PARAKEET_NOTICE: ParakeetEntry = { name: 'PARADIGMEVE-ATTRIBUTION.txt', offset: 670481181,
  size: 594, sha256: '10527136f11c86f9c9fcd4bf90bb1883a23cb2c0f621265a391a263b76d924a8' };
export interface ParakeetSetupResult { path: string; bytes: number }

export type FreefallPlatform = 'win32' | 'linux';
export interface FreefallSetupStatus {
  supported: boolean;
  platform: string;
  executable: string | null;
  model: 'ready' | 'missing' | 'incomplete';
  modelPath: string;
  message: string;
}
export interface FreefallDownloadResult { version: string; path: string; sha256: string }
type Asset = { name: string; size: number; digest: string; browser_download_url: string };
export interface FreefallRelease { version: string; tag: string; asset: Asset }
const MAX_RELEASE_INFO = 256_000;
let downloadBusy = false;
let downloadAbort: AbortController | null = null;
let downloadProgress: { received: number; total: number } | null = null;

export function freefallDownloadProgress(): { received: number; total: number } | null { return downloadProgress; }

export function freefallModelDirectory(home = os.homedir()): string {
  return path.join(home, '.freefall', 'models', PARAKEET_MODEL);
}

async function guardCacheDirectory(folder: string, anchor: string): Promise<void> {
  if (!path.isAbsolute(folder) || !folder.startsWith(anchor + path.sep)) {
    throw new Error('FREEFALL_CACHE_PATH_INVALID');
  }
  const relative = path.relative(anchor, folder);
  let at = anchor;
  for (const component of relative.split(path.sep)) {
    at = path.join(at, component);
    try {
      const info = await lstat(at);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('FREEFALL_CACHE_LINK_REFUSED');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await mkdir(at, { mode: 0o700 });
    }
  }
}

async function fileDigest(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
async function matchesFile(file: string, expected: { size: number; sha256: string }, signal?: AbortSignal): Promise<boolean> {
  try {
    const info = await lstat(file);
    return info.isFile() && !info.isSymbolicLink() && info.size === expected.size &&
      await fileDigest(file, signal) === expected.sha256;
  } catch { signal?.throwIfAborted(); return false; }
}

export async function freefallSetupStatus(home = os.homedir(), platform = process.platform, arch = process.arch): Promise<FreefallSetupStatus> {
  const modelPath = freefallModelDirectory(home);
  const supported = (platform === 'win32' || platform === 'linux') && arch === 'x64';
  const names = platform === 'win32'
    ? ['freefall.cmd', 'freefall-brain.cmd', 'freefall-windows.exe', 'freefall-brain.exe']
    : ['freefall-linux', 'freefall-brain'];
  let executable: string | null = null;
  if (supported) {
    const installedDir = platform === 'win32' && process.env.ProgramFiles
      ? path.join(process.env.ProgramFiles, 'Freefall') : null;
    const locations = [...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean),
      ...(installedDir ? [installedDir] : [])];
    for (const dir of locations) {
      for (const name of names) {
        const candidate = path.join(dir, name);
        if (await stat(candidate).then(s => s.isFile()).catch(() => false)) { executable = candidate; break; }
      }
      if (executable) break;
    }
  }
  const exists = await Promise.all(PARAKEET_FILES.map(file =>
    matchesFile(path.join(modelPath, file.name), file)));
  const present = await Promise.all(PARAKEET_FILES.map(file =>
    lstat(path.join(modelPath, file.name)).then(s => s.isFile()).catch(() => false)));
  return {
    supported, platform, executable,
    model: exists.every(Boolean) ? 'ready' : present.some(Boolean) ? 'incomplete' : 'missing',
    modelPath,
    message: supported
      ? 'Freefall is a separate preview app. Detection checks PATH and the standard Windows installation folder; no external program is launched.'
      : 'External Freefall setup is currently offered only on Windows x64 and Linux x64.'
  };
}

function platformAsset(platform: string, arch: string): string {
  if (arch !== 'x64') throw new Error('FREEFALL_PLATFORM_UNSUPPORTED');
  if (platform === 'win32') return 'Freefall-windows-x64.msi';
  if (platform === 'linux') return 'Freefall-linux-x86_64.AppImage';
  throw new Error('FREEFALL_PLATFORM_UNSUPPORTED');
}
export function selectFreefallRelease(body: unknown, platform = process.platform, arch = process.arch): FreefallRelease {
  const assetName = platformAsset(platform, arch);
  const input = body as { tag_name?: unknown; draft?: unknown; prerelease?: unknown; assets?: unknown } | null;
  const tag = input?.tag_name;
  if (typeof tag !== 'string' || !/^v\d+\.\d+\.\d+$/.test(tag) ||
    input?.draft !== false || input?.prerelease !== false || !Array.isArray(input.assets)) {
    throw new Error('FREEFALL_RELEASE_INVALID');
  }
  const asset = input.assets.find((entry: Asset) => entry?.name === assetName) as Asset | undefined;
  const expectedUrl = `https://github.com/${FREEFALL_REPO}/releases/download/${tag}/${assetName}`;
  if (!asset || asset.browser_download_url !== expectedUrl ||
    !Number.isSafeInteger(asset.size) || asset.size < 1000 || asset.size > 200_000_000 ||
    !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) {
    throw new Error('FREEFALL_RELEASE_ASSET_UNVERIFIED');
  }
  return { version: tag.slice(1), tag, asset };
}

function approvedRedirect(raw: string): boolean {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.port) return false;
  return ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname.toLowerCase());
}
async function fetchVerifiedUrl(raw: string, fetchImpl: typeof fetch, signal: AbortSignal): Promise<Response> {
  let url = raw;
  for (let redirects = 0; redirects < 8; redirects++) {
    if (!approvedRedirect(url)) throw new Error('FREEFALL_DOWNLOAD_HOST_REFUSED');
    const response = await fetchImpl(url, { signal, redirect: 'manual', headers: { 'User-Agent': 'ParadigmEve-voice-setup' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error('FREEFALL_DOWNLOAD_REDIRECT_INVALID');
      url = new URL(location, url).href;
      await response.body?.cancel();
      continue;
    }
    if (!response.ok || !response.body) throw new Error(`FREEFALL_DOWNLOAD_HTTP_${response.status}`);
    return response;
  }
  throw new Error('FREEFALL_TOO_MANY_REDIRECTS');
}

export async function downloadVerifiedFile(destination: string, sourceUrl: string,
  expected: { size: number; sha256: string }, fetchImpl: typeof fetch = fetch,
  signal: AbortSignal = AbortSignal.timeout(900_000)): Promise<void> {
  if (await matchesFile(destination, expected)) return;
  const tmp = `${destination}.${randomUUID()}.part`;
  try {
    const boundedSignal = AbortSignal.any([signal, AbortSignal.timeout(900_000)]);
    const response = await fetchVerifiedUrl(sourceUrl, fetchImpl, boundedSignal);
    const digest = createHash('sha256');
    let bytes = 0;
    const check = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > expected.size) { callback(new Error('FREEFALL_DOWNLOAD_TOO_LARGE')); return; }
        digest.update(chunk);
        downloadProgress = { received: bytes, total: expected.size };
        callback(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      check, createWriteStream(tmp, { flags: 'wx', mode: 0o600 }), { signal: boundedSignal });
    if (bytes !== expected.size || digest.digest('hex') !== expected.sha256) {
      throw new Error('FREEFALL_DOWNLOAD_HASH_MISMATCH');
    }
    await rename(tmp, destination);
  } finally {
    downloadProgress = null;
    await rm(tmp, { force: true }).catch(() => undefined);
  }
}

async function downloadExclusive<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (downloadBusy) throw new Error('FREEFALL_DOWNLOAD_ALREADY_RUNNING');
  const controller = new AbortController();
  downloadBusy = true; downloadAbort = controller;
  try { return await fn(controller.signal); }
  finally { downloadBusy = false; downloadAbort = null; }
}
export function cancelFreefallDownload(): boolean {
  if (!downloadAbort) return false;
  downloadAbort.abort();
  return true;
}

export async function fetchLatestFreefall(fetchImpl: typeof fetch = fetch,
  platform = process.platform, arch = process.arch, signal?: AbortSignal): Promise<FreefallRelease> {
  platformAsset(platform, arch);
  const timeout = AbortSignal.timeout(12_000);
  const response = await fetchImpl(RELEASE_API, { redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ParadigmEve-voice-setup' } });
  if (!response.ok) throw new Error(`FREEFALL_RELEASE_HTTP_${response.status}`);
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_RELEASE_INFO) throw new Error('FREEFALL_RELEASE_TOO_LARGE');
  const raw = await response.text();
  if (raw.length > MAX_RELEASE_INFO) throw new Error('FREEFALL_RELEASE_TOO_LARGE');
  return selectFreefallRelease(JSON.parse(raw), platform, arch);
}

export async function downloadLatestFreefall(fetchImpl: typeof fetch = fetch,
  platform = process.platform, arch = process.arch,
  userData = app.getPath('userData')): Promise<FreefallDownloadResult> {
  return downloadExclusive(async signal => {
    const release = await fetchLatestFreefall(fetchImpl, platform, arch, signal);
    signal.throwIfAborted();
    const folder = path.join(userData, 'external-setup', 'freefall', release.version);
    await guardCacheDirectory(folder, path.resolve(userData));
    const destination = path.join(folder, release.asset.name);
    const sha256 = release.asset.digest.slice('sha256:'.length);
    await downloadVerifiedFile(destination, release.asset.browser_download_url,
      { size: release.asset.size, sha256 }, fetchImpl, signal);
    return { version: release.version, path: destination, sha256 };
  });
}

async function missingParakeetFiles(folder: string, signal: AbortSignal) {
  const missing: ParakeetEntry[] = [];
  for (const file of PARAKEET_FILES) {
    signal.throwIfAborted();
    const destination = path.join(folder, file.name);
    if (await matchesFile(destination, file, signal)) continue;
    if (await lstat(destination).then(() => true, error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    })) throw new Error('PARAKEET_EXISTING_MODEL_CONFLICT:' + file.name);
    const offset = PARAKEET_OFFSETS[file.name];
    if (offset === undefined) throw new Error('PARAKEET_ARCHIVE_LAYOUT_INVALID');
    missing.push({ ...file, offset });
  }
  return missing;
}

async function importPinnedParakeet(archivePath: string, home: string, folder: string,
  entries: ParakeetEntry[], signal: AbortSignal): Promise<void> {
  const selected = await lstat(archivePath);
  if (!selected.isFile() || selected.isSymbolicLink() || selected.size !== PARAKEET_ARCHIVE.size) {
    throw new Error('PARAKEET_ARCHIVE_SIZE_MISMATCH');
  }
  const archive = await open(archivePath, 'r');
  const staged: Array<{ file: ParakeetEntry; stage: string }> = [];
  try {
    const actual = await archive.stat();
    if (!actual.isFile() || actual.size !== PARAKEET_ARCHIVE.size ||
        actual.dev !== selected.dev || actual.ino !== selected.ino) {
      throw new Error('PARAKEET_ARCHIVE_CHANGED');
    }
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (let position = 0; position < PARAKEET_ARCHIVE.size;) {
      signal.throwIfAborted();
      const { bytesRead } = await archive.read(buffer, 0,
        Math.min(buffer.length, PARAKEET_ARCHIVE.size - position), position);
      if (!bytesRead) throw new Error('PARAKEET_ARCHIVE_SIZE_MISMATCH');
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    if (hash.digest('hex') !== PARAKEET_ARCHIVE.sha256 || (await archive.stat()).size !== PARAKEET_ARCHIVE.size) {
      throw new Error('PARAKEET_ARCHIVE_HASH_MISMATCH');
    }

    for (const file of [...entries, PARAKEET_NOTICE]) {
      signal.throwIfAborted();
      const stage = path.join(folder, '.parakeet-import-' + randomUUID() + '.part');
      const output = await open(stage, 'wx', 0o600);
      staged.push({ file, stage });
      try {
        const digest = createHash('sha256');
        for (let copied = 0; copied < file.size;) {
          signal.throwIfAborted();
          const { bytesRead } = await archive.read(buffer, 0,
            Math.min(buffer.length, file.size - copied), file.offset + copied);
          if (!bytesRead) throw new Error('PARAKEET_ARCHIVE_ENTRY_MISMATCH:' + file.name);
          const data = buffer.subarray(0, bytesRead);
          digest.update(data);
          await output.writeFile(data);
          copied += bytesRead;
        }
        if (digest.digest('hex') !== file.sha256) {
          throw new Error('PARAKEET_ARCHIVE_ENTRY_MISMATCH:' + file.name);
        }
      } finally { await output.close(); }
    }
    for (const { file, stage } of staged) {
      signal.throwIfAborted();
      await guardCacheDirectory(folder, path.resolve(home));
      const target = path.join(folder, file.name);
      try { await link(stage, target); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (file === PARAKEET_NOTICE) {
          const existing = await lstat(target);
          if (!existing.isFile() || existing.isSymbolicLink()) throw error;
        } else if (!await matchesFile(target, file, signal)) {
          throw new Error('PARAKEET_EXISTING_MODEL_CONFLICT:' + file.name);
        }
      }
    }
  } finally {
    await archive.close();
    for (const { stage } of staged) await rm(stage, { force: true });
  }
}

async function setupParakeet(home: string, platform: string, arch: string,
  getArchive: (signal: AbortSignal, folder: string, use: (file: string) => Promise<void>) => Promise<boolean>
): Promise<ParakeetSetupResult | null> {
  platformAsset(platform, arch);
  return downloadExclusive(async userSignal => {
    const signal = AbortSignal.any([userSignal, AbortSignal.timeout(900_000)]);
    const folder = freefallModelDirectory(home);
    await guardCacheDirectory(folder, path.resolve(home));
    const missing = await missingParakeetFiles(folder, signal);
    const result = { path: folder, bytes: PARAKEET_FILES.reduce((n, file) => n + file.size, 0) };
    if (!missing.length) return result;
    return await getArchive(signal, folder, archive => importPinnedParakeet(archive, home, folder, missing, signal))
      ? result : null;
  });
}

export async function downloadParakeetV3(fetchImpl: typeof fetch = fetch,
  home = os.homedir(), platform = process.platform, arch = process.arch): Promise<ParakeetSetupResult> {
  const result = await setupParakeet(home, platform, arch, async (signal, folder, use) => {
    const archive = path.join(folder, '.parakeet-download-' + randomUUID() + '.zip');
    try {
      await downloadVerifiedFile(archive, PARAKEET_ARCHIVE.url, PARAKEET_ARCHIVE, fetchImpl, signal);
      await use(archive);
      return true;
    } finally { await rm(archive, { force: true }); }
  });
  if (!result) throw new Error('PARAKEET_DOWNLOAD_CANCELLED');
  return result;
}

export async function importParakeetV3(chooseArchive: () => Promise<string | null>,
  home = os.homedir(), platform = process.platform, arch = process.arch): Promise<ParakeetSetupResult | null> {
  return setupParakeet(home, platform, arch, async (signal, _folder, use) => {
    const archive = await chooseArchive();
    signal.throwIfAborted();
    if (!archive) return false;
    await use(archive);
    return true;
  });
}
