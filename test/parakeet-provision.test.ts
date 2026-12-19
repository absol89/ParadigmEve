import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

vi.mock('electron', () => ({ app: { getPath: () => path.join(os.tmpdir(), 'eve-parakeet-provision-test') } }));
vi.mock('../scripts/parakeet-bundle-manifest.json', () => ({ default: {
  repository: 'istupakov/parakeet-tdt-0.6b-v3-onnx',
  revision: '676e7dfc730a954fba4463b3c03611ab513fa273',
  model: 'parakeet-tdt-0.6b-v3-int8', license: 'CC-BY-4.0',
  files: [{ name: 'encoder-model.int8.onnx', size: 1,
    sha256: 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb' }]
} }));

const { freefallModelDirectory, freefallSetupStatus, provisionBundledParakeet } =
  await import('../src/main/freefall-setup.js');

const temporary: string[] = [];
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eve-parakeet-provision-'));
  temporary.push(root);
  const home = path.join(root, 'home');
  const resources = path.join(root, 'resources');
  const bundle = path.join(resources, 'parakeet-v3');
  await mkdir(home, { recursive: true });
  await mkdir(bundle, { recursive: true });
  await writeFile(path.join(bundle, 'encoder-model.int8.onnx'), 'a');
  return { root, home, resources, bundle, cache: freefallModelDirectory(home) };
}
afterEach(async () => {
  await Promise.all(temporary.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe('offline bundled Parakeet provisioning', () => {
  it('provisions an authenticated file, attribution, and idempotently reuses the same cache', async () => {
    const f = await fixture();
    const first = await provisionBundledParakeet(f.resources, f.home, 'win32', 'x64');
    expect(first).toEqual({ state: 'ready', path: f.cache, verifiedFiles: 1 });
    expect(await readFile(path.join(f.cache, 'encoder-model.int8.onnx'), 'utf8')).toBe('a');
    expect(await readFile(path.join(f.cache, 'PARADIGMEVE-ATTRIBUTION.txt'), 'utf8')).toContain('CC BY 4.0');
    expect((await freefallSetupStatus(f.home, 'win32')).model).toBe('ready');
    const again = await provisionBundledParakeet(f.resources, f.home, 'win32', 'x64');
    expect(again).toEqual(first);
    expect((await readdir(f.cache)).sort()).toEqual(['PARADIGMEVE-ATTRIBUTION.txt', 'encoder-model.int8.onnx']);
  });

  it('does not provision on unsupported platforms or when the signed bundle is absent', async () => {
    const f = await fixture();
    expect((await provisionBundledParakeet(f.resources, f.home, 'linux', 'x64')).state).toBe('not-bundled');
    await rm(f.bundle, { recursive: true });
    expect((await provisionBundledParakeet(f.resources, f.home, 'win32', 'x64')).state).toBe('not-bundled');
    expect((await freefallSetupStatus(f.home, 'win32')).model).toBe('missing');
  });

  it('fails closed when the installer model is corrupted or replaced with a link', async () => {
    const f = await fixture();
    await writeFile(path.join(f.bundle, 'encoder-model.int8.onnx'), 'b');
    await expect(provisionBundledParakeet(f.resources, f.home, 'win32', 'x64'))
      .rejects.toThrow('PARAKEET_BUNDLE_HASH_MISMATCH');
    expect((await freefallSetupStatus(f.home, 'win32')).model).toBe('missing');
    const other = path.join(f.root, 'outside');
    await mkdir(other);
    await rm(f.bundle, { recursive: true });
    await symlink(other, f.bundle, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(provisionBundledParakeet(f.resources, f.home, 'win32', 'x64'))
      .rejects.toThrow('PARAKEET_BUNDLE_DIRECTORY_INVALID');
    expect((await freefallSetupStatus(f.home, 'win32')).model).toBe('missing');
  });

  it('never overwrites mismatching user model data', async () => {
    const f = await fixture();
    await mkdir(f.cache, { recursive: true });
    const existing = path.join(f.cache, 'encoder-model.int8.onnx');
    await writeFile(existing, 'user-custom-model');
    await expect(provisionBundledParakeet(f.resources, f.home, 'win32', 'x64'))
      .rejects.toThrow('PARAKEET_EXISTING_MODEL_CONFLICT');
    expect(await readFile(existing, 'utf8')).toBe('user-custom-model');
    expect((await readdir(f.cache))).toEqual(['encoder-model.int8.onnx']);
  });
});
