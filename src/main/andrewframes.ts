import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { rawPromises as fs } from './rawfs.js';
import path from 'node:path';

export type VideoAction = 'check' | 'info' | 'still' | 'sheet' | 'render';
/** Local capability advice; a cloud route is never considered installed without provider proof. */
export function videoRouteAdvice(input: {
  platform: NodeJS.Platform;
  arch: string;
  af: string | null;
  ffmpeg: string | null;
  command: boolean;
  create: boolean;
  readOnly: boolean;
}) {
  const canWrite = input.command && input.create && !input.readOnly;
  const canAfRender = canWrite && Boolean(input.af && input.ffmpeg);
  const canFfmpeg = canWrite && Boolean(input.ffmpeg);
  const upstreamBuildTarget = input.platform === 'linux' && input.arch === 'x64';
  return {
    platform: input.platform,
    architecture: input.arch,
    purpose: 'Select a video method before creating or executing anything. This probe uses only installed local file checks.',
    local: {
      andrewframes: {
        renderer_found: Boolean(input.af),
        encoder_found: Boolean(input.ffmpeg),
        graphics_mp4_ready: canAfRender,
        executable_verification: 'not attempted: only the file names and paths were checked; run check/info/still and inspect outputs before trusting render',
        upstream_build_target_documented: upstreamBuildTarget,
        note: canAfRender
          ? 'An af-named executable and FFmpeg exist, but identity, upstream provenance, scene compatibility and legal redistribution rights are NOT verified by their names. Test check/info/still before render.'
          : upstreamBuildTarget
            ? 'AndrewFrames upstream documents Linux x86-64, but still needs a built af plus FFmpeg and approved execution/write permissions.'
            : 'No supported upstream native build target is documented for this OS/architecture. Do not attempt a Linux ELF, shell bootstrap or invented Windows/macOS binary.'
      },
      ffmpeg: {
        executable_found: Boolean(input.ffmpeg),
        local_encoding_ready: canFfmpeg,
        executable_verification: 'not attempted: verify the FFmpeg binary and its supported codecs before encoding',
        note: canFfmpeg
          ? 'FFmpeg may create/edit a local MP4 using a separately approved command; Eve Core video.render still requires an af renderer.'
          : 'Needs a locally verified FFmpeg binary and approved command/create permissions. This is not a generative video model.'
      }
    },
    external: [
      { route: 'heygen', for: 'presenter/avatar video', availability: 'requires verified connected app or API, consent, quota and billing' },
      { route: 'runway', for: 'generative video or image-to-video', availability: 'requires verified API/account, upload consent and credits' },
      { route: 'capcut', for: 'manual timeline editing and export', availability: 'requires installed supported app or accessible service and user-directed GUI actions' },
      { route: 'chatgpt', for: 'storyboards and image assets; external video service only if actually connected', availability: 'verify current app/plugin support; ChatGPT image generation alone is not video output' },
      { route: 'claude', for: 'scripts, coded animation and external editors', availability: 'verify actual selected Claude tool and account' },
      { route: 'nano-banana', for: 'still images to feed an authorized video workflow', availability: 'verify supported image API, credential and cost; it does not render video' }
    ],
    selection: {
      motion_graphics: canAfRender ? 'local-af' : canFfmpeg ? 'local-ffmpeg-with-approved-assets' : 'verify-external-service-or-create-storyboard',
      generative_footage: 'verify-authorized-video-service-first',
      editing: canFfmpeg ? 'local-ffmpeg' : 'verify-capcut-or-other-editor',
      never: 'Do not run upstream AndrewFrames build commands on an unsupported platform, or claim a connected service, generated video or native renderer without tool receipts.'
    }
  };
}
export interface VideoInfo {
  width: number;
  height: number;
  fps: number;
  frames: number;
  seconds: number;
  pix_fmt: string;
  clips: unknown[];
  audio: unknown[];
  sfx: number;
}

const MAX_SCENE_BYTES = 128 * 1024;
const MAX_CAPTURE_BYTES = 16 * 1024;
const MAX_FRAMES = 1800;
const MAX_PIXELS = 1920 * 1080;

