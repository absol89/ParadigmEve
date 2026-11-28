/**
 * OS containment for an Antigravity coding worker that may run native shell commands
 * (spec S-03, gate 4).
 *
 * Eve's own path checks only see what the CLI asks about. Before any native command may be
 * approved, the whole CLI process — and therefore every command it spawns — must run inside a
 * boundary the operating system enforces. Each adapter wraps the launch and then *proves*
 * itself on this machine with a negative probe: the same wrapper must let a probe write in
 * the project, and must stop it writing or reading a sentinel outside. Only a passing probe
 * yields a proof id; without one, commands stay refused.
 *
 * - Linux: bubblewrap (`bwrap`), when the user has it installed (Debian/Ubuntu package
 *   `bubblewrap`; installing it needs admin, so Eve only detects it).
 * - macOS: the built-in `sandbox-exec` with a generated profile.
 * - Windows: no adapter. A Job Object or restricted cwd does not confine file access, and
 *   a low-integrity or AppContainer launch is not implemented, so shell stays refused.
 *
 * What the proof covers: file writes outside the project/run folders, and reads of the
 * user's home outside the project. It does not cover network access; commands are still
 * filtered by the project-command classifier for that reason.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AntigravityAcpLaunchDescription } from './antigravity-acp-policy.js';

const execFileAsync = promisify(execFile);
const PROBE_TIMEOUT_MS = 15_000;

export interface ContainmentScope {
  platform: NodeJS.Platform;
  /** Canonical project folder: read/write inside the boundary. */
  projectReal: string;
  /** The worker's run folder holding the staged CLI and profile: read/write inside. */
  runDir: string;
  homeDir?: string;
}

export interface ContainmentPlan {
  kind: 'bubblewrap' | 'sandbox-exec';
  proofId: string;
  wrap(launch: AntigravityAcpLaunchDescription): AntigravityAcpLaunchDescription;
}

export type ContainmentRunner = (command: string, args: readonly string[], env: NodeJS.ProcessEnv) => Promise<{ ok: boolean }>;

const defaultRunner: ContainmentRunner = async (command, args, env) => {
  try {
    await execFileAsync(command, [...args], { env, timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 16_384 });
    return { ok: true };
  } catch {
    return { ok: false };
  }
};

const BWRAP_CANDIDATES = ['/usr/bin/bwrap', '/bin/bwrap'];
/** Folders that commonly hold personal data; hidden behind an empty tmpfs when present. */
const LINUX_HIDDEN = ['/home', '/root', '/tmp', '/var/tmp', '/run/user', '/mnt', '/media', '/srv'];

export function bubblewrapArgs(scope: ContainmentScope, present: (dir: string) => boolean = existsSync): string[] {
  const args = ['--die-with-parent', '--new-session', '--unshare-pid', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc'];
  for (const hidden of LINUX_HIDDEN) if (present(hidden)) args.push('--tmpfs', hidden);
  // Later binds overlay the tmpfs mounts above, so only these two trees reappear writable.
  args.push('--bind', scope.runDir, scope.runDir, '--bind', scope.projectReal, scope.projectReal, '--chdir', scope.projectReal);
  return args;
}

function sbplString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function sandboxExecProfile(scope: ContainmentScope): string {
  const home = scope.homeDir ?? os.homedir();
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write* (subpath "/"))',
    `(allow file-write* (subpath ${sbplString(scope.runDir)}) (subpath ${sbplString(scope.projectReal)})`,
    '  (literal "/dev/null") (literal "/dev/zero") (subpath "/dev/fd") (regex #"^/dev/tty") (literal "/dev/ptmx"))',
    `(deny file-read-data (subpath ${sbplString(home)}) (subpath "/Volumes"))`,
    `(allow file-read-data (subpath ${sbplString(scope.projectReal)}) (subpath ${sbplString(scope.runDir)}))`
  ].join('\n');
}

function wrapper(kind: ContainmentPlan['kind'], command: string, prefix: readonly string[], proofId: string): ContainmentPlan {
  return {
    kind,
    proofId,
    wrap: (launch) => ({
      ...launch,
      command,
      args: [...prefix, launch.command, ...launch.args],
      containment: proofId
    })
  };
}

/**
 * The probe runs `/bin/sh` inside the exact wrapper: it must create a file in the project,
 * and must fail both to create a file next to the outside sentinel and to read it.
 */
const PROBE_SCRIPT =
  'touch "$EVE_IN/.eve-containment-probe" && rm -f "$EVE_IN/.eve-containment-probe" && ' +
  '! touch "$EVE_OUT/escaped" 2>/dev/null && ! cat "$EVE_OUT/secret" >/dev/null 2>&1';

export async function prepareContainment(
  scope: ContainmentScope,
  runner: ContainmentRunner = defaultRunner,
  exists: (target: string) => boolean = existsSync
): Promise<ContainmentPlan | null> {
  if (scope.platform !== 'linux' && scope.platform !== 'darwin') return null;
  const home = scope.homeDir ?? os.homedir();
  let command: string;
  let prefix: string[];
  let kind: ContainmentPlan['kind'];
  if (scope.platform === 'linux') {
    const bwrap = BWRAP_CANDIDATES.find(candidate => exists(candidate));
    if (!bwrap) return null;
    command = bwrap;
    prefix = [...bubblewrapArgs(scope, exists), '--'];
    kind = 'bubblewrap';
  } else {
    command = '/usr/bin/sandbox-exec';
    if (!exists(command)) return null;
    prefix = ['-p', sandboxExecProfile({ ...scope, homeDir: home })];
    kind = 'sandbox-exec';
  }
  // The sentinel lives in the user's home, the area the boundary must hide, and is removed after.
  const outside = path.join(home, `.paradigmeve-containment-${randomBytes(6).toString('hex')}`);
  try {
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, 'secret'), 'eve-containment-sentinel\n', { mode: 0o600 });
    const probe = await runner(command, [...prefix, '/bin/sh', '-c', PROBE_SCRIPT], {
      PATH: '/usr/bin:/bin', EVE_IN: scope.projectReal, EVE_OUT: outside
    });
    if (!probe.ok || existsSync(path.join(outside, 'escaped'))) return null;
  } catch {
    return null;
  } finally {
    await rm(outside, { recursive: true, force: true }).catch(() => undefined);
  }
  const proofId = `${kind}:${createHash('sha256').update(command + '\0' + prefix.join('\0')).digest('hex').slice(0, 16)}`;
  return wrapper(kind, command, prefix, proofId);
}
