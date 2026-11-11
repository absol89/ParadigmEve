import { expect, it, vi } from 'vitest';
import {
  COPILOT_GATEWAY, copilotChat, copilotChatWithIdentity, copilotGatewayKey, copilotHealth, CopilotNotDispatchedError,
  assertCopilotGatewayDiagnosticsPolicy,
  gatewayRequestSignature, listCopilotModels, REQUIRED_GATEWAY_BUILD
} from '../src/main/copilot-client.js';
import { healthReply, provenGateway, signedGateway, TEST_GATEWAY_KEY } from './copilot-gateway-fake.js';

vi.mock('../src/main/secrets.js', () => ({ getSecret: async () => 'k'.repeat(64), setSecret: async () => undefined }));

it('refuses a logging-enabled or unverified detached gateway in shipping and dev before sending', () => {
  for (const flavor of ['shipping', 'dev'] as const) {
    expect(() => assertCopilotGatewayDiagnosticsPolicy(false, flavor)).not.toThrow();
    for (const unsafe of [true, undefined, null, 'false']) {
      expect(() => assertCopilotGatewayDiagnosticsPolicy(unsafe, flavor)).toThrow('COPILOT_GATEWAY_DIAGNOSTICS_UNSAFE');
    }
  }
  expect(() => assertCopilotGatewayDiagnosticsPolicy(true, 'debug')).not.toThrow();
});

it('discovers only bounded Copilot gateway models on loopback and deduplicates ids', async () => {
  const seen: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher: typeof fetch = signedGateway(async (resource, init) => {
    seen.push({ url: String(resource), init });
    return Response.json({
      object: 'list',
      data: [
        { id: 'copilot', name: 'Auto' },
        { id: 'copilot', name: 'Auto duplicate' },
        { id: 'think-deeper', name: 'Think deeper' },
        { id: '', name: 'bad' },
        { id: 19, name: 'bad' }
      ]
    });
  });

  expect(await listCopilotModels(fetcher)).toEqual([
    { id: 'copilot', name: 'Auto' },
    { id: 'think-deeper', name: 'Think deeper' }
  ]);
  expect(seen).toHaveLength(1);
  expect(seen[0]!.url).toBe(COPILOT_GATEWAY + '/v1/models');
  expect(seen[0]!.init?.redirect).toBe('error');
});

it('sends the exact selected Copilot model and chat history without any browser credential', async () => {
  const seen: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher: typeof fetch = provenGateway(async (resource, init) => {
    seen.push({ url: String(resource), init });
    return Response.json({
      choices: [{ message: { role: 'assistant', content: 'Hello from Copilot' } }]
    });
  });
  const controller = new AbortController();
  const messages = [
    { role: 'user' as const, content: 'Remember tomato.' },
    { role: 'assistant' as const, content: 'I will.' },
    { role: 'user' as const, content: 'What should you remember?' }
  ];

  expect(await copilotChat('think-deeper', messages, controller.signal, fetcher)).toBe('Hello from Copilot');
  expect(seen).toHaveLength(1);
  expect(seen[0]!.url).toBe(COPILOT_GATEWAY + '/v1/chat/completions');
  const headers = new Headers(seen[0]!.init?.headers);
  expect(headers.get('authorization')).toBeNull();
  expect(JSON.parse(String(seen[0]!.init?.body))).toEqual({
    model: 'think-deeper',
    messages,
    stream: false
  });
});

it('surfaces a bounded gateway error rather than falling back to another provider', async () => {
  const fetcher: typeof fetch = provenGateway(async () => Response.json(
    { error: { message: 'Copilot account needs sign-in' } },
    { status: 503 }
  ));
  await expect(copilotChat(
    'copilot',
    [{ role: 'user', content: 'Hi' }],
    new AbortController().signal,
    fetcher
  )).rejects.toThrow('Copilot account needs sign-in');
});

it('passes an exact Microsoft conversation and account scope, requiring an identical returned id', async () => {
  const microsoft = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const account = 'a'.repeat(64);
  const bodies: any[] = [];
  const fetcher: typeof fetch = provenGateway(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    return Response.json({
      conversation_id: microsoft,
      choices: [{ message: { role: 'assistant', content: 'same Microsoft chat' } }]
    });
  });
  const options = { conversationId: microsoft, accountFingerprint: account };
  expect(await copilotChatWithIdentity('copilot', [{ role: 'user', content: 'Continue' }],
    new AbortController().signal, options, fetcher)).toEqual({
    conversationId: microsoft, text: 'same Microsoft chat'
  });
  expect(bodies[0]).toMatchObject({
    conversation_id: microsoft,
    expected_account_fingerprint: account
  });
  expect(JSON.stringify(bodies[0])).not.toContain('access_token');
  const altered: typeof fetch = provenGateway(async () => Response.json({
    conversation_id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
    choices: [{ message: { role: 'assistant', content: 'wrong chat' } }]
  }));
  await expect(copilotChatWithIdentity('copilot', [{ role: 'user', content: 'Continue' }],
    new AbortController().signal, options, altered)).rejects.toThrow('COPILOT_UPSTREAM_ID_CHANGED');
  const missing: typeof fetch = provenGateway(async () => Response.json({
    choices: [{ message: { role: 'assistant', content: 'unbound reply' } }]
  }));
  await expect(copilotChatWithIdentity('copilot', [{ role: 'user', content: 'Continue' }],
    new AbortController().signal, options, missing)).rejects.toThrow('COPILOT_UPSTREAM_ID_MISSING');
});

