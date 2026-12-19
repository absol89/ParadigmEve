import path from 'node:path';
import { z } from 'zod';
import { rawPromises as fs } from '../rawfs.js';
import { executeVideoAction, findVideoExecutable, sceneAssets, videoRouteAdvice, type VideoAction } from '../andrewframes.js';
import { currentAndrewFramesGuide, currentAndrewFramesRevision, fetchLatestAndrewFramesSource } from '../andrewframes-upstream.js';
import { resolvePath } from '../sandbox.js';
import { fail, guard, ok, type SurfaceRegistrar, type ToolResult } from './kernel.js';
import { toolDeclaration } from './tool-declarations.js';

const schema = z.object({
  action: z.enum(['routes', 'status', 'upstream', 'fetch_source', 'create', 'check', 'info', 'still', 'sheet', 'render']),
  path: z.string().min(1).max(4096).optional().describe('Approved local .af scene path; required except status.'),
  scene: z.string().min(1).max(131072).optional().describe('create only: full AndrewFrames scene text, starting with video WxH fps=30 duration=4.'),
  output_path: z.string().min(1).max(4096).optional().describe('still/sheet: new .png path; render: new .mp4 path. Must be in an approved local folder.'),
  source_directory: z.string().min(1).max(4096).optional().describe('fetch_source only: NEW empty-directory path under an approved root. Downloads upstream main via Git, never into Eve source or an existing folder.'),
  seconds: z.number().min(0).max(120).optional().describe('still only: seconds into the scene, default 0.'),
  frames: z.number().int().min(1).max(24).optional().describe('sheet only: number of contact-sheet frames, default 12.'),
  af_path: z.string().min(1).max(4096).optional().describe('Optional trusted, locally installed AndrewFrames af or af.exe executable absolute path.'),
  ffmpeg_path: z.string().min(1).max(4096).optional().describe('Optional trusted, locally installed ffmpeg or ffmpeg.exe absolute path for MP4.'),
}).strict();

async function assertSceneAssets(roots: SurfaceRegistrar['ctx']['roots'], sceneFile: string, sceneText: string): Promise<void> {
  for (const asset of sceneAssets(sceneText)) {
    const resolved = await resolvePath(roots, path.join(path.dirname(sceneFile), asset));
    if (!(await fs.stat(resolved.real)).isFile()) throw new Error('SCENE_ASSET_NOT_FILE: ' + asset);
  }
}

