import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID, type Hash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, rename, rm, statfs } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { childEnv, terminateProcessTree } from './exec.js';
import manifest from './echo-vision-manifest.json';

const execFileAsync = promisify(execFile);
const GIB = 1024 ** 3;
const MODEL_HOSTS = /^(?:huggingface\.co|(?:[a-z0-9-]+\.)+hf\.co)$/;
export const RUNTIME_HOSTS = /^(?:github\.com|release-assets\.githubusercontent\.com|objects\.githubusercontent\.com)$/;
const MIN_Q4_VRAM_MIB = 7600;
const IMAGE_WIDTH = 1280;
const POINT_GRAMMAR = 'root ::= [0-9] [0-9] [0-9] " " [0-9] [0-9] [0-9]';
const MAX_REPLY_BYTES = 256_000;

export const ECHO_VISION_MANIFEST = manifest;
export const ECHO_VISION_VARIANT = manifest.huggingFace.variants.find(variant => variant.default)!;

export interface PinnedFile { name: string; size: number; sha256: string; url: string; hosts: RegExp }
export interface EchoCard { visible: string | null; totalMiB: number | null }
export interface EchoVisionDevice { id: string; name: string; totalMiB: number; freeMiB: number }
export type EchoVisionVram = 'enough' | 'low' | 'unknown';
export interface EchoVisionOffer { supported: boolean; requirement: string }
export interface EchoVisionStatus {
  supported: boolean;
  requirement: string;
  revision: string;
  cardLicense: string;
  modelBytes: number;
  projectorBytes: number;
  folder: string;
  runtime: 'ready' | 'missing';
  model: 'ready' | 'partial' | 'missing';
  downloading: { file: string; received: number; total: number } | null;
  server: 'stopped' | 'starting' | 'running';
  device: EchoVisionDevice | null;
  vram: EchoVisionVram;
}
export interface EchoVisionAnswer { text: string; point: { x: number; y: number } | null; milliseconds: number }

export function echoVisionModelFiles(): PinnedFile[] {
  const { repo, revision, projector } = manifest.huggingFace;
  return [projector, ECHO_VISION_VARIANT].map(({ name, size, sha256 }) => ({
    name, size, sha256, hosts: MODEL_HOSTS,
    url: `https://huggingface.co/${repo}/resolve/${revision}/${name}`
  }));
}

export function echoVisionRuntimeFile(platform: string, arch: string): PinnedFile | null {
  const assets: Record<string, { name: string; size: number; sha256: string } | undefined> = manifest.llamaCpp.assets;
  const asset = assets[`${platform}-${arch}`];
  if (!asset) return null;
  return { ...asset, hosts: RUNTIME_HOSTS,
    url: `https://github.com/${manifest.llamaCpp.repo}/releases/download/${manifest.llamaCpp.release}/${asset.name}` };
}

export function echoVisionOffer(platform: string, arch: string): EchoVisionOffer {
  if (platform === 'win32' && arch === 'x64') return { supported: true,
    requirement: 'Needs a Vulkan graphics card with 8 GB or more of its own memory and a current graphics driver.' };
  if (platform === 'linux' && arch === 'x64') return { supported: true,
    requirement: 'Needs a Vulkan graphics card with 8 GB or more of its own memory. Install its Vulkan driver yourself: the NVIDIA driver, or on Debian and Ubuntu "sudo apt install mesa-vulkan-drivers".' };
  if (platform === 'darwin' && arch === 'arm64') return { supported: true,
    requirement: 'Needs Apple silicon with 16 GB or more of memory. Runs through Metal and has not been tested on a Mac yet.' };
  if (platform === 'darwin') return { supported: false, requirement: 'Not offered on Intel Macs.' };
  return { supported: false, requirement: 'Not offered on this computer. It needs Windows x64, Linux x64 or an Apple silicon Mac.' };
}

export function parseEchoVisionDevices(output: string): EchoVisionDevice[] {
  return [...output.matchAll(/^\s*([A-Za-z]+\d+):\s+(.+?)\s+\((\d+) MiB, (\d+) MiB free\)\s*$/gm)]
    .map(match => ({ id: match[1]!, name: match[2]!, totalMiB: Number(match[3]), freeMiB: Number(match[4]) }));
}

function sharesSystemMemory(name: string): boolean {
  if (/llvmpipe|lavapipe|swiftshader/i.test(name)) return true;
  if (/intel/i.test(name)) return !/\barc\b.*\b[ab]\d{3}\b/i.test(name);
  return /radeon(?:\(tm\))?(?: \d{3}m)?(?: graphics)?(?: \(.*\))?$/i.test(name);
}

