import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { QualifiedSnapshotBackend } from './contained-program-runtime.js';
import { createWindowsSnapshotNode } from './windows-program-snapshot.mjs';

const executable = 'C:/Program Files/nodejs/node.exe';
const executableIdentity = 'D702DAA815EABBFF763C7D3808E235CF031CF2CA70211B56847BC72F51E240E5';

export async function initializeWindowsContainedPrograms(resources: string, userData: string): Promise<QualifiedSnapshotBackend | null> {
  if (process.platform !== 'win32' || process.arch !== 'x64') return null;
  try {
    const candidate = path.join(resources, 'contained-programs');
    const listing = await readdir(candidate);
    if (!listing.includes('pin-handles.exe') || !listing.includes('wxc-exec.exe') ||
        !listing.includes('guard-provenance.json') || !listing.includes('LICENSE.mxc.md')) return null;
    const hash = async (name: string) => createHash('sha256').update(await readFile(path.join(candidate, name))).digest('hex');
    if (await hash('guard-provenance.json') !== 'fe7cd06ed223c023643b7fb235ea4e596c5c5aa286b605af1b7f4d4f6c1ee245' ||
        await hash('LICENSE.mxc.md') !== 'd9a1b1e30d633d5732ea18e3cba9538d293ebc53e1a9e4e96ab739e0c5c4f1cb') return null;
    const canonicalData = await realpath(userData);
    const expected = path.join(canonicalData, 'contained-program-staging');
    await mkdir(expected, { recursive: true });
    const stageBase = await realpath(expected);
    if (path.relative(expected, stageBase) !== '') return null;
    const native = await createWindowsSnapshotNode({ stageBase, trustedToolDirectory: candidate });
    const probe = await mkdtemp(path.join(stageBase, 'eve-readiness-'));
    if (path.dirname(probe) !== stageBase) return null;
    try {
      const cwd = path.join(probe, 'input');
      await mkdir(cwd);
      await writeFile(path.join(cwd, 'probe.cjs'), 'process.stdout.write("paradigmeve-contained-ready");', { flag: 'wx' });
      const signal = AbortSignal.timeout(35_000);
      const { binding } = await native.prepare({ approvedRoot: probe, cwd, files: ['probe.cjs'], argv: ['probe.cjs'], signal });
      try {
        const result = await native.dispatch(binding, { signal, beforeLaunch: async () => !signal.aborted });
        if (result.exitCode !== 0 || result.stdout !== 'paradigmeve-contained-ready' || result.originalWrites !== false) return null;
      } finally {
        await native.discard(binding);
      }
    } finally {
      if (path.dirname(await realpath(probe)) === stageBase && path.basename(probe).startsWith('eve-readiness-')) {
        await rm(probe, { recursive: true, force: true });
      }
    }
    return Object.freeze({ ...native, executable, executableIdentity, policyFingerprint: 'mxc-1.3.0-psec-offline-node-snapshot-v1' });
  } catch {
    return null;
  }
}
