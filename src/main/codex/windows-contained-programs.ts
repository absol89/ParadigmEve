import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { QualifiedSnapshotBackend, UnsandboxedProgramBackend } from './contained-program-runtime.js';
import { createWindowsSnapshotNode, type ProjectSnapshotBackend } from './windows-program-snapshot.mjs';
import { createUnsandboxedNodeBackend } from './windows-unsandboxed-programs.js';

const executable = 'C:/Program Files/nodejs/node.exe';
const executableIdentity = 'D702DAA815EABBFF763C7D3808E235CF031CF2CA70211B56847BC72F51E240E5';
const GUARD_PROVENANCE_SHA256 = 'fe7cd06ed223c023643b7fb235ea4e596c5c5aa286b605af1b7f4d4f6c1ee245';
const LICENSE_MXC_SHA256 = 'd9a1b1e30d633d5732ea18e3cba9538d293ebc53e1a9e4e96ab739e0c5c4f1cb';
declare const __EVE_WINDOWS_HOST_GUARD_SHA256__: string;
const WXC_EXEC_SHA256 = '99d697f3a29b16432ed6e53b339302acb554cf7750526a9815416e4311bc1bb5';
const PIN_HANDLES_SHA256 = '277496ec94a9af33922f04a231b8ff3b5f650f5e76909dc4da7c1fb25066411f';
const REQUIRED_FILES = [
  ['guard-provenance.json', GUARD_PROVENANCE_SHA256],
  ['LICENSE.mxc.md', LICENSE_MXC_SHA256],
  ['wxc-exec.exe', WXC_EXEC_SHA256],
  ['pin-handles.exe', PIN_HANDLES_SHA256]
] as const;

export type WindowsProgramExecutionInit =
  | { readonly mode: 'contained'; readonly backend: QualifiedSnapshotBackend & Partial<ProjectSnapshotBackend>; readonly host: UnsandboxedProgramBackend | null }
  | {
      readonly mode: 'unsandboxed-available';
      readonly backend: UnsandboxedProgramBackend;
      readonly reason: 'sandbox-absent' | 'sandbox-unsupported';
    }
  | {
      readonly mode: 'unavailable';
      readonly reason: 'unsupported-platform' | 'integrity-failed' | 'runtime-unavailable';
    };

export interface WindowsProgramExecutionOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  release?: string;
  version?: string;
  packaged?: boolean;
  verifyShippedBundle?: (candidate: string) => Promise<'ok' | 'absent' | 'integrity-failed'>;
  verifyPinnedNode?: () => Promise<'ok' | 'missing' | 'integrity-failed'>;
  createSnapshot?: typeof createWindowsSnapshotNode;
  createUnsandboxed?: () => Promise<UnsandboxedProgramBackend>;
}

export function windowsSupportsMxcSandbox(release: string): boolean {
  const [major = 0, minor = 0, build = 0] = release.split('.').map(part => Number.parseInt(part, 10) || 0);
  return major > 10 || (major === 10 && (minor > 0 || build >= 22000));
}

function samePathForPlatform(left: string, right: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

async function verifyRegularFileHash(
  filePath: string,
  expectedSha256: string,
  platform: NodeJS.Platform
): Promise<'ok' | 'missing' | 'integrity-failed'> {
  let st;
  try {
    st = await lstat(filePath);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'integrity-failed';
  }
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) return 'integrity-failed';
  try {
    const real = await realpath(filePath);
    if (!samePathForPlatform(real, path.resolve(filePath), platform)) return 'integrity-failed';
    const digest = createHash('sha256').update(await readFile(real)).digest('hex');
    return digest === expectedSha256.toLowerCase() ? 'ok' : 'integrity-failed';
  } catch {
    return 'integrity-failed';
  }
}

async function defaultVerifyShippedBundle(
  candidate: string,
  platform: NodeJS.Platform
): Promise<'ok' | 'absent' | 'integrity-failed'> {
  let st;
  try {
    st = await lstat(candidate);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'integrity-failed';
  }
  if (!st.isDirectory() || st.isSymbolicLink()) return 'integrity-failed';
  try {
    const real = await realpath(candidate);
    if (!samePathForPlatform(real, path.resolve(candidate), platform)) return 'integrity-failed';
    const listing = await readdir(real);
    for (const [name, expected] of REQUIRED_FILES) {
      if (!listing.includes(name)) return 'integrity-failed';
      if (await verifyRegularFileHash(path.join(real, name), expected, platform) !== 'ok') {
        return 'integrity-failed';
      }
    }
    return 'ok';
  } catch {
    return 'integrity-failed';
  }
}

function probeErrorIndicatesUnsupported(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message === 'MXC capability probe refused' || message === 'Policy-aware MXC capabilities do not match';
}

