import { afterEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { askClaude } from '../src/main/claude-planner.js';

const image = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#123456' } }).jpeg().toBuffer();
const signal = new AbortController().signal;
const prompt = { system: 'S', text: 'T', images: [image] };
const answer = (stop_reason = 'end_turn') => ({
  id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-6', stop_reason, stop_sequence: null,
  content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: '{"answer":"yes"}' }],
  usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 }
});
const replying = (status: number, body: unknown) => vi.fn(async (_url: unknown, _init?: RequestInit) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-should-retry': 'false' } }));
const refused = (type: string, message: string) => ({ type: 'error', error: { type, message } });
const ask = (request: ReturnType<typeof replying>, log = vi.fn(), active = signal) =>
  askClaude('test-key', prompt, active, log, request as unknown as typeof fetch);

afterEach(() => { vi.unstubAllEnvs(); });

describe('Claude as Echo planner', () => {
  it('sends the screenshot and cached instructions to Sonnet 5.6 and returns only the text', async () => {
    const request = replying(200, answer());
    const log = vi.fn();
    expect(await ask(request, log)).toBe('{"answer":"yes"}');
    const body = JSON.parse(String(request.mock.calls[0]![1]!.body));
    expect(body).toMatchObject({ model: 'claude-sonnet-5-6', output_config: { effort: 'medium' }, system: [{ text: 'S', cache_control: { type: 'ephemeral' } }] });
    expect(body.messages[0].content.map((part: { type: string }) => part.type)).toEqual(['image', 'text']);
    expect(Buffer.from(body.messages[0].content[0].source.data, 'base64').subarray(0, 2).toString('hex')).toBe('ffd8');
    for (const unsupported of ['temperature', 'top_p', 'thinking', 'tool_choice', 'fallbacks']) expect(body).not.toHaveProperty(unsupported);
    expect(log.mock.calls.flat().join()).toBe('echo planner: Claude tokens in=10 out=5 cache-read=900 cache-write=0');
  });

  it('sends the stored key only to Anthropic, whatever the environment says', async () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://elsewhere.example');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'other');
    const request = replying(200, answer());
    await ask(request);
    const [url, init] = request.mock.calls[0]!;
    const headers = new Headers(init!.headers);
    expect(new URL(String(url)).origin).toBe('https://api.anthropic.com');
    expect(headers.get('authorization')).toBe('Bearer test-key');
  });

  it.each([
    [401, 'authentication_error', 'invalid x-api-key', 'not_ready', 'did not accept the API key'],
    [403, 'permission_error', 'no', 'not_ready', 'may not use'],
    [404, 'not_found_error', 'no', 'not_ready', 'not available'],
    [400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.', 'not_ready', 'no credit left'],
    [429, 'rate_limit_error', 'slow down', 'provider_failed', 'limit'],
    [500, 'api_error', 'broken', 'provider_failed', 'Anthropic error 500']
  ])('explains a %i answer', async (status, type, message, code, text) => {
    await expect(ask(replying(status, refused(type, message)))).rejects.toMatchObject({ code, message: expect.stringContaining(text) });
  });

  it.each([['refusal', 'declined'], ['max_tokens', 'before its answer was complete']])('does not plan from a %s answer', async (reason, text) => {
    await expect(ask(replying(200, answer(reason)))).rejects.toMatchObject({ code: 'provider_failed', message: expect.stringContaining(text) });
  });

  it('stays cancelled when Echo cancels', async () => {
    const cancel = new AbortController();
    cancel.abort();
    await expect(ask(replying(200, answer()), vi.fn(), cancel.signal)).rejects.not.toHaveProperty('code', 'provider_failed');
  });
});
