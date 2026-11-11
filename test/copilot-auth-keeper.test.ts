import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createCopilotAuthKeeper, startCopilotAuthKeeper } from '../src/main/copilot-auth-keeper.js';
import { copilotHealth, renewCopilotAuth, type CopilotHealth, type CopilotRenewal } from '../src/main/copilot-client.js';
import { healthReply, signedGateway, TEST_GATEWAY_KEY } from './copilot-gateway-fake.js';

vi.mock('../src/main/secrets.js', () => ({ getSecret: async () => TEST_GATEWAY_KEY, setSecret: async () => undefined }));
vi.mock('../src/main/logger.js', () => ({ logInfo: () => undefined, logWarn: () => undefined }));

const health = (fields: Partial<CopilotHealth> = {}): CopilotHealth => ({
  status: 'ok', gatewayBuild: 'test', diagnosticsEnabled: false, authenticated: true, authState: 'ready',
  accessExpiresIn: 6 * 3600, renewableFor: 20 * 3600, accountType: 'consumer', accountFingerprint: 'a'.repeat(64),
  accountFingerprintAliases: [], tenant: 'consumers', licenseType: null, scenario: null, discoveryComplete: true,
  models: [], ...fields
});

function keeper(current: () => CopilotHealth | Error, renewal: (extend: boolean) => CopilotRenewal | Error = () => 'ready') {
  let now = 1_000_000;
  const renew = vi.fn(async (extend: boolean) => {
    const state = renewal(extend);
    if (state instanceof Error) throw state;
    return { state };
  });
  const lines: string[] = [];
  const made = createCopilotAuthKeeper({
    health: async () => { const value = current(); if (value instanceof Error) throw value; return value; },
    renew, now: () => now, log: (line) => { lines.push(line); }
  });
  return { made, renew, lines, advance: (ms: number) => { now += ms; } };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('leaves a fresh sign-in alone', async () => {
  const { made, renew } = keeper(() => health());
  expect(await made.check()).toBe('idle');
  expect(renew).not.toHaveBeenCalled();
});

it('renews an expired or nearly expired token without asking for a new chain', async () => {
  for (const state of [health({ authenticated: false, authState: 'refreshable', accessExpiresIn: -4000 }), health({ accessExpiresIn: 300 })]) {
    const { made, renew } = keeper(() => state);
    expect(await made.check()).toBe('ready');
    expect(renew).toHaveBeenCalledExactlyOnceWith(false);
  }
});

it('asks the gateway to extend the sign-in only inside the last hours before the 24-hour cap', async () => {
  const { made, renew } = keeper(() => health({ renewableFor: 3 * 3600 }));
  expect(await made.check()).toBe('ready');
  expect(renew).toHaveBeenCalledExactlyOnceWith(true);
  const legacy = keeper(() => health({ renewableFor: null }));
  expect(await legacy.made.check()).toBe('idle');
  expect(legacy.renew).not.toHaveBeenCalled();
});

it('never starts or pokes anything when the gateway is not running', async () => {
  const { made, renew, lines } = keeper(() => new Error('Copilot gateway is not running on 127.0.0.1:8000.'));
  expect(await made.check()).toBe('unavailable');
  expect(renew).not.toHaveBeenCalled();
  expect(lines).toEqual([]);
});

it('does not loop on a sign-in only a person can renew, or on an installation nobody signed in to', async () => {
  for (const authState of ['reauth_required', 'sign_in_required'] as const) {
    const { made, renew, lines } = keeper(() => health({ authenticated: false, authState, accessExpiresIn: -90_000, renewableFor: -3600 }));
    for (let pass = 0; pass < 5; pass += 1) expect(await made.check()).toBe(authState);
    expect(renew).not.toHaveBeenCalled();
    expect(lines).toHaveLength(1);
  }
});

it('backs off while Microsoft is unreachable and checks again right after a resume', async () => {
  let online = false;
  const { made, renew, advance } = keeper(
    () => health({ authenticated: false, authState: 'refreshable', accessExpiresIn: -60 }),
    () => online ? 'ready' : 'offline'
  );
  expect(await made.check()).toBe('offline');
  expect(await made.check()).toBe('idle'); // inside the backoff: no second request
  expect(renew).toHaveBeenCalledTimes(1);
  advance(10 * 60_000 + 1);
  expect(await made.check()).toBe('offline');
  expect(renew).toHaveBeenCalledTimes(2);
  advance(60_000);
  expect(await made.check()).toBe('idle'); // the second failure waits longer than the first
  online = true;
  made.resumed();
  expect(renew).toHaveBeenCalledTimes(2); // not at the instant of waking, before the network is back
  await vi.advanceTimersByTimeAsync(20_000);
  expect(renew).toHaveBeenCalledTimes(3);
  expect(await made.check()).toBe('ready');
  made.stop();
});

it('treats a gateway that does not answer the renewal like any transient failure', async () => {
  const { made } = keeper(() => health({ authenticated: false, authState: 'refreshable' }), () => new Error('timeout'));
  expect(await made.check()).toBe('offline');
});

it('shares one pass between simultaneous checks', async () => {
  const { made, renew } = keeper(() => health({ authenticated: false, authState: 'refreshable' }));
  const [first, second] = await Promise.all([made.check(), made.check()]);
  expect([first, second]).toEqual(['ready', 'ready']);
  expect(renew).toHaveBeenCalledTimes(1);
});

it('reads the gateway sign-in state without trusting it over the token itself', async () => {
  const reply = (fields: Record<string, unknown>) => copilotHealth(signedGateway(async () => healthReply({ diagnostics_enabled: false, ...fields })));
  expect(await reply({ account_type: 'consumer', auth_state: 'refreshable', access_expires_in: 120, renewable_for: 7200 }))
    .toMatchObject({ authState: 'ready', accessExpiresIn: 120, renewableFor: 7200 });
  expect((await reply({ authenticated: false, account_type: 'consumer', auth_state: 'ready' })).authState).toBe('refreshable');
  expect((await reply({ authenticated: false, account_type: 'consumer', auth_state: 'reauth_required' })).authState).toBe('reauth_required');
  expect((await reply({ authenticated: false, account_type: 'consumer' })).authState).toBe('refreshable');
  expect((await reply({ authenticated: false, auth_state: 'reauth_required', renewable_for: 'soon' })))
    .toMatchObject({ authState: 'sign_in_required', renewableFor: null });
});

it('renews through the signed gateway route only, never a chat', async () => {
  const seen: string[] = [];
  let authenticated = false;
  const gateway = signedGateway(async (resource, init) => {
    const url = String(resource);
    seen.push(`${init?.method} ${new URL(url).pathname}`);
    if (url.endsWith('/health')) return healthReply({ diagnostics_enabled: false, authenticated, account_type: 'consumer' });
    expect(JSON.parse(String(init?.body))).toEqual({ extend: true, profile: true });
    authenticated = true;
    return Response.json({ auth_state: 'ready' });
  });
  expect((await renewCopilotAuth({ extend: true, profile: true }, gateway)).state).toBe('ready');
  expect(seen).toEqual(['GET /health', 'POST /v1/auth/renew', 'GET /health']);

  const stuck = (outcome: string) => renewCopilotAuth({}, signedGateway(async (resource, init) => {
    if (String(resource).endsWith('/health')) return healthReply({ diagnostics_enabled: false, authenticated: false, account_type: 'consumer' });
    // A send or a click has a person waiting: no headless profile attempt.
    expect(JSON.parse(String(init?.body))).toEqual({ extend: false, profile: false });
    return Response.json({ auth_state: outcome });
  }));
  expect((await stuck('offline')).state).toBe('offline');
  expect((await stuck('account_mismatch')).state).toBe('account_mismatch');
  expect((await stuck('reauth_required')).state).toBe('reauth_required');
  expect((await stuck('ready')).state).toBe('refreshable'); // a claim the token does not back is not trusted
  await expect(renewCopilotAuth({}, async () => healthReply())).rejects.toThrow(/COPILOT_GATEWAY_/); // an unproven listener gets no renewal request
});

it('wires the timer and the power events without an immediate renewal storm', async () => {
  const listeners = new Map<string, () => void>();
  const made = startCopilotAuthKeeper({ on: (event, listener) => { listeners.set(event, listener); } });
  expect([...listeners.keys()].sort()).toEqual(['resume', 'unlock-screen']);
  expect(await made.check()).toBe('unavailable'); // no gateway is listening in this test
  made.stop();
});
