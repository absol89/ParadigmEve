import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(SCRIPT_DIRECTORY, '..');
const MANIFEST_BYTES = await readFile(new URL('./parakeet-bundle-manifest.json', import.meta.url));
export const PARAKEET_BUNDLE_MANIFEST = JSON.parse(MANIFEST_BYTES.toString('utf8'));
export const PARAKEET_BUNDLE_RELATIVE = path.join('resources', 'packaging', 'parakeet', 'win32', 'x64');
export const PARAKEET_ATTRIBUTION_FILE = 'PARADIGMEVE-ATTRIBUTION.txt';
const REDIRECT_HOSTS = new Set([
  'huggingface.co', 'cdn-lfs-us-1.hf.co', 'cdn-lfs-eu-1.hf.co',
  'cas-bridge.xethub.hf.co', 'cas-server.xethub.hf.co', 'cas-server.xethub-eu.hf.co',
  'transfer.xethub.hf.co', 'transfer.xethub-eu.hf.co',
  'us.aws.cdn.hf.co', 'us.gcp.cdn.hf.co'
]);
const MODEL_NAMES = [
  'config.json', 'vocab.txt', 'decoder_joint-model.int8.onnx', 'encoder-model.int8.onnx'
];

function err(code, detail = '') {
  return new Error(detail ? `${code}: ${detail}` : code);
}

function assertManifest(manifest, pinned = false) {
  if (!manifest || manifest.model !== 'parakeet-tdt-0.6b-v3-int8' ||
    manifest.repository !== 'istupakov/parakeet-tdt-0.6b-v3-onnx' ||
    manifest.revision !== '676e7dfc730a954fba4463b3c03611ab513fa273' ||
    manifest.license !== 'CC-BY-4.0' || !Array.isArray(manifest.files) ||
    manifest.files.length !== MODEL_NAMES.length ||
    !MODEL_NAMES.every((name, i) => manifest.files[i]?.name === name &&
      Number.isSafeInteger(manifest.files[i].size) && manifest.files[i].size > 0 &&
      /^[a-f0-9]{64}$/.test(manifest.files[i].sha256))) {
    throw err('PARAKEET_MANIFEST_INVALID');
  }
  if (pinned && manifest.files.reduce((sum, item) => sum + item.size, 0) !== 670480073) {
    throw err('PARAKEET_MANIFEST_PIN_MISMATCH');
  }
}

export function parakeetAttribution(manifest = PARAKEET_BUNDLE_MANIFEST) {
  return `NVIDIA Parakeet TDT 0.6B v3 (25-language speech recognition model)\n` +
    `Original model: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3\n` +
    `INT8 ONNX conversion by istupakov: https://huggingface.co/${manifest.repository}\n` +
    `Immutable source revision: ${manifest.revision}\n` +
    `License: Creative Commons Attribution 4.0 International (${manifest.license})\n` +
    `License terms: https://creativecommons.org/licenses/by/4.0/legalcode\n` +
    `No model modifications were made by ParadigmEve. Quantization/ONNX conversion is upstream.\n` +
    `These model files are redistributed with attribution under CC BY 4.0.\n`;
}

async function optionalLstat(location) {
  try { return await lstat(location); }
  catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

async function safeDirectoryChain(directory, create) {
  const resolved = path.resolve(directory);
  const root = path.parse(resolved).root;
  let at = root;
  const pieces = path.relative(root, resolved).split(path.sep).filter(Boolean);
  for (const piece of pieces) {
    at = path.join(at, piece);
    let info = await optionalLstat(at);
    if (!info && create) {
      await mkdir(at, { mode: 0o700 });
      info = await lstat(at);
    }
    if (!info) return false;
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw err('PARAKEET_DIRECTORY_LINK_REFUSED', at);
    }
  }
  return true;
}

