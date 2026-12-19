import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const bundle = await import('../scripts/prepare-parakeet-bundle.mjs');
const {
  PARAKEET_BUNDLE_MANIFEST, PARAKEET_BUNDLE_RELATIVE, PARAKEET_ATTRIBUTION_FILE,
  stageParakeetFiles, prepareParakeetBundle, parseParakeetBundleArgs, parakeetAttribution
} = bundle;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })));
});

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const names = ['config.json', 'vocab.txt', 'decoder_joint-model.int8.onnx', 'encoder-model.int8.onnx'] as const;

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'eve-parakeet-bundle-'));
  roots.push(root);
  const payloads = new Map<string, Buffer>(names.map((name, i) =>
    [name, Buffer.alloc(i * 7 + 11, i * 19 + 3)]));
  const manifest = {
    model: PARAKEET_BUNDLE_MANIFEST.model,
    repository: PARAKEET_BUNDLE_MANIFEST.repository,
    revision: PARAKEET_BUNDLE_MANIFEST.revision,
    license: PARAKEET_BUNDLE_MANIFEST.license,
    files: names.map(name => ({ name, size: payloads.get(name)!.length, sha256: sha256(payloads.get(name)!) }))
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const stageDirectory = path.join(root, PARAKEET_BUNDLE_RELATIVE);
  const cacheDirectory = path.join(root, 'home', '.freefall', 'models', manifest.model);
  const fetchImpl = vi.fn(async (request: string | URL) => {
    const url = new URL(String(request));
    expect(url.origin).toBe('https://huggingface.co');
    expect(url.pathname).toContain(`/resolve/${manifest.revision}/`);
    const bytes = payloads.get(url.pathname.split('/').at(-1)!);
    if (!bytes) throw new Error('unexpected fixture file');
    return new Response(new Uint8Array(bytes), { status: 200 });
  }) as unknown as typeof fetch;
  const options = { manifest, manifestBytes, stageDirectory, cacheDirectory, fetchImpl };
  return { root, manifest, manifestBytes, stageDirectory, cacheDirectory, payloads, fetchImpl, options };
}

