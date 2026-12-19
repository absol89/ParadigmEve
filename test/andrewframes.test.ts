import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  executeVideoAction,
  findVideoExecutable,
  parseVideoInfo,
  publishVideoOutput,
  sceneAssets,
  videoRouteAdvice,
  validateScene
} from '../src/main/andrewframes.js';
import { surfaceDefinition } from '../src/main/mcp/surfaces.js';
import { registerVideoTool } from '../src/main/mcp/video-tool.js';
import { validateNewRoot } from '../src/main/sandbox.js';
import type { SurfaceRegistrar, ToolResult } from '../src/main/mcp/kernel.js';
import { CONTAINED_PROGRAMS_AVAILABLE, DEFAULT_CAPABILITIES } from '../src/shared/types.js';

const intro = 'video 1080x1920 fps=30 duration=4 gray';
const testFolders: string[] = [];

async function approvedTestWorkspace(): Promise<string> {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'eve-video-'));
  testFolders.push(folder);
  return validateNewRoot(folder, []);
}

afterEach(async () => {
  for (const dir of testFolders.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

function videoHandler(workspace: string, permissions: Partial<typeof DEFAULT_CAPABILITIES> = {}) {
  const caps = { ...DEFAULT_CAPABILITIES, read: true, command: true, create: true, ...permissions };
  let handler: ((args: any) => Promise<ToolResult>) | undefined;
  const reg = {
    ctx: { roots: [{ name: 'workspace', path: workspace }], caps, readOnly: false },
    caps, exposedCaps: caps,
    register: (name: string, _schema: unknown, run: (args: any) => Promise<ToolResult>) => {
      if (name === 'video') handler = run;
    }
  } as unknown as SurfaceRegistrar;
  registerVideoTool(reg);
  return handler;
}

function toolText(result: ToolResult) {
  return result.content.filter((part): part is Extract<(typeof result.content)[number], { type: 'text' }> => part.type === 'text')
    .map(part => part.text).join('\n');
}

describe('AndrewFrames Core video adapter', () => {
  it.skipIf(process.env.EVE_LOCAL_VIDEO_SMOKE !== '1')('smokes an explicitly supplied Windows af-compatible renderer through the real Core pipe', async () => {
    const af = process.env.EVE_LOCAL_VIDEO_AF;
    const ffmpeg = process.env.EVE_LOCAL_VIDEO_FFMPEG;
    if (!af || !ffmpeg) throw new Error('EVE_LOCAL_VIDEO_AF and EVE_LOCAL_VIDEO_FFMPEG must point to test executables');
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'eve-video-native-'));
    testFolders.push(workspace);
    const scene = path.join(workspace, 'hello.af');
    const still = path.join(workspace, 'still.png');
    const mp4 = path.join(workspace, 'hello.mp4');
    await fs.writeFile(scene, 'video 640x360 fps=24 duration=3 bg=#101327\n' +
      'circle x=320 y=180 r=44 fill=#f49dff from=0 to=3\n' +
      '  x 0:90 1.2:320 3:540 inout\n' +
      'ring x=320 y=180 r=90 width=6 fill=#77e5ec from=0 to=3\n' +
      '  sweep 0:0 1.8:360 outcubic\n');
    const info = await executeVideoAction({ action: 'info', scene, af });
    expect(JSON.parse(info.details)).toMatchObject({ width: 640, height: 360, fps: 24, frames: 72, pix_fmt: 'rgb24' });
    const preview = await executeVideoAction({ action: 'still', scene, af, output: still, seconds: 1.5 });
    expect(preview.bytes).toBeGreaterThan(100);
    const rendered = await executeVideoAction({ action: 'render', scene, af, ffmpeg, output: mp4 });
    expect(rendered.bytes).toBeGreaterThan(1000);
    expect((await fs.stat(mp4)).size).toBe(rendered.bytes);
  });
  it('advertises one Core tool, shared by browser and in-app direct model routes', () => {
    expect(surfaceDefinition('core').tools).toContain('video');
    expect(surfaceDefinition('desktop').tools).not.toContain('video');
    expect(surfaceDefinition('plugins').tools).not.toContain('video');
  });
  it('chooses a real route without assuming upstream Rattle builds work on Windows or macOS', () => {
    const windows = videoRouteAdvice({ platform: 'win32', arch: 'x64', af: null, ffmpeg: null, command: true, create: true, readOnly: false });
    expect(windows.local.andrewframes.graphics_mp4_ready).toBe(false);
    expect(windows.local.andrewframes.upstream_build_target_documented).toBe(false);
    expect(windows.selection.motion_graphics).toBe('verify-external-service-or-create-storyboard');
    expect(windows.selection.generative_footage).toBe('verify-authorized-video-service-first');
    const mac = videoRouteAdvice({ platform: 'darwin', arch: 'arm64', af: null, ffmpeg: '/usr/bin/ffmpeg', command: true, create: true, readOnly: false });
    expect(mac.selection.motion_graphics).toBe('local-ffmpeg-with-approved-assets');
    expect(mac.local.andrewframes.upstream_build_target_documented).toBe(false);
    const linux = videoRouteAdvice({ platform: 'linux', arch: 'x64', af: '/usr/local/bin/af', ffmpeg: '/usr/bin/ffmpeg', command: true, create: true, readOnly: false });
    expect(linux.local.andrewframes.graphics_mp4_ready).toBe(true);
    expect(linux.local.andrewframes.upstream_build_target_documented).toBe(true);
    const denied = videoRouteAdvice({ platform: 'linux', arch: 'x64', af: '/bin/af', ffmpeg: '/bin/ffmpeg', command: false, create: true, readOnly: false });
    expect(denied.local.andrewframes.graphics_mp4_ready).toBe(false);
    expect(denied.local.ffmpeg.local_encoding_ready).toBe(false);
  });
  it('allows route discovery without granting Command or Create; never launches an executable', async () => {
    const workspace = await approvedTestWorkspace();
    const run = videoHandler(workspace, { command: false, create: false });
    expect(run).toBeTypeOf('function');
    const result = await run!({ action: 'routes' });
    expect(result.isError).not.toBe(true);
    const routes = JSON.parse(toolText(result));
    expect(routes.selection.generative_footage).toBe('verify-authorized-video-service-first');
    expect(routes.local.andrewframes.graphics_mp4_ready).toBe(false);
    const status = await run!({ action: 'status' });
    expect(status.isError).not.toBe(true);
    expect(JSON.parse(toolText(status)).renderer).toBe('command_unavailable');
    expect((await run!({ action: 'routes', path: '/workspace/hello.af' })).isError).toBe(true);
  });
  it('refuses even valid absolute executable paths until the C9 command runner qualifies containment', async () => {
    expect(CONTAINED_PROGRAMS_AVAILABLE).toBe(false);
    const workspace = await approvedTestWorkspace();
    const af = path.join(workspace, 'af' + (process.platform === 'win32' ? '.exe' : ''));
    const ffmpeg = path.join(workspace, 'ffmpeg' + (process.platform === 'win32' ? '.exe' : ''));
    await fs.writeFile(af, 'not a real executable');
    await fs.writeFile(ffmpeg, 'not a real executable');
    const run = videoHandler(workspace)!;
    const response = await run({ action: 'routes', af_path: af, ffmpeg_path: ffmpeg });
    expect(response.isError).toBe(true);
    expect(toolText(response)).toContain('qualified approved-folder runner');
    expect((await run({ action: 'check', path: '/workspace/hello.af', af_path: af })).isError).toBe(true);
    expect((await run({ action: 'fetch_source', source_directory: '/workspace/untrusted-upstream' })).isError).toBe(true);
    const neutral = JSON.parse(toolText(await run({ action: 'routes' })));
    expect(neutral.local.andrewframes.graphics_mp4_ready).toBe(false);
    expect(neutral.local.ffmpeg.local_encoding_ready).toBe(false);
    expect((await run({ action: 'routes', af_path: 'powershell.exe' })).isError).toBe(true);
  });

  it('accepts a bounded flat scene and simple relative fonts', () => {
    const scene = intro + '\nfont bold=assets/fonts/InterDisplay-Bold.ttf\ntext "Hello" size=60 x=540 y=960';
    expect(() => validateScene(scene)).not.toThrow();
    expect(sceneAssets(scene)).toEqual(['assets/fonts/InterDisplay-Bold.ttf']);
  });
  it('accepts 1920x1080 at 24, 30 and requested 60 fps and refuses beyond the production limits', () => {
    for (const fps of [24, 30, 60]) {
      expect(() => validateScene(`video 1920x1080 fps=${fps} duration=1 bg=#101327`)).not.toThrow();
    }
    expect(() => validateScene('video 1920x1080 fps=60 duration=30')).not.toThrow();
    for (const scene of ['video 1920x1081 fps=60 duration=1',
      'video 1920x1080 fps=61 duration=1', 'video 1920x1080 fps=60 duration=30.1']) {
      expect(() => validateScene(scene)).toThrow('SCENE_LIMIT');
    }
  });

  it('refuses oversized frames, runtime, missing headers and binary garbage', () => {
    for (const scene of [
      'text "no video header"',
      'video 4096x2160 fps=30 duration=4',
      'video 3840x540 fps=30 duration=4',
      'video 1080x1920 fps=120 duration=4',
      'video 1080x1920 fps=30 duration=999',
      'video 1080x1920 fps=30 duration=4\ntext "a"\0',
      intro + '\n' + 'x'.repeat(140_000)
    ]) expect(() => validateScene(scene)).toThrow();
  });

  it('rejects nested scene includes and asset paths escaping the approved scene folder', () => {
    for (const line of [
      'include other.af',
      'include ../other.af',
      'clip ../../outside.mp4 at=0',
      'audio ../secrets.wav at=0',
      'font bold=../secret.ttf',
      'font bold=C:\\Windows\\Fonts\\arial.ttf',
      'font bold=//host/share.ttf'
    ]) expect(() => sceneAssets(intro + '\n' + line)).toThrow();
  });

  it('accepts simple local footage references for check/preview while muxing remains separately gated', () => {
    expect(sceneAssets(intro + '\nclip shots/intro.mp4 at=0 from=0 to=1\n' +
      'audio sound/intro.wav at=0')).toEqual(['shots/intro.mp4', 'sound/intro.wav']);
  });

  it('requires an exact safe renderer and encoder executable name', () => {
    expect(() => findVideoExecutable('af', 'python.exe')).toThrow('EXECUTABLE_REFUSED');
    expect(() => findVideoExecutable('ffmpeg', 'powershell.exe')).toThrow('EXECUTABLE_REFUSED');
  });

  it('validates structured renderer metadata, rejecting unsupported excessive claims', () => {
    const metadata = { width: 1080, height: 1920, fps: 30, seconds: 4, frames: 120,
      pix_fmt: 'gray', clips: [], audio: [], sfx: 0 };
    expect(parseVideoInfo(JSON.stringify(metadata))).toEqual(metadata);
    expect(() => parseVideoInfo('no-json')).toThrow('AF_INFO_INVALID');
    expect(() => parseVideoInfo(JSON.stringify({ ...metadata, frames: 90000 }))).toThrow('AF_INFO_LIMIT');
    expect(() => parseVideoInfo(JSON.stringify({ ...metadata, pix_fmt: null }))).toThrow('AF_INFO_LIMIT');
    expect(() => parseVideoInfo(JSON.stringify({ ...metadata, clips: null }))).toThrow('AF_INFO_LIMIT');
    expect(() => parseVideoInfo(JSON.stringify({ ...metadata, width: 3840, height: 540 }))).toThrow('AF_INFO_LIMIT');
  });

  it('publishes a finished preview without clobbering a destination created during rendering', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'eve-video-'));
    testFolders.push(workspace);
    const output = path.join(workspace, 'preview.png');
    await expect(publishVideoOutput(output, 'preview', async stage => {
      await fs.writeFile(stage, 'new');
      await fs.writeFile(output, 'existing');
    })).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await fs.readFile(output, 'utf8')).toBe('existing');
    expect((await fs.readdir(workspace)).sort()).toEqual(['preview.png']);
  });

  it('discards partial previews on failure and publishes valid output only once', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'eve-video-'));
    testFolders.push(workspace);
    const output = path.join(workspace, 'preview.png');
    await expect(publishVideoOutput(output, 'preview', async stage => {
      await fs.writeFile(stage, 'partial');
      throw new Error('failed render');
    })).rejects.toThrow('failed render');
    expect(await fs.readdir(workspace)).toEqual([]);
    expect(await publishVideoOutput(output, 'preview', async stage => fs.writeFile(stage, 'complete'))).toBe(8);
    expect(await fs.readFile(output, 'utf8')).toBe('complete');
    expect(await fs.readdir(workspace)).toEqual(['preview.png']);
  });

  it('creates a scene inside an approved folder without requiring the external renderer', async () => {
    const workspace = await approvedTestWorkspace();
    const run = videoHandler(workspace, { command: false });
    expect(run).toBeTypeOf('function');
    const first = await run!({ action: 'create', path: '/workspace/intro.af', scene: intro });
    expect(first.isError, toolText(first)).not.toBe(true);
    expect(toolText(first)).toContain('created');
    const blocked = await run!({ action: 'render', path: '/workspace/intro.af', output_path: '/workspace/unstarted.mp4' });
    expect(blocked.isError).toBe(true);
    expect(toolText(blocked)).toContain('approved-folder runner');
    await expect(fs.stat(path.join(workspace, 'unstarted.mp4'))).rejects.toThrow();
    expect(await fs.readFile(path.join(workspace, 'intro.af'), 'utf8')).toBe(intro);
    const repeated = await run!({ action: 'create', path: '/workspace/intro.af', scene: intro });
    expect(repeated.isError).toBe(true);
    expect(toolText(repeated)).toMatch(/EEXIST|exists/i);
  });

  it('refuses workspace traversal, revoked permissions and unapproved source assets', async () => {
    const workspace = await approvedTestWorkspace();
    const run = videoHandler(workspace)!;
    const escaped = await run({ action: 'create', path: '/workspace/../escape.af', scene: intro });
    expect(escaped.isError).toBe(true);
    const asset = await run({ action: 'create', path: '/workspace/assets.af',
      scene: intro + '\nfont face=outside.ttf' });
    expect(asset.isError).toBe(true);
    const denied = videoHandler(workspace, { create: false })!;
    expect((await denied({ action: 'create', path: '/workspace/denied.af', scene: intro })).isError).toBe(true);
    const fetchRefused = await denied({ action: 'fetch_source', source_directory: '/workspace/andrewframes-upstream' });
    expect(fetchRefused.isError).toBe(true);
    expect(toolText(fetchRefused)).toContain('TOOL_DISABLED');
    const traversal = await run({ action: 'fetch_source', source_directory: '/workspace/../outside-upstream' });
    expect(traversal.isError).toBe(true);
  });
});