export function validateScene(text: string): void {
  if (Buffer.byteLength(text, 'utf8') > MAX_SCENE_BYTES) throw new Error('SCENE_TOO_LARGE: 128 KiB maximum.');
  if (text.includes('\0')) throw new Error('SCENE_INVALID: NUL characters are refused.');
  const first = text.split(/\r?\n/).find(line => line.trim() && !line.trimStart().startsWith('#'))?.trim() ?? '';
  const match = /^video\s+(\d+)x(\d+)\s+fps=(\d+)\s+duration=(\d+(?:\.\d+)?|\.\d+)(?:\s|$)/.exec(first);
  if (!match) throw new Error('SCENE_HEADER_INVALID: first non-comment line must say video WxH fps=30 duration=4.');
  const width = Number(match[1]);
  const height = Number(match[2]);
  const fps = Number(match[3]);
  const seconds = Number(match[4]);
  if (!width || !height || Math.max(width, height) > 1920 || Math.min(width, height) > 1080 ||
    width * height > MAX_PIXELS || fps < 1 || fps > 60 ||
    seconds <= 0 || !Number.isFinite(seconds) || Math.ceil(fps * seconds) > MAX_FRAMES) {
    throw new Error('SCENE_LIMIT: maximum 1920x1080 pixels, 60 FPS and 1800 frames.');
  }
}

export function sceneAssets(text: string): string[] {
  validateScene(text);
  const assets: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (/^include(?:\s|$)/.test(line)) throw new Error('SCENE_INCLUDE_REFUSED: flatten included scenes.');
    let ref: string | undefined;
    if (/^font\s/.test(line)) ref = /^font\s+\S+=([^\s#]+)/.exec(line)?.[1];
    if (/^(?:audio|clip)\s/.test(line)) ref = /^(?:audio|clip)\s+([^\s#]+)/.exec(line)?.[1];
    if (/^(?:font|audio|clip)\s/.test(line) && !ref) throw new Error('SCENE_ASSET_INVALID: use simple relative file names.');
    if (!ref) continue;
    if (path.isAbsolute(ref) || /^[A-Za-z]:/.test(ref) || ref.startsWith('\\') ||
      ref.split(/[\\/]+/).some(s => !s || s === '.' || s === '..') ||
      /[\0-\x1f"'\|<>*?]/.test(ref)) {
      throw new Error('SCENE_ASSET_REFUSED: absolute, traversal or special asset paths are not permitted.');
    }
    assets.push(ref);
  }
  return assets;
}

export function parseVideoInfo(raw: string): VideoInfo {
  let value: unknown;
  try { value = JSON.parse(raw.trim()); }
  catch { throw new Error('AF_INFO_INVALID: expected JSON metadata.'); }
  if (!value || typeof value !== 'object') throw new Error('AF_INFO_INVALID: expected object.');
  const info = value as VideoInfo;
  if (![info.width, info.height, info.fps, info.frames, info.seconds, info.sfx].every(n => Number.isFinite(n)) ||
    !Array.isArray(info.clips) || !Array.isArray(info.audio) || typeof info.pix_fmt !== 'string' ||
    !Number.isInteger(info.width) || !Number.isInteger(info.height) ||
    !Number.isInteger(info.fps) || !Number.isInteger(info.frames) ||
    info.width < 1 || info.height < 1 || Math.max(info.width, info.height) > 1920 ||
    Math.min(info.width, info.height) > 1080 || info.width * info.height > MAX_PIXELS ||
    info.fps < 1 || info.fps > 60 || info.frames < 1 || info.frames > MAX_FRAMES ||
    info.seconds <= 0 || info.sfx < 0) {
    throw new Error('AF_INFO_LIMIT: invalid or excessively large scene metadata.');
  }
  return info;
}

export function findVideoExecutable(name: 'af' | 'ffmpeg', supplied?: string): string | null {
  const selected = supplied?.trim() || (name === 'af' ? process.env.PARADIGMEVE_AF_BIN : process.env.PARADIGMEVE_FFMPEG_BIN) || name;
  const base = path.basename(selected).toLowerCase();
  if (base !== name && base !== name + '.exe') throw new Error('EXECUTABLE_REFUSED: expected ' + name + ' executable.');
  if (path.isAbsolute(selected)) return statFile(selected) ? selected : null;
  if (selected !== name && selected !== name + '.exe') throw new Error('EXECUTABLE_REFUSED: use an absolute file path or system PATH.');
  for (const directory of (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean)) {
    for (const candidateName of [name + (process.platform === 'win32' ? '.exe' : ''), name]) {
      const candidate = path.join(directory.replace(/^"|"$/g, ''), candidateName);
      if (statFile(candidate)) return candidate;
    }
  }
  return null;
}

function statFile(file: string): boolean {
  try { return statSync(file).isFile(); } catch { return false; }
}

function runCli(executable: string, args: string[], cwd: string, seconds: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let overflow = false;
    let timeout = false;
    const timer = setTimeout(() => { timeout = true; child.kill(); }, seconds * 1000);
    child.stdout.on('data', (b: Buffer) => {
      if (Buffer.byteLength(stdout) + b.length > MAX_CAPTURE_BYTES) { overflow = true; child.kill(); }
      else stdout += b.toString('utf8');
    });
    child.stderr.on('data', (b: Buffer) => { if (stderr.length < MAX_CAPTURE_BYTES) stderr += b.toString('utf8').slice(0, MAX_CAPTURE_BYTES - stderr.length); });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (timeout) reject(new Error('AF_TIMEOUT: native executable took longer than ' + seconds + ' seconds.'));
      else if (overflow) reject(new Error('AF_OUTPUT_LIMIT: native command returned too much output.'));
      else if (code !== 0) reject(new Error('AF_FAILED: exit ' + code + ' ' + stderr.slice(0, 1000)));
      else resolve(stdout.trim());
    });
  });
}

