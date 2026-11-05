import { expect, it, vi } from 'vitest';
import { COPILOT_GATEWAY, copilotChat, copilotChatWithIdentity, copilotHealth, listCopilotModels } from '../src/main/copilot-client.js';

it('discovers only bounded Copilot gateway models on loopback and deduplicates ids', async () => {
  const seen: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher: typeof fetch = vi.fn(async (resource, init) => {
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
  const fetcher: typeof fetch = vi.fn(async (resource, init) => {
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
  const fetcher: typeof fetch = vi.fn(async () => Response.json(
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
  const fetcher: typeof fetch = vi.fn(async (_url, init) => {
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
  const altered: typeof fetch = vi.fn(async () => Response.json({
    conversation_id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
    choices: [{ message: { role: 'assistant', content: 'wrong chat' } }]
  }));
  await expect(copilotChatWithIdentity('copilot', [{ role: 'user', content: 'Continue' }],
    new AbortController().signal, options, altered)).rejects.toThrow('COPILOT_UPSTREAM_ID_CHANGED');
  const missing: typeof fetch = vi.fn(async () => Response.json({
    choices: [{ message: { role: 'assistant', content: 'unbound reply' } }]
  }));
  await expect(copilotChatWithIdentity('copilot', [{ role: 'user', content: 'Continue' }],
    new AbortController().signal, options, missing)).rejects.toThrow('COPILOT_UPSTREAM_ID_MISSING');
});

it('reports account and entitlement state without refreshing or reading browser credentials', async () => {
  const fetcher: typeof fetch = vi.fn(async () => Response.json({
    status: 'ok',
    gateway_build: 'c14',
    service: 'copilot-eve',
    authenticated: true,
    account_fingerprint: 'a'.repeat(64),
    account_type: 'organization',
    tenant: 'work-tenant',
    license_type: 'Premium',
    scenario: 'OfficeWebPaidCopilot',
    discovery_complete: true,
    models: [{ id: 'claude-sonnet', label: 'Claude Sonnet', tone: 'Claude_Sonnet' }]
  }));
  expect(await copilotHealth(fetcher)).toEqual({
    status: 'ok',
    gatewayBuild: 'c14',
    authenticated: true,
    accountFingerprint: 'a'.repeat(64),
    accountType: 'organization',
    tenant: 'work-tenant',
    licenseType: 'Premium',
    scenario: 'OfficeWebPaidCopilot',
    discoveryComplete: true,
    models: [{ id: 'claude-sonnet', name: 'Claude Sonnet' }]
  });
  expect(fetcher).toHaveBeenCalledWith(COPILOT_GATEWAY + '/health', expect.objectContaining({ redirect: 'error' }));
});

it('rejects an unrelated loopback service instead of trusting a JSON-shaped health response', async () => {
  const fetcher: typeof fetch = vi.fn(async () => Response.json({
    status: 'ok', service: 'something-else', authenticated: true
  }));
  await expect(copilotHealth(fetcher)).rejects.toThrow('not serving the expected CopilotEve gateway');
});