describe('Parakeet v3 pinned Windows x64 model packaging', () => {
  it('pins the exact four immutable files, model source and 670,480,073 total model bytes', () => {
    expect(PARAKEET_BUNDLE_RELATIVE).toBe(path.join('resources', 'packaging', 'parakeet', 'win32', 'x64'));
    expect(PARAKEET_BUNDLE_MANIFEST.model).toBe('parakeet-tdt-0.6b-v3-int8');
    expect(PARAKEET_BUNDLE_MANIFEST.repository).toBe('istupakov/parakeet-tdt-0.6b-v3-onnx');
    expect(PARAKEET_BUNDLE_MANIFEST.revision).toBe('676e7dfc730a954fba4463b3c03611ab513fa273');
    expect(PARAKEET_BUNDLE_MANIFEST.license).toBe('CC-BY-4.0');
    expect(PARAKEET_BUNDLE_MANIFEST.files.map((file: { name: string }) => file.name)).toEqual(names);
    expect(PARAKEET_BUNDLE_MANIFEST.files.map((file: { size: number }) => file.size))
      .toEqual([131, 93939, 18202004, 652183999]);
    expect(PARAKEET_BUNDLE_MANIFEST.files.map((file: { sha256: string }) => file.sha256)).toEqual([
      '7bca5613d27a6afbd685bc7fed04a216e75370c5e62db1d14dbd97bbdc8b29cd',
      'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d',
      'eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70',
      '6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09'
    ]);
    expect(PARAKEET_BUNDLE_MANIFEST.files.reduce((sum: number, file: { size: number }) => sum + file.size, 0))
      .toBe(670480073);
    expect(parseParakeetBundleArgs(['--platform', 'win32', '--arch', 'x64', '--check']).check).toBe(true);
    expect(() => parseParakeetBundleArgs(['--platform', 'linux', '--arch', 'x64'])).toThrow('PARAKEET_TARGET_UNSUPPORTED');
    expect(() => parseParakeetBundleArgs(['--platform', 'win32', '--arch', 'arm64'])).toThrow('PARAKEET_TARGET_UNSUPPORTED');
    expect(() => parseParakeetBundleArgs(['--platform', 'win32', '--arch', 'x64', '--unknown'])).toThrow();
  });

  it('streams to a temporary directory, then publishes exactly four verified model files and two metadata files', async () => {
    const f = await fixture();
    const result = await stageParakeetFiles(f.options);
    expect(result.reused).toBe(false);
    expect(f.fetchImpl).toHaveBeenCalledTimes(4);
    expect((await readdir(f.stageDirectory)).sort())
      .toEqual([...names, 'manifest.json', PARAKEET_ATTRIBUTION_FILE].sort());
    for (const [name, bytes] of f.payloads) {
      expect(await readFile(path.join(f.stageDirectory, name))).toEqual(bytes);
    }
    expect(await readFile(path.join(f.stageDirectory, 'manifest.json'))).toEqual(f.manifestBytes);
    const notice = await readFile(path.join(f.stageDirectory, PARAKEET_ATTRIBUTION_FILE), 'utf8');
    expect(notice).toBe(parakeetAttribution(f.manifest));
    expect(notice).toContain('No model modifications were made by ParadigmEve');
    expect(notice).toContain('https://creativecommons.org/licenses/by/4.0/legalcode');

    const offline = vi.fn(async () => { throw new Error('no network allowed'); }) as unknown as typeof fetch;
    expect((await stageParakeetFiles({ ...f.options, fetchImpl: offline, check: true })).reused).toBe(true);
    expect((await stageParakeetFiles({ ...f.options, fetchImpl: offline })).reused).toBe(true);
    expect(offline).not.toHaveBeenCalled();
  });

  it('uses a fully verified Freefall cache without any network and refuses a damaged cache', async () => {
    const f = await fixture();
    await mkdir(f.cacheDirectory, { recursive: true });
    for (const [name, bytes] of f.payloads) await writeFile(path.join(f.cacheDirectory, name), bytes);
    const offline = vi.fn(async () => { throw new Error('network was used'); }) as unknown as typeof fetch;
    const result = await stageParakeetFiles({ ...f.options, fetchImpl: offline });
    expect(result.reused).toBe(false);
    expect(offline).not.toHaveBeenCalled();

    const bad = await fixture();
    await mkdir(bad.cacheDirectory, { recursive: true });
    await writeFile(path.join(bad.cacheDirectory, names[0]), Buffer.from('tampered'));
    await expect(stageParakeetFiles(bad.options)).rejects.toThrow('PARAKEET_FILE_INVALID');
    await expect(readdir(path.dirname(bad.stageDirectory))).resolves.toEqual([]);
  });

  it('fails offline check for absent, modified or extra files, without attempting downloads', async () => {
    const f = await fixture();
    const offline = vi.fn(async () => { throw new Error('network was used'); }) as unknown as typeof fetch;
    await expect(stageParakeetFiles({ ...f.options, fetchImpl: offline, check: true }))
      .rejects.toThrow('PARAKEET_BUNDLE_NOT_STAGED');
    await stageParakeetFiles(f.options);
    await writeFile(path.join(f.stageDirectory, 'vocab.txt'), Buffer.from('bad'));
    await expect(stageParakeetFiles({ ...f.options, fetchImpl: offline, check: true }))
      .rejects.toThrow('PARAKEET_FILE_INVALID');
    expect(offline).not.toHaveBeenCalled();
    await writeFile(path.join(f.stageDirectory, 'vocab.txt'), f.payloads.get('vocab.txt')!);
    await writeFile(path.join(f.stageDirectory, 'unexpected'), 'bad');
    await expect(stageParakeetFiles({ ...f.options, check: true }))
      .rejects.toThrow('PARAKEET_BUNDLE_CONTENT_INVALID');
  });

  it('rejects a corrupt upstream stream without exposing a partial bundle', async () => {
    const f = await fixture();
    const badFetch = vi.fn(async (raw: string | URL) => {
      const name = new URL(String(raw)).pathname.split('/').at(-1)!;
      const bytes = f.payloads.get(name)!;
      return new Response(name === 'vocab.txt'
        ? new Uint8Array(bytes.length).fill(255)
        : new Uint8Array(bytes), { status: 200 });
    }) as unknown as typeof fetch;
    await expect(stageParakeetFiles({ ...f.options, fetchImpl: badFetch }))
      .rejects.toThrow('PARAKEET_DOWNLOAD_INTEGRITY_MISMATCH');
    expect(badFetch).toHaveBeenCalledTimes(2);
    expect(await readdir(path.dirname(f.stageDirectory))).toEqual([]);
    await expect(stageParakeetFiles({ ...f.options, check: true })).rejects.toThrow('PARAKEET_BUNDLE_NOT_STAGED');
  });

  it('allows only HTTPS and exact documented Hugging Face redirect hosts', async () => {
    const f = await fixture();
    const reject = vi.fn(async () => new Response(null, {
      status: 302, headers: { location: 'https://cas-bridge.xethub.hf.co.evil.example/model' }
    })) as unknown as typeof fetch;
    await expect(stageParakeetFiles({ ...f.options, fetchImpl: reject }))
      .rejects.toThrow('PARAKEET_DOWNLOAD_HOST_REFUSED');
    expect(await readdir(path.dirname(f.stageDirectory))).toEqual([]);

    const insecure = vi.fn(async () => new Response(null, {
      status: 302, headers: { location: 'http://cdn-lfs-us-1.hf.co/model' }
    })) as unknown as typeof fetch;
    await expect(stageParakeetFiles({ ...f.options, fetchImpl: insecure }))
      .rejects.toThrow('PARAKEET_DOWNLOAD_HOST_REFUSED');
    expect(await readdir(path.dirname(f.stageDirectory))).toEqual([]);

    const accepted = vi.fn(async (raw: string | URL) => {
      const url = String(raw);
      if (url.startsWith('https://huggingface.co/')) {
        return new Response(null, { status: 302, headers: { location: `https://cdn-lfs-us-1.hf.co/${url.split('/').at(-1)}` } });
      }
      return new Response(new Uint8Array(f.payloads.get(new URL(url).pathname.slice(1))!), { status: 200 });
    }) as unknown as typeof fetch;
    await stageParakeetFiles({ ...f.options, fetchImpl: accepted });
    expect(accepted).toHaveBeenCalledTimes(8);
  });

  it('refuses symlinked cache files', async () => {
    const f = await fixture();
    await mkdir(f.cacheDirectory, { recursive: true });
    const source = path.join(f.root, 'outside.txt');
    await writeFile(source, f.payloads.get(names[0])!);
    try { await symlink(source, path.join(f.cacheDirectory, names[0])); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return;
      throw error;
    }
    await expect(stageParakeetFiles(f.options)).rejects.toThrow('PARAKEET_FILE_INVALID');
    await expect(readdir(path.dirname(f.stageDirectory))).resolves.toEqual([]);

    const staged = await fixture();
    await stageParakeetFiles(staged.options);
    const stagedConfig = path.join(staged.stageDirectory, names[0]);
    await rm(stagedConfig);
    await symlink(source, stagedConfig);
    await expect(stageParakeetFiles({ ...staged.options, check: true }))
      .rejects.toThrow('PARAKEET_FILE_INVALID');
  });

  it('the production wrapper rejects a missing bundle in offline mode under a separate test root', async () => {
    const f = await fixture();
    await expect(prepareParakeetBundle({ check: true, root: f.root, home: path.join(f.root, 'home') }))
      .rejects.toThrow('PARAKEET_BUNDLE_NOT_STAGED');
  });
});
