import { app } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { GeminiAuthMode, GeminiModelCatalog } from '../shared/session.js';
import { discoverAntigravityModels } from './antigravity-acp.js';
import { antigravityOAuthProfileRoot } from './antigravity-acp-policy.js';
import { verifyOfficialAntigravityExecutable } from './antigravity-cli-integrity.js';
import { stageAntigravityOAuthLogin, stageAntigravityRun } from './antigravity-run.js';
import { getConfig, updateConfig } from './config.js';
import { terminateProcessTree } from './exec.js';
import { logInfo, logWarn } from './logger.js';
import { getSecret, hasSecret } from './secrets.js';
import { beginGeminiAuthorizationChange } from './gemini-authorization.js';

export const GEMINI_INSTALL_POWERSHELL_COMMAND = 'irm https://antigravity.google/cli/install.ps1 | iex';
const OAUTH_MARKER_FILE = 'eve-oauth-verified.json';
const OAUTH_LOGIN_TIMEOUT_MS = 5 * 60_000;

export interface GeminiSetupStatus {
  hasApprovedFolder: boolean;
  approvedFolderCount: number;
  cliPath: string;
  cliVerified: boolean;
  cliError: string | null;
  authMode: GeminiAuthMode;
  hasKey: boolean;
  oauthSignedIn: boolean;
  oauthVerifiedAt: number | null;
  cliVersion: string | null;
  installCommand: string;
  canLaunchInstaller: boolean;
}

interface OAuthMarker {
  verifiedAt: number;
  cliVersion: string | null;
}

const CATALOG_TTL_MS = 60_000;
let cachedCatalog: { key: string; catalog: GeminiModelCatalog; expiresAt: number } | null = null;
let inFlightDiscovery: { key: string; promise: Promise<GeminiModelCatalog> } | null = null;
let catalogGeneration = 0;
let inFlightLogin: Promise<{ catalog: GeminiModelCatalog; status: GeminiSetupStatus }> | null = null;
const activeServiceControllers = new Set<AbortController>();
const activeServiceTasks = new Set<Promise<unknown>>();

export function stopGeminiAcpService(): Promise<void> {
  for (const controller of activeServiceControllers) controller.abort();
  return Promise.allSettled([...activeServiceTasks]).then(() => undefined);
}

export function clearGeminiCatalogCache(): void {
  ++catalogGeneration;
  cachedCatalog = null;
  inFlightDiscovery = null;
}

export function geminiOAuthProfileDirectory(): string {
  return antigravityOAuthProfileRoot(app.getPath('userData'));
}

async function readOAuthMarker(profileRoot: string): Promise<OAuthMarker | null> {
  const markerPath = path.join(profileRoot, OAUTH_MARKER_FILE);
  if (!existsSync(markerPath)) return null;
  try {
    const parsed = JSON.parse(await readFile(markerPath, 'utf8')) as { verifiedAt?: unknown; cliVersion?: unknown };
    if (typeof parsed.verifiedAt !== 'number' || !Number.isFinite(parsed.verifiedAt)) return null;
    return {
      verifiedAt: parsed.verifiedAt,
      cliVersion: typeof parsed.cliVersion === 'string' ? parsed.cliVersion : null
    };
  } catch {
    return null;
  }
}
export async function geminiOAuthVerifiedAt(): Promise<number | null> {
  return (await readOAuthMarker(geminiOAuthProfileDirectory()))?.verifiedAt ?? null;
}

async function firstApprovedRootRealPath(): Promise<string | null> {
  const first = getConfig().roots[0];
  if (!first?.path) return null;
  return realpath(first.path).catch(() => null);
}

export async function geminiStatus(): Promise<GeminiSetupStatus> {
  const config = getConfig();
  const cliPath = config.agentRuntime.antigravity?.executablePath.trim() ?? '';
  const authMode: GeminiAuthMode = config.agentRuntime.antigravity?.authMode ?? 'gemini-api-key';
  const keyPresent = await hasSecret('antigravityGeminiApiKey');
  const marker = await readOAuthMarker(geminiOAuthProfileDirectory());
  let cliVerified = false;
  let cliError: string | null = null;
  if (!cliPath) {
    cliError = 'ANTIGRAVITY_CLI_NOT_CONFIGURED';
  } else {
    try {
      await verifyOfficialAntigravityExecutable(cliPath);
      cliVerified = true;
    } catch (error) {
      cliError = error instanceof Error ? error.message : 'ANTIGRAVITY_CLI_NOT_INSTALLED';
    }
  }
  return {
    hasApprovedFolder: config.roots.length > 0,
    approvedFolderCount: config.roots.length,
    cliPath,
    cliVerified,
    cliError,
    authMode,
    hasKey: keyPresent,
    oauthSignedIn: marker !== null,
    oauthVerifiedAt: marker?.verifiedAt ?? null,
    cliVersion: marker?.cliVersion ?? cachedCatalog?.catalog.cliVersion ?? null,
    installCommand: GEMINI_INSTALL_POWERSHELL_COMMAND,
    canLaunchInstaller: process.platform === 'win32'
  };
}

