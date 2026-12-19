import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { initializeWindowsContainedPrograms } from '../src/main/codex/windows-contained-programs.js';

const fixture = process.env.EVE_VERIFY_MXC_PACKAGING;
it.runIf(process.platform === 'win32' && Boolean(fixture))('only advertises Run programs after the pinned Windows package probe succeeds', async () => {
  const parent = await realpath(await mkdtemp(path.join(tmpdir(), 'eve-mxc-packaged-readiness-')));
  try {
    const resources = path.join(parent, 'resources');
    const target = path.join(resources, 'contained-programs');
    const userData = path.join(parent, 'data');
    await mkdir(target, { recursive: true });
    await mkdir(userData);
    expect(await initializeWindowsContainedPrograms(resources, userData)).toBeNull();
    for (const name of ['pin-handles.exe', 'wxc-exec.exe', 'guard-provenance.json', 'LICENSE.mxc.md']) {
      await copyFile(path.join(fixture!, name), path.join(target, name));
    }
    const backend = await initializeWindowsContainedPrograms(resources, userData);
    expect(backend?.policyFingerprint).toBe('mxc-1.3.0-psec-offline-node-snapshot-v1');
    await writeFile(path.join(target, 'guard-provenance.json'), '{}');
    expect(await initializeWindowsContainedPrograms(resources, userData)).toBeNull();
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}, 65_000);
