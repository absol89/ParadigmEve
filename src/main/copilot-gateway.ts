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
let authorizing = false;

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
    COPILOT_SESSION_DIR: path.join(home, 'session')
  };
}

async function startGateway(): Promise<void> {
  try {
    await copilotHealth();
    return; // User already started a compatible loopback gateway.
  } catch { /* Not yet running, or a foreign service owns the port. */ }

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
      await copilotHealth();
      return;
    } catch { /* Wait only for this exact local service. */ }
  }
  throw new Error('CopilotEve did not become healthy on 127.0.0.1:8000. Check for a port conflict or blocked executable.');
}

export function ensureCopilotGateway(): Promise<void> {
  if (!starting) starting = startGateway().finally(() => { starting = null; });
  return starting;
}

/** Explicitly authorized, isolated gateway login. Never attaches to an ordinary
 * personal Edge/Chrome profile or claims sign-in succeeded merely by launching. */
export async function authorizeCopilotGateway(): Promise<void> {
  await ensureCopilotGateway();
  if (authorizing) throw new Error('A Copilot gateway sign-in window is already opening.');
  const executable = gatewayExecutable();
  if (process.platform !== 'win32' || !existsSync(executable)) {
    throw new Error('CopilotEve authorization requires the bundled Windows gateway.');
  }
  authorizing = true;
  try {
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
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  } finally {
    authorizing = false;
  }
}