export async function listGeminiModels(options: { force?: boolean; authMode?: GeminiAuthMode; projectReal?: string | null } = {}): Promise<GeminiModelCatalog> {
  const config = getConfig();
  const cli = config.agentRuntime.antigravity?.executablePath.trim() ?? '';
  if (!cli) throw new Error('ANTIGRAVITY_CLI_NOT_CONFIGURED');
  const authMode: GeminiAuthMode = options.authMode ?? config.agentRuntime.antigravity?.authMode ?? 'gemini-api-key';
  const key = (await getSecret('antigravityGeminiApiKey'))?.trim() ?? '';
  const hasKey = Boolean(key);
  const profileRoot = geminiOAuthProfileDirectory();
  const oauthMarker = await readOAuthMarker(profileRoot);
  const oauthSignedIn = oauthMarker !== null;
  const projectReal = options.projectReal !== undefined ? options.projectReal : await firstApprovedRootRealPath();
  const cacheKey = JSON.stringify([cli, authMode, hasKey, profileRoot, oauthMarker?.verifiedAt, projectReal]);
  if (!options.force && inFlightDiscovery?.key === cacheKey) {
    return structuredClone(await inFlightDiscovery.promise);
  }
  if (!options.force && cachedCatalog?.key === cacheKey && cachedCatalog.expiresAt > Date.now()) {
    return structuredClone(cachedCatalog.catalog);
  }

  const generation = ++catalogGeneration;
  const run = (async (): Promise<GeminiModelCatalog> => {
    const controller = new AbortController();
    activeServiceControllers.add(controller);
    try {
      const useOAuth = authMode === 'oauth-personal' && oauthSignedIn;
      const staged = await stageAntigravityRun({
        purpose: 'orchestrator',
        cli,
        projectReal,
        authMode: useOAuth ? 'oauth-personal' : 'gemini-api-key',
        ...(useOAuth ? { oauthProfileRoot: profileRoot } : {}),
        verifyCli: verifyOfficialAntigravityExecutable,
        apiKey: async () => key || 'eve-catalog-probe-not-a-live-key',
        signal: controller.signal
      });
      try {
        const catalog = await discoverAntigravityModels({
          launch: staged.launch,
          authMethod: useOAuth ? 'oauth-personal' : 'gemini-api-key',
          signal: controller.signal,
          hasKey,
          oauthSignedIn
        });
        const finalCatalog: GeminiModelCatalog = { ...catalog, authMode, hasKey, oauthSignedIn };
        if (generation === catalogGeneration) {
          cachedCatalog = { key: cacheKey, catalog: finalCatalog, expiresAt: Date.now() + CATALOG_TTL_MS };
        }
        return structuredClone(finalCatalog);
      } finally {
        await staged.remove().catch(() => undefined);
      }
    } finally {
      activeServiceControllers.delete(controller);
    }
  })();

  const tracked = run.finally(() => {
    activeServiceTasks.delete(tracked);
    if (inFlightDiscovery?.promise === tracked) inFlightDiscovery = null;
  });
  activeServiceTasks.add(tracked);
  inFlightDiscovery = { key: cacheKey, promise: tracked };
  return tracked;
}

