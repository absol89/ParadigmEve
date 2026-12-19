/**
 * Optional, external Freefall setup. Eve does not execute Freefall, install its
 * packages, grant desktop permissions or send recordings/screens to it.
 * Network downloads occur only after a user clicks the corresponding button.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { app } from 'electron';

const FREEFALL_REPO = 'walidboulanouar/freefall';
const RELEASE_API = `https://api.github.com/repos/${FREEFALL_REPO}/releases/latest`;
export const PARAKEET_REVISION = '676e7dfc730a954fba4463b3c03611ab513fa273';
export const PARAKEET_MODEL = 'parakeet-tdt-0.6b-v3-int8';
const PARAKEET_BASE = `https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/${PARAKEET_REVISION}/`;
const MODEL_LICENSE = `NVIDIA Parakeet TDT 0.6B v3 — 25-language speech recognition model
Original weights: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3
ONNX conversion by istupakov: https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx
Pinned model revision: ${PARAKEET_REVISION}
License: Creative Commons Attribution 4.0 International (CC BY 4.0)
Full license: https://creativecommons.org/licenses/by/4.0/legalcode
No model changes are made by ParadigmEve. These files are a separate optional
user-initiated download, not part of the ParadigmEve application package.
Freefall is independent MIT-licensed software: https://github.com/walidboulanouar/freefall
`;
export const PARAKEET_FILES = [
  { name: 'config.json', size: 131, sha256: '7bca5613d27a6afbd685bc7fed04a216e75370c5e62db1d14dbd97bbdc8b29cd' },
  { name: 'vocab.txt', size: 93939, sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d' },
  { name: 'decoder_joint-model.int8.onnx', size: 18202004, sha256: 'eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70' },
  { name: 'encoder-model.int8.onnx', size: 652183999, sha256: '6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09' }
] as const;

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

export function freefallModelDirectory(home = os.homedir()): string {
  // Freefall's Python local_speech.models_root() defaults to ~/.freefall/models
  // on both Windows and Linux. Do not copy model weights into Eve's bundled app.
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

export async function freefallSetupStatus(home = os.homedir(), platform = process.platform): Promise<FreefallSetupStatus> {
  const modelPath = freefallModelDirectory(home);
  const supported = (platform === 'win32' || platform === 'linux') && process.arch === 'x64';
  const names = platform === 'win32' ? ['freefall-windows.exe', 'freefall-brain.exe'] : ['freefall-linux', 'freefall-brain'];
  let executable: string | null = null;
  if (supported) {
    for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
      for (const name of names) {
        const candidate = path.join(dir, name);
        if (await stat(candidate).then(s => s.isFile()).catch(() => false)) { executable = candidate; break; }
      }
      if (executable) break;
    }
  }
  // Only report ready for verified weights, never for corrupt same-sized files.
  const exists = await Promise.all(PARAKEET_FILES.map(file =>
    matchesFile(path.join(modelPath, file.name), file)));
  const present = await Promise.all(PARAKEET_FILES.map(file =>
    lstat(path.join(modelPath, file.name)).then(s => s.isFile()).catch(() => false)));
  return {
    supported, platform, executable,
    model: exists.every(Boolean) ? 'ready' : present.some(Boolean) ? 'incomplete' : 'missing',
    modelPath,
    message: supported
      ? 'Freefall is a separate preview app. The CLI detection checks PATH, not whether an installer ran.'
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
    'transfer.xethub.hf.co'].includes(h);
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
    // An explicit Cancel must interrupt the streamed body too, not merely
    // abort the initial network request. Bound a stalled download per file.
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
