/**
 * One disposable Antigravity run folder: the verified, staged CLI and a private profile that
 * holds the Gemini key's environment, kept outside any project (spec A-01–A-03). Shared by the
 * coding worker and the Gemini chat orchestrator so both launch the CLI the same way.
 */
import { chmod, copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { antigravityGeminiSettings, describeAntigravityAcpLaunch, type AntigravityAcpLaunchDescription, type AntigravityAcpPurpose } from './antigravity-acp-policy.js';
import { antigravityExecutableName } from './antigravity-cli-integrity.js';
import { isContained } from './sandbox.js';

export interface StagedAntigravityRun {
  workDir: string;
  launch: AntigravityAcpLaunchDescription;
  remove(): Promise<void>;
}

export async function stageAntigravityRun(input: {
  purpose: AntigravityAcpPurpose;
  cli: string;
  /** Canonical project folder used as cwd, or null for an empty disposable workspace. */
  projectReal: string | null;
  verifyCli(executable: string): Promise<string>;
  apiKey(): Promise<string>;
  signal: AbortSignal;
}): Promise<StagedAntigravityRun> {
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
    const profileRoot = path.join(workDir, 'profile');
    const settingsDirectory = path.join(profileRoot, '.gemini', 'antigravity-cli');
    const cwd = input.projectReal ?? path.join(workDir, 'workspace');
    for (const directory of [settingsDirectory, path.join(profileRoot, 'Temp'),
      path.join(profileRoot, 'AppData', 'Roaming'), path.join(profileRoot, 'AppData', 'Local')]) {
      await mkdir(directory, { recursive: true });
    }
    if (!input.projectReal) await mkdir(cwd, { recursive: true });
    await writeFile(path.join(settingsDirectory, 'settings.json'),
      JSON.stringify(antigravityGeminiSettings(input.purpose)) + '\n', { mode: 0o600 });
    const apiKey = await input.apiKey();
    if (!apiKey) throw new Error('ANTIGRAVITY_EXPLICIT_API_KEY_REQUIRED');
    if (input.signal.aborted) throw new Error('ANTIGRAVITY_ABORTED');
    // Without a project the run uses the original pilot shape: an empty folder beside the profile.
    const purpose = input.projectReal ? input.purpose : input.purpose === 'orchestrator' ? 'orchestrator' : 'delegated-worker';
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