export async function loginGeminiOAuth(): Promise<{ catalog: GeminiModelCatalog; status: GeminiSetupStatus }> {
  if (inFlightLogin) return inFlightLogin;
  const finishAuthorizationChange = beginGeminiAuthorizationChange();
  const run = (async () => {
    const config = getConfig();
    if (config.roots.length === 0) {
      throw new Error('Choose at least one approved folder before signing in to Google Gemini.');
    }
    const cli = config.agentRuntime.antigravity?.executablePath.trim() ?? '';
    if (!cli) throw new Error('ANTIGRAVITY_CLI_NOT_CONFIGURED');
    const profileRoot = geminiOAuthProfileDirectory();
    const controller = new AbortController();
    activeServiceControllers.add(controller);
    try {
      const staged = await stageAntigravityOAuthLogin({
        cli,
        oauthProfileRoot: profileRoot,
        verifyCli: verifyOfficialAntigravityExecutable,
        signal: controller.signal
      });
      try {
        await rm(path.join(profileRoot, OAUTH_MARKER_FILE), { force: true });
        logInfo('gemini-acp: launching official agy acp --login in default browser');
        await new Promise<void>((resolve, reject) => {
          const child = spawn(staged.launch.command, [...staged.launch.args], {
            cwd: staged.launch.cwd,
            env: staged.launch.env,
            shell: false,
            windowsHide: true,
            detached: process.platform !== 'win32',
            stdio: 'pipe'
          });
          child.stdout?.resume?.();
          child.stderr?.resume?.();
          let settled = false;
          const finish = (err?: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', onAbort);
            if (err) reject(err);
            else resolve();
          };
          const stopChild = (reason: Error) => {
            const pid = child.pid;
            if (Number.isSafeInteger(pid) && pid && pid > 0) {
              void terminateProcessTree(pid, true).finally(() => finish(reason));
            } else {
              try { child.kill(); } catch { }
              finish(reason);
            }
          };
          const onAbort = () => stopChild(new Error('ANTIGRAVITY_ABORTED'));
          controller.signal.addEventListener('abort', onAbort, { once: true });
          const timer = setTimeout(() => {
            stopChild(new Error('ANTIGRAVITY_OAUTH_LOGIN_TIMEOUT'));
          }, OAUTH_LOGIN_TIMEOUT_MS);
          timer.unref?.();
          child.once('error', () => finish(new Error('ANTIGRAVITY_PROCESS_START_FAILED')));
          child.once('close', (code) => {
            if (code === 0) finish();
            else finish(new Error('ANTIGRAVITY_OAUTH_LOGIN_INCOMPLETE'));
          });
        });
      } finally {
        await staged.remove().catch(() => undefined);
      }

      const projectReal = await firstApprovedRootRealPath();
      const probeStaged = await stageAntigravityRun({
        purpose: 'orchestrator',
        cli,
        projectReal,
        authMode: 'oauth-personal',
        oauthProfileRoot: profileRoot,
        verifyCli: verifyOfficialAntigravityExecutable,
        apiKey: async () => '',
        signal: controller.signal
      });
      let catalog: GeminiModelCatalog;
      try {
        catalog = await discoverAntigravityModels({
          launch: probeStaged.launch,
          authMethod: 'oauth-personal',
          signal: controller.signal,
          hasKey: await hasSecret('antigravityGeminiApiKey'),
          oauthSignedIn: true
        });
      } finally {
        await probeStaged.remove().catch(() => undefined);
      }

      await writeFile(
        path.join(profileRoot, OAUTH_MARKER_FILE),
        JSON.stringify({ verifiedAt: Date.now(), cliVersion: catalog.cliVersion }) + '\n',
        { mode: 0o600 }
      );
      await updateConfig((latest) => ({
        ...latest,
        agentRuntime: {
          ...latest.agentRuntime,
          antigravity: {
            executablePath: latest.agentRuntime.antigravity?.executablePath ?? cli,
            shell: latest.agentRuntime.antigravity?.shell ?? 'off',
            authMode: 'oauth-personal'
          }
        }
      }));
      clearGeminiCatalogCache();
      const status = await geminiStatus();
      logInfo(`gemini-acp: oauth-personal verified cli=${catalog.cliVersion ?? 'unknown'} models=${catalog.models.length}`);
      return { catalog, status };
    } finally {
      activeServiceControllers.delete(controller);
    }
  })();

  const tracked = run.finally(() => {
    finishAuthorizationChange();
    activeServiceTasks.delete(tracked);
    if (inFlightLogin === tracked) inFlightLogin = null;
  });
  activeServiceTasks.add(tracked);
  inFlightLogin = tracked;
  return inFlightLogin;
}

export async function signOutGeminiOAuth(): Promise<GeminiSetupStatus> {
  const finishAuthorizationChange = beginGeminiAuthorizationChange();
  try {
    const profileRoot = geminiOAuthProfileDirectory();
    await rm(path.join(profileRoot, OAUTH_MARKER_FILE), { force: true });
    await rm(profileRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(() => {
      logWarn('gemini-acp: oauth profile cleanup deferred');
    });
    clearGeminiCatalogCache();
    return await geminiStatus();
  } finally { finishAuthorizationChange(); }
}

export async function setGeminiAuthMode(authMode: GeminiAuthMode): Promise<GeminiSetupStatus> {
  const finishAuthorizationChange = beginGeminiAuthorizationChange();
  try {
    clearGeminiCatalogCache();
    await updateConfig((latest) => ({
      ...latest,
      agentRuntime: {
        ...latest.agentRuntime,
        antigravity: {
          executablePath: latest.agentRuntime.antigravity?.executablePath ?? '',
          shell: latest.agentRuntime.antigravity?.shell ?? 'off',
          authMode
        }
      }
    }));
    return await geminiStatus();
  } finally { finishAuthorizationChange(); }
}

export function launchGeminiCliInstaller(): boolean {
  if (process.platform !== 'win32') {
    throw new Error('Automatic PowerShell installer launch is available on Windows only.');
  }
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!systemRoot || !path.win32.isAbsolute(systemRoot)) {
    throw new Error('Windows PowerShell could not be located.');
  }
  const powershell = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(powershell, [
    '-NoProfile',
    '-NoExit',
    '-Command',
    GEMINI_INSTALL_POWERSHELL_COMMAND
  ], {
    detached: true,
    shell: false,
    stdio: 'ignore',
    windowsHide: false
  });
  child.unref();
  logInfo('gemini-acp: launched visible PowerShell window for official Antigravity CLI installer');
  return true;
}
