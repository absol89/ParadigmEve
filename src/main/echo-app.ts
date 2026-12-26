import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, cp, link, lstat, mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { childEnv } from './exec.js';
import { downloadPinnedFile, RUNTIME_HOSTS, type EchoCard, type PinnedFile } from './echo-vision.js';
import type { EchoPlannerSession } from './echo-planner.js';
import { ECHO_VOICE } from './echo-voice.js';
import manifest from './echo-vision-manifest.json';

const execFileAsync = promisify(execFile);

export const ECHO_APP_BUILD = manifest.echoApp;

export interface EchoAppBuild {
  name: string; size: number; sha256: string; release: string;
  programs: Record<'app/Echo.exe' | 'bin/freefall-windows.exe', string>;
}

export function echoAppDownload(build: EchoAppBuild): PinnedFile {
  return { name: build.name, size: build.size, sha256: build.sha256, hosts: RUNTIME_HOSTS,
    url: `https://github.com/${manifest.driverReference.repo}/releases/download/${build.release}/${build.name}` };
}
export interface EchoAppStatus {
  supported: boolean;
  commit: string;
  archive: string;
  bytes: number;
  installed: boolean;
  repairNeeded: boolean;
  speech: boolean;
  vision: boolean;
  voice: boolean;
  voiceRevision: string;
  running?: boolean;
  folder: string;
}
export interface EchoAppProgress { received: number; total: number }
export interface EchoAppParts {
  visionFiles: () => Promise<string[] | null>;
  runtimeFolder: () => Promise<string | null>;
  speechReady: () => Promise<boolean>;
  voiceFolder?: () => Promise<string | null>;
  language?: () => string;
  releaseCard?: () => Promise<void>;
  card?: () => Promise<EchoCard>;
}

const LIVE_STREAM_MIN_MIB = 10_000;

const isFile = async (file: string): Promise<boolean> => lstat(file).then(info => info.isFile(), () => false);

export function echoAppEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...source };
  for (const key of Object.keys(env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|^(?:ECHO_|FREEFALL_|PYTHON|ELECTRON_|NODE_|LLAMA_|GGML_|MTMD_|HF_)/i.test(key)) delete env[key];
  }
  return env;
}

export async function verifyEchoArchive(file: string, build: EchoAppBuild): Promise<void> {
  const info = await lstat(file);
  if (!info.isFile() || info.size !== build.size) throw new Error('ECHO_APP_ARCHIVE_MISMATCH');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  if (hash.digest('hex') !== build.sha256) throw new Error('ECHO_APP_ARCHIVE_MISMATCH');
}

const isDirectory = async (file: string): Promise<boolean> => lstat(file).then(info => info.isDirectory(), () => false);

async function echoProgramsMatch(folder: string, build: EchoAppBuild): Promise<boolean> {
  try {
    if (!await isDirectory(folder)) return false;
    for (const relative of ['app/Echo.exe', 'bin/freefall-windows.exe'] as const) {
      const expected = build.programs[relative];
      const file = path.join(folder, relative);
      if (!await isDirectory(path.dirname(file)) || !await isFile(file)) return false;
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
      if (hash.digest('hex') !== expected) return false;
    }
    return true;
  } catch { return false; }
}

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_APPROVED_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';

export async function readEchoRunValue(key: string): Promise<string> {
  const reg = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
  return (await execFileAsync(reg, ['query', key, '/v', 'Echo'], { windowsHide: true, timeout: 5000 })).stdout;
}

export interface EchoProcess { pid: number; name: string }

export async function listEchoProcesses(root: string): Promise<EchoProcess[]> {
  const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const command = 'Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($env:EVE_ECHO_ROOT, "OrdinalIgnoreCase") } | ForEach-Object { "$($_.Id) $($_.ProcessName)" }';
  const { stdout } = await execFileAsync(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', command],
    { windowsHide: true, timeout: 15_000, env: { ...childEnv(), EVE_ECHO_ROOT: root + path.sep } });
  return [...stdout.matchAll(/^(\d+) (.+?)\r?$/gm)].map(row => ({ pid: Number(row[1]), name: row[2]! }));
}