async function renderGraphics(af: string, ffmpeg: string, scene: string, output: string, info: VideoInfo): Promise<void> {
  if (info.clips.length || info.audio.length || info.sfx) {
    throw new Error('AF_RENDER_LIMIT: this safe adapter supports graphics-only MP4. Footage editing, audio and SFX are not yet qualified.');
  }
  if (info.pix_fmt !== 'gray' && info.pix_fmt !== 'rgb24') throw new Error('AF_PIX_FMT_REFUSED: ' + info.pix_fmt);
  const cwd = path.dirname(scene);
  const ffargs = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-f', 'rawvideo', '-pix_fmt', info.pix_fmt,
    '-s', info.width + 'x' + info.height, '-r', String(info.fps), '-i', 'pipe:0', '-frames:v', String(info.frames),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-fs', String(512 * 1024 * 1024), output];
  await new Promise<void>((resolve, reject) => {
    const source = spawn(af, ['render', scene], { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const encoder = spawn(ffmpeg, ffargs, { cwd, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let sourceExit: number | null | undefined;
    let encoderExit: number | null | undefined;
    let failure = '';
    let aborted: Error | undefined;
    let bytes = 0;
    const maximum = info.width * info.height * (info.pix_fmt === 'gray' ? 1 : 3) * (info.frames + 1);
    const abort = (error: Error) => {
      if (aborted) return;
      aborted = error;
      source.stdout.unpipe(encoder.stdin);
      source.kill();
      encoder.kill();
    };
    const timer = setTimeout(() => abort(new Error('AF_RENDER_TIMEOUT: maximum 240 seconds.')), 240_000);
    const watchdog = setTimeout(() => {
      abort(new Error('AF_RENDER_TIMEOUT: subprocesses did not exit.'));
      reject(aborted);
    }, 245_000);
    source.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maximum) abort(new Error('AF_RENDER_OUTPUT_LIMIT: source exceeded declared frames.'));
    });
    source.stderr.on('data', (chunk: Buffer) => { if (failure.length < 4096) failure += chunk.toString('utf8').slice(0, 4096 - failure.length); });
    encoder.stderr.on('data', (chunk: Buffer) => { if (failure.length < 4096) failure += chunk.toString('utf8').slice(0, 4096 - failure.length); });
    source.stdout.pipe(encoder.stdin);
    encoder.stdin.on('error', () => {});
    source.on('error', abort);
    encoder.on('error', abort);
    const complete = () => {
      if (sourceExit === undefined || encoderExit === undefined) return;
      clearTimeout(timer);
      clearTimeout(watchdog);
      if (aborted) reject(aborted);
      else if (sourceExit !== 0 || encoderExit !== 0) reject(new Error('AF_RENDER_FAILED: af=' + sourceExit + ' ffmpeg=' + encoderExit + ' ' + failure));
      else if (bytes !== info.width * info.height * (info.pix_fmt === 'gray' ? 1 : 3) * info.frames)
        reject(new Error('AF_RENDER_TRUNCATED: frame bytes do not match renderer metadata.'));
      else resolve();
    };
    source.on('close', code => { sourceExit = code; complete(); });
    encoder.on('close', code => { encoderExit = code; complete(); });
  });
}

export async function publishVideoOutput(
  output: string, kind: 'render' | 'preview', produce: (stage: string) => Promise<void>
): Promise<number> {
  const stageDir = await fs.mkdtemp(path.join(path.dirname(output), '.eve-af-'));
  const stage = path.join(stageDir, kind === 'render' ? 'video.mp4' : 'preview.png');
  try {
    await produce(stage);
    const result = await fs.stat(stage);
    if (!result.isFile() || result.size === 0 || result.size > (kind === 'render' ? 512 : 32) * 1024 * 1024)
      throw new Error('OUTPUT_INVALID: the renderer did not create an expected bounded file.');
    await fs.link(stage, output);
    return result.size;
  } finally {
    await fs.rm(stageDir, { recursive: true, force: true });
  }
}

export async function executeVideoAction(input: {
  action: VideoAction;
  scene: string;
  af: string;
  ffmpeg?: string;
  output?: string;
  seconds?: number;
  frames?: number;
}): Promise<{ details: string; bytes?: number }> {
  const cwd = path.dirname(input.scene);
  const sceneStat = await fs.stat(input.scene);
  if (!sceneStat.isFile() || sceneStat.size > MAX_SCENE_BYTES) throw new Error('SCENE_TOO_LARGE: 128 KiB maximum.');
  const content = await fs.readFile(input.scene, 'utf8');
  sceneAssets(content);
  const info = parseVideoInfo(await runCli(input.af, ['info', input.scene], cwd, 20));
  if (input.action === 'info') return { details: JSON.stringify(info) };
  if (input.action === 'check') return { details: await runCli(input.af, ['check', input.scene], cwd, 20) };
  if (!input.output) throw new Error('OUTPUT_REQUIRED');
  try { await fs.stat(input.output); throw new Error('OUTPUT_EXISTS: choose an unused output name.'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const bytes = await publishVideoOutput(input.output, input.action === 'render' ? 'render' : 'preview', async stage => {
    if (input.action === 'still') {
      const seconds = input.seconds ?? 0;
      if (seconds < 0 || seconds > info.seconds) throw new Error('TIME_OUT_OF_RANGE');
      await runCli(input.af, ['still', input.scene, String(seconds), stage], cwd, 30);
    } else if (input.action === 'sheet') {
      const count = input.frames ?? 12;
      if (count < 1 || count > 24) throw new Error('SHEET_LIMIT: 1 to 24 frames.');
      await runCli(input.af, ['sheet', input.scene, stage, String(count)], cwd, 60);
    } else {
      if (!input.ffmpeg) throw new Error('FFMPEG_NOT_AVAILABLE: provide a local FFmpeg executable.');
      await renderGraphics(input.af, input.ffmpeg, input.scene, stage, info);
    }
  });
  return { details: input.action + ' completed: ' + input.output, bytes };
}
