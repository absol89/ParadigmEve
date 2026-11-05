import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const gateway = vi.hoisted(() => ({
  health: vi.fn(),
  spawn: vi.fn(),
  mkdir: vi.fn(async () => undefined)
}));

vi.mock('electron', () => ({ app: { getPath: () => 'C:\\PrivateEveData' } }));
vi.mock('node:fs', () => ({ existsSync: () => true }));
vi.mock('node:fs/promises', () => ({ mkdir: gateway.mkdir }));
vi.mock('node:child_process', () => ({ spawn: gateway.spawn }));
vi.mock('../src/main/copilot-client.js', () => ({ copilotHealth: gateway.health }));

const originalResources = process.resourcesPath;
beforeEach(() => { Reflect.set(process, 'resourcesPath', 'C:\\TestResources'); });
afterEach(() => {
  gateway.health.mockReset();
  gateway.spawn.mockReset();
  Reflect.set(process, 'resourcesPath', originalResources);
});

it('uses Microsoft Edge and one gateway-owned profile for simultaneous authorization requests', async () => {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  gateway.spawn.mockReturnValue(child);
  // Startup probe, the check before opening Edge, then the receipt after sign-in.
  gateway.health.mockResolvedValueOnce({ authenticated: false, gatewayBuild: 'c14' })
    .mockResolvedValueOnce({ authenticated: false, gatewayBuild: 'c14' })
    .mockResolvedValueOnce({ authenticated: true, gatewayBuild: 'c14' });
  const { authorizeCopilotGateway } = await import('../src/main/copilot-gateway.js');

  const first = authorizeCopilotGateway();
  const second = authorizeCopilotGateway();
  await vi.waitFor(() => expect(gateway.spawn).toHaveBeenCalledTimes(1));
  const [executable, args, options] = gateway.spawn.mock.calls[0]!;
  expect(executable).toContain('CopilotEveGateway.exe');
  expect(args).toEqual(['--login']);
  expect(options.env.COPILOT_BROWSER_CHANNEL).toBe('msedge');
  expect(options.env.COPILOT_SESSION_DIR).toContain('copilot-gateway');
  expect(options.env.COPILOT_SESSION_DIR).toContain('session');
  expect(options.windowsHide).toBe(false);
  child.emit('close', 0);
  await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
  expect(gateway.spawn).toHaveBeenCalledTimes(1);
});

it('does not open Edge when the gateway already holds an authorized account', async () => {
  gateway.health.mockResolvedValue({ authenticated: true, gatewayBuild: 'c14' });
  const { authorizeCopilotGateway } = await import('../src/main/copilot-gateway.js');
  await expect(authorizeCopilotGateway()).resolves.toBeUndefined();
  expect(gateway.spawn).not.toHaveBeenCalled();
});

it('refuses a login window that closes without Microsoft authentication', async () => {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  gateway.spawn.mockReturnValue(child);
  gateway.health.mockResolvedValue({ authenticated: false, gatewayBuild: 'c14' });
  const { authorizeCopilotGateway } = await import('../src/main/copilot-gateway.js');
  const pending = authorizeCopilotGateway();
  await vi.waitFor(() => expect(gateway.spawn).toHaveBeenCalledTimes(1));
  child.emit('close', 1);
  await expect(pending).rejects.toThrow('sign-in was not completed');
});

it('does not treat a zero exit code as authorization without healthy gateway proof', async () => {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  gateway.spawn.mockReturnValue(child);
  gateway.health.mockResolvedValue({ authenticated: false, gatewayBuild: 'c14' });
  const { authorizeCopilotGateway } = await import('../src/main/copilot-gateway.js');
  const pending = authorizeCopilotGateway();
  await vi.waitFor(() => expect(gateway.spawn).toHaveBeenCalledTimes(1));
  child.emit('close', 0);
  await expect(pending).rejects.toThrow('without an authorized gateway account');
});

it('fails closed when a detached C13 gateway is still listening on port 8000', async () => {
  gateway.health.mockResolvedValue({ authenticated: true, gatewayBuild: null });
  const { ensureCopilotGateway } = await import('../src/main/copilot-gateway.js');
  await expect(ensureCopilotGateway()).rejects.toThrow('COPILOT_GATEWAY_VERSION_MISMATCH');
  expect(gateway.spawn).not.toHaveBeenCalled();
});