async function verifyFile(location, expectedSize, expectedDigest) {
  const info = await optionalLstat(location);
  if (!info) return false;
  if (!info.isFile() || info.isSymbolicLink() || info.size !== expectedSize) {
    throw err('PARAKEET_FILE_INVALID', location);
  }
  const digest = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(location)) {
    bytes += chunk.length;
    if (bytes > expectedSize) throw err('PARAKEET_FILE_SIZE_MISMATCH', location);
    digest.update(chunk);
  }
  if (bytes !== expectedSize || digest.digest('hex') !== expectedDigest) {
    throw err('PARAKEET_FILE_HASH_MISMATCH', location);
  }
  return true;
}

async function verifyLiteral(location, expected) {
  return verifyFile(location, expected.length, createHash('sha256').update(expected).digest('hex'));
}

async function checkStage(stageDirectory, manifest, manifestBytes) {
  if (!(await safeDirectoryChain(stageDirectory, false))) return false;
  const required = [...manifest.files.map(file => file.name), 'manifest.json', PARAKEET_ATTRIBUTION_FILE].sort();
  const entries = (await readdir(stageDirectory)).sort();
  if (entries.length !== required.length || entries.some((name, i) => name !== required[i])) {
    throw err('PARAKEET_BUNDLE_CONTENT_INVALID', stageDirectory);
  }
  for (const file of manifest.files) {
    if (!(await verifyFile(path.join(stageDirectory, file.name), file.size, file.sha256))) {
      throw err('PARAKEET_BUNDLE_FILE_MISSING', file.name);
    }
  }
  if (!(await verifyLiteral(path.join(stageDirectory, 'manifest.json'), manifestBytes)) ||
    !(await verifyLiteral(path.join(stageDirectory, PARAKEET_ATTRIBUTION_FILE),
      Buffer.from(parakeetAttribution(manifest), 'utf8')))) {
    throw err('PARAKEET_BUNDLE_METADATA_INVALID');
  }
  return true;
}

