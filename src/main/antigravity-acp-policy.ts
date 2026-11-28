import path from 'node:path';
import { isContained } from './sandbox.js';

/**
 * `delegated-worker`: the original text-only pilot; cwd is an empty folder beside the profile.
 * `project-worker`: a native coding worker; cwd is the grant's canonical approved project and
 * the profile lives elsewhere (spec A-03).
 * `orchestrator`: an Eve chat turn answered by Gemini; same cwd rules as `project-worker`.
 */
export type AntigravityAcpPurpose = 'delegated-worker' | 'project-worker' | 'orchestrator';

export interface AntigravityAcpLaunchInput {
  purpose: AntigravityAcpPurpose;
  executable: string;
  cwd: string;
  profileRoot: string;
  auth: { method: 'gemini-api-key'; apiKey: string };
  baseEnvironment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export interface AntigravityAcpLaunchDescription {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  shell: false;
  /** Proof id of the OS containment wrapper prepended to the command, when one is active. */
  containment?: string;
}

const CHILD_ENVIRONMENT_KEYS = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'LANG', 'LC_ALL'
]);

/**
 * Provider settings written to the disposable profile. Coding sessions use the ACP `default`
 * mode, which asks before every edit and command so Eve decides each one; the text-only pilot
 * keeps `plan`. `accept-edits` is never written.
 */
export function antigravityGeminiSettings(purpose: AntigravityAcpPurpose = 'delegated-worker') {
  return {
    modelProvider: 'gemini',
    auth: { type: 'gemini-api-key' },
    agentMode: purpose === 'delegated-worker' ? 'plan' : 'default',
    toolPermission: 'strict',
    allowNonWorkspaceAccess: false,
    enableTerminalSandbox: true
  } as const;
}

export function describeAntigravityAcpLaunch(input: AntigravityAcpLaunchInput): AntigravityAcpLaunchDescription {
  if (!['delegated-worker', 'project-worker', 'orchestrator'].includes(input.purpose)) {
    throw new Error('ANTIGRAVITY_EXECUTION_PURPOSE_UNRECOGNIZED');
  }
  if (input.auth?.method !== 'gemini-api-key') {
    throw new Error('ANTIGRAVITY_API_KEY_AUTH_ONLY');
  }
  if (!input.auth.apiKey?.trim()) {
    throw new Error('ANTIGRAVITY_EXPLICIT_API_KEY_REQUIRED');
  }
  if (![input.executable, input.cwd, input.profileRoot].every(p => typeof p === 'string' && path.isAbsolute(p))) {
    throw new Error('ANTIGRAVITY_ABSOLUTE_PATHS_REQUIRED');
  }
  if (input.purpose === 'delegated-worker') {
    if (path.dirname(input.cwd) !== path.dirname(input.profileRoot)) {
      throw new Error('ANTIGRAVITY_DISPOSABLE_PROFILE_BOUNDARY_REQUIRED');
    }
  } else if (isContained(input.cwd, input.profileRoot) || isContained(input.profileRoot, input.cwd) ||
             isContained(input.cwd, input.executable)) {
    // Provider state, the key-bearing profile and the staged CLI never live in the user's project.
    throw new Error('ANTIGRAVITY_PROFILE_INSIDE_PROJECT');
  }

  const platform = input.platform ?? process.platform;
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(input.baseEnvironment ?? process.env)) {
    if (value !== undefined && CHILD_ENVIRONMENT_KEYS.has(name.toUpperCase())) env[name] = value;
  }
  env.HOME = input.profileRoot;
  env.USERPROFILE = input.profileRoot;
  env.APPDATA = path.join(input.profileRoot, 'AppData', 'Roaming');
  env.LOCALAPPDATA = path.join(input.profileRoot, 'AppData', 'Local');
  env.TEMP = path.join(input.profileRoot, 'Temp');
  env.TMP = env.TEMP;
  if (platform !== 'win32') {
    env.TMPDIR = env.TEMP;
    env.XDG_CONFIG_HOME = path.join(input.profileRoot, '.config');
    env.XDG_CACHE_HOME = path.join(input.profileRoot, '.cache');
    env.XDG_DATA_HOME = path.join(input.profileRoot, '.local', 'share');
  }
  env.GEMINI_API_KEY = input.auth.apiKey;

  return {
    command: input.executable,
    args: ['acp', '--sandbox', '--disable-telemetry'],
    cwd: input.cwd,
    env,
    shell: false
  };
}