export async function endEchoProcesses(processes: EchoProcess[], force: boolean): Promise<void> {
  if (!processes.length) return;
  const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
  await execFileAsync(taskkill, [...(force ? ['/F'] : []), ...processes.flatMap(row => ['/PID', String(row.pid)])], { windowsHide: true, timeout: 10_000 }).catch(() => undefined);
}

let eveClosing = false;
export function blockEchoStart(): void { eveClosing = true; }

export type EchoStartup = 'current' | 'older' | null;

export async function echoStartsWithWindows(folder: string, readValue: (key: string) => Promise<string> = readEchoRunValue): Promise<EchoStartup> {
  const [run, approved] = await Promise.all([RUN_KEY, RUN_APPROVED_KEY].map(key => readValue(key).catch(() => '')));
  const executable = /REG_(?:EXPAND_)?SZ\s+"?([^"\r\n]*\\Echo\.exe)"?\s+--autostart\s*$/im.exec(run!)?.[1];
  if (!executable) return null;
  const state = /REG_BINARY\s+([0-9a-f]{2})/i.exec(approved!)?.[1];
  if (state && Number.parseInt(state, 16) % 2 === 1) return null;
  if (/^[\x20-\x3e\x40-\x7e]+$/.test(executable) && !await isFile(executable)) return null;
  return executable.toLowerCase().endsWith(`\\${path.basename(folder)}\\app\\echo.exe`.toLowerCase()) ? 'current' : 'older';
}

