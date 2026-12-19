import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { constants as fsConstants } from 'node:fs';
import { copyFile, link, lstat, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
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
const PARAKEET_BASE = 'https://huggingface.co/' + parakeetManifest.repository + '/resolve/' + PARAKEET_REVISION + '/';
const MODEL_LICENSE = `NVIDIA Parakeet TDT 0.6B v3 — 25-language speech recognition model
Original weights: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3
ONNX conversion by istupakov: https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx
Pinned model revision: ${PARAKEET_REVISION}
License: Creative Commons Attribution 4.0 International (CC BY 4.0)
Full license: https://creativecommons.org/licenses/by/4.0/legalcode
No model changes are made by ParadigmEve. Verified model files may be included
in a Windows x64 installer and provisioned once into Freefall's separate per-user
model cache. Other builds may require an optional user-initiated download.
Freefall is independent MIT-licensed software: https://github.com/walidboulanouar/freefall
`;
export const PARAKEET_FILES = parakeetManifest.files;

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

export type FreefallBundleProvisionResult = {
  state: 'ready' | 'not-bundled';
  path: string;
  verifiedFiles: number;
};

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

async function fileDigest(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}
async function matchesFile(file: string, expected: { size: number; sha256: string }): Promise<boolean> {
  try {
    const info = await lstat(file);
    return info.isFile() && !info.isSymbolicLink() && info.size === expected.size &&
      await fileDigest(file) === expected.sha256;
  } catch { return false; }
}

export async function provisionBundledParakeet(
  resourcesPath = process.resourcesPath,
  home = os.homedir(),
  platform = process.platform,
  arch = process.arch
): Promise<FreefallBundleProvisionResult> {
  const modelPath = freefallModelDirectory(home);
  if (platform !== 'win32' || arch !== 'x64') {
    return { state: 'not-bundled', path: modelPath, verifiedFiles: 0 };
  }
  const bundlePath = path.join(resourcesPath, 'parakeet-v3');
  let bundleStat;
  try { bundleStat = await lstat(bundlePath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { state: 'not-bundled', path: modelPath, verifiedFiles: 0 };
    }
    throw error;
  }
  if (!bundleStat.isDirectory() || bundleStat.isSymbolicLink()) {
    throw new Error('PARAKEET_BUNDLE_DIRECTORY_INVALID');
  }
  return downloadExclusive(async () => {
    for (const file of PARAKEET_FILES) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(file.name) ||
          !Number.isSafeInteger(file.size) || file.size < 1 ||
          !/^[a-f0-9]{64}$/.test(file.sha256)) {
        throw new Error('PARAKEET_BUNDLE_MANIFEST_INVALID');
      }
      if (!await matchesFile(path.join(bundlePath, file.name), file)) {
        throw new Error('PARAKEET_BUNDLE_HASH_MISMATCH:' + file.name);
      }
    }
    await guardCacheDirectory(modelPath, path.resolve(home));
    let verifiedFiles = 0;
    for (const file of PARAKEET_FILES) {
      const source = path.join(bundlePath, file.name);
      const destination = path.join(modelPath, file.name);
      if (await matchesFile(destination, file)) { verifiedFiles++; continue; }
      try {
        await lstat(destination);
        throw new Error('PARAKEET_EXISTING_MODEL_CONFLICT:' + file.name);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const stage = path.join(modelPath, '.parakeet-provision-' + randomUUID() + '.part');
      try {
        await copyFile(source, stage, fsConstants.COPYFILE_EXCL);
        if (!await matchesFile(stage, file)) {
          throw new Error('PARAKEET_PROVISION_HASH_MISMATCH:' + file.name);
        }
        try { await link(stage, destination); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST' ||
              !await matchesFile(destination, file)) throw error;
        }
      } finally { await rm(stage, { force: true }); }
      verifiedFiles++;
    }
    const notice = path.join(modelPath, 'PARADIGMEVE-ATTRIBUTION.txt');
    const stage = path.join(modelPath, '.parakeet-provision-' + randomUUID() + '.notice');
    try {
      await writeFile(stage, MODEL_LICENSE, { flag: 'wx', mode: 0o600 });
      try { await link(stage, notice); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    } finally { await rm(stage, { force: true }); }
    return { state: 'ready', path: modelPath, verifiedFiles };
  });
}

export async function freefallSetupStatus(home = os.homedir(), platform = process.platform): Promise<FreefallSetupStatus> {
  const modelPath = freefallModelDirectory(home);
  const supported = (platform === 'win32' || platform === 'linux') && process.arch === 'x64';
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
  const h = url.hostname.toLowerCase();
  return ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com',
    'huggingface.co', 'cdn-lfs-us-1.hf.co', 'cdn-lfs-eu-1.hf.co', 'cas-bridge.xethub.hf.co',
    'cas-server.xethub.hf.co', 'cas-server.xethub-eu.hf.co',
    'transfer.xethub.hf.co', 'transfer.xethub-eu.hf.co',
    'us.aws.cdn.hf.co', 'us.gcp.cdn.hf.co'].includes(h);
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
        callback(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      check, createWriteStream(tmp, { flags: 'wx', mode: 0o600 }), { signal: boundedSignal });
    if (bytes !== expected.size || digest.digest('hex') !== expected.sha256) {
      throw new Error('FREEFALL_DOWNLOAD_HASH_MISMATCH');
    }
    await rename(tmp, destination);
  } finally { await rm(tmp, { force: true }).catch(() => undefined); }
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
  platform = process.platform, arch = process.arch): Promise<FreefallRelease> {
  platformAsset(platform, arch);
  const response = await fetchImpl(RELEASE_API, { redirect: 'error', signal: AbortSignal.timeout(12_000),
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
    const release = await fetchLatestFreefall(fetchImpl, platform, arch);
    const folder = path.join(userData, 'external-setup', 'freefall', release.version);
    await guardCacheDirectory(folder, path.resolve(userData));
    const destination = path.join(folder, release.asset.name);
    const sha256 = release.asset.digest.slice('sha256:'.length);
    await downloadVerifiedFile(destination, release.asset.browser_download_url,
      { size: release.asset.size, sha256 }, fetchImpl, signal);
    return { version: release.version, path: destination, sha256 };
  });
}

export async function downloadParakeetV3(fetchImpl: typeof fetch = fetch,
  home = os.homedir(), platform = process.platform): Promise<{ path: string; bytes: number }> {
  if (platform !== 'win32' && platform !== 'linux') throw new Error('FREEFALL_PLATFORM_UNSUPPORTED');
  return downloadExclusive(async signal => {
    const folder = freefallModelDirectory(home);
    await guardCacheDirectory(folder, path.resolve(home));
    for (const file of PARAKEET_FILES) {
      if (signal.aborted) throw new Error('FREEFALL_DOWNLOAD_CANCELLED');
      await downloadVerifiedFile(path.join(folder, file.name), PARAKEET_BASE + file.name,
        file, fetchImpl, signal);
    }
    const notice = path.join(folder, 'PARADIGMEVE-ATTRIBUTION.txt');
    const staging = `${notice}.${randomUUID()}.part`;
    try {
      await writeFile(staging, MODEL_LICENSE, { flag: 'wx', mode: 0o600 });
      await rename(staging, notice);
    } finally { await rm(staging, { force: true }).catch(() => undefined); }
    return { path: folder, bytes: PARAKEET_FILES.reduce((n, file) => n + file.size, 0) };
  });
}
