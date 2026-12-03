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
vi.mock('../src/main/copilot-client.js', () => ({ copilotHealth: gateway.health, copilotGatewayKey: async () => 'gateway-key' }));

const originalResources = process.resourcesPath;
beforeEach(() => { Reflect.set(process, 'resourcesPath', 'C:\\TestResources'); });
afterEach(() => {
  gateway.health.mockReset();
  gateway.spawn.mockReset();
  Reflect.set(process, 'resourcesPath', originalResources);
});

const windowsIt = it.skipIf(process.platform !== 'win32');

it.skipIf(process.platform === 'win32')('refuses to start or authorize Copilot outside Windows without spawning anything', async () => {
  gateway.health.mockRejectedValue(new Error('not running'));
  const { authorizeCopilotGateway } = await import('../src/main/copilot-gateway.js');
  await expect(authorizeCopilotGateway()).rejects.toThrow('ships only with the Windows x64 build');
  expect(gateway.spawn).not.toHaveBeenCalled();
});

it('enables gateway diagnostic files only for a compiled debug build, ignoring inherited flags', async () => {
  const { copilotGatewayEnvironmentForBuild } = await import('../src/main/copilot-gateway.js');
  const inherited = process.env.COPILOT_DEBUG_LOG;
  process.env.COPILOT_DEBUG_LOG = '1';
  try {
    for (const flavor of ['shipping', 'dev', 'debug'] as const) {
      const env = copilotGatewayEnvironmentForBuild('C:\\PrivateEveData\\copilot-gateway', flavor);
      expect(env.COPILOT_DEBUG_LOG).toBe(flavor === 'debug' ? '1' : '0');
      expect(env.COPILOT_SESSION_DIR).toContain('session');
    }
  } finally {
    if (inherited === undefined) delete process.env.COPILOT_DEBUG_LOG;
    else process.env.COPILOT_DEBUG_LOG = inherited;
  }
});

windowsIt('uses Microsoft Edge and one gateway-owned profile for simultaneous authorization requests', async () => {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  gateway.spawn.mockReturnValue(child);
  // Startup probe, then the receipt after explicit sign-in.
  gateway.health.mockResolvedValueOnce({ authenticated: false, gatewayBuild: 'c19' })
    .mockResolvedValueOnce({ authenticated: true, gatewayBuild: 'c19' });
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

windowsIt('opens Edge only on an explicit reconnect action, even if another account is authorized', async () => {
  gateway.health.mockResolvedValue({ authenticated: true, gatewayBuild: 'c19' });
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  gateway.spawn.mockReturnValue(child);
  const { authorizeCopilotGateway } = await import('../src/main/copilot-gateway.js');
  const pending = authorizeCopilotGateway();
  await vi.waitFor(() => expect(gateway.spawn).toHaveBeenCalledTimes(1));
  expect(gateway.spawn.mock.calls[0]![1]).toEqual(['--login']);
  child.emit('close', 0);
  await expect(pending).resolves.toBeUndefined();
});

windowsIt('refuses a login window that closes without Microsoft authentication', async () => {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  gateway.spawn.mockReturnValue(child);
  gateway.health.mockResolvedValue({ authenticated: false, gatewayBuild: 'c19' });
  const { authorizeCopilotGateway } = await import('../src/main/copilot-gateway.js');
  const pending = authorizeCopilotGateway();
  await vi.waitFor(() => expect(gateway.spawn).toHaveBeenCalledTimes(1));
  child.emit('close', 1);
  await expect(pending).rejects.toThrow('sign-in was not completed');
});

windowsIt('does not treat a zero exit code as authorization without healthy gateway proof', async () => {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  gateway.spawn.mockReturnValue(child);
  gateway.health.mockResolvedValue({ authenticated: false, gatewayBuild: 'c19' });
  const { authorizeCopilotGateway } = await import('../src/main/copilot-gateway.js');
  const pending = authorizeCopilotGateway();
  await vi.waitFor(() => expect(gateway.spawn).toHaveBeenCalledTimes(1));
  child.emit('close', 0);
  await expect(pending).rejects.toThrow('without an authorized gateway account');
});

it('fails closed, without spawning over it, when a gateway it cannot use holds port 8000', async () => {
  const { ensureCopilotGateway } = await import('../src/main/copilot-gateway.js');
  for (const refusal of ['COPILOT_GATEWAY_VERSION_MISMATCH: older', 'COPILOT_GATEWAY_UNVERIFIED: other install']) {
    gateway.health.mockRejectedValue(new Error(refusal));
    await expect(ensureCopilotGateway()).rejects.toThrow(refusal);
  }
  expect(gateway.spawn).not.toHaveBeenCalled();
});

windowsIt('gives the key to the server process only, never to the sign-in browser process', async () => {
  const server = Object.assign(new EventEmitter(), { unref: vi.fn() });
  const login = Object.assign(new EventEmitter(), { unref: vi.fn() });
  gateway.spawn.mockReturnValueOnce(server).mockReturnValueOnce(login);
  gateway.health.mockRejectedValueOnce(new Error('not running'))
    .mockResolvedValueOnce({ authenticated: false })
    .mockResolvedValue({ authenticated: true });
  const { authorizeCopilotGateway } = await import('../src/main/copilot-gateway.js');
  const pending = authorizeCopilotGateway();
  await vi.waitFor(() => expect(gateway.spawn).toHaveBeenCalledTimes(2));
  login.emit('close', 0);
  await pending;
  expect(gateway.spawn.mock.calls[0]![1]).toEqual([]);
  expect(gateway.spawn.mock.calls[0]![2].env.COPILOT_GATEWAY_KEY).toBe('gateway-key');
  expect(gateway.spawn.mock.calls[1]![1]).toEqual(['--login']);
  expect(gateway.spawn.mock.calls[1]![2].env.COPILOT_GATEWAY_KEY).toBeUndefined();
});
