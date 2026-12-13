import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { localModelFetch } from '../src/main/local-model-fetch.js';

// A stand-in for Ollama's daemon: NDJSON that arrives in pieces, an endpoint that never answers,
// and a redirect.
let base = '';
const server = http.createServer((req, res) => {
  if (req.url === '/api/chat') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'x-echo': JSON.parse(body).model });
      res.write('{"message":{"content":"Hel"},"done":false}\n');
      setTimeout(() => res.end('{"message":{"content":"lo"},"done":true}\n'), 20);
    });
  } else if (req.url === '/redirect') {
    res.writeHead(302, { location: '/api/chat' }).end();
  } else if (req.url === '/empty') {
    res.writeHead(204).end();
  } else if (req.url !== '/hang') {
    res.writeHead(404).end('missing');
  }
});
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });

it('posts a string body and streams the reply like fetch', async () => {
  const response = await localModelFetch(`${base}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'nanbeige' })
  });
  expect(response.ok).toBe(true);
  expect(response.headers.get('x-echo')).toBe('nanbeige');
  expect((await response.text()).trim().split('\n').map((line) => JSON.parse(line).message.content).join('')).toBe('Hello');
});

it('reports status codes and empty bodies like fetch', async () => {
  const missing = await localModelFetch(`${base}/nothing`);
  expect(missing.status).toBe(404);
  expect(await missing.text()).toBe('missing');
  const empty = await localModelFetch(`${base}/empty`);
  expect(empty.status).toBe(204);
  expect(empty.body).toBeNull();
});

it('refuses a redirect when the caller asks for redirect: error', async () => {
  await expect(localModelFetch(`${base}/redirect`, { redirect: 'error' })).rejects.toThrow('fetch failed');
});

it('ends a request that never answers when the turn is stopped', async () => {
  const controller = new AbortController();
  const pending = localModelFetch(`${base}/hang`, { signal: controller.signal });
  setTimeout(() => controller.abort(new Error('stopped by the user')), 30);
  await expect(pending).rejects.toThrow('stopped by the user');
  await expect(localModelFetch(`${base}/hang`, { signal: AbortSignal.abort(new Error('already stopped')) })).rejects.toThrow('already stopped');
});

it('leaves non-string bodies and other schemes to the global fetch', async () => {
  const stub = vi.fn(async () => new Response('remote'));
  vi.stubGlobal('fetch', stub);
  try {
    await localModelFetch('https://ollama.example.ts.net/v1/chat/completions', { method: 'POST', body: new Uint8Array([1]) });
    await localModelFetch(`${base}/api/chat`, { method: 'POST', body: new Uint8Array([1]) });
    await localModelFetch('data:text/plain,hello');
    expect(stub).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('sends HTTPS model requests through node:https with the same redirect and abort handling', async () => {
  const https = (await import('node:https')).default;
  const { EventEmitter } = await import('node:events');
  const { Readable } = await import('node:stream');
  const seen: Array<{ url: string; signal?: AbortSignal }> = [];
  const spy = vi.spyOn(https, 'request').mockImplementation(((url: URL, options: { signal?: AbortSignal }, callback: (response: unknown) => void) => {
    seen.push({ url: String(url), signal: options.signal });
    const request = Object.assign(new EventEmitter(), {
      end: () => {
        const redirect = url.pathname === '/redirect';
        const response = Object.assign(Readable.from(redirect ? [] : [Buffer.from('{"ok":true}')]), {
          statusCode: redirect ? 302 : 200, statusMessage: '', headers: { 'content-type': 'application/json' }
        });
        queueMicrotask(() => callback(response));
      }
    });
    return request;
  }) as unknown as typeof https.request);
  const globalFetch = vi.spyOn(globalThis, 'fetch');
  try {
    const controller = new AbortController();
    const response = await localModelFetch('https://ollama.example.ts.net/v1/chat/completions', {
      method: 'POST', body: '{}', signal: controller.signal
    });
    expect(await response.json()).toEqual({ ok: true });
    expect(seen[0]).toMatchObject({ url: 'https://ollama.example.ts.net/v1/chat/completions', signal: controller.signal });
    await expect(localModelFetch('https://ollama.example.ts.net/redirect', { redirect: 'error' })).rejects.toThrow('fetch failed');
    await expect(localModelFetch('https://ollama.example.ts.net/v1/models', { signal: AbortSignal.abort(new Error('already stopped')) }))
      .rejects.toThrow('already stopped');
    expect(globalFetch).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
    globalFetch.mockRestore();
  }
});
