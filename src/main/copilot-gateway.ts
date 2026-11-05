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
import { copilotHealth } from './copilot-client.js';

let starting: Promise<void> | null = null;
let authorizing: Promise<void> | null = null;
const REQUIRED_GATEWAY_BUILD = 'c14';

function assertC14(health: { gatewayBuild: string | null }): void {
  if (health.gatewayBuild !== REQUIRED_GATEWAY_BUILD) {
    throw new Error('COPILOT_GATEWAY_VERSION_MISMATCH: an older Copilot gateway is already listening on port 8000. ' +
      'Do not send a company request through the old gateway. Close that gateway or restart Windows, then retry in Eve.');
  }
}

function gatewayExecutable(): string {
  return path.join(process.resourcesPath, 'copilot-gateway', 'CopilotEveGateway.exe');
}

function gatewayHome(): string {
  return path.join(app.getPath('userData'), 'copilot-gateway');
}

function gatewayEnvironment(home: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: '8000',
    COPILOT_AUTO_LOGIN: '0',
    // Copilot is Microsoft-owned regardless of Eve's ChatGPT/browser preference.
    // Keep a private gateway profile; never reuse an ordinary Edge profile.
    COPILOT_BROWSER_CHANNEL: 'msedge',
    COPILOT_SESSION_DIR: path.join(home, 'session')
  };
}

async function startGateway(): Promise<void> {
  try {
    const health = await copilotHealth();
    assertC14(health);
    return; // User already started a compatible loopback gateway.
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('COPILOT_GATEWAY_VERSION_MISMATCH')) throw error;
    // Not yet running, or a foreign service owns the port.
  }

  const executable = gatewayExecutable();
  if (process.platform !== 'win32' || !existsSync(executable)) {
    throw new Error('CopilotEve gateway is not bundled on this installation. Install and start CopilotEve separately.');
  }
  const home = gatewayHome();
  await mkdir(path.join(home, 'session'), { recursive: true });
  const child = spawn(executable, [], {
    cwd: home,
    env: gatewayEnvironment(home),
    windowsHide: true,
    detached: true,
    stdio: 'ignore'
  });
  child.on('error', () => { /* A bounded health probe below owns the verdict. */ });
  child.unref();
  for (let attempt = 0; attempt < 24; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 250));
    try {
      const health = await copilotHealth();
      assertC14(health);
      return;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('COPILOT_GATEWAY_VERSION_MISMATCH')) throw error;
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
  // Choosing Copilot again must not open Edge over an account the gateway already holds.
  if ((await copilotHealth()).authenticated) return;
  const executable = gatewayExecutable();
  if (process.platform !== 'win32' || !existsSync(executable)) {
    throw new Error('CopilotEve authorization requires the bundled Windows gateway.');
  }
  const home = gatewayHome();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, ['--login'], {
      cwd: home,
      env: gatewayEnvironment(home),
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