export function createEchoApp(options: {
  root: string; parts: EchoAppParts; platform?: string; arch?: string; build?: EchoAppBuild;
  launch?: (executable: string, env: NodeJS.ProcessEnv, onExit: () => void) => Promise<void>;
  planner?: () => Promise<EchoPlannerSession>;
  fetchImpl?: typeof fetch;
  readRunValue?: (key: string) => Promise<string>;
  processes?: (root: string) => Promise<EchoProcess[]>;
  end?: (processes: EchoProcess[], force: boolean) => Promise<void>;
  closing?: () => boolean;
  log?: (line: string) => void;
  changed?: () => void;
  closeMs?: number;
}) {
  const { root, parts, platform = process.platform, arch = process.arch, build = ECHO_APP_BUILD, launch = launchDetached, planner, fetchImpl = fetch, readRunValue,
    processes = listEchoProcesses, end = endEchoProcesses, closing = () => eveClosing, log, changed, closeMs = 15_000 } = options;
  const supported = platform === 'win32' && arch === 'x64';
  const folder = path.join(root, build.sha256.slice(0, 16));
  const executable = path.join(folder, 'app', 'Echo.exe');
  let busy = false;
  let received: number | null = null;
  let connected = 0;

  const status = async (): Promise<EchoAppStatus> => {
    const installed = supported && await echoProgramsMatch(folder, build);
    return {
      supported, commit: manifest.driverReference.commit, archive: build.name, bytes: build.size, folder,
      installed, repairNeeded: supported && !installed && await lstat(folder).then(() => true, () => false),
      speech: supported && await parts.speechReady(),
      vision: supported && await parts.visionFiles() !== null,
      voice: supported && Boolean(await parts.voiceFolder?.()),
      voiceRevision: ECHO_VOICE.revision,
      running: connected > 0
    };
  };

  const connectModel = async (): Promise<void> => {
    const [vision, runtime] = await Promise.all([parts.visionFiles(), parts.runtimeFolder()]);
    if (!vision || !runtime) throw new Error('ECHO_APP_MODEL_MISSING');
    if (!await parts.speechReady()) throw new Error('ECHO_APP_SPEECH_MISSING');
    const models = path.join(folder, 'local-ai', 'models', 'echo-vision-1');
    await mkdir(models, { recursive: true });
    for (const file of vision) {
      const target = path.join(models, path.basename(file));
      if (await isFile(target)) continue;
      const part = `${target}.${randomUUID()}.part`;
      await link(file, part).catch(() => copyFile(file, part));
      await rename(part, target);
    }
    const server = path.join(folder, 'local-ai', 'llama-vk2');
    if (!await isFile(path.join(server, 'llama-server.exe'))) {
      const staging = `${server}.${randomUUID()}`;
      await cp(runtime, staging, { recursive: true });
      await rm(server, { recursive: true, force: true });
      await rename(staging, server);
    }
  };

  const exclusive = async <T>(work: () => Promise<T>): Promise<T> => {
    if (!supported) throw new Error('ECHO_APP_PLATFORM_UNSUPPORTED');
    if (busy) throw new Error('ECHO_APP_BUSY');
    busy = true;
    try { return await work(); } finally { busy = false; }
  };

  const requireStoppedForRepair = async (): Promise<void> => {
    let active: EchoProcess[];
    try { active = await processes(root); }
    catch { throw new Error('ECHO_APP_PROCESS_STATE_UNKNOWN'); }
    if (connected > 0 || active.length) throw new Error('ECHO_APP_ALREADY_RUNNING');
  };

  const setup = (chosen: string | null): Promise<EchoAppStatus> => exclusive(async () => {
    if (!await echoProgramsMatch(folder, build)) {
      await requireStoppedForRepair();
      const downloads = path.join(root, 'download');
      const archive = chosen ?? path.join(downloads, build.name);
      if (!chosen) {
        await mkdir(downloads, { recursive: true });
        await downloadPinnedFile(archive, echoAppDownload(build), { fetchImpl, signal: new AbortController().signal,
          onProgress: bytes => { received = bytes; } }).finally(() => { received = null; });
      }
      await verifyEchoArchive(archive, build);
      const staging = path.join(root, `.extract-${randomUUID()}`);
      await mkdir(staging, { recursive: true });
      try {
        const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
        await execFileAsync(tar, ['-xf', archive, '-C', staging], { windowsHide: true, timeout: 300_000 });
        if (!await echoProgramsMatch(staging, build)) throw new Error('ECHO_APP_ARCHIVE_MISMATCH');
        await requireStoppedForRepair();
        const retired = path.join(root, `.repair-${randomUUID()}`);
        const hadFolder = await lstat(folder).then(() => true, error => {
          if (error.code === 'ENOENT') return false;
          throw error;
        });
        if (hadFolder) await rename(folder, retired);
        try { await rename(staging, folder); }
        catch (error) {
          if (hadFolder) await rename(retired, folder);
          throw error;
        }
        if (hadFolder) await rm(retired, { recursive: true, force: true }).catch(error => {
          log?.(`echo: retired repair cache cleanup deferred (${String((error as Error).message).slice(0, 200)})`);
        });
        await rm(downloads, { recursive: true, force: true });
      } finally { await rm(staging, { recursive: true, force: true }); }
    }
    return status();
  });

  const running = async (): Promise<EchoProcess[]> => supported ? processes(root).catch(error => {
    log?.(`echo: could not look for a running Echo (${String((error as Error)?.message ?? error).slice(0, 200)})`);
    return [];
  }) : [];
  const unconnected = async (): Promise<boolean> => {
    if (busy || connected > 0 || !supported || !(await running()).length || busy || connected > 0) return false;
    log?.('echo: running, but not started by this Eve, so it cannot plan until it is restarted');
    return true;
  };

  const gone = async (): Promise<boolean> => {
    const deadline = Date.now() + closeMs;
    while ((await processes(root)).length) {
      if (Date.now() >= deadline) return false;
      await new Promise(resolve => setTimeout(resolve, Math.min(500, closeMs)));
    }
    return true;
  };
  const close = async (): Promise<void> => {
    await end((await processes(root)).filter(row => row.name.toLowerCase() === 'echo'), false);
    if (await gone()) return;
    log?.('echo: did not close when asked, so its remaining processes are ended');
    await end(await processes(root), true);
    if (!await gone()) throw new Error('ECHO_APP_RUNNING');
  };

  const launchEcho = async (consent: { controlAccepted: boolean }, restart: boolean): Promise<EchoAppStatus> => {
    if (closing()) throw new Error('ECHO_APP_EVE_CLOSING');
    if (consent.controlAccepted !== true) throw new Error('ECHO_APP_NOTICE_REQUIRED');
    if (!await echoProgramsMatch(folder, build)) {
      throw new Error((await lstat(folder).then(() => true, () => false)) ? 'ECHO_APP_REPAIR_REQUIRED' : 'ECHO_APP_NOT_SET_UP');
    }
    if (restart) await close();
    else if (connected === 0 && (await running()).length) throw new Error('ECHO_APP_ALREADY_RUNNING');
    await connectModel();
    await parts.releaseCard?.();
    const card = await parts.card?.();
    const voice = await parts.voiceFolder?.();
    if (!await echoProgramsMatch(folder, build)) throw new Error('ECHO_APP_REPAIR_REQUIRED');
    const session = await planner?.();
    let exited = false;
    let counted = false;
    const onExit = (): void => {
      if (exited) return;
      exited = true;
      if (counted) { connected -= 1; log?.('echo: closed'); }
      session?.close();
      if (counted) changed?.();
    };
    try {
      if (closing()) throw new Error('ECHO_APP_EVE_CLOSING');
      if (!await echoProgramsMatch(folder, build)) throw new Error('ECHO_APP_REPAIR_REQUIRED');
      await launch(executable, { ...echoAppEnvironment(childEnv()), ECHO_BAR_NO_AUTO_LISTEN: '1',
        ...(card?.visible ? { GGML_VK_VISIBLE_DEVICES: card.visible } : {}),
        ...(card?.totalMiB && card.totalMiB < LIVE_STREAM_MIN_MIB ? { ECHO_LIVE_STREAM: '0', GGML_VK_ENABLE_MEMORY_PRIORITY: '1' } : {}),
        ...(voice ? { ECHO_VOICE_DIR: voice, ECHO_VOICE_LANG: parts.language?.() ?? 'en' } : {}),
        ...(session ? { ECHO_EVE_URL: session.url, ECHO_EVE_TOKEN: session.token,
          ...(session.draftUrl?{ECHO_EVE_PRIME_DRAFT_URL:session.draftUrl}:{}) } : {}) }, onExit);
    } catch (error) { onExit(); throw error; }
    if (!exited) { counted = true; connected += 1; changed?.(); }
    log?.(`echo: started${session ? ' with a planner session' : ''}`);
    return status();
  };
  const start = (consent: { controlAccepted: boolean }): Promise<EchoAppStatus> => exclusive(() => launchEcho(consent, false));
  const restart = (): Promise<EchoAppStatus> => exclusive(() => launchEcho({ controlAccepted: true }, true));

  const remove = (): Promise<EchoAppStatus> => exclusive(async () => {
    const entries = await readdir(root).catch(() => []);
    for (const entry of entries) {
      const retired = path.join(root, `.remove-${randomUUID()}`);
      await rename(path.join(root, entry), retired).catch(() => { throw new Error('ECHO_APP_RUNNING'); });
      await rm(retired, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    return status();
  });

  const progress = (): EchoAppProgress | null => received === null ? null : { received, total: build.size };

  const startsWithWindows = async (): Promise<EchoStartup> => supported ? echoStartsWithWindows(folder, readRunValue) : null;

  return { supported, progress, status, startsWithWindows, unconnected, setup, start, restart, remove };
}

export function launchDetached(executable: string, env: NodeJS.ProcessEnv, onExit: () => void, settleMs = 2000): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [], { cwd: path.dirname(executable), env, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('exit', onExit);
    child.once('spawn', () => {
      child.unref();
      const settled = setTimeout(resolve, settleMs);
      child.once('exit', code => {
        clearTimeout(settled);
        reject(new Error(code === 0 ? 'ECHO_APP_ALREADY_RUNNING' : 'ECHO_APP_STOPPED_AT_START'));
      });
    });
  });
}
