import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentBackendExecutionStatus } from '../src/shared/agent-backends.js';
import {
  issueLocalAgentExecutionPrincipal,
  localAgentExecutionPrincipalIssued,
  localAgentRuntimePrerequisites,
  normalizeLocalAgentEndpoint,
  unencryptedRemoteEndpoint,
  LOCAL_AGENT_ENDPOINT_RULE,
  resetLocalAgentRuntimeForTests,
  revokeLocalAgentExecutionPrincipal,
  LocalAgentAuthorizationRequired,
  runLocalAgent,
  type LocalAgentModelRuntime,
  type LocalAgentTool
} from '../src/main/local-agent-runtime.js';
import { createOllamaAgentModelRuntime, resetOllamaNativeContextForTests } from '../src/main/ollama-agent-runtime.js';

afterEach(() => resetLocalAgentRuntimeForTests());

const tool = (invoke: LocalAgentTool['invoke'] = async () => ({ content: 'ok' })): LocalAgentTool => ({
  name: 'read',
  description: 'Read one approved file.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  invoke
});

function nativeEvents(...events: unknown[]): Response {
  return new Response(events.map(event => JSON.stringify(event)).join('\n') + '\n', {
    headers: { 'content-type': 'application/x-ndjson' }
  });
}

describe('local agent execution principal', () => {
  it('is app-issued, backend-bound and revocable', () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'ollama', runId: 'run-a', agentId: 'worker-1' });
    expect(localAgentExecutionPrincipalIssued(principal)).toBe(true);
    expect(localAgentExecutionPrincipalIssued({ ...principal, runId: 'run-b' })).toBe(false);
    expect(localAgentExecutionPrincipalIssued({ ...principal, agentId: 'worker-2' })).toBe(false);
    expect(localAgentRuntimePrerequisites({
      backend: 'custom', principal, endpoint: 'https://llm.example/v1', model: 'x', tools: [tool()]
    })).toMatchObject({ ready: false, reason: 'principal-backend-mismatch' });
    revokeLocalAgentExecutionPrincipal(principal);
    expect(localAgentExecutionPrincipalIssued(principal)).toBe(false);
  });

  it('fails closed on missing principal, endpoint, model or tool authority', () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'ollama', runId: 'run-a', agentId: 'worker-1' });
    expect(localAgentRuntimePrerequisites({ backend: 'ollama', endpoint: 'http://localhost:11434/v1', model: 'qwen', tools: [tool()] }))
      .toMatchObject({ ready: false, reason: 'principal-not-issued' });
    expect(localAgentRuntimePrerequisites({ backend: 'ollama', principal, endpoint: '', model: 'qwen', tools: [tool()] }))
      .toMatchObject({ ready: false, reason: 'endpoint-missing' });
    expect(localAgentRuntimePrerequisites({ backend: 'ollama', principal, endpoint: 'http://localhost:11434/v1', model: '', tools: [tool()] }))
      .toMatchObject({ ready: false, reason: 'model-missing' });
    expect(localAgentRuntimePrerequisites({ backend: 'ollama', principal, endpoint: 'http://localhost:11434/v1', model: 'qwen', tools: [] }))
      .toMatchObject({ ready: false, reason: 'tools-unavailable' });
  });

  it('allows only loopback HTTP or HTTPS endpoint bases', () => {
    expect(normalizeLocalAgentEndpoint('http://localhost:11434/v1/')).toBe('http://localhost:11434/v1');
    expect(normalizeLocalAgentEndpoint('http://127.0.0.1:11434/v1')).toBe('http://127.0.0.1:11434/v1');
    expect(normalizeLocalAgentEndpoint('https://gpu.example/v1')).toBe('https://gpu.example/v1');
    for (const bad of [
      '', 'not-a-url', 'http://gpu.example/v1', 'https://user:pass@gpu.example/v1',
      'https://gpu.example/v1?route=x', 'https://gpu.example/v1#frag'
    ]) expect(normalizeLocalAgentEndpoint(bad), bad).toBeNull();
  });

  it('lets a self-hosted Ollama use HTTP only on Tailscale, MagicDNS and private VPN/LAN addresses', () => {
    for (const host of [
      '100.64.0.1', '100.127.255.254', '[fd7a:115c:a1e0::12]', 'gpu.tail1234.ts.net', '10.8.0.2', '172.16.0.5',
      '172.31.255.254', '192.168.1.20', '[fd12:3456::1]', '[fc00::5]'
    ]) {
      const url = `http://${host}:11434/v1`;
      expect(normalizeLocalAgentEndpoint(url, 'ollama'), host).toBe(url);
      expect(normalizeLocalAgentEndpoint(url, 'llamacpp'), host).toBeNull();
      expect(normalizeLocalAgentEndpoint(url), host).toBeNull();
    }
    for (const host of [
      '100.63.255.255', '100.128.0.1', '100.100.100.100', '[fd7a:115c:a1e0::53]', 'gpu.ts.net', 'gpu.ts.net.example.org',
      '100.64.0.1.example.org', '172.15.0.1', '172.32.0.1', '192.169.0.1', '11.0.0.1', '[fe80::1]', '[2001:db8::1]', 'gpu', 'gpu.local'
    ]) expect(normalizeLocalAgentEndpoint(`http://${host}:11434/v1`, 'ollama'), host).toBeNull();
    for (const bad of ['http://user@10.0.0.2/v1', 'http://10.0.0.2/v1?x', 'http://10.0.0.2/v1#x', 'ftp://10.0.0.2/v1']) {
      expect(normalizeLocalAgentEndpoint(bad, 'ollama'), bad).toBeNull();
    }
    expect(normalizeLocalAgentEndpoint('https://ollama.example.org/v1', 'ollama')).toBe('https://ollama.example.org/v1');
  });

  it('labels plain HTTP to another computer and every 100.64/10 address as unencrypted remote', () => {
    expect(unencryptedRemoteEndpoint('http://127.0.0.1:11434/v1')).toBe(false);
    expect(unencryptedRemoteEndpoint('http://localhost:11434/v1')).toBe(false);
    expect(unencryptedRemoteEndpoint('https://ollama.example.org/v1')).toBe(false);
    expect(unencryptedRemoteEndpoint('http://192.168.1.20:11434/v1')).toBe(true);
    expect(unencryptedRemoteEndpoint('http://gpu.tail1234.ts.net:11434/v1')).toBe(true);
    expect(unencryptedRemoteEndpoint('https://100.80.1.2/v1')).toBe(true);
  });

  it('names what is accepted when an endpoint is refused', () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'ollama', runId: 'rule', agentId: 'worker' });
    const refused = localAgentRuntimePrerequisites({ backend: 'ollama', principal, endpoint: 'http://203.0.113.9/v1', model: 'm', tools: [tool()] });
    expect(refused).toMatchObject({ ready: false, reason: 'endpoint-invalid', detail: LOCAL_AGENT_ENDPOINT_RULE });
    expect(LOCAL_AGENT_ENDPOINT_RULE).toMatch(/Tailscale.*192\.168/);
  });
});