export async function initializeWindowsProgramExecution(
  resources: string,
  userData: string,
  options: WindowsProgramExecutionOptions = {}
): Promise<WindowsProgramExecutionInit> {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return { mode: 'unavailable', reason: 'unsupported-platform' };

  const arch = options.arch ?? process.arch;
  const release = options.release ?? os.release();
  const versionName = options.version ?? os.version();
  const packaged = options.packaged ?? true;
  const createSnapshot = options.createSnapshot ?? createWindowsSnapshotNode;
  const createUnsandboxed = options.createUnsandboxed ?? (async () => {
    const guardSha = typeof __EVE_WINDOWS_HOST_GUARD_SHA256__ === 'string' ? __EVE_WINDOWS_HOST_GUARD_SHA256__ : '';
    const guard = path.join(resources, 'windows-host-programs', 'host-job-guard.exe');
    if (!packaged || arch !== 'x64' || !/^[a-f0-9]{64}$/.test(guardSha) ||
        await verifyRegularFileHash(guard, guardSha, platform) !== 'ok' ||
        await verifyRegularFileHash(executable, executableIdentity, platform) !== 'ok') {
      throw new Error('Windows host program runner is not qualified');
    }
    return createUnsandboxedNodeBackend({ executable: path.normalize(executable), executableSha256: executableIdentity, supervisor: { path: guard, sha256: guardSha } });
  });

  const fallback = async (reason: 'sandbox-absent' | 'sandbox-unsupported'): Promise<WindowsProgramExecutionInit> => {
    const version = /^10\.0\.(\d{5,})(?:\.\d+)?$/.exec(release);
    const build = version ? Number(version[1]) : 0;
    if (build < 10240 || build >= 22000 || !/^Windows 10(?:\s|$)/i.test(versionName)) {
      return { mode: 'unavailable', reason: 'runtime-unavailable' };
    }
    try {
      const backend = await createUnsandboxed();
      return { mode: 'unsandboxed-available', backend, reason };
    } catch {
      return { mode: 'unavailable', reason: 'runtime-unavailable' };
    }
  };

  if (!packaged) return fallback('sandbox-absent');

  const candidate = path.join(resources, 'contained-programs');
  const bundle = options.verifyShippedBundle
    ? await options.verifyShippedBundle(candidate)
    : await defaultVerifyShippedBundle(candidate, platform);
  if (bundle === 'integrity-failed') return { mode: 'unavailable', reason: 'integrity-failed' };
  if (bundle === 'absent') return fallback('sandbox-absent');

  if (arch !== 'x64' || !windowsSupportsMxcSandbox(release)) {
    return fallback('sandbox-unsupported');
  }

  const nodeStatus = options.verifyPinnedNode
    ? await options.verifyPinnedNode()
    : await verifyRegularFileHash(executable, executableIdentity, platform);
  if (nodeStatus === 'integrity-failed') return { mode: 'unavailable', reason: 'integrity-failed' };
  if (nodeStatus === 'missing') return fallback('sandbox-absent');

  try {
    const canonicalData = await realpath(userData);
    const expected = path.join(canonicalData, 'contained-program-staging');
    await mkdir(expected, { recursive: true });
    const stageBase = await realpath(expected);
    if (path.relative(expected, stageBase) !== '') return { mode: 'unavailable', reason: 'integrity-failed' };
    const native = await createSnapshot({ stageBase, trustedToolDirectory: candidate });
    const probe = await mkdtemp(path.join(stageBase, 'eve-readiness-'));
    if (path.dirname(probe) !== stageBase) return { mode: 'unavailable', reason: 'integrity-failed' };
    try {
      const cwd = path.join(probe, 'input');
      await mkdir(cwd);
      await writeFile(path.join(cwd, 'probe.cjs'), 'process.stdout.write("paradigmeve-contained-ready");', { flag: 'wx' });
      const signal = AbortSignal.timeout(35_000);
      const { binding } = await native.prepare({ approvedRoot: probe, cwd, files: ['probe.cjs'], argv: ['probe.cjs'], signal });
      try {
        const result = await native.dispatch(binding, { signal, beforeLaunch: async () => !signal.aborted });
        if (result.exitCode !== 0 || result.stdout !== 'paradigmeve-contained-ready' || result.originalWrites !== false) {
          return { mode: 'unavailable', reason: 'integrity-failed' };
        }
      } finally {
        await native.discard(binding);
      }
    } finally {
      if (path.dirname(await realpath(probe)) === stageBase && path.basename(probe).startsWith('eve-readiness-')) {
        await rm(probe, { recursive: true, force: true });
      }
    }
    return {
      mode: 'contained',
      host: await createUnsandboxed().catch(() => null),
      backend: Object.freeze({ ...native, executable, executableIdentity, policyFingerprint: 'mxc-1.3.0-psec-offline-node-snapshot-v1' })
    };
  } catch (error) {
    if (probeErrorIndicatesUnsupported(error)) return fallback('sandbox-unsupported');
    return { mode: 'unavailable', reason: 'integrity-failed' };
  }
}

export async function initializeWindowsContainedPrograms(resources: string, userData: string): Promise<QualifiedSnapshotBackend | null> {
  const result = await initializeWindowsProgramExecution(resources, userData, { packaged: true });
  return result.mode === 'contained' ? result.backend : null;
}