export function chooseEchoVisionDevice(devices: EchoVisionDevice[], platform: string):
  { device: EchoVisionDevice | null; vram: EchoVisionVram } {
  const usable = platform === 'darwin' ? devices.filter(row => row.id.startsWith('MTL'))
    : devices.filter(row => row.id.startsWith('Vulkan') && !sharesSystemMemory(row.name));
  const device = [...usable].sort((a, b) => b.totalMiB - a.totalMiB)[0] ?? null;
  return { device, vram: device && device.totalMiB >= MIN_Q4_VRAM_MIB ? 'enough' : 'low' };
}

async function regularFileSize(file: string): Promise<number | null> {
  try {
    const info = await lstat(file);
    return info.isFile() && !info.isSymbolicLink() ? info.size : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function hashFile(file: string, signal: AbortSignal): Promise<Hash> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk as Buffer);
  return hash;
}

async function fetchPinned(file: PinnedFile, from: number, fetchImpl: typeof fetch, signal: AbortSignal): Promise<Response> {
  let url = file.url;
  for (let redirects = 0; redirects < 6; redirects++) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.port || target.username || target.password || !file.hosts.test(target.hostname)) {
      throw new Error('ECHO_VISION_DOWNLOAD_HOST_REFUSED');
    }
    const response = await fetchImpl(url, { signal, redirect: 'manual',
      headers: { 'User-Agent': 'ParadigmEve-model-setup', 'Accept-Encoding': 'identity', ...(from ? { Range: `bytes=${from}-` } : {}) } });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location) throw new Error('ECHO_VISION_DOWNLOAD_REDIRECT_INVALID');
    url = new URL(location, url).href;
  }
  throw new Error('ECHO_VISION_TOO_MANY_REDIRECTS');
}

export async function downloadPinnedFile(destination: string, file: PinnedFile, options: {
  fetchImpl?: typeof fetch; signal: AbortSignal; onProgress?: (received: number) => void; stallMs?: number;
}): Promise<void> {
  const { fetchImpl = fetch, signal: userSignal, onProgress, stallMs = 60_000 } = options;
  const part = `${destination}.part`;
  if (await regularFileSize(destination) === file.size &&
    (await hashFile(destination, userSignal)).digest('hex') === file.sha256) return;
  await rm(destination, { force: true });

  let received = await regularFileSize(part) ?? 0;
  if (!received || received > file.size) { await rm(part, { force: true }); received = 0; }
  let hash = received ? await hashFile(part, userSignal) : createHash('sha256');
  onProgress?.(received);

  if (received < file.size) {
    const stall = new AbortController();
    let timer = setTimeout(() => stall.abort(new Error('ECHO_VISION_DOWNLOAD_STALLED')), stallMs);
    const signal = AbortSignal.any([userSignal, stall.signal]);
    try {
      const response = await fetchPinned(file, received, fetchImpl, signal);
      const resumed = response.status === 206 && response.headers.get('content-range')?.startsWith(`bytes ${received}-`);
      if (!response.body || !(resumed || response.status === 200)) {
        await response.body?.cancel();
        throw new Error(`ECHO_VISION_DOWNLOAD_HTTP_${response.status}`);
      }
      if (!resumed) { received = 0; hash = createHash('sha256'); }
      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          clearTimeout(timer);
          timer = setTimeout(() => stall.abort(new Error('ECHO_VISION_DOWNLOAD_STALLED')), stallMs);
          received += chunk.length;
          if (received > file.size) { callback(new Error('ECHO_VISION_DOWNLOAD_TOO_LARGE')); return; }
          hash.update(chunk);
          onProgress?.(received);
          callback(null, chunk);
        }
      });
      await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), meter,
        createWriteStream(part, { flags: resumed ? 'a' : 'w', mode: 0o600 }), { signal });
    } catch (error) {
      if (received > file.size) await rm(part, { force: true });
      throw stall.signal.aborted ? stall.signal.reason : error;
    } finally { clearTimeout(timer); }
    if (received < file.size) throw new Error('ECHO_VISION_DOWNLOAD_INCOMPLETE');
  }
  if (hash.digest('hex') !== file.sha256) {
    await rm(part, { force: true });
    throw new Error('ECHO_VISION_DOWNLOAD_HASH_MISMATCH');
  }
  await rename(part, destination);
}

