import { chmod, copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { GeminiAuthMode } from '../shared/session.js';
import {
  antigravityGeminiSettings,
  describeAntigravityAcpLaunch,
  describeAntigravityOAuthLoginLaunch,
  type AntigravityAcpLaunchDescription,
  type AntigravityAcpPurpose
} from './antigravity-acp-policy.js';
import { antigravityExecutableName } from './antigravity-cli-integrity.js';
import { isContained } from './sandbox.js';

export interface StagedAntigravityRun {
  workDir: string;
  launch: AntigravityAcpLaunchDescription;
  remove(): Promise<void>;
}

async function prepareProfileDirectories(profileRoot: string, purpose: AntigravityAcpPurpose, authMode: GeminiAuthMode): Promise<void> {
  const settingsDirectory = path.join(profileRoot, '.gemini', 'antigravity-cli');
  for (const directory of [
    settingsDirectory,
    path.join(profileRoot, 'Temp'),
    path.join(profileRoot, 'AppData', 'Roaming'),
    path.join(profileRoot, 'AppData', 'Local')
  ]) {
    await mkdir(directory, { recursive: true });
  }
  await writeFile(
    path.join(settingsDirectory, 'settings.json'),
    JSON.stringify(antigravityGeminiSettings(purpose, authMode)) + '\n',
    { mode: 0o600 }
  );
}

export async function stageAntigravityRun(input: {
  purpose: AntigravityAcpPurpose;
  cli: string;
  projectReal: string | null;
  authMode?: GeminiAuthMode;
  oauthProfileRoot?: string;
  verifyCli(executable: string): Promise<string>;
  apiKey(): Promise<string>;
  signal: AbortSignal;
}): Promise<StagedAntigravityRun> {
  const authMode: GeminiAuthMode = input.authMode ?? 'gemini-api-key';
  const expectedCliHash = await input.verifyCli(input.cli);
  if (input.signal.aborted) throw new Error('ANTIGRAVITY_ABORTED');
  const workDir = await realpath(await mkdtemp(path.join(tmpdir(), 'paradigmeve-acp-')));
  const remove = () => rm(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  try {
    if (input.projectReal && (isContained(input.projectReal, workDir) || isContained(workDir, input.projectReal))) {
      throw new Error('ANTIGRAVITY_PROFILE_INSIDE_PROJECT');
    }
    const stagedCli = path.join(workDir, antigravityExecutableName());
    await copyFile(input.cli, stagedCli);
    if (process.platform !== 'win32') await chmod(stagedCli, 0o755);
    if (await input.verifyCli(stagedCli) !== expectedCliHash) {
      throw new Error('ANTIGRAVITY_CLI_CHANGED_DURING_VERIFICATION');
    }
    const purpose = input.projectReal ? input.purpose : input.purpose === 'orchestrator' ? 'orchestrator' : 'delegated-worker';
    const cwd = input.projectReal ?? path.join(workDir, 'workspace');
    if (!input.projectReal) await mkdir(cwd, { recursive: true });
    let profileRoot: string;
    if (authMode === 'oauth-personal') {
      if (!input.oauthProfileRoot || !path.isAbsolute(input.oauthProfileRoot)) {
        throw new Error('ANTIGRAVITY_ABSOLUTE_PATHS_REQUIRED');
      }
      await mkdir(input.oauthProfileRoot, { recursive: true });
      profileRoot = await realpath(input.oauthProfileRoot);
      if (isContained(cwd, profileRoot) || isContained(profileRoot, cwd)) {
        throw new Error('ANTIGRAVITY_PROFILE_INSIDE_PROJECT');
      }
      await prepareProfileDirectories(profileRoot, purpose, 'oauth-personal');
      if (input.signal.aborted) throw new Error('ANTIGRAVITY_ABORTED');
      const launch = describeAntigravityAcpLaunch({
        purpose, executable: stagedCli, cwd, profileRoot,
        auth: { method: 'oauth-personal' },
        baseEnvironment: process.env
      });
      return { workDir, launch, remove };
    }
    profileRoot = path.join(workDir, 'profile');
    await prepareProfileDirectories(profileRoot, purpose, 'gemini-api-key');
    const apiKey = await input.apiKey();
    if (!apiKey) throw new Error('ANTIGRAVITY_EXPLICIT_API_KEY_REQUIRED');
    if (input.signal.aborted) throw new Error('ANTIGRAVITY_ABORTED');
    const launch = describeAntigravityAcpLaunch({
      purpose, executable: stagedCli, cwd, profileRoot,
      auth: { method: 'gemini-api-key', apiKey },
      baseEnvironment: process.env
    });
    return { workDir, launch, remove };
  } catch (error) {
    await remove().catch(() => undefined);
    throw error;
  }
}

export async function stageAntigravityOAuthLogin(input: {
  cli: string;
  oauthProfileRoot: string;
  verifyCli(executable: string): Promise<string>;
  signal: AbortSignal;
}): Promise<StagedAntigravityRun> {
  const expectedCliHash = await input.verifyCli(input.cli);
  if (input.signal.aborted) throw new Error('ANTIGRAVITY_ABORTED');
  const workDir = await realpath(await mkdtemp(path.join(tmpdir(), 'paradigmeve-acp-login-')));
  const remove = () => rm(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  try {
    const stagedCli = path.join(workDir, antigravityExecutableName());
    await copyFile(input.cli, stagedCli);
    if (process.platform !== 'win32') await chmod(stagedCli, 0o755);
    if (await input.verifyCli(stagedCli) !== expectedCliHash) {
      throw new Error('ANTIGRAVITY_CLI_CHANGED_DURING_VERIFICATION');
    }
    const cwd = path.join(workDir, 'workspace');
    await mkdir(cwd, { recursive: true });
    await mkdir(input.oauthProfileRoot, { recursive: true });
    const profileRoot = await realpath(input.oauthProfileRoot);
    await prepareProfileDirectories(profileRoot, 'orchestrator', 'oauth-personal');
    if (input.signal.aborted) throw new Error('ANTIGRAVITY_ABORTED');
    const launch = describeAntigravityOAuthLoginLaunch({
      executable: stagedCli,
      cwd,
      profileRoot,
      baseEnvironment: process.env
    });
    return { workDir, launch, remove };
  } catch (error) {
    await remove().catch(() => undefined);
    throw error;
  }
}
