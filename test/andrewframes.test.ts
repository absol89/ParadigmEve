import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  findVideoExecutable,
  parseVideoInfo,
  publishVideoOutput,
  sceneAssets,
  validateScene
} from '../src/main/andrewframes.js';
import { surfaceDefinition } from '../src/main/mcp/surfaces.js';
import { registerVideoTool } from '../src/main/mcp/video-tool.js';
import type { SurfaceRegistrar, ToolResult } from '../src/main/mcp/kernel.js';
import { DEFAULT_CAPABILITIES } from '../src/shared/types.js';

const intro = 'video 1080x1920 fps=30 duration=4 gray';
const testFolders: string[] = [];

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
  it('advertises one Core tool, shared by browser and in-app direct model routes', () => {
    expect(surfaceDefinition('core').tools).toContain('video');
    expect(surfaceDefinition('desktop').tools).not.toContain('video');
    expect(surfaceDefinition('plugins').tools).not.toContain('video');
  });

  it('accepts a bounded flat scene and simple relative fonts', () => {
    const scene = intro + '\nfont bold=assets/fonts/InterDisplay-Bold.ttf\ntext "Hello" size=60 x=540 y=960';
    expect(() => validateScene(scene)).not.toThrow();
    expect(sceneAssets(scene)).toEqual(['assets/fonts/InterDisplay-Bold.ttf']);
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
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'eve-video-'));
    testFolders.push(workspace);
    const run = videoHandler(workspace, { command: false });
    expect(run).toBeTypeOf('function');
    const first = await run!({ action: 'create', path: '/workspace/intro.af', scene: intro });
    expect(first.isError).not.toBe(true);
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
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'eve-video-'));
    testFolders.push(workspace);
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
