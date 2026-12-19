import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { parseParakeetBundleArgs, stageParakeetFiles } from '../scripts/prepare-parakeet-bundle.mjs';

const manifest = JSON.parse(readFileSync('scripts/parakeet-bundle-manifest.json', 'utf8'));
const fileNames = ['config.json', 'vocab.txt', 'decoder_joint-model.int8.onnx', 'encoder-model.int8.onnx'] as const;
const temporary: string[] = [];
afterEach(() => { for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true }); });

it('restricts bundled Parakeet to the Windows x64 stage, pinned manifest and legal attribution', () => {
  const builder = readFileSync('electron-builder.yml', 'utf8');
  const packageScript = readFileSync('scripts/package.mjs', 'utf8');
  const smoke = readFileSync('scripts/smoke-packaged-runtime.mjs', 'utf8');
  const notices = readFileSync('scripts/generate-third-party-notices.mjs', 'utf8');
  expect(builder).toContain('from: resources/packaging/parakeet/win32/${arch}');
  expect(builder).toContain('to: parakeet-v3');
  expect(builder).toContain('PARADIGMEVE-ATTRIBUTION.txt');
  expect(packageScript).toContain("if (platform === 'win32' && arch === 'x64')");
  expect(packageScript.indexOf('scripts/prepare-parakeet-bundle.mjs')).toBeLessThan(packageScript.indexOf('const builderArgs'));
  expect(smoke).toContain('createReadStream(modelFile)');
  expect(smoke).toContain('Unsupported ${targetPlatform}-${targetArch} package must not ship Parakeet');
  expect(notices).toContain('Windows x64 installers include the pinned');
  expect(notices).toContain('Creative Commons Attribution 4.0 International');
  expect(manifest).toMatchObject({
    model: 'parakeet-tdt-0.6b-v3-int8', repository: 'istupakov/parakeet-tdt-0.6b-v3-onnx',
    revision: '676e7dfc730a954fba4463b3c03611ab513fa273', license: 'CC-BY-4.0'
  });
  expect(manifest.files.map((file: { name: string }) => file.name)).toEqual(fileNames);
  expect(manifest.files.reduce((sum: number, file: { size: number }) => sum + file.size, 0)).toBe(670_480_073);
  expect(manifest.files.every((file: { sha256: string }) => /^[a-f0-9]{64}$/.test(file.sha256))).toBe(true);
  expect(() => parseParakeetBundleArgs(['--platform', 'win32', '--arch', 'arm64'])).toThrow('PARAKEET_TARGET_UNSUPPORTED');
  expect(() => parseParakeetBundleArgs(['--platform', 'linux', '--arch', 'x64'])).toThrow('PARAKEET_TARGET_UNSUPPORTED');
});

it('stages and checks four tiny synthetic model files without network access', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'eve-parakeet-package-contract-'));
  temporary.push(root);
  const cacheDirectory = path.join(root, 'cache');
  const stageDirectory = path.join(root, 'stage');
  mkdirSync(cacheDirectory);
  const files = fileNames.map((name) => {
    const bytes = Buffer.from(`offline model fixture for ${name}`);
    writeFileSync(path.join(cacheDirectory, name), bytes);
    return { name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  const synthetic = { ...manifest, files };
  const manifestBytes = Buffer.from(JSON.stringify(synthetic, null, 2) + '\n');
  const args = {
    manifest: synthetic, manifestBytes, stageDirectory, cacheDirectory,
    fetchImpl: async () => { throw new Error('Tests must never access the network'); }
  };
  const first = await stageParakeetFiles(args);
  expect(first).toMatchObject({ reused: false, files: 4 });
  expect(readdirSync(stageDirectory).sort()).toEqual([...fileNames, 'manifest.json', 'PARADIGMEVE-ATTRIBUTION.txt'].sort());
  expect(readFileSync(path.join(stageDirectory, 'manifest.json'))).toEqual(manifestBytes);
  expect(readFileSync(path.join(stageDirectory, 'PARADIGMEVE-ATTRIBUTION.txt'), 'utf8')).toContain('CC BY 4.0');
  expect(await stageParakeetFiles({ ...args, check: true })).toMatchObject({ reused: true });
  const tampered = readFileSync(path.join(stageDirectory, fileNames[0]));
  tampered.writeUInt8(tampered.readUInt8(0) ^ 1, 0);
  writeFileSync(path.join(stageDirectory, fileNames[0]), tampered);
  await expect(stageParakeetFiles({ ...args, check: true })).rejects.toThrow('PARAKEET_FILE_HASH_MISMATCH');
});