function approvedUrl(raw) {
  let url;
  try { url = new URL(raw); }
  catch { throw err('PARAKEET_DOWNLOAD_URL_INVALID'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
    !REDIRECT_HOSTS.has(url.hostname.toLowerCase())) {
    throw err('PARAKEET_DOWNLOAD_HOST_REFUSED', url.hostname);
  }
  return url;
}

async function fetchModelFile(sourceUrl, fetchImpl, signal) {
  let current = sourceUrl;
  for (let count = 0; count <= 8; count++) {
    const url = approvedUrl(current);
    const response = await fetchImpl(url.href, {
      redirect: 'manual', signal, headers: { 'User-Agent': 'ParadigmEve-Parakeet-bundle' }
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw err('PARAKEET_DOWNLOAD_REDIRECT_INVALID');
      current = new URL(location, url).href;
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw err('PARAKEET_DOWNLOAD_HTTP_ERROR', String(response.status));
    }
    return response;
  }
  throw err('PARAKEET_DOWNLOAD_TOO_MANY_REDIRECTS');
}

async function downloadFile(target, file, manifest, fetchImpl) {
  const sourceUrl = `https://huggingface.co/${manifest.repository}/resolve/${manifest.revision}/${file.name}`;
  const signal = AbortSignal.timeout(3_600_000);
  const response = await fetchModelFile(sourceUrl, fetchImpl, signal);
  const advertised = response.headers.get('content-length');
  if (advertised !== null && /^\d+$/.test(advertised) && Number(advertised) > file.size) {
    await response.body.cancel();
    throw err('PARAKEET_DOWNLOAD_TOO_LARGE', file.name);
  }
  const hash = createHash('sha256');
  let bytes = 0;
  const digest = new Transform({
    transform(chunk, _encoding, done) {
      bytes += chunk.length;
      if (bytes > file.size) return done(err('PARAKEET_DOWNLOAD_TOO_LARGE', file.name));
      hash.update(chunk);
      done(null, chunk);
    }
  });
  await pipeline(Readable.fromWeb(response.body), digest,
    createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal });
  if (bytes !== file.size || hash.digest('hex') !== file.sha256) {
    throw err('PARAKEET_DOWNLOAD_INTEGRITY_MISMATCH', file.name);
  }
}

export async function stageParakeetFiles({
  manifest, manifestBytes, stageDirectory, cacheDirectory, fetchImpl = fetch, check = false
}) {
  assertManifest(manifest);
  if (!Buffer.isBuffer(manifestBytes) ||
    JSON.stringify(JSON.parse(manifestBytes.toString('utf8'))) !== JSON.stringify(manifest)) {
    throw err('PARAKEET_MANIFEST_BYTES_INVALID');
  }
  const alreadyStaged = await checkStage(stageDirectory, manifest, manifestBytes);
  if (alreadyStaged) return { stageDirectory, reused: true, files: manifest.files.length };
  if (check) throw err('PARAKEET_BUNDLE_NOT_STAGED', stageDirectory);

  const parent = path.dirname(stageDirectory);
  await safeDirectoryChain(parent, true);
  const tempDir = path.join(parent, `.parakeet-${randomUUID()}.partial`);
  await mkdir(tempDir, { mode: 0o700 });
  try {
    const cacheAvailable = await safeDirectoryChain(cacheDirectory, false);
    for (const file of manifest.files) {
      const target = path.join(tempDir, file.name);
      const cache = path.join(cacheDirectory, file.name);
      if (cacheAvailable && await verifyFile(cache, file.size, file.sha256)) {
        await copyFile(cache, target, constants.COPYFILE_EXCL);
      } else {
        await downloadFile(target, file, manifest, fetchImpl);
      }
      if (!(await verifyFile(target, file.size, file.sha256))) {
        throw err('PARAKEET_BUNDLE_FILE_MISSING', file.name);
      }
    }
    await writeFile(path.join(tempDir, 'manifest.json'), manifestBytes, { flag: 'wx', mode: 0o600 });
    await writeFile(path.join(tempDir, PARAKEET_ATTRIBUTION_FILE), parakeetAttribution(manifest),
      { flag: 'wx', mode: 0o600 });
    if (!(await checkStage(tempDir, manifest, manifestBytes))) throw err('PARAKEET_BUNDLE_INCOMPLETE');
    if (await optionalLstat(stageDirectory)) throw err('PARAKEET_STAGE_RACE', stageDirectory);
    await rename(tempDir, stageDirectory);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
  if (!(await checkStage(stageDirectory, manifest, manifestBytes))) throw err('PARAKEET_BUNDLE_INCOMPLETE');
  return { stageDirectory, reused: false, files: manifest.files.length };
}

export function parseParakeetBundleArgs(args) {
  let platform = null;
  let arch = null;
  let check = false;
  const seen = new Set();
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (seen.has(flag)) throw err('PARAKEET_ARGUMENT_DUPLICATE', flag);
    seen.add(flag);
    if (flag === '--check') { check = true; continue; }
    if (flag === '--platform') { platform = args[++index]; continue; }
    if (flag === '--arch') { arch = args[++index]; continue; }
    throw err('PARAKEET_ARGUMENT_UNKNOWN', flag);
  }
  if (platform !== 'win32' || arch !== 'x64') throw err('PARAKEET_TARGET_UNSUPPORTED');
  return { platform, arch, check };
}

export async function prepareParakeetBundle({ check = false, root = PROJECT_ROOT,
  home = os.homedir(), fetchImpl = fetch } = {}) {
  assertManifest(PARAKEET_BUNDLE_MANIFEST, true);
  const stageDirectory = path.join(root, PARAKEET_BUNDLE_RELATIVE);
  const cacheDirectory = path.join(home, '.freefall', 'models', PARAKEET_BUNDLE_MANIFEST.model);
  return stageParakeetFiles({
    manifest: PARAKEET_BUNDLE_MANIFEST, manifestBytes: MANIFEST_BYTES,
    stageDirectory, cacheDirectory, fetchImpl, check
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { check } = parseParakeetBundleArgs(process.argv.slice(2));
    const result = await prepareParakeetBundle({ check });
    const action = check ? 'Offline validation passed' : result.reused ? 'Reused verified bundle' : 'Staged verified bundle';
    process.stdout.write(`${action}: ${result.stageDirectory} (${result.files} pinned model files, 670480073 bytes, attribution and manifest)\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
