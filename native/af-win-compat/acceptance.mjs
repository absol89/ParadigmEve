import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const outputDir = process.argv[2];
const ffmpeg = process.argv[3];
const af = path.resolve(outputDir ?? '.', 'af.exe');
if (!outputDir || !path.isAbsolute(outputDir) || !ffmpeg || !path.isAbsolute(ffmpeg)) {
  throw new Error('usage: node native/af-win-compat/acceptance.mjs <ABSOLUTE approved output directory> <ABSOLUTE trusted FFmpeg.exe>');
}
if (!existsSync(af) || !existsSync(ffmpeg)) throw new Error('Native renderer or FFmpeg executable unavailable');

async function finished(child, limitMs) {
  let stderr = '';
  child.stderr?.on('data', chunk => { if (stderr.length < 4096) stderr += chunk.toString('utf8'); });
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('Timed out: ' + stderr)); }, limitMs);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      code === 0 ? resolve(stderr) : reject(new Error(`Exit ${code}: ${stderr}`));
    });
  });
}

async function capture(command, argv, ms = 15000) {
  const child = spawn(command, argv, { windowsHide: true, shell: false });
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); if (stdout.length > 32768) child.kill(); });
  await finished(child, ms);
  return stdout;
}

const about = JSON.parse(await capture(af, ['--about']));
if (about.implementation !== 'af-win-compat' || about.upstreamAndrewFrames !== false) {
  throw new Error('Wrong renderer provenance');
}

const cases = [
  { width: 1920, height: 1080, fps: 24, duration: 1 },
  { width: 1920, height: 1080, fps: 30, duration: 1 },
  { width: 1920, height: 1080, fps: 60, duration: 1 }
];
if (process.argv[4] === '--extended') cases.push({ width: 1920, height: 1080, fps: 60, duration: 3 });
for (const test of cases) {
  const label = `${test.width}x${test.height}-${test.fps}fps-${test.duration}s`;
  const scene = path.join(outputDir, `motion-${label}.af`);
  const movie = path.join(outputDir, `motion-${label}.mp4`);
  const preview = path.join(outputDir, `preview-${label}.png`);
  for (const file of [scene, movie, preview]) if (existsSync(file)) throw new Error(`Refusing existing output: ${file}`);
  writeFileSync(scene, [
    `video ${test.width}x${test.height} fps=${test.fps} duration=${test.duration} bg=#101327`,
    `circle x=960 y=540 r=180 fill=#f49dff from=0 to=${test.duration}`,
    `  x 0:200 0.5:960 ${test.duration}:1740 inout`,
    `ring x=960 y=540 r=290 width=25 fill=#77e5ec from=0 to=${test.duration}`,
    `  sweep 0:0 ${test.duration}:360 outcubic`,
    `text "ParadigmEve" size=82 x=960 y=925 fill=#ffffff from=0 to=${test.duration}`,
    '  opacity 0:0 0.4:1 inout', ''
  ].join('\n'), { flag: 'wx' });
  await capture(af, ['check', scene]);
  const info = JSON.parse(await capture(af, ['info', scene]));
  const frames = test.fps * test.duration;
  if (info.width !== test.width || info.height !== test.height || info.fps !== test.fps ||
      info.frames !== frames || info.pix_fmt !== 'rgb24') throw new Error('Incorrect native renderer metadata');
  await capture(af, ['still', scene, '0.5', preview], 30000);
  if (statSync(preview).size < 1000) throw new Error('Empty preview');
  const encoder = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-f', 'rawvideo',
    '-pix_fmt', 'rgb24', '-s', `${test.width}x${test.height}`, '-r', String(test.fps), '-i', 'pipe:0',
    '-frames:v', String(frames), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', movie],
  { windowsHide: true, shell: false });
  const source = spawn(af, ['render', scene], { windowsHide: true, shell: false });
  let bytes = 0;
  source.stdout.on('data', chunk => { bytes += chunk.length; });
  source.stdout.pipe(encoder.stdin);
  encoder.stdin.on('error', () => {});
  await Promise.all([finished(source, 240000), finished(encoder, 240000)]);
  const expected = test.width * test.height * frames * 3;
  if (bytes !== expected || !existsSync(movie) || statSync(movie).size < 1000) {
    throw new Error(`Bad frame stream ${label}: ${bytes} != ${expected}`);
  }
  const probe = spawn(ffmpeg, ['-hide_banner', '-i', movie, '-f', 'null', 'NUL'], { windowsHide: true, shell: false });
  const report = await finished(probe, 30000);
  const matches = [...report.matchAll(/frame=\s*(\d+)/g)];
  if (!report.includes(`Duration: 00:00:0${test.duration}.00`) ||
      !report.includes(`${test.width}x${test.height}`) || matches.length === 0 ||
      Number(matches[matches.length - 1][1]) !== frames) throw new Error(`Invalid encoded MP4: ${label} ${report.slice(-1000)}`);
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(movie)) digest.update(chunk);
  console.log(JSON.stringify({ kind: 'independent Windows af-win-compat', label,
    fps: test.fps, frames, durationSeconds: test.duration, rawBytes: bytes,
    file: movie, mp4Bytes: statSync(movie).size, sha256: digest.digest('hex') }));
}
console.log('PASS 1920x1080p native Windows AF-compatible render at 24, 30 and 60 fps. NOT an upstream AndrewFrames build.');
