/**
 * Optional, local CopilotEve gateway lifecycle.
 *
 * This is launched only after an explicit Copilot provider/setup action. It
 * has its own app-owned session directory; it never reads or automates the
 * user's ordinary Edge/Chrome profile.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import { copilotGatewayKey, copilotHealth } from './copilot-client.js';
import { BUILD_FLAVOR, type BuildFlavor } from '../shared/build-flavor.js';

let starting: Promise<void> | null = null;
let authorizing: Promise<void> | null = null;

/** The listener is a Copilot gateway we must neither send through nor spawn over. */
function refusedGateway(error: unknown): boolean {
  return error instanceof Error && /^COPILOT_GATEWAY_(?:VERSION_MISMATCH|UNVERIFIED|DIAGNOSTICS_UNSAFE)/.test(error.message);
}

function gatewayExecutable(): string {
  return path.join(process.resourcesPath, 'copilot-gateway', 'CopilotEveGateway.exe');
}

function gatewayHome(): string {
  return path.join(app.getPath('userData'), 'copilot-gateway');
}

export function copilotGatewayEnvironmentForBuild(home: string, flavor: BuildFlavor = BUILD_FLAVOR): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: '8000',
    COPILOT_AUTO_LOGIN: '0',
    // Copilot is Microsoft-owned regardless of Eve's ChatGPT/browser preference.
    // Keep a private gateway profile; never reuse an ordinary Edge profile.
    COPILOT_BROWSER_CHANNEL: 'msedge',
    // Override even a stale/user-supplied environment value. Only the compiled
    // -debug Eve flavor may opt the gateway into disk diagnostics/capture.
    COPILOT_DEBUG_LOG: flavor === 'debug' ? '1' : '0',
    COPILOT_SESSION_DIR: path.join(home, 'session')
  };
}

async function startGateway(): Promise<void> {
  try {
    await copilotHealth();
    return; // Eve's own detached gateway from an earlier launch: it proved this installation's key.
  } catch (error) {
    if (refusedGateway(error)) throw error;
    // Not yet running, or a foreign service owns the port.
  }

  const executable = gatewayExecutable();
  if (process.platform !== 'win32' || !existsSync(executable)) {
    throw new Error('Microsoft Copilot\'s local gateway ships only with the Windows x64 build of ParadigmEve.');
  }
  const home = gatewayHome();
  await mkdir(path.join(home, 'session'), { recursive: true });
  const child = spawn(executable, [], {
    cwd: home,
    env: { ...copilotGatewayEnvironmentForBuild(home), COPILOT_GATEWAY_KEY: await copilotGatewayKey() },
    windowsHide: true,
    detached: true,
    stdio: 'ignore'
  });
  child.on('error', () => { /* A bounded health probe below owns the verdict. */ });
  child.unref();
  for (let attempt = 0; attempt < 24; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 250));
    try {
      await copilotHealth();
      return;
    } catch (error) {
      if (refusedGateway(error)) throw error;
      // Wait only for this exact local service.
    }
  }
  throw new Error('CopilotEve did not become healthy on 127.0.0.1:8000. Check for a port conflict or blocked executable.');
}

export function ensureCopilotGateway(): Promise<void> {
  if (!starting) starting = startGateway().finally(() => { starting = null; });
  return starting;
}

/** The same Edge-only sign-in serves onboarding and the established chat picker.
 * Do not report success until the gateway actually captured an authenticated account. */
async function runCopilotAuthorization(): Promise<void> {
  await ensureCopilotGateway();
  // This is the human's explicit Edge authorization action, not ordinary
  // provider selection. It must remain available even when another account
  // is currently healthy, so an old account-bound Eve chat can be recovered.
  const executable = gatewayExecutable();
  if (process.platform !== 'win32' || !existsSync(executable)) {
    throw new Error('CopilotEve authorization requires the bundled Windows gateway.');
  }
  const home = gatewayHome();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, ['--login'], {
      cwd: home,
      env: copilotGatewayEnvironmentForBuild(home),
      windowsHide: false,
      detached: true,
      stdio: 'ignore'
    });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('Copilot Edge sign-in was not completed. Check that Microsoft Edge is installed, then choose Copilot again to retry.'));
    });
  });
  const health = await copilotHealth();
  if (!health.authenticated) throw new Error('Copilot Edge sign-in finished without an authorized gateway account.');
}

export function authorizeCopilotGateway(): Promise<void> {
  if (!authorizing) {
    authorizing = runCopilotAuthorization().finally(() => { authorizing = null; });
  }
  return authorizing;
}
