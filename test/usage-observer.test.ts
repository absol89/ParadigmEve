import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const script = readFileSync(new URL('../extension/usage.js', import.meta.url), 'utf8');
function harness(enabled = true) {
  const posts: Array<Record<string, any>> = [];
  let now = Date.parse('2026-09-05T12:00:00Z');
  class Clock extends Date { static override now() { return now; } }
  let response: unknown;
  let nextBodyGate: Promise<void> | null = null;
  const listeners = new Map<string, Array<{ handler: (event: unknown) => void; once: boolean }>>();
  const document = { readyState: 'loading' };
  const window = {
    fetch: (..._args: unknown[]) => Promise.resolve(response),
    postMessage: (data: unknown) => posts.push(JSON.parse(JSON.stringify(data))),
    addEventListener: (type: string, handler: (event: unknown) => void, options?: { once?: boolean }) => {
      const rows = listeners.get(type) ?? [];
      rows.push({ handler, once: options?.once === true });
      listeners.set(type, rows);
    },
    removeEventListener: (type: string, handler: (event: unknown) => void) => {
      listeners.set(type, (listeners.get(type) ?? []).filter(row => row.handler !== handler));
    }
  };
  const dispatch = (type: string, event: unknown) => {
    const rows = listeners.get(type) ?? [];
    listeners.set(type, rows.filter(row => !row.once));
    for (const row of rows) row.handler(event);
  };
  const policy = (on: boolean) => {
    enabled = on;
    dispatch('message', { source: window, origin: 'https://chatgpt.com', data: { type: 'cos-usage-policy', until: on ? now + 60_000 : 0 } });
  };
  const inject = (source = script) => {
    runInNewContext(source, { window, document, location: { origin: 'https://chatgpt.com' }, URL, Date: Clock, TextDecoder, setTimeout, clearTimeout });
    policy(enabled);
  };
  inject();
  async function feed(data: unknown, url = 'https://chatgpt.com/backend-api/wham/usage', init: Record<string, unknown> = {}) {
    let done: () => void = () => {};
    const inspected = new Promise<void>(resolve => { done = resolve; });
    let read = false;
    const bodyGate = nextBodyGate; nextBodyGate = null;
    const body = new TextEncoder().encode(JSON.stringify(data));
    response = { url, ok: true, headers: { get: () => 'application/json' }, clone: () => ({ body: { getReader: () => ({
      read: async () => { await bodyGate; return read ? { done: true } : (read = true, { done: false, value: body }); },
      cancel: async () => { done(); }
    }) } }) };
    const expectedResponse = response;
    const returned = await window.fetch('/endpoint', { headers: { Authorization: 'private-test-value' }, ...init });
    expect(returned).toBe(expectedResponse);
    if (enabled && new URL(url).origin === 'https://chatgpt.com' && /^\/backend-api\/(wham\/usage|conversation\/init|conversation\/prepare|models)$/.test(new URL(url).pathname)) await inspected;
    else await new Promise(resolve => setTimeout(resolve, 0));
  }
  async function feedSse(chunks: string[], init: Record<string, unknown> = { method: 'POST' }, url = 'https://chatgpt.com/backend-api/conversation') {
    let done: () => void = () => {};
    const inspected = new Promise<void>(resolve => { done = resolve; });
    let at = 0;
    response = {
      url,
      ok: true,
      headers: { get: () => 'text/event-stream; charset=utf-8' },
      clone: () => ({ body: { getReader: () => ({
        read: async () => at < chunks.length
          ? { done: false, value: new TextEncoder().encode(chunks[at++]!) }
          : { done: true },
        cancel: async () => { done(); }
      }) } })
    };
    const returned = await window.fetch('/backend-api/conversation', init);
    expect(returned).toBe(response);
    if (String(init.method || 'GET').toUpperCase() === 'POST' && new URL(url).origin === 'https://chatgpt.com' && /^\/backend-api\/(?:f\/)?conversation$/.test(new URL(url).pathname)) await inspected;
    else await new Promise(resolve => setTimeout(resolve, 0));
  }
  async function openSse() {
    let cancelled = false;
    let waiting: ((result: { done: boolean; value?: Uint8Array }) => void) | null = null;
    const queued: Array<{ done: boolean; value?: Uint8Array }> = [];
    const reader = {
      read: () => cancelled ? Promise.resolve({ done: true }) : queued.length > 0
        ? Promise.resolve(queued.shift()!)
        : new Promise<{ done: boolean; value?: Uint8Array }>(resolve => { waiting = resolve; }),
      cancel: async () => {
        cancelled = true;
        if (waiting) { const resolve = waiting; waiting = null; resolve({ done: true }); }
      }
    };
    response = {
      url: 'https://chatgpt.com/backend-api/conversation', ok: true,
      headers: { get: () => 'text/event-stream' },
      clone: () => ({ body: { getReader: () => reader } })
    };
    const expected = response;
    expect(await window.fetch('/backend-api/conversation', { method: 'POST' })).toBe(expected);
    await new Promise(resolve => setTimeout(resolve, 0));
    return {
      cancelled: () => cancelled,
      push: (data: string) => {
        const value = { done: false, value: new TextEncoder().encode(data) };
        if (waiting) { const resolve = waiting; waiting = null; resolve(value); }
        else queued.push(value);
      }
    };
  }
  return {
    inject,
    policy,
    markLegacy: () => { (window as typeof window & { __cosUsageObserver?: unknown }).__cosUsageObserver = true; },
    posts,
    feed,
    feedSse,
    openSse,
    replaceFetch: (wrapExisting = false) => {
      const previous = window.fetch;
      const replacement = (...args: unknown[]) => wrapExisting ? previous(...args) : Promise.resolve(response);
      window.fetch = replacement;
      return replacement;
    },
    ready: () => { document.readyState = 'interactive'; dispatch('DOMContentLoaded', {}); },
    resumeSend: () => dispatch('cos-resume-send-observer', {}),
    notFound: async (url: string) => {
      response = { url, status: 404, ok: false, headers: { get: () => '' } };
      await window.fetch(url, { method: 'POST' });
      await new Promise(resolve => setTimeout(resolve, 0));
    },
    pagehide: () => dispatch('pagehide', {}),
    currentFetch: () => window.fetch,
    holdNextBody: () => { let release = () => {}; nextBodyGate = new Promise<void>(resolve => { release = resolve; }); return () => release(); },
    advance: (ms: number) => { now += ms; },
    request: (source: unknown = window, origin = 'https://chatgpt.com') => dispatch('message', { source, origin, data: { type: 'cos-usage-request' } })
  };
}