export function registerVideoTool(reg: SurfaceRegistrar): void {
  if (!reg.exposedCaps.read) return;
  reg.register('video', toolDeclaration('video', () => ({
    title: 'Create local motion graphics and videos',
    description:
      'Platform-aware video choices: call routes FIRST (offline read-only, no execution) to check local readiness and discover external video alternatives; never attempt unavailable native commands. ' +
      'Provider-neutral local AndrewFrames video tool, no HeyGen/GPT plugin or cloud video service. ' +
      'status checks optional af/FFmpeg binaries; upstream reads the LATEST GitHub main revision, scene guide and exact license text when one exists; ' +
      'fetch_source downloads LATEST upstream source to a NEW approved external folder using Git, without installing/executing it. ' +
      'create saves a NEW .af text scene; check/info validates it; ' +
      'still and sheet create PNG preview/contact sheet; render encodes graphics-only MP4 through safe raw-frame piping. ' +
      'External af and ffmpeg must be installed separately, and user-approved local file and command permissions are required. ' +
      'No upstream AndrewFrames source or binary is bundled (upstream project license not currently declared). ' +
      'Scenes start with video 1080x1920 fps=30 duration=4, then text/rect/circle elements and indented animation tracks. ' +
      'Clip editing and soundtrack muxing are not yet qualified. Never claim rendered output unless the tool succeeds.',
    inputSchema: schema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  })), async (args) => guard('video', async (): Promise<ToolResult> => {
    if (!reg.caps.read) return fail('TOOL_DISABLED: video route discovery requires Read permission in Eve.');
    try {
      if (args.action === 'routes') {
        if (args.path || args.scene || args.output_path || args.source_directory) {
          return fail('INVALID_ARGUMENTS: routes accepts optional af_path/ffmpeg_path only and never executes local binaries.');
        }
        if (!reg.caps.command && (args.af_path || args.ffmpeg_path)) {
          return fail('TOOL_DISABLED: probing a custom executable path needs Command permission. routes without paths is available read-only.');
        }
        return ok(JSON.stringify(videoRouteAdvice({
          platform: process.platform, arch: process.arch,
          af: reg.caps.command ? findVideoExecutable('af', args.af_path) : null,
          ffmpeg: reg.caps.command ? findVideoExecutable('ffmpeg', args.ffmpeg_path) : null,
          command: reg.caps.command, create: reg.caps.create, readOnly: reg.ctx.readOnly
        })));
      }
      const needsProgram = !['status', 'upstream', 'create'].includes(args.action);
      if (needsProgram && !reg.caps.command) {
        return fail('TOOL_DISABLED: video programs are unavailable without an approved-folder runner. You can still create an approved .af scene or inspect routes.');
      }
      if (args.action === 'upstream') {
        if (args.path || args.scene || args.output_path || args.source_directory) return fail('INVALID_ARGUMENTS: upstream takes no file paths.');
        return ok(JSON.stringify(await currentAndrewFramesGuide()));
      }
      if (args.action === 'fetch_source') {
        if (reg.ctx.readOnly || !reg.caps.create) return fail('TOOL_DISABLED: fetching upstream source needs Create and Command permissions and read-only mode Off.');
        if (!args.source_directory || args.path || args.scene || args.output_path) return fail('INVALID_ARGUMENTS: fetch_source requires only source_directory.');
        const target = await resolvePath(reg.ctx.roots, args.source_directory, { allowMissing: true });
        if (!(await fs.stat(path.dirname(target.real))).isDirectory()) return fail('INVALID_PATH: parent is not a folder.');
        const fetched = await fetchLatestAndrewFramesSource(target.real);
        return ok(JSON.stringify({ ...fetched, directory: target.virtual, note: 'Source fetched for use outside Eve. Not compiled or installed. No upstream code was copied into ParadigmEve.' }));
      }
      if (args.source_directory !== undefined) return fail('INVALID_ARGUMENTS: source_directory is fetch_source only.');
      const needsExecutableLookup = reg.caps.command && (args.action === 'status' || needsProgram);
      const af = needsExecutableLookup ? findVideoExecutable('af', args.af_path) : null;
      const ffmpeg = needsExecutableLookup ? findVideoExecutable('ffmpeg', args.ffmpeg_path) : null;
      if (args.action === 'status') {
        const upstream = await currentAndrewFramesRevision().then(revision =>
          ({ revision })).catch(error => ({ unavailable: error instanceof Error ? error.message : String(error) }));
        return ok(JSON.stringify({
          renderer: !reg.caps.command ? 'command_unavailable' : af ? 'available' : 'missing',
          encoder: !reg.caps.command ? 'command_unavailable' : ffmpeg ? 'available' : 'missing',
          renderer_path: af,
          encoder_path: ffmpeg,
          upstream,
          source: 'https://github.com/Bndrwe/andrewframes',
          note: 'Latest upstream main revision is checked on demand, but this does not prove a locally installed af executable matches that revision. Source can be fetched separately; nothing is bundled or installed. MP4 supports graphics-only scenes.'
        }));
      }
      if (!args.path || path.extname(args.path).toLowerCase() !== '.af') {
        return fail('INVALID_ARGUMENTS: select a .af scene path inside an approved folder.');
      }
      if (args.action === 'create') {
        if (reg.ctx.readOnly || !reg.caps.create) return fail('TOOL_DISABLED: creating scenes requires Create permission and read-only mode Off.');
        if (args.scene === undefined || args.output_path !== undefined) return fail('INVALID_ARGUMENTS: create requires scene, path, and no output_path.');
        const target = await resolvePath(reg.ctx.roots, args.path, { allowMissing: true });
        await assertSceneAssets(reg.ctx.roots, target.real, args.scene);
        const parent = await fs.stat(path.dirname(target.real));
        if (!parent.isDirectory()) return fail('INVALID_PATH: scene parent folder is not a directory.');
        await fs.writeFile(target.real, args.scene, { flag: 'wx', encoding: 'utf8' });
        return ok(JSON.stringify({ created: target.virtual, bytes: Buffer.byteLength(args.scene), next: reg.caps.command
          ? 'Use check, still or sheet. render requires an external af and FFmpeg install.'
          : 'Scene saved. This build cannot run the renderer inside the approved folders.' }));
      }
      if (args.scene !== undefined) return fail('INVALID_ARGUMENTS: scene is only used with create; existing scenes are edited with approved file tools.');
      const source = await resolvePath(reg.ctx.roots, args.path);
      const sourceStat = await fs.stat(source.real);
      if (!sourceStat.isFile()) return fail('SCENE_NOT_FILE: path must be an existing .af file.');
      if (sourceStat.size > 128 * 1024) return fail('SCENE_TOO_LARGE: 128 KiB maximum.');
      await assertSceneAssets(reg.ctx.roots, source.real, await fs.readFile(source.real, 'utf8'));
      if (!af) return fail('AF_NOT_AVAILABLE: install the AndrewFrames CLI yourself, then configure the af_path argument or PARADIGMEVE_AF_BIN. Its Windows binary is not bundled or verified.');
      let output: string | undefined;
      if (args.action === 'still' || args.action === 'sheet' || args.action === 'render') {
        if (reg.ctx.readOnly || !reg.caps.create) return fail('TOOL_DISABLED: writing outputs requires Create permission and read-only mode Off.');
        const extension = args.action === 'render' ? '.mp4' : '.png';
        if (!args.output_path || path.extname(args.output_path).toLowerCase() !== extension) {
          return fail('INVALID_ARGUMENTS: specify an unused approved output_path ending in ' + extension + '.');
        }
        const target = await resolvePath(reg.ctx.roots, args.output_path, { allowMissing: true });
        const parent = await fs.stat(path.dirname(target.real));
        if (!parent.isDirectory()) return fail('OUTPUT_PATH_INVALID: parent folder is not a directory.');
        output = target.real;
      } else if (args.output_path !== undefined) return fail('INVALID_ARGUMENTS: this action does not write output.');
      const result = await executeVideoAction({
        action: args.action as VideoAction, scene: source.real, af, ffmpeg: ffmpeg ?? undefined,
        output, seconds: args.seconds, frames: args.frames
      });
      return ok(JSON.stringify({ action: args.action, scene: source.virtual, output: args.output_path ?? null, ...result }));
    } catch (error) {
      return fail('VIDEO_FAILED: ' + (error instanceof Error ? error.message : String(error)));
    }
  }));
}
