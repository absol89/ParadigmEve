import { describe, expect, it } from 'vitest';
import path from 'node:path';
import {
  antigravityGeminiSettings,
  describeAntigravityAcpLaunch,
  type AntigravityAcpLaunchInput
} from '../src/main/antigravity-acp-policy.js';

const root = path.resolve('Private', 'Disposable');
const executable = path.resolve('Programs', 'Antigravity', process.platform === 'win32' ? 'agy.exe' : 'agy');
const cwd = path.join(root, 'workspace');
const profileRoot = path.join(root, 'profile');

function input(extra: Partial<AntigravityAcpLaunchInput> = {}): AntigravityAcpLaunchInput {
  return {
    purpose: 'delegated-worker', executable, cwd, profileRoot,
    auth: { method: 'gemini-api-key', apiKey: 'explicit-test-key' },
    baseEnvironment: { PATH: 'test', SystemRoot: 'C:\Windows' },
    ...extra
  };
}

describe('Antigravity ACP launch isolation policy', () => {
  it('rejects consumer OAuth and Cloud credentials, even if a caller claims to be human', () => {
    for (const auth of [
      { method: 'oauth-personal' },
      { method: 'agent-platform', projectId: 'some-project', location: 'global' },
      { method: 'oauth-business' }
    ]) {
      expect(() => describeAntigravityAcpLaunch(input({
        auth: auth as AntigravityAcpLaunchInput['auth']
      }))).toThrow('ANTIGRAVITY_API_KEY_AUTH_ONLY');
    }
    expect(() => describeAntigravityAcpLaunch(input({
      purpose: 'direct-human-session' as 'delegated-worker'
    }))).toThrow('ANTIGRAVITY_EXECUTION_PURPOSE_UNRECOGNIZED');
  });

  it('requires an explicit Gemini key', () => {
    expect(() => describeAntigravityAcpLaunch(input({
      auth: { method: 'gemini-api-key', apiKey: '   ' }
    }))).toThrow('ANTIGRAVITY_EXPLICIT_API_KEY_REQUIRED');
  });

  it('removes ambient credentials, proxy overrides and account-profile paths', () => {
    const inherited = {
      PATH: 'test', GEMINI_API_KEY: 'wrong-key', GOOGLE_API_KEY: 'ambient-key',
      ANTIGRAVITY_OAUTH_TOKEN: 'ambient-oauth', OPENAI_API_KEY: 'ambient-other',
      HOME: 'C:\SignedIn', USERPROFILE: 'C:\SignedIn', APPDATA: 'C:\SignedIn\AppData',
      LOCALAPPDATA: 'C:\SignedIn\AppData\Local', HTTPS_PROXY: 'https://proxy.invalid',
      GOOGLE_GEMINI_BASE_URL: 'https://wrong-endpoint.invalid',
      AGY_ADC_AUTH: 'true', GOOGLE_APPLICATION_CREDENTIALS: 'C:\Private\adc.json'
    };
    const launch = describeAntigravityAcpLaunch(input({ baseEnvironment: inherited, platform: 'win32' }));
    expect(launch.env).toEqual({
      PATH: 'test', HOME: profileRoot, USERPROFILE: profileRoot,
      APPDATA: path.join(profileRoot, 'AppData', 'Roaming'),
      LOCALAPPDATA: path.join(profileRoot, 'AppData', 'Local'),
      TEMP: path.join(profileRoot, 'Temp'), TMP: path.join(profileRoot, 'Temp'),
      GEMINI_API_KEY: 'explicit-test-key'
    });
    expect(launch.args).toEqual(['acp', '--sandbox', '--disable-telemetry']);
    expect(launch.shell).toBe(false);
    expect(inherited.GEMINI_API_KEY).toBe('wrong-key');
  });

  it('writes the documented Gemini provider mode as well as ACP key authentication', () => {
    // Coding sessions use the asking mode so Eve decides every edit and command; never accept-edits.
    expect(antigravityGeminiSettings('project-worker').agentMode).toBe('default');
    expect(antigravityGeminiSettings('orchestrator').agentMode).toBe('default');
    expect(antigravityGeminiSettings()).toEqual({
      modelProvider: 'gemini',
      auth: { type: 'gemini-api-key' },
      agentMode: 'plan',
      toolPermission: 'strict',
      allowNonWorkspaceAccess: false,
      enableTerminalSandbox: true
    });
  });

  it('rejects relative executable, workspace and profile paths', () => {
    for (const extra of [
      { executable: 'agy.exe' },
      { cwd: '.' },
      { profileRoot: 'relative-profile' }
    ]) {
      expect(() => describeAntigravityAcpLaunch(input(extra)))
        .toThrow('ANTIGRAVITY_ABSOLUTE_PATHS_REQUIRED');
    }
  });

  it('requires workspace and profile to share the disposable run root', () => {
    expect(() => describeAntigravityAcpLaunch(input({
      profileRoot: path.resolve('Another', 'Profile')
    }))).toThrow('ANTIGRAVITY_DISPOSABLE_PROFILE_BOUNDARY_REQUIRED');
  });

  it('fails closed for unknown execution purpose or authentication mode at runtime', () => {
    expect(() => describeAntigravityAcpLaunch(input({
      purpose: 'background-script' as 'delegated-worker'
    }))).toThrow('ANTIGRAVITY_EXECUTION_PURPOSE_UNRECOGNIZED');
    expect(() => describeAntigravityAcpLaunch(input({
      auth: { method: 'undocumented-oauth' } as unknown as AntigravityAcpLaunchInput['auth']
    }))).toThrow('ANTIGRAVITY_API_KEY_AUTH_ONLY');
  });

  it('keeps the profile, key and staged CLI outside a project working directory', () => {
    const project = path.resolve('Approved', 'repo');
    const profile = path.resolve('Private', 'run', 'profile');
    expect(describeAntigravityAcpLaunch(input({ purpose: 'project-worker', cwd: project, profileRoot: profile })).cwd).toBe(project);
    expect(() => describeAntigravityAcpLaunch(input({ purpose: 'project-worker', cwd: project, profileRoot: path.join(project, '.profile') })))
      .toThrow('ANTIGRAVITY_PROFILE_INSIDE_PROJECT');
    expect(() => describeAntigravityAcpLaunch(input({ purpose: 'project-worker', cwd: path.dirname(profile), profileRoot: profile })))
      .toThrow('ANTIGRAVITY_PROFILE_INSIDE_PROJECT');
    expect(() => describeAntigravityAcpLaunch(input({
      purpose: 'project-worker', cwd: project, profileRoot: profile, executable: path.join(project, 'agy.exe')
    }))).toThrow('ANTIGRAVITY_PROFILE_INSIDE_PROJECT');
  });

  it('points POSIX config and temp folders at the disposable profile too', () => {
    const launch = describeAntigravityAcpLaunch(input({ platform: 'linux', baseEnvironment: { PATH: '/usr/bin', XDG_CONFIG_HOME: '/home/me/.config' } }));
    expect(launch.env.XDG_CONFIG_HOME).toBe(path.join(profileRoot, '.config'));
    expect(launch.env.TMPDIR).toBe(path.join(profileRoot, 'Temp'));
  });
});