export function parseEchoVisionReply(raw: string): string {
  const choice = (JSON.parse(raw) as { choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }> }).choices?.[0];
  if (choice?.finish_reason !== 'stop') throw new Error('ECHO_VISION_REPLY_INCOMPLETE');
  const content = choice.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('ECHO_VISION_REPLY_EMPTY');
  return content.trim();
}

export function parseEchoVisionPoint(text: string, width: number, height: number): { x: number; y: number } | null {
  const match = /^\s*(\d{3})\s+(\d{3})\s*$/.exec(text);
  if (!match) return null;
  return {
    x: Math.min(width - 1, Math.round((Number(match[1]) + 0.5) / 1000 * width)),
    y: Math.min(height - 1, Math.round((Number(match[2]) + 0.5) / 1000 * height))
  };
}

export function echoVisionServerArgs(input: { model: string; projector: string; port: number; device: string | null; vram: EchoVisionVram }): string[] {
  const roomy = input.vram === 'enough';
  return ['-m', input.model, '-mm', input.projector,
    ...(input.device ? ['-dev', input.device] : []),
    ...(roomy ? ['-ngl', '99'] : []),
    '-fa', 'on', '-ctk', 'q8_0', '-ctv', 'q8_0', '-c', roomy ? '8192' : '4096', '-np', '1',
    '--jinja', '--offline', '--no-ui', '--no-slots', '--host', '127.0.0.1', '--port', String(input.port)];
}

async function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => address && typeof address === 'object' ? resolve(address.port) : reject(new Error('ECHO_VISION_PORT_UNAVAILABLE')));
    });
  });
}

async function findServer(folder: string, platform: string, depth = 2): Promise<string | null> {
  const wanted = platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  if (entries.some(entry => entry.isFile() && entry.name === wanted)) return path.join(folder, wanted);
  if (!depth) return null;
  for (const entry of entries) {
    const found = entry.isDirectory() ? await findServer(path.join(folder, entry.name), platform, depth - 1) : null;
    if (found) return found;
  }
  return null;
}

function serverEnvironment(apiKey?: string): NodeJS.ProcessEnv {
  const env = childEnv();
  for (const key of Object.keys(env)) if (/^(?:LLAMA_|GGML_|MTMD_|HF_)/i.test(key)) delete env[key];
  return apiKey ? { ...env, LLAMA_API_KEY: apiKey } : env;
}

async function listDevices(executable: string, extra: NodeJS.ProcessEnv = {}): Promise<EchoVisionDevice[]> {
  const { stdout, stderr } = await execFileAsync(executable, ['--list-devices'],
    { cwd: path.dirname(executable), env: { ...serverEnvironment(), ...extra }, windowsHide: true, timeout: 30_000, maxBuffer: 1_000_000 });
  return parseEchoVisionDevices(`${stdout}\n${stderr}`);
}