describe('local agent tool loop', () => {
  it.each([false, true])('reserves a final completion after 32 tool rounds and refuses extra side effects (overrun=%s)', async (overrun) => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'ollama', runId: 'chain', agentId: 'worker' });
    const invoke = vi.fn(async () => ({ content: 'read result' }));
    let calls = 0;
    const complete = vi.fn<LocalAgentModelRuntime['complete']>(async request => {
      calls++;
      if (calls === 33) {
        expect(request.tools).toEqual([]);
        expect(request.messages.at(-1)).toMatchObject({ role: 'tool', content: 'read result' });
        if (!overrun) return { type: 'final', content: 'Finished all 32 reads.' };
      }
      return { type: 'tool_calls', calls: [{ id: `call-${calls}`, name: 'read', arguments: {} }] };
    });
    const result = runLocalAgent({ backend: 'ollama', principal, endpoint: 'http://localhost:11434/v1', model: 'test',
      system: 'bounded', task: 'work', tools: [tool(invoke)], runtime: { complete } });
    if (overrun) await expect(result).rejects.toThrow('LOCAL_AGENT_TURN_LIMIT');
    else await expect(result).resolves.toEqual({ final: 'Finished all 32 reads.', turns: 33, toolCalls: 32 });
    expect(invoke).toHaveBeenCalledTimes(32);
    expect(complete).toHaveBeenCalledTimes(33);
  });

  it('bounds batched tool calls independently and permits a final at the exact call budget', async () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'ollama', runId: 'batch', agentId: 'worker' });
    const invoke = vi.fn(async () => ({ content: 'ok' }));
    const complete = vi.fn<LocalAgentModelRuntime['complete']>()
      .mockResolvedValueOnce({ type: 'tool_calls', calls: [1, 2].map(n => ({ id: String(n), name: 'read', arguments: {} })) })
      .mockResolvedValueOnce({ type: 'final', content: 'done' });
    const options = { backend: 'ollama' as const, principal, endpoint: 'http://localhost:11434/v1', model: 'test', system: 'bounded',
      task: 'work', tools: [tool(invoke)], runtime: { complete }, maxToolCalls: 2 };
    await expect(runLocalAgent(options)).resolves.toMatchObject({ toolCalls: 2 });
    expect(complete.mock.calls[1]![0].tools).toEqual([]);
    complete.mockResolvedValueOnce({ type: 'tool_calls', calls: [1, 2, 3].map(n => ({ id: String(n), name: 'read', arguments: {} })) });
    await expect(runLocalAgent(options)).rejects.toThrow('LOCAL_AGENT_TOOL_LIMIT');
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it('stops at an explicit approval requirement without model retry or inferred human denial', async () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'ollama', runId: 'run-a', agentId: 'worker-1' });
    const invoke = vi.fn(async () => ({ content: 'APPROVAL_REQUIRED: approval must come from Prime', isError: true }));
    const complete = vi.fn<LocalAgentModelRuntime['complete']>()
      .mockResolvedValue({ type: 'tool_calls', calls: [{ id: 'permission-1', name: 'read', arguments: { path: '/a' } }] });
    await expect(runLocalAgent({
      backend: 'ollama', principal, endpoint: 'http://localhost:11434/v1', model: 'qwen3',
      system: 'bounded', task: 'work', tools: [tool(invoke)], runtime: { complete }
    })).rejects.toBeInstanceOf(LocalAgentAuthorizationRequired);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('keeps the principal out of model input and uses it only for app-owned tool invocation', async () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'ollama', runId: 'run-a', agentId: 'worker-1' });
    const invoke = vi.fn(async (_args: unknown, seen: unknown) => ({ content: seen === principal ? 'file text' : 'wrong principal' }));
    const complete = vi.fn<LocalAgentModelRuntime['complete']>()
      .mockResolvedValueOnce({ type: 'tool_calls', calls: [{ id: 'call-1', name: 'read', arguments: { path: '/project/a.ts' } }] })
      .mockResolvedValueOnce({ type: 'final', content: 'Implemented and verified.' });

    const result = await runLocalAgent({
      backend: 'ollama', principal, endpoint: 'http://localhost:11434/v1', model: 'deepseek-r1:8b',
      system: 'You are a bounded worker.', task: 'Inspect a.ts', tools: [tool(invoke)], runtime: { complete }
    });

    expect(result).toEqual({ final: 'Implemented and verified.', turns: 2, toolCalls: 1 });
    expect(invoke).toHaveBeenCalledWith({ path: '/project/a.ts' }, principal);
    expect(complete.mock.calls[0]?.[0]).not.toHaveProperty('principal');
    expect(complete.mock.calls[1]?.[0].messages.at(-1)).toMatchObject({
      role: 'tool', toolCallId: 'call-1', content: 'file text', isError: false
    });
  });

  it('never guesses an unknown tool and returns the refusal to the model', async () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'ollama', runId: 'run-a', agentId: 'worker-1' });
    const invoke = vi.fn(async () => ({ content: 'should not run' }));
    const complete = vi.fn<LocalAgentModelRuntime['complete']>()
      .mockResolvedValueOnce({ type: 'tool_calls', calls: [{ id: 'call-x', name: 'shell_everything', arguments: {} }] })
      .mockResolvedValueOnce({ type: 'final', content: 'Blocked safely.' });
    await runLocalAgent({
      backend: 'ollama', principal, endpoint: 'http://localhost:11434/v1', model: 'qwen3',
      system: 'bounded', task: 'work', tools: [tool(invoke)], runtime: { complete }
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(complete.mock.calls[1]?.[0].messages.at(-1)).toMatchObject({ role: 'tool', isError: true });
    expect((complete.mock.calls[1]?.[0].messages.at(-1) as { content?: string })?.content).toMatch(/UNKNOWN_TOOL/);
  });

  it('refuses to call the model at all when prerequisites are absent', async () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'ollama', runId: 'run-a', agentId: 'worker-1' });
    const complete = vi.fn<LocalAgentModelRuntime['complete']>();
    await expect(runLocalAgent({
      backend: 'ollama', principal, endpoint: 'http://localhost:11434/v1', model: '', system: 'x', task: 'y',
      tools: [tool()], runtime: { complete }
    })).rejects.toThrow(/model-missing/);
    expect(complete).not.toHaveBeenCalled();
  });
});