describe('MAIN-world usage projection', () => {
  it('starts disabled, only projects on explicit opt-in, and keeps exact request identity when disabled', async () => {
    const h = harness(false);
    await h.feed({ model_limits: [{ model_slug: 'gpt-example', remaining: 3 }] });
    h.request();
    expect(h.posts).toEqual([]);
    const conversationId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    await h.feedSse([`data: {"conversation_id":"${conversationId}","message":{"metadata":{"request_id":"wfr_identity"}}}\n\n`]);
    expect(h.posts).toEqual([{ type: 'cos-request-origin', conversationId, requestIds: ['wfr_identity'], observedAt: expect.any(Number) }]);
    h.policy(true);
    await h.feed({ model_limits: [{ model_slug: 'gpt-example', remaining: 2 }] });
    expect(h.posts.at(-1)?.type).toBe('cos-usage');
    h.policy(false);
    h.request();
    await h.feed({ model_limits: [{ model_slug: 'gpt-example', remaining: 1 }] });
    expect(h.posts).toHaveLength(2);
  });
  it('leaves a legacy observer alone until normal reload instead of layering fetch owners', () => {
    const h = harness();
    h.markLegacy();
    const current = h.currentFetch();
    h.inject();
    expect(h.currentFetch()).toBe(current);
  });
  it('replaces an older observer without disturbing a provider fetch wrapper or retaining readers', async () => {
    const h = harness();
    const old = await h.openSse();
    h.replaceFetch(true);
    h.inject(script.replace('OBSERVER_VERSION = 4', 'OBSERVER_VERSION = 5'));
    expect(old.cancelled()).toBe(true);
    const current = h.currentFetch();
    h.inject(script.replace('OBSERVER_VERSION = 4', 'OBSERVER_VERSION = 5'));
    expect(h.currentFetch()).toBe(current);
    await h.feed({ model_limits: [{ model_slug: 'new-model', remaining: 2 }] });
    expect(h.posts).toHaveLength(1);
    h.request();
    expect(h.posts).toHaveLength(2);
  });

  it('reports only a 404 from the exact resume routes as a lost stream', async () => {
    const h = harness();
    await h.notFound('https://chatgpt.com/backend-api/f/conversation/resume?x=1');
    await h.notFound('https://chatgpt.com/backend-api/conversation/resume');
    expect(h.posts.map(post => post.type)).toEqual(['cos-stream-lost', 'cos-stream-lost']);
    await h.notFound('https://chatgpt.com/backend-api/conversations/resume');
    await h.notFound('https://example.com/backend-api/f/conversation/resume');
    expect(h.posts).toHaveLength(2);
  });

  it('observes exact resumed conversation streams but rejects unrelated resume routes', async () => {
    const h = harness();
    const frame = 'data: {"conversation_id":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee","metadata":{"request_id":"wfr_resume"}}\n\n';
    await h.feedSse([frame], { method: 'POST' }, 'https://chatgpt.com/backend-api/f/conversation/resume');
    expect(h.posts).toHaveLength(1);
    await h.feedSse([frame], { method: 'POST' }, 'https://chatgpt.com/backend-api/conversation/resume');
    await h.feedSse([frame], { method: 'POST' }, 'https://chatgpt.com/backend-api/f/conversation/resume/other');
    expect(h.posts).toHaveLength(1);
  });

  it('retains supported model counts without requiring a reset timestamp', async () => {
    const h = harness();
    await h.feed({ model_limits: [{ model_slug: 'model-a', remaining: 3 }, { model_slug: 'model-b', remaining: 0, resets_after: 'invalid' }, { model_slug: 'unknown' }] });
    expect(h.posts[0]?.rows).toEqual([
      expect.objectContaining({ model: 'model-a', remaining: 3, resetAt: null }),
      expect.objectContaining({ model: 'model-b', remaining: 0, resetAt: null })
    ]);
  });
  it('rejects an older response completing after a newer recognized snapshot, even within one millisecond', async () => {
    const h = harness();
    const release = h.holdNextBody();
    const old = h.feed({ limits_progress: [{ model_slug: 'old-model', remaining: 3 }] });
    await h.feed({ limits_progress: [] });
    release(); await old;
    expect(h.posts).toHaveLength(1);
    expect(h.posts[0]?.rows).toEqual([]);
    h.request();
    expect(h.posts[1]?.rows).toEqual([]);
  });
  it('preserves invocation time and does not let unrelated newer responses suppress quota evidence', async () => {
    const h = harness();
    const release = h.holdNextBody();
    const old = h.feed({ limits_progress: [{ model_slug: 'model-a', remaining: 3 }] });
    h.advance(2000);
    await h.feed({ models: [] }, 'https://chatgpt.com/backend-api/models');
    release(); await old;
    expect(h.posts).toHaveLength(1);
    expect(h.posts[0]?.observedAt).toBe(Date.parse('2026-09-05T12:00:00Z'));
  });
  it('projects shared percentage windows without copying credentials or inventing a model balance', async () => {
    const h = harness();
    await h.feed({ access_token: 'secret', email: 'private@example.test', rate_limit: { primary_window: { used_percent: 25, reset_at: 1900000000, limit_window_seconds: 18000 } } });
    expect(h.posts).toEqual([{ type: 'cos-usage', observedAt: expect.any(Number), rows: [{ model: 'Shared usage', scope: 'shared', remaining: null, remainingPercent: 75, resetAt: 1900000000000, windowSeconds: 18000 }] }]);
    expect(JSON.stringify(h.posts)).not.toMatch(/secret|private|Authorization/);
  });

  it('keeps model and feature evidence separate', async () => {
    const h = harness();
    await h.feed({ conversation_detail_metadata: { limits_progress: [{ feature_name: 'deep-research', remaining: 5 }, { model_slug: 'gpt-example', remaining: 2 }], model_limits: [{ model_slug: 'gpt-exhausted', resets_after: '2030-01-01T00:00:00Z' }] } }, 'https://chatgpt.com/backend-api/conversation/init');
    expect(h.posts[0]?.rows).toEqual([
      expect.objectContaining({ model: 'gpt-exhausted', scope: 'model', remaining: null }),
      expect.objectContaining({ model: 'deep-research', scope: 'feature', remaining: 5 }),
      expect.objectContaining({ model: 'gpt-example', scope: 'model', remaining: 2 })
    ]);
  });

  it('ignores foreign and unrelated responses, invalid counts and oversized payloads', async () => {
    const h = harness();
    const valid = { rate_limit: { primary_window: { used_percent: 20 } } };
    await h.feed(valid, 'https://example.test/backend-api/wham/usage');
    await h.feed(valid, 'https://chatgpt.com/backend-api/conversations');
    await h.feed({ limits_progress: [{ model_slug: 'gpt-example', remaining: -2 }, { model_slug: 'gpt-other', remaining: '3' }], rate_limit: { primary_window: { used_percent: 101 } } });
    await h.feed({ ...valid, padding: 'x'.repeat(513 * 1024) });
    expect(h.posts).toEqual([{ type: 'cos-usage', observedAt: expect.any(Number), rows: [] }]);
  });

  it('does not emit zero reset timestamps or durations rejected by the app schema', async () => {
    const h = harness();
    await h.feed({ rate_limit: { primary_window: { used_percent: 20, reset_at: 0, limit_window_seconds: 0 } } });
    expect(h.posts[0]?.rows[0]).toMatchObject({ remainingPercent: 80, resetAt: null, windowSeconds: null });
  });

  it('only replays to an exact same-page request', async () => {
    const h = harness();
    await h.feed({ rate_limit: { primary_window: { used_percent: 20 } } });
    h.request({}, 'https://chatgpt.com');
    h.request(undefined, 'https://example.test');
    expect(h.posts).toHaveLength(1);
    h.advance(1000);
    h.request();
    expect(h.posts).toHaveLength(2);
    expect(h.posts[1]?.observedAt).toBe(h.posts[0]?.observedAt);
    h.advance(60_000);
    h.request();
    expect(h.posts).toHaveLength(2);
  });

  it('emits an empty recognized quota snapshot but abstains on unrelated model metadata', async () => {
    const h = harness();
    await h.feed({ models: [{ slug: 'gpt-example', title: 'Example', max_tokens: 100000 }] }, 'https://chatgpt.com/backend-api/models');
    expect(h.posts).toEqual([]);
    await h.feed({ conversation_detail_metadata: { model_limits: [], limits_progress: [] } }, 'https://chatgpt.com/backend-api/conversation/prepare');
    expect(h.posts).toEqual([{ type: 'cos-usage', observedAt: expect.any(Number), rows: [] }]);
  });

  it('bounds the complete projection and rejects labels that could carry private or executable text', async () => {
    const h = harness();
    await h.feed({ limits_progress: [{ model_slug: 'private@example.test', remaining: 3 }, { feature_name: '<script>secret</script>', remaining: 5 }] });
    expect(h.posts[0]?.rows).toEqual([]);
    await h.feed({
      model_limits: Array.from({ length: 45 }, (_, i) => ({ model_slug: `model-${i}`, resets_after: '2030-01-01T00:00:00Z' })),
      limits_progress: Array.from({ length: 45 }, (_, i) => ({ feature_name: `feature-${i}`, remaining: 3 })),
      rate_limit: { primary_window: { used_percent: 20 } }
    });
    expect(h.posts[1]?.rows).toHaveLength(80);
    expect(JSON.stringify(h.posts)).not.toMatch(/private@example|<script>/);
  });

  it('publishes an exact conversation/request pair from a chunked live response before React renders it', async () => {
    const h = harness();
    const conversationId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    await h.feedSse([
      `data: {"conversation_id":"${conversationId}","message":{"metadata":{"request_`,
      'id":"wfr_early_exact"},"content":{"parts":["private prompt and tool args"]}}}\n\n',
      `data: {"conversation_id":"${conversationId}","message":{"metadata":{"request_id":"wfr_early_exact"}}}\n\n`,
      `data: {"conversation_id":"${conversationId}","message":{"metadata":{"request_id":"wfr_second"}}}\n\n`
    ]);

    expect(h.posts).toEqual([
      { type: 'cos-request-origin', conversationId, requestIds: ['wfr_early_exact'], observedAt: expect.any(Number) },
      { type: 'cos-request-origin', conversationId, requestIds: ['wfr_second'], observedAt: expect.any(Number) }
    ]);
    expect(JSON.stringify(h.posts)).not.toContain('private prompt');
    expect(JSON.stringify(h.posts)).not.toContain('tool args');
  });

  it('retires the oldest cloned stream reader and observes the newest after a third response', async () => {
    const h = harness();
    const oldest = await h.openSse();
    const middle = await h.openSse();
    const newest = await h.openSse();
    expect(oldest.cancelled()).toBe(true);
    expect(middle.cancelled()).toBe(false);
    expect(newest.cancelled()).toBe(false);
    const conversationId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    newest.push(`data: {"conversation_id":"${conversationId}","metadata":{"request_id":"wfr_after_allow_once"}}\n\n`);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(h.posts).toContainEqual({ type: 'cos-request-origin', conversationId,
      requestIds: ['wfr_after_allow_once'], observedAt: expect.any(Number) });
    h.pagehide();
    expect(middle.cancelled()).toBe(true);
    expect(newest.cancelled()).toBe(true);
  });

  it('accepts the current UUID-shaped opaque request id from the same exact stream metadata field', async () => {
    const h = harness();
    const conversationId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const requestId = 'b9a490b5-bf74-40bf-88f7-2bdda19bcc9c';
    await h.feedSse([`data: {"conversation_id":"${conversationId}","message":{"metadata":{"request_id":"${requestId}"}}}\n\n`]);
    expect(h.posts).toEqual([
      { type: 'cos-request-origin', conversationId, requestIds: [requestId], observedAt: expect.any(Number) }
    ]);
  });

  it('reattaches after the page runtime replaces fetch during startup', async () => {
    const h = harness();
    const replacement = h.replaceFetch();
    expect(h.currentFetch()).toBe(replacement);
    h.ready();
    expect(h.currentFetch()).not.toBe(replacement);
    const conversationId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

    await h.feedSse([`data: {"conversation_id":"${conversationId}","metadata":{"request_id":"wfr_after_runtime_wrap"}}\n\n`]);

    expect(h.posts).toEqual([
      { type: 'cos-request-origin', conversationId, requestIds: ['wfr_after_runtime_wrap'], observedAt: expect.any(Number) }
    ]);
  });

  it('preserves a page wrapper that delegates to the earlier observer without recursion or duplicate inspection', async () => {
    const h = harness();
    h.replaceFetch(true);
    h.ready();
    const conversationId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    await h.feedSse([`data: {"conversation_id":"${conversationId}","metadata":{"request_id":"wfr_nested_wrapper"}}\n\n`]);
    expect(h.posts).toEqual([
      { type: 'cos-request-origin', conversationId, requestIds: ['wfr_nested_wrapper'], observedAt: expect.any(Number) }
    ]);
  });

  it('restores early resume request evidence if the provider replaces fetch after DOM readiness', async () => {
    const h = harness();
    h.ready();
    const replacement = h.replaceFetch();
    expect(h.currentFetch()).toBe(replacement);
    // The app has already armed the irreversible destination Send. Its isolated script
    // re-arms the observer synchronously before the native click, not by a later timer.
    h.resumeSend();
    expect(h.currentFetch()).not.toBe(replacement);
    const conversationId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const token = '0123456789abcdef0123456789abcdef';
    await h.feedSse([
      'data: ' + JSON.stringify({ type: 'stream_handoff', conversation_id: conversationId }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'input_message', input_message: { content: { parts: [`[[CLF-RESUME:${token}]]\n\ncarry the private handoff`] }, metadata: { request_id: 'wfr_resumed_early' } } }) + '\n\n'
    ], { method: 'POST' }, 'https://chatgpt.com/backend-api/f/conversation');
    expect(h.posts).toEqual([
      { type: 'cos-conversation-origin', conversationId, observedAt: expect.any(Number) },
      { type: 'cos-resume-origin', conversationId, token, observedAt: expect.any(Number) },
      { type: 'cos-request-origin', conversationId, requestIds: ['wfr_resumed_early'], observedAt: expect.any(Number) }
    ]);
    expect(JSON.stringify(h.posts)).not.toContain('private handoff');
  });

  it('supports the f/conversation endpoint and bounds request ids to sixteen per stream', async () => {
    const h = harness();
    const conversationId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    await h.feedSse(Array.from({ length: 20 }, (_, i) =>
      'data: ' + JSON.stringify({ conversation_id: conversationId, message: { metadata: { request_id: 'wfr_limit_' + i } } }) + '\r\n\r\n'
    ), { method: 'POST' }, 'https://chatgpt.com/backend-api/f/conversation');
    expect(h.posts).toHaveLength(16);
  });

  it('joins the request id ChatGPT now sends after its handoff event, within that one response only', async () => {
    // Current /f/conversation shape (upstream chat-on-steroids #414, live 2026-09-26): the handoff
    // event names the conversation, and the input_message event after it carries the request id
    // with no conversation_id.
    const h = harness();
    const a = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const b = '11111111-2222-4333-8444-555555555555';
    const f = 'https://chatgpt.com/backend-api/f/conversation';
    await h.feedSse([
      'data: ' + JSON.stringify({ type: 'stream_handoff', conversation_id: a, turn_topic_id: 'topic-1' }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'input_message', input_message: { metadata: { request_id: 'wfr_split_event' } } }) + '\n\n'
    ], { method: 'POST' }, f);
    expect(h.posts).toEqual([
      { type: 'cos-conversation-origin', conversationId: a, observedAt: expect.any(Number) },
      { type: 'cos-request-origin', conversationId: a, requestIds: ['wfr_split_event'], observedAt: expect.any(Number) }
    ]);

    // A response that has named no conversation proves nothing, and one that names a second
    // conversation retires the first for the rest of the response.
    await h.feedSse([
      'data: ' + JSON.stringify({ type: 'input_message', input_message: { metadata: { request_id: 'wfr_unnamed' } } }) + '\n\n'
    ], { method: 'POST' }, f);
    await h.feedSse([
      'data: ' + JSON.stringify({ type: 'stream_handoff', conversation_id: a }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'stream_handoff', conversation_id: b }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'input_message', input_message: { metadata: { request_id: 'wfr_after_contradiction' } } }) + '\n\n'
    ], { method: 'POST' }, f);
    expect(h.posts).toHaveLength(2);
  });
  it('projects only the server input-message resume marker when React has not mounted the user row', async () => {
    const h = harness();
    const chat = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const token = '0123456789abcdef0123456789abcdef';
    await h.feedSse([
      'data: ' + JSON.stringify({ type: 'stream_handoff', conversation_id: chat }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'input_message', input_message: { content: { parts: [`[[CLF-RESUME:${token}]]\n\nprivate handoff data`] } } }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'input_message', input_message: { content: { parts: [`[[CLF-RESUME:${token}]]\n\nprivate handoff data`] } } }) + '\n\n'
    ], { method: 'POST' }, 'https://chatgpt.com/backend-api/f/conversation');
    expect(h.posts).toEqual([
      { type: 'cos-conversation-origin', conversationId: chat, observedAt: expect.any(Number) },
      { type: 'cos-resume-origin', conversationId: chat, token, observedAt: expect.any(Number) }
    ]);
    expect(JSON.stringify(h.posts)).not.toContain('private handoff');
  });
  it('projects a fresh conversation id from stream_handoff even when input_message omits authored content', async () => {
    const h = harness();
    const chat = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    await h.feedSse([
      'data: ' + JSON.stringify({ type: 'stream_handoff', conversation_id: chat }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'input_message', input_message: { metadata: {} } }) + '\n\n'
    ], { method: 'POST' }, 'https://chatgpt.com/backend-api/f/conversation');
    expect(h.posts).toEqual([{ type: 'cos-conversation-origin', conversationId: chat, observedAt: expect.any(Number) }]);
  });
  it('does not project a generic conversation origin from input_message without a stream_handoff in that response', async () => {
    const h = harness();
    const chat = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    await h.feedSse([
      'data: ' + JSON.stringify({ type: 'input_message', conversation_id: chat, input_message: { metadata: {} } }) + '\n\n'
    ], { method: 'POST' }, 'https://chatgpt.com/backend-api/f/conversation');
    expect(h.posts).toEqual([]);
  });
  // Shapes read from a live fresh Temporary Chat on 2026-10-13: the first answer of a new chat has no
  // input_message and no stream_handoff. It opens with resume_conversation_token, then delta frames
  // whose conversation and request id sit one level in, on v. A Compact & Resume bootstrap is always
  // such a first answer, so these frames are its only early identity proof.
  const delta = (conversationId: string, requestId: string, role = 'assistant') => 'event: delta\n' +
    'data: ' + JSON.stringify({ p: '', o: 'add', v: { message: { author: { role }, content: { content_type: 'text', parts: [''] },
      metadata: { request_id: requestId } }, conversation_id: conversationId, error: null, error_code: null }, c: 0 }) + '\n\n';
  it('projects a fresh chat first answer from its delta frames, before the stream ends', async () => {
    const h = harness();
    const chat = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    await h.feedSse([
      'event: delta_encoding\ndata: "v1"\n\n',
      'data: ' + JSON.stringify({ type: 'resume_conversation_token', kind: 'conversation', token: 'opaque', conversation_id: chat }) + '\n\n',
      delta(chat, 'req_fresh_first'),
      'event: delta\ndata: ' + JSON.stringify({ v: [{ p: '/message/content/parts/0', o: 'append', v: 'Hello' }], c: 1 }) + '\n\n'
    ], { method: 'POST' }, 'https://chatgpt.com/backend-api/f/conversation');
    expect(h.posts).toEqual([
      { type: 'cos-conversation-origin', conversationId: chat, observedAt: expect.any(Number) },
      { type: 'cos-request-origin', conversationId: chat, requestIds: ['req_fresh_first'], observedAt: expect.any(Number) }
    ]);
  });
  it('abstains when a delta frame names a different conversation than its response', async () => {
    const h = harness();
    const chat = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff', other = 'cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa';
    await h.feedSse([
      'data: ' + JSON.stringify({ type: 'resume_conversation_token', conversation_id: chat }) + '\n\n',
      delta(other, 'req_foreign')
    ], { method: 'POST' }, 'https://chatgpt.com/backend-api/f/conversation');
    expect(h.posts).toEqual([]);
  });
  it('does not take a conversation id quoted inside streamed text for the frame owner', async () => {
    const h = harness();
    const chat = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff', quoted = 'cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa';
    await h.feedSse([
      'event: delta\ndata: ' + JSON.stringify({ v: [{ p: '/message/content/parts/0', o: 'append', v: `"conversation_id":"${quoted}"` }], c: 3 }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'resume_conversation_token', conversation_id: chat }) + '\n\n',
      delta(chat, 'req_after_quote')
    ], { method: 'POST' }, 'https://chatgpt.com/backend-api/f/conversation');
    expect(h.posts).toEqual([
      { type: 'cos-conversation-origin', conversationId: chat, observedAt: expect.any(Number) },
      { type: 'cos-request-origin', conversationId: chat, requestIds: ['req_after_quote'], observedAt: expect.any(Number) }
    ]);
    expect(JSON.stringify(h.posts)).not.toContain(quoted);
  });

  it('does not mistake assistant text, tool arguments, or an unbound input event for an accepted resume', async () => {
    const h = harness();
    const token = '0123456789abcdef0123456789abcdef';
    const chat = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    for (const event of [
      { type: 'input_message', input_message: { content: { parts: [`[[CLF-RESUME:${token}]] secret`] } } },
      { conversation_id: chat, type: 'assistant_message', message: { content: { parts: [`[[CLF-RESUME:${token}]] secret`] } } },
      { conversation_id: chat, type: 'input_message', tool_arguments: { content: { parts: [`[[CLF-RESUME:${token}]] secret`] } } }
    ]) await h.feedSse(['data: ' + JSON.stringify(event) + '\n\n']);
    expect(h.posts).toEqual([]);
  });

  it('does not turn quoted text, tool arguments or cross-event identifiers into ownership', async () => {
    const h = harness();
    const a = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    for (const event of [
      { conversation_id: a, tool_arguments: { request_id: 'wfr_argument' } },
      { conversation_id: a, message: { content: { parts: ['{"request_id":"wfr_quoted"}'] } } },
      { conversation_id: a },
      { metadata: { request_id: 'wfr_separate_event' } }
    ]) await h.feedSse(['data: ' + JSON.stringify(event) + '\n\n']);
    await h.feedSse(['data: ' + JSON.stringify({ conversation_id: a, metadata: { request_id: 'wfr_foreign' } }) + '\n\n'],
      { method: 'POST' }, 'https://example.com/backend-api/conversation');
    expect(h.posts).toEqual([]);
  });

  it('ignores non-POST, foreign, malformed and contradictory stream identity', async () => {
    const h = harness();
    const a = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const b = '11111111-2222-4333-8444-555555555555';
    await h.feedSse([`data: {"conversation_id":"${a}","request_id":"wfr_get"}\n\n`], { method: 'GET' });
    await h.feedSse([`data: {"conversation_id":"${a}","metadata":{"request_id":"not.a.valid.id"}}\n\n`]);
    await h.feedSse([`data: {"conversation_id":"${a}","nested":{"conversation_id":"${b}"},"request_id":"wfr_conflict"}\n\n`]);
    expect(h.posts).toEqual([]);
  });
});
