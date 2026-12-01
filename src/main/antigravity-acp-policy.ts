import path from 'node:path';
import type { GeminiAuthMode } from '../shared/session.js';
import { isContained } from './sandbox.js';

export type AntigravityAcpPurpose = 'delegated-worker' | 'project-worker' | 'orchestrator';
export type AntigravityAcpAuth =
  | { method: 'gemini-api-key'; apiKey: string }
  | { method: 'oauth-personal' };

export interface AntigravityAcpLaunchInput {
  purpose: AntigravityAcpPurpose;
  executable: string;
  cwd: string;
  profileRoot: string;
  auth: AntigravityAcpAuth;
  baseEnvironment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export interface AntigravityAcpLaunchDescription {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  shell: false;
  containment?: string;
}

const CHILD_ENVIRONMENT_KEYS = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'LANG', 'LC_ALL'
]);

export function antigravityOAuthProfileRoot(userDataDir: string): string {
  return path.join(userDataDir, 'antigravity-oauth-profile');
}

export function antigravityGeminiSettings(
  purpose: AntigravityAcpPurpose = 'delegated-worker',
  authMethod: GeminiAuthMode = 'gemini-api-key'
) {
  return {
    modelProvider: 'gemini',
    auth: { type: authMethod },
    agentMode: purpose === 'delegated-worker' ? 'plan' : 'default',
    toolPermission: 'strict',
    allowNonWorkspaceAccess: false,
    enableTerminalSandbox: true
  } as const;
}

function buildChildEnv(
  profileRoot: string,
  baseEnvironment: NodeJS.ProcessEnv | undefined,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(baseEnvironment ?? process.env)) {
    if (value !== undefined && CHILD_ENVIRONMENT_KEYS.has(name.toUpperCase())) env[name] = value;
  }
  env.HOME = profileRoot;
  env.USERPROFILE = profileRoot;
  env.APPDATA = path.join(profileRoot, 'AppData', 'Roaming');
  env.LOCALAPPDATA = path.join(profileRoot, 'AppData', 'Local');
  env.TEMP = path.join(profileRoot, 'Temp');
  env.TMP = env.TEMP;
  if (platform !== 'win32') {
    env.TMPDIR = env.TEMP;
    env.XDG_CONFIG_HOME = path.join(profileRoot, '.config');
    env.XDG_CACHE_HOME = path.join(profileRoot, '.cache');
    env.XDG_DATA_HOME = path.join(profileRoot, '.local', 'share');
  }
  return env;
}

export function describeAntigravityAcpLaunch(input: AntigravityAcpLaunchInput): AntigravityAcpLaunchDescription {
  if (!['delegated-worker', 'project-worker', 'orchestrator'].includes(input.purpose)) {
    throw new Error('ANTIGRAVITY_EXECUTION_PURPOSE_UNRECOGNIZED');
  }
  if (input.auth?.method !== 'gemini-api-key' && input.auth?.method !== 'oauth-personal') {
    throw new Error('ANTIGRAVITY_API_KEY_AUTH_ONLY');
  }
  if (input.auth.method === 'oauth-personal' && input.purpose !== 'orchestrator') {
    throw new Error('ANTIGRAVITY_API_KEY_AUTH_ONLY');
  }
  if (input.auth.method === 'gemini-api-key' && !input.auth.apiKey?.trim()) {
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
    throw new Error('ANTIGRAVITY_PROFILE_INSIDE_PROJECT');
  }

  const platform = input.platform ?? process.platform;
  const env = buildChildEnv(input.profileRoot, input.baseEnvironment, platform);
  if (input.auth.method === 'gemini-api-key') {
    env.GEMINI_API_KEY = input.auth.apiKey;
  }

  return {
    command: input.executable,
    args: ['acp', '--sandbox', '--disable-telemetry'],
    cwd: input.cwd,
    env,
    shell: false
  };
}

export function describeAntigravityOAuthLoginLaunch(input: {
  executable: string;
  cwd: string;
  profileRoot: string;
  baseEnvironment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}): AntigravityAcpLaunchDescription {
  if (![input.executable, input.cwd, input.profileRoot].every(p => typeof p === 'string' && path.isAbsolute(p))) {
    throw new Error('ANTIGRAVITY_ABSOLUTE_PATHS_REQUIRED');
  }
  if (isContained(input.cwd, input.profileRoot) || isContained(input.profileRoot, input.cwd) ||
      isContained(input.cwd, input.executable)) {
    throw new Error('ANTIGRAVITY_PROFILE_INSIDE_PROJECT');
  }
  const platform = input.platform ?? process.platform;
  const env = buildChildEnv(input.profileRoot, input.baseEnvironment, platform);
  return {
    command: input.executable,
    args: ['acp', '--login'],
    cwd: input.cwd,
    env,
    shell: false
  };
}