describe('Ollama agent model transport', () => {
  it('sizes image prompts without counting base64 bytes and isolates context high-water by endpoint', async () => {
    resetOllamaNativeContextForTests();
    const chats: any[] = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/api/show')) return Response.json({ model_info: { 'vision.context_length': 131072 } });
      chats.push(JSON.parse(String(init.body)));
      return nativeEvents({ message: { content: 'ok' }, done: true });
    });
    const runtime = createOllamaAgentModelRuntime(fetch as unknown as typeof globalThis.fetch, { native: true });
    const base = { endpoint: 'http://localhost:11434/v1', model: 'vision', tools: [] };
    const pixels = 'A'.repeat(500_000);
    await runtime.complete({ ...base, messages: [{ role: 'user', content: [
      { type: 'text', text: 'What is shown?' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${pixels}` } }
    ] }] });
    expect(chats.at(-1).options.num_ctx).toBe(8192);
    expect(chats.at(-1).messages[0].images).toEqual([pixels]);
    await runtime.complete({ ...base, messages: [{ role: 'user', content: 'x'.repeat(70000) }] });
    expect(chats.at(-1).options.num_ctx).toBe(32768);
    await runtime.complete({ ...base, endpoint: 'http://localhost:11435/v1', messages: [{ role: 'user', content: 'short' }] });
    expect(chats.at(-1).options.num_ctx).toBe(8192);
  });
  it('sends an explicit thinking flag only to native Ollama, preserving defaults otherwise', async () => {
    resetOllamaNativeContextForTests();
    const bodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      bodies.push({ url, body: JSON.parse(String(init.body)) });
      if (url.endsWith('/api/show')) return Response.json({ model_info: { 'lfm3.context_length': 32768 } });
      return nativeEvents({ message: { content: 'ok' }, done: false }, { done: true });
    });
    const request = { endpoint: 'http://127.0.0.1:11434/v1', model: 'eveal-lfm3:fast',
      messages: [{ role: 'user' as const, content: 'Do the work' }], tools: [] };
    await createOllamaAgentModelRuntime(fetch as unknown as typeof globalThis.fetch, { native: true, think: false }).complete(request);
    await createOllamaAgentModelRuntime(fetch as unknown as typeof globalThis.fetch, { native: true, think: true }).complete(request);
    await createOllamaAgentModelRuntime(fetch as unknown as typeof globalThis.fetch, { native: true }).complete(request);
    const chats = bodies.filter((row) => row.url.endsWith('/api/chat')).map((row) => row.body);
    expect(chats).toHaveLength(3);
    expect(chats[0]?.think).toBe(false);
    expect(chats[1]?.think).toBe(true);
    expect(chats[2]).not.toHaveProperty('think');
    await expect(createOllamaAgentModelRuntime(fetch as unknown as typeof globalThis.fetch, { think: false }).complete(request))
      .rejects.toThrow(/requires a local Ollama native/);
  });

  it('sends a dedicated tool-capable request without Goal/OpenRouter vendor fields', async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(input), init: init ?? {} });
      return Response.json({ choices: [{ message: { content: '', tool_calls: [{
        id: 't1', type: 'function', function: { name: 'read', arguments: '{"path":"/a"}' }
      }] } }] });
    });
    const runtime = createOllamaAgentModelRuntime(fetch as typeof globalThis.fetch);
    const result = await runtime.complete({
      endpoint: 'http://localhost:11434/v1', model: 'qwen3',
      messages: [{ role: 'user', content: 'inspect' }],
      tools: [{ name: 'read', description: 'read', inputSchema: { type: 'object' } }]
    });
    expect(result).toEqual({ type: 'tool_calls', content: '', calls: [{ id: 't1', name: 'read', arguments: { path: '/a' } }] });
    expect(requests[0]?.url).toBe('http://localhost:11434/v1/chat/completions');
    const body = JSON.parse(String(requests[0]?.init.body));
    expect(body).toMatchObject({ model: 'qwen3', stream: false });
    expect(body.tools[0]).toMatchObject({ type: 'function', function: { name: 'read' } });
    expect(body).not.toHaveProperty('provider');
    expect(body).not.toHaveProperty('plugins');
    expect(body).not.toHaveProperty('reasoning');
  });

  it('parses final text and fails closed on malformed tool arguments', async () => {
    const finalRuntime = createOllamaAgentModelRuntime((async () =>
      Response.json({ choices: [{ message: { content: 'done' } }] })) as typeof globalThis.fetch);
    await expect(finalRuntime.complete({ endpoint: 'http://localhost:11434/v1', model: 'qwen3', messages: [], tools: [] }))
      .resolves.toEqual({ type: 'final', content: 'done' });

    const badRuntime = createOllamaAgentModelRuntime((async () =>
      Response.json({ choices: [{ message: { tool_calls: [{ id: 'x', function: { name: 'read', arguments: '{' } }] } }] })) as typeof globalThis.fetch);
    await expect(badRuntime.complete({ endpoint: 'http://localhost:11434/v1', model: 'qwen3', messages: [], tools: [] }))
      .rejects.toThrow(/tool arguments were invalid JSON/);
  });

  it.each([false, true])('rejects a truncated compatibility response before finishing or invoking tools (tool call=%s)', async (withToolCall) => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'ollama', runId: 'limit', agentId: 'worker' });
    const invoke = vi.fn(async () => ({ content: 'must not run' }));
    const message = { content: 'partial answer', ...(withToolCall ? {
      tool_calls: [{ id: 'tool-1', function: { name: 'read', arguments: '{"path":"/a"}' } }]
    } : {}) };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'length', message }] }))
      .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'unexpected retry' } }] }));
    await expect(runLocalAgent({
      backend: 'ollama', principal, endpoint: 'http://localhost:11434/v1', model: 'qwen',
      system: 'bounded', task: 'inspect', tools: [tool(invoke)], runtime: createOllamaAgentModelRuntime(fetcher)
    })).rejects.toThrow('OLLAMA_OUTPUT_LIMIT');
    expect(invoke).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each(['content_filter', 'error', 'tool_calls', null])('refuses an explicit incomplete or inconsistent compatibility finish (%s)', async (finishReason) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ choices: [{
      finish_reason: finishReason, message: { content: 'not a successful final' }
    }] }));
    await expect(createOllamaAgentModelRuntime(fetcher).complete({
      endpoint: 'http://localhost:11434/v1', model: 'qwen', messages: [], tools: []
    })).rejects.toThrow(/OLLAMA_(?:INCOMPLETE_OUTPUT|PROTOCOL_ERROR)/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('still invokes complete compatibility tool calls and finishes an explicit stop', async () => {
    const principal = issueLocalAgentExecutionPrincipal({ backend: 'ollama', runId: 'stop', agentId: 'worker' });
    const invoke = vi.fn(async () => ({ content: 'read result' }));
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'tool_calls', message: {
        content: '', tool_calls: [{ id: 'tool-1', function: { name: 'read', arguments: '{"path":"/a"}' } }]
      } }] }))
      .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'complete' } }] }));
    await expect(runLocalAgent({
      backend: 'ollama', principal, endpoint: 'http://localhost:11434/v1', model: 'qwen',
      system: 'bounded', task: 'inspect', tools: [tool(invoke)], runtime: createOllamaAgentModelRuntime(fetcher)
    })).resolves.toEqual({ final: 'complete', turns: 2, toolCalls: 1 });
    expect(invoke).toHaveBeenCalledExactlyOnceWith({ path: '/a' }, principal);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('asks the local daemon natively for a window that fits the request, never shrinks it, and stays within the model', async () => {
    resetOllamaNativeContextForTests();
    const requests: Array<{ url: string; body: any }> = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      requests.push({ url, body });
      if (url.endsWith('/api/show')) return Response.json({ model_info: { 'gemma4.context_length': 20_000 } });
      return nativeEvents(
        { message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read', arguments: { path: '/a' } } }] }, done: false },
        { done: true, prompt_eval_count: 900 }
      );
    });
    const runtime = createOllamaAgentModelRuntime(fetch as unknown as typeof globalThis.fetch, { native: true });
    const ask = (content: string) => runtime.complete({
      endpoint: 'http://127.0.0.1:11434/v1', model: 'gemma4:e2b',
      messages: [
        { role: 'system', content: 'rules' },
        { role: 'user', content: [{ type: 'text', text: content }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
        { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read', arguments: { path: '/b' } }] },
        { role: 'tool', content: 'B', toolCallId: 'c1', name: 'read', isError: false }
      ],
      tools: [{ name: 'read', description: 'read', inputSchema: { type: 'object' } }]
    });

    await expect(ask('short')).resolves.toEqual({ type: 'tool_calls', content: '', calls: [{ id: 'ollama-call-1', name: 'read', arguments: { path: '/a' } }] });
    const first = requests.find(request => request.url === 'http://127.0.0.1:11434/api/chat')!;
    expect(first.body.messages).toEqual([
      { role: 'system', content: 'rules' },
      { role: 'user', content: 'short', images: ['AAAA'] },
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read', arguments: { path: '/b' } } }] },
      { role: 'tool', content: 'B', tool_name: 'read' }
    ]);
    expect(first.body).toMatchObject({ model: 'gemma4:e2b', stream: true, options: { num_ctx: 8_192 } });

    // A long prompt grows the window to the next step, capped by the model's own maximum.
    await ask('x'.repeat(30_000));
    expect(requests.filter(request => request.url.endsWith('/api/chat')).at(-1)!.body.options.num_ctx).toBe(16_384);
    await ask('y'.repeat(120_000));
    expect(requests.filter(request => request.url.endsWith('/api/chat')).at(-1)!.body.options.num_ctx).toBe(20_000);
    // A short turn after a long one keeps the window, so Ollama does not reload the model.
    await ask('short again');
    expect(requests.filter(request => request.url.endsWith('/api/chat')).at(-1)!.body.options.num_ctx).toBe(20_000);
    expect(requests.filter(request => request.url.endsWith('/api/show'))).toHaveLength(1);
    // Without the native flag the same endpoint keeps the OpenAI-compatible transport.
    expect(requests.some(request => request.url.endsWith('/chat/completions'))).toBe(false);
  });

  it('uses the 24576-token Nanbeige tier to save KV memory, then grows without shrinking; other models keep existing tiers', async () => {
    resetOllamaNativeContextForTests();
    const chatRequests: Array<{ model: string; options: { num_ctx: number } }> = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (url.endsWith('/api/show')) return Response.json({ model_info: { 'nanbeige.context_length': 262_144 } });
      chatRequests.push(body);
      return nativeEvents({ message: { content: 'ok' }, done: false }, { done: true, prompt_eval_count: 250 });
    });
    const runtime = createOllamaAgentModelRuntime(fetch as unknown as typeof globalThis.fetch, { native: true });
    const ask = (model: string, chars: number) => runtime.complete({
      endpoint: 'http://127.0.0.1:11434/v1', model,
      messages: [{ role: 'user', content: 'x'.repeat(chars) }], tools: []
    });

    await ask('nanbeige-3B-fable:latest', 54_000);
    expect(chatRequests.at(-1)?.options.num_ctx).toBe(24_576);
    await ask('unrelated-model:latest', 54_000);
    expect(chatRequests.at(-1)?.options.num_ctx).toBe(32_768);
    await ask('nanbeige-3B-fable:latest', 70_000);
    expect(chatRequests.at(-1)?.options.num_ctx).toBe(32_768);
    await ask('nanbeige-3B-fable:latest', 10);
    expect(chatRequests.at(-1)?.options.num_ctx).toBe(32_768);
    await ask('nanbeige-3B-fable:latest', 104_000);
    expect(chatRequests.at(-1)?.options.num_ctx).toBe(65_536);
  });

  it('uses the exact context selected in the composer instead of an automatic larger tier', async () => {
    resetOllamaNativeContextForTests();
    const requests: Array<{ options: { num_ctx: number } }> = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (url.endsWith('/api/show')) return Response.json({ model_info: { 'nanbeige.context_length': 262_144 } });
      requests.push(body);
      return nativeEvents({ message: { content: 'ok' }, done: false }, { done: true, prompt_eval_count: 100 });
    });
    const runtime = createOllamaAgentModelRuntime(fetch as unknown as typeof globalThis.fetch, { native: true, numCtx: 24_576 });
    await runtime.complete({ endpoint: 'http://127.0.0.1:11434/v1', model: 'eveal-nanbeige-original-q4_0:24k', messages: [{ role: 'user', content: 'x'.repeat(100_000) }], tools: [] });
    expect(requests.at(-1)?.options.num_ctx).toBe(24_576);
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/api/show'))).toBe(false);
  });

  it('assembles fragmented UTF-8, text, thinking and native tool calls without waiting for the socket to close', async () => {
    resetOllamaNativeContextForTests();
    let cancelled = false;
    const wire = new TextEncoder().encode([
      JSON.stringify({ message: { thinking: 'working…' }, done: false }),
      JSON.stringify({ message: { content: 'café ' }, done: false }),
      JSON.stringify({ message: { content: 'ready', tool_calls: [{ function: { name: 'read', arguments: { path: '/a' } } }] }, done: false }),
      JSON.stringify({ done: true, prompt_eval_count: 72 })
    ].join('\n') + '\n');
    const splitAt = wire.indexOf(0xc3) + 1; // The middle of the UTF-8 encoding of é.
    expect(splitAt).toBeGreaterThan(1);
    const fetch = vi.fn(async (url: string) => url.endsWith('/api/show')
      ? Response.json({ model_info: { 'lfm3.context_length': 131_072 } })
      : new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(wire.subarray(0, splitAt));
          controller.enqueue(wire.subarray(splitAt));
          // Deliberately do not close; the terminal done event must finish the request.
        },
        cancel() { cancelled = true; }
      })));
    const runtime = createOllamaAgentModelRuntime(fetch as unknown as typeof globalThis.fetch, { native: true });
    await expect(runtime.complete({
      endpoint: 'http://localhost:11434/v1', model: 'eve-lfm3-eval',
      messages: [{ role: 'user', content: 'read /a' }],
      tools: [{ name: 'read', description: 'read', inputSchema: { type: 'object' } }]
    })).resolves.toEqual({
      type: 'tool_calls', content: 'café ready',
      calls: [{ id: 'ollama-call-1', name: 'read', arguments: { path: '/a' } }]
    });
    expect(cancelled).toBe(true);
  });

  it('rejects incomplete, malformed, and output-limit streams instead of treating partial text as a final answer', async () => {
    const cases = [
      [nativeEvents({ message: { content: 'partial' }, done: false }), /streaming response ended without done/],
      [new Response('not-json\n'), /invalid streaming JSON/],
      [nativeEvents({ error: 'runner failed' }), /OLLAMA_STREAM_ERROR: runner failed/],
      [nativeEvents({ message: { content: 'incomplete' }, done: false }, { done: true, done_reason: 'length' }), /OLLAMA_OUTPUT_LIMIT/],
      [nativeEvents({
        message: { content: '', tool_calls: [{ function: { name: 'read', arguments: { path: '/a' } } }] }, done: false
      }, { done: true, done_reason: 'length' }), /OLLAMA_OUTPUT_LIMIT/]
    ] as const;
    for (const [response, error] of cases) {
      const fetch = vi.fn(async (url: string) => url.endsWith('/api/show')
        ? Response.json({ model_info: {} })
        : response);
      const runtime = createOllamaAgentModelRuntime(fetch as unknown as typeof globalThis.fetch, { native: true });
      await expect(runtime.complete({
        endpoint: 'http://localhost:11434/v1', model: 'qwen', messages: [], tools: []
      })).rejects.toThrow(error);
    }
  });

  it('allows 8192 streamed tokens even when the NDJSON framing exceeds the nonstream byte limit', async () => {
    const part = JSON.stringify({ model: 'eve-lfm3-eval', created_at: '2026-10-30T22:00:00Z', message: { content: 'x', thinking: 'r'.repeat(80) }, done: false });
    const payload = (part + '\n').repeat(8192) + JSON.stringify({ done: true }) + '\n';
    expect(new TextEncoder().encode(payload).byteLength).toBeGreaterThan(1024 * 1024);
    const fetch = vi.fn(async (url: string) => url.endsWith('/api/show')
      ? Response.json({ model_info: {} })
      : new Response(payload));
    const runtime = createOllamaAgentModelRuntime(fetch as unknown as typeof globalThis.fetch, { native: true });
    await expect(runtime.complete({ endpoint: 'http://localhost:11434/v1', model: 'qwen', messages: [], tools: [] }))
      .resolves.toEqual({ type: 'final', content: 'x'.repeat(8192) });
  });

  it('does not promote transport reachability to agent backend readiness', () => {
    expect(agentBackendExecutionStatus('ollama', 'debug', 'worker')).toMatchObject({
      support: 'supported', readiness: 'unknown', reason: null
    });
    expect(agentBackendExecutionStatus('ollama', 'debug', 'orchestrator')).toMatchObject({
      support: 'unsupported', readiness: 'unavailable', reason: 'ollama-orchestrator-unavailable'
    });
  });
});