it('reports account and entitlement state without refreshing or reading browser credentials', async () => {
  const handler = vi.fn(async () => Response.json({
    status: 'ok',
    gateway_build: REQUIRED_GATEWAY_BUILD,
    service: 'copilot-eve',
    diagnostics_enabled: false,
    authenticated: true,
    account_fingerprint: 'a'.repeat(64),
    account_fingerprint_aliases: ['b'.repeat(64), 'not-a-fingerprint', 'b'.repeat(64)],
    account_type: 'organization',
    tenant: 'work-tenant',
    license_type: 'Premium',
    scenario: 'OfficeWebPaidCopilot',
    discovery_complete: true,
    models: [{ id: 'claude-sonnet', label: 'Claude Sonnet', tone: 'Claude_Sonnet' }]
  }));
  expect(await copilotHealth(signedGateway(handler as unknown as typeof fetch))).toEqual({
    status: 'ok',
    gatewayBuild: REQUIRED_GATEWAY_BUILD,
    diagnosticsEnabled: false,
    authenticated: true,
    authState: 'ready',
    accessExpiresIn: null,
    renewableFor: null,
    accountFingerprint: 'a'.repeat(64),
    accountFingerprintAliases: ['b'.repeat(64)],
    accountType: 'organization',
    tenant: 'work-tenant',
    licenseType: 'Premium',
    scenario: 'OfficeWebPaidCopilot',
    discoveryComplete: true,
    models: [{ id: 'claude-sonnet', name: 'Claude Sonnet' }]
  });
  expect(handler).toHaveBeenCalledWith(COPILOT_GATEWAY + '/health', expect.objectContaining({ redirect: 'error' }));
});

it('rejects an unrelated loopback service instead of trusting a JSON-shaped health response', async () => {
  const fetcher: typeof fetch = vi.fn(async () => Response.json({
    status: 'ok', service: 'something-else', authenticated: true
  }));
  await expect(copilotHealth(fetcher)).rejects.toThrow('not serving the expected CopilotEve gateway');
});

const chatOnce = (fetcher: typeof fetch) => copilotChat('copilot', [{ role: 'user', content: 'PRIVATE_PROMPT' }], new AbortController().signal, fetcher);

it('signs each request so the gateway can verify it, without ever sending the key', async () => {
  let init: RequestInit | undefined;
  await chatOnce(provenGateway(async (_resource, requestInit) => {
    init = requestInit;
    return Response.json({ choices: [{ message: { content: 'ok' } }] });
  }));
  const [version, timestamp, nonce, signature] = new Headers(init?.headers).get('x-eve-gateway-auth')!.split('.');
  expect(version).toBe('v1');
  expect(signature).toBe(gatewayRequestSignature(TEST_GATEWAY_KEY, 'POST', '/v1/chat/completions', timestamp!, nonce!, String(init?.body)));
  expect(JSON.stringify(init)).not.toContain(TEST_GATEWAY_KEY);
  expect(await copilotGatewayKey()).toBe(TEST_GATEWAY_KEY);
});

it('sends no prompt to a listener that cannot prove it holds the key, even one claiming to be the gateway', async () => {
  const seen: string[] = [];
  const impostor: typeof fetch = async (resource, init) => {
    seen.push(String(resource) + String(init?.body ?? ''));
    return healthReply();
  };
  const refusal = await chatOnce(impostor).catch(error => error);
  expect(refusal).toBeInstanceOf(CopilotNotDispatchedError);
  expect(refusal.message).toContain('COPILOT_GATEWAY_VERSION_MISMATCH');
  expect(seen.join()).not.toContain('PRIVATE_PROMPT');
  expect(seen).toHaveLength(1);
});

it('never hands an unproven chat reply to the tool loop, and calls its outcome uncertain', async () => {
  const handler: typeof fetch = async (resource, init) => String(resource).endsWith('/health')
    ? signedGateway(async () => healthReply())(resource, init)
    : Response.json({ choices: [{ message: { content: '{"kind":"tool_calls"}' } }] });
  const refusal = await chatOnce(handler).catch(error => error);
  expect(refusal.message).toContain('COPILOT_GATEWAY_UNVERIFIED');
  expect(refusal).not.toBeInstanceOf(CopilotNotDispatchedError);
});

it('refuses a build the proof does not cover and a gateway holding another installation\'s key', async () => {
  await expect(copilotHealth(signedGateway(async () => healthReply({ gateway_build: 'c14' }))))
    .rejects.toThrow('COPILOT_GATEWAY_VERSION_MISMATCH');
  await expect(copilotHealth(async () => Response.json({ error: { code: 'gateway_auth_required' } }, { status: 401 })))
    .rejects.toThrow('COPILOT_GATEWAY_UNVERIFIED');
});

it('treats only a refusal before upstream as not dispatched: 5xx stays ambiguous', async () => {
  for (const status of [400, 401, 409, 422, 429]) {
    await expect(chatOnce(provenGateway(async () => Response.json({ error: { message: 'no' } }, { status }))))
      .rejects.toBeInstanceOf(CopilotNotDispatchedError);
  }
  for (const status of [500, 502, 503]) {
    const error = await chatOnce(provenGateway(async () => Response.json({ error: { message: 'maybe' } }, { status }))).catch(value => value);
    expect(error).not.toBeInstanceOf(CopilotNotDispatchedError);
  }
});
