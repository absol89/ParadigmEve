import { spawnSync } from 'node:child_process';
import { promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir, removeTempDir } from './helpers.js';

const repo = path.resolve(import.meta.dirname, '..');
let out = '';

beforeAll(async () => {
  out = await makeTempDir('eve-icons-');
  await fs.mkdir(path.join(out, 'artwork'), { recursive: true });
  await fs.copyFile(path.join(repo, 'artwork', 'icon.png'), path.join(out, 'artwork', 'icon.png'));
  const run = spawnSync(process.execPath, [path.join(repo, 'scripts', 'make-icon.mjs')], {
    cwd: repo, env: { ...process.env, PARADIGMEVE_ICON_ROOT: out }, encoding: 'utf8'
  });
  expect(run.status, run.stderr).toBe(0);
}, 60_000);
afterAll(async () => { await removeTempDir(out); });

async function alphaAt(file: string, points: Array<[number, number]>): Promise<number[]> {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return points.map(([x, y]) => data[(y * info.width + x) * info.channels + 3]!);
}

async function visibleBounds(file: string): Promise<{ left: number; top: number; right: number; bottom: number }> {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const box = { left: info.width, top: info.height, right: -1, bottom: -1 };
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * info.channels + 3]! === 0) continue;
      box.left = Math.min(box.left, x); box.right = Math.max(box.right, x);
      box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y);
    }
  }
  return box;
}

describe('generated app icons', () => {
  it('insets the macOS icon on the 824/1024 grid with a transparent margin', async () => {
    const mac = path.join(out, 'build', 'icon-macos.png');
    expect(await sharp(mac).metadata()).toMatchObject({ width: 1024, height: 1024, hasAlpha: true });
    expect(await alphaAt(mac, [[0, 0], [50, 512], [512, 50], [973, 512], [512, 973], [1023, 1023]])).toEqual([0, 0, 0, 0, 0, 0]);
    const inset = await visibleBounds(mac);
    expect(inset.left).toBeGreaterThanOrEqual(100);
    expect(inset.top).toBeGreaterThanOrEqual(100);
    expect(inset.right).toBeLessThanOrEqual(923);
    expect(inset.bottom).toBeLessThanOrEqual(923);
    const full = await visibleBounds(path.join(out, 'build', 'icon.png'));
    const scale = 824 / 1024;
    expect(Math.abs(inset.left - (100 + full.left * scale))).toBeLessThanOrEqual(3);
    expect(Math.abs(inset.right - (100 + full.right * scale))).toBeLessThanOrEqual(3);
    expect(Math.abs(inset.top - (100 + full.top * scale))).toBeLessThanOrEqual(3);
    expect(Math.abs(inset.bottom - (100 + full.bottom * scale))).toBeLessThanOrEqual(3);
  });

  it('keeps Linux and Windows on the unscaled artwork and points each platform at its own file', async () => {
    const linux = path.join(out, 'build', 'icon.png');
    expect(await sharp(linux).metadata()).toMatchObject({ width: 1024, height: 1024 });
    const source = await visibleBounds(path.join(repo, 'artwork', 'icon.png'));
    const full = await visibleBounds(linux);
    expect(Math.abs(full.left - source.left * 4)).toBeLessThanOrEqual(6);
    expect(Math.abs(full.right - source.right * 4)).toBeLessThanOrEqual(6);
    expect(readFileSync(path.join(out, 'build', 'icon.ico')).readUInt16LE(4)).toBe(7);
    const builder = readFileSync(path.join(repo, 'electron-builder.yml'), 'utf8').replace(/\r\n/g, '\n');
    const section = (name: string) => builder.slice(builder.indexOf(`\n${name}:\n`) + 1).split(/\n(?=\S)/)[0]!;
    expect(section('mac')).toContain('\n  icon: build/icon-macos.png\n');
    expect(section('linux')).toContain('\n  icon: build/icon.png\n');
    expect(section('win')).toContain('\n  icon: build/icon.ico\n');
  });

  it('regenerates the Companion icons byte-for-byte, so the extension does not change', async () => {
    for (const size of [128, 48, 32, 16]) {
      const generated = await sharp(path.join(out, 'extension', 'icons', `icon${size}.png`)).raw().toBuffer();
      const shipped = await sharp(path.join(repo, 'extension', 'icons', `icon${size}.png`)).raw().toBuffer();
      expect(generated.equals(shipped), `icon${size}.png`).toBe(true);
    }
  });
});
