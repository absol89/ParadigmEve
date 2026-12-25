import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPackage, getRawHeader } from '@electron/asar';
import { expect, it, vi } from 'vitest';

it('keeps the Parakeet release asset separate without removing the native transcription runtime', () => {
  const builder = readFileSync('electron-builder.yml', 'utf8');
  const packageScript = readFileSync('scripts/package.mjs', 'utf8');
  expect(builder).not.toMatch(/parakeet-v3|resources\/packaging\/parakeet|encoder-model\.int8\.onnx/i);
  expect(packageScript).not.toMatch(/prepare-parakeet-bundle|emptyModelStage/);
  expect(builder).toContain('to: transcription-engine');
  expect(packageScript).toContain('scripts/prepare-transcription-runtime.mjs');
  for (const file of ['THIRD-PARTY-NOTICES.txt', 'scripts/generate-third-party-notices.mjs']) {
    const notice = readFileSync(file, 'utf8');
    expect(notice).toContain('CC BY 4.0');
    expect(notice).toContain('Model weights are not part of any ParadigmEve application installer.');
  }
});

it('prepares the pinned Electron runtime in CI before verify and release packaging', () => {
  for (const file of ['.github/workflows/ci.yml', '.github/workflows/macos.yml', '.github/workflows/release.yml']) {
    const workflow = readFileSync(file, 'utf8');
    expect(workflow).toMatch(/run: npm ci\s+- name: Install pinned Electron runtime\s+run: node node_modules\/electron\/install\.js/);
    expect(workflow.indexOf('node node_modules/electron/install.js')).toBeLessThan(workflow.indexOf('npm run verify:ci'));
    expect(workflow).not.toMatch(/prepare-parakeet-bundle|parakeet-v3/);
  }
});

const targets = ['win32', 'darwin', 'linux'].flatMap(platform =>
  ['x64', 'arm64'].map(arch => ({ platform, arch })));

it.each(targets)('refuses loose and ASAR model payloads during $platform/$arch packaged-runtime smoke', async ({ platform, arch }) => {
  const root = mkdtempSync(path.join(tmpdir(), 'eve-no-parakeet-in-package-'));
  try {
    const resources = path.join(root, ...(platform === 'darwin'
      ? ['ParadigmEve.app', 'Contents', 'Resources'] : ['resources']));
    const contents = path.join(root, 'asar-input');
    mkdirSync(resources, { recursive: true });
    mkdirSync(contents);
    writeFileSync(path.join(contents, 'main.js'), '// fixture');
    const asar = path.join(resources, 'app.asar');
    const pack = async () => {
      rmSync(asar, { force: true });
      await createPackage(contents, asar);
      const files = readdirSync(contents, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
      const size = files.reduce((sum, entry) => sum + statSync(path.join(entry.parentPath, entry.name)).size, 0);
      await vi.waitFor(() => expect(statSync(asar).size).toBe(8 + getRawHeader(asar).headerSize + size), { timeout: 10_000, interval: 5 });
    };
    const smoke = (...flags: string[]) => spawnSync(process.execPath, [
      'scripts/smoke-packaged-runtime.mjs', '--platform', platform, '--arch', arch, '--root', root, ...flags
    ], { encoding: 'utf8', windowsHide: true });
    await pack();
    const slim = smoke();
    expect(slim.stdout).toContain('Verified no Parakeet model payload');
    expect(slim.status).not.toBe(0);
    expect(slim.stderr).not.toContain('must not contain the separate Parakeet release asset');
    expect(slim.stderr).toContain(path.join('out', 'renderer', 'index.html'));
    const renderer = path.join(contents, 'out', 'renderer');
    mkdirSync(path.join(renderer, 'assets'), { recursive: true });
    writeFileSync(path.join(renderer, 'index.html'), '<script type="module" src="./assets/index.js"></script>');
    writeFileSync(path.join(renderer, 'assets', 'index.js'), 'freefallTitle freefallCheck parakeetDownload');
    await pack();
    expect(smoke().stderr).toContain('Packaged renderer is missing the FreeFall setup controls.');
    writeFileSync(path.join(renderer, 'assets', 'index.js'),
      'freefallTitle freefallCheck parakeetDownload parakeetImport freefallCancel freefallCopy');
    await pack();
    const completeRenderer = smoke('--require-contained-programs');
    expect(completeRenderer.stdout).toContain('Verified FreeFall setup controls');
    expect(completeRenderer.stderr).toContain(platform === 'win32' && arch === 'x64'
      ? 'Required contained-program resources are missing'
      : 'Contained-program resources are qualified only for Windows x64');

    const payload = path.join(resources, 'Parakeet-V3');
    mkdirSync(payload);
    const loose = smoke();
    expect(loose.status).toBe(1);
    expect(loose.stderr).toContain('must not contain the separate Parakeet release asset: Parakeet-V3');
    rmdirSync(payload);

    writeFileSync(path.join(contents, 'encoder-model.int8.onnx'), 'fixture');
    await pack();
    const archived = smoke();
    expect(archived.status).toBe(1);
    expect(archived.stderr).toMatch(/must not contain the separate Parakeet release asset: .*encoder-model\.int8\.onnx/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