export function createEchoVision(options: { root: string; platform?: string; arch?: string; fetchImpl?: typeof fetch; devices?: typeof listDevices }) {
  const { root, platform = process.platform, arch = process.arch, fetchImpl = fetch, devices = listDevices } = options;
  const offer = echoVisionOffer(platform, arch);
  const files = echoVisionModelFiles();
  const modelFolder = path.join(root, 'models', manifest.huggingFace.revision);
  const runtimeFolder = path.join(root, 'runtime', manifest.llamaCpp.release);
  const runtimeBin = path.join(runtimeFolder, 'bin');
  let downloading: EchoVisionStatus['downloading'] = null;
  let abort: AbortController | null = null;
  let detected: { device: EchoVisionDevice | null; vram: EchoVisionVram } = { device: null, vram: 'unknown' };
  let server: { child: ChildProcess; port: number; key: string; ready: boolean } | null = null;
  let starting: Promise<void> | null = null;

  const modelState = async (): Promise<EchoVisionStatus['model']> => {
    const sizes = await Promise.all(files.map(file => regularFileSize(path.join(modelFolder, file.name))));
    if (files.every((file, index) => sizes[index] === file.size)) return 'ready';
    const parts = await Promise.all(files.map(file => regularFileSize(path.join(modelFolder, `${file.name}.part`))));
    return [...sizes, ...parts].some(size => size !== null) ? 'partial' : 'missing';
  };

  const status = async (): Promise<EchoVisionStatus> => ({
    supported: offer.supported,
    requirement: offer.requirement,
    revision: manifest.huggingFace.revision,
    cardLicense: manifest.huggingFace.cardLicense,
    modelBytes: ECHO_VISION_VARIANT.size,
    projectorBytes: manifest.huggingFace.projector.size,
    folder: root,
    runtime: await findServer(runtimeBin, platform) ? 'ready' : 'missing',
    model: await modelState(),
    downloading: downloading && { ...downloading },
    server: server?.ready ? 'running' : starting ? 'starting' : 'stopped',
    device: detected.device,
    vram: detected.vram
  });

  const detect = async (): Promise<void> => {
    const executable = await findServer(runtimeBin, platform);
    if (!executable) return;
    detected = chooseEchoVisionDevice(await devices(executable), platform);
  };

  const echoCard = async (): Promise<EchoCard> => {
    let totalMiB: number | null = null;
    try {
      const executable = await findServer(runtimeBin, platform);
      await detect();
      const card = detected.device;
      totalMiB = card?.totalMiB ?? null;
      const index = /^Vulkan([1-9]\d*)$/.exec(card?.id ?? '')?.[1];
      if (!executable || !card || !index) return { visible: null, totalMiB };
      const [only, ...others] = await devices(executable, { GGML_VK_VISIBLE_DEVICES: index });
      return { visible: only && !others.length && only.name === card.name && only.totalMiB === card.totalMiB ? index : null, totalMiB };
    } catch { return { visible: null, totalMiB }; }
  };

  const track = (file: PinnedFile) => (received: number): void => { downloading = { file: file.name, received, total: file.size }; };

  const installRuntime = async (signal: AbortSignal): Promise<void> => {
    if (await findServer(runtimeBin, platform)) return;
    const file = echoVisionRuntimeFile(platform, arch);
    if (!file) throw new Error('ECHO_VISION_PLATFORM_UNSUPPORTED');
    const archive = path.join(runtimeFolder, file.name);
    const staging = path.join(runtimeFolder, `.extract-${randomUUID()}`);
    await mkdir(staging, { recursive: true, mode: 0o700 });
    try {
      await downloadPinnedFile(archive, file, { fetchImpl, signal, onProgress: track(file) });
      const tar = platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
      await execFileAsync(tar, ['-xf', archive, '-C', staging], { signal, windowsHide: true, timeout: 120_000 });
      if (!await findServer(staging, platform)) throw new Error('ECHO_VISION_RUNTIME_LAYOUT_INVALID');
      await rm(runtimeBin, { recursive: true, force: true });
      await rename(staging, runtimeBin);
      await rm(archive, { force: true });
    } finally { await rm(staging, { recursive: true, force: true }); }
  };

  const requireRoom = async (): Promise<void> => {
    let needed = 0;
    for (const file of files) {
      const target = path.join(modelFolder, file.name);
      if (await regularFileSize(target) === file.size) continue;
      needed += file.size - Math.min(file.size, await regularFileSize(`${target}.part`) ?? 0);
    }
    const disk = await statfs(modelFolder);
    if (needed && disk.bavail * disk.bsize < needed + GIB) throw new Error('ECHO_VISION_DISK_SPACE_LOW');
  };

  const download = async (consent: { noticeAccepted: boolean; revision: string; lowVramAccepted: boolean }): Promise<EchoVisionStatus> => {
    if (consent.noticeAccepted !== true || consent.revision !== manifest.huggingFace.revision) {
      throw new Error('ECHO_VISION_NOTICE_REQUIRED');
    }
    if (!offer.supported) throw new Error('ECHO_VISION_PLATFORM_UNSUPPORTED');
    if (abort) throw new Error('ECHO_VISION_DOWNLOAD_ALREADY_RUNNING');
    const controller = abort = new AbortController();
    try {
      await mkdir(modelFolder, { recursive: true, mode: 0o700 });
      await installRuntime(controller.signal);
      await detect();
      if (detected.vram !== 'enough' && !consent.lowVramAccepted) throw new Error('ECHO_VISION_LOW_VRAM');
      await requireRoom();
      for (const file of files) {
        await downloadPinnedFile(path.join(modelFolder, file.name), file,
          { fetchImpl, signal: controller.signal, onProgress: track(file) });
      }
    } finally { abort = null; downloading = null; }
    return status();
  };

  const stop = async (): Promise<void> => {
    const current = server;
    server = null;
    if (current?.child.pid && current.child.exitCode === null) await terminateProcessTree(current.child.pid);
  };

  const launch = async (lowVramAccepted: boolean): Promise<void> => {
    const executable = await findServer(runtimeBin, platform);
    if (!offer.supported || !executable || await modelState() !== 'ready') throw new Error('ECHO_VISION_NOT_DOWNLOADED');
    await detect();
    if (detected.vram !== 'enough' && !lowVramAccepted) throw new Error('ECHO_VISION_LOW_VRAM');
    const port = await freeLoopbackPort();
    const key = randomBytes(32).toString('hex');
    const child = spawn(executable, echoVisionServerArgs({
      model: path.join(modelFolder, ECHO_VISION_VARIANT.name),
      projector: path.join(modelFolder, manifest.huggingFace.projector.name),
      port, device: detected.device?.id ?? null, vram: detected.vram
    }), { cwd: path.dirname(executable), env: serverEnvironment(key), windowsHide: true, stdio: 'ignore' });
    const current: NonNullable<typeof server> = { child, port, key, ready: false };
    server = current;
    let failed = false;
    child.once('error', () => { failed = true; if (server === current) server = null; });
    child.once('exit', () => { failed = true; if (server === current) server = null; });
    const deadline = Date.now() + 300_000;
    while (Date.now() < deadline) {
      if (failed || server !== current) throw new Error('ECHO_VISION_SERVER_STOPPED');
      const healthy = await fetch(`http://127.0.0.1:${port}/health`, { redirect: 'error', signal: AbortSignal.timeout(2000) })
        .then(response => response.ok, () => false);
      if (healthy && server === current) { current.ready = true; return; }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    await stop();
    throw new Error('ECHO_VISION_SERVER_TIMEOUT');
  };

  const start = async (consent: { lowVramAccepted: boolean }): Promise<EchoVisionStatus> => {
    if (!server?.ready) await (starting ??= launch(consent.lowVramAccepted).finally(() => { starting = null; }));
    return status();
  };

  const ask = async (image: string, request: { mode: 'describe' | 'locate'; text: string }): Promise<EchoVisionAnswer> => {
    const current = server;
    if (!current?.ready) throw new Error('ECHO_VISION_NOT_RUNNING');
    const source = sharp(image, { limitInputPixels: 100_000_000 });
    const { width, height } = await source.metadata();
    if (!width || !height) throw new Error('ECHO_VISION_IMAGE_INVALID');
    const jpeg = await source.flatten({ background: '#ffffff' })
      .resize({ width: IMAGE_WIDTH, withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
    const locate = request.mode === 'locate';
    const prompt = locate ? `Click point for: ${request.text.trim().replace(/\.$/, '')}` : request.text;
    const began = performance.now();
    const response = await fetch(`http://127.0.0.1:${current.port}/v1/chat/completions`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(300_000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${current.key}` },
      body: JSON.stringify({
        messages: [{ role: 'user', content: [
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` } },
          { type: 'text', text: prompt }
        ] }],
        temperature: 0, max_tokens: locate ? 12 : 400,
        chat_template_kwargs: { enable_thinking: false },
        ...(locate ? { grammar: POINT_GRAMMAR } : {})
      })
    });
    const raw = await response.text();
    if (!response.ok || raw.length > MAX_REPLY_BYTES) throw new Error(`ECHO_VISION_REPLY_FAILED_${response.status}`);
    const content = parseEchoVisionReply(raw);
    const point = locate ? parseEchoVisionPoint(content, width, height) : null;
    if (locate && !point) throw new Error('ECHO_VISION_POINT_INVALID');
    return { text: content.trim(), point, milliseconds: Math.round(performance.now() - began) };
  };

  const remove = async (): Promise<EchoVisionStatus> => {
    if (abort) throw new Error('ECHO_VISION_DOWNLOAD_ALREADY_RUNNING');
    await stop();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    detected = { device: null, vram: 'unknown' };
    return status();
  };

  const installedFiles = async (): Promise<string[] | null> =>
    await modelState() === 'ready' ? files.map(file => path.join(modelFolder, file.name)) : null;
  const installedRuntime = async (): Promise<string | null> => {
    const executable = await findServer(runtimeBin, platform);
    return executable && path.dirname(executable);
  };

  return { status, download, start, stop, ask, remove, installedFiles, installedRuntime, echoCard, cancel: (): boolean => { abort?.abort(); return abort !== null; } };
}

let shared: ReturnType<typeof createEchoVision> | null = null;
export function echoVision(userData: string): ReturnType<typeof createEchoVision> {
  return shared ??= createEchoVision({ root: path.join(userData, 'local-models', 'echo-vision-1') });
}
export async function stopEchoVision(): Promise<void> {
  shared?.cancel();
  await shared?.stop();
}
