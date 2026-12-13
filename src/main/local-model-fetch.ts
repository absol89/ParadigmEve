import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';

export const localModelFetch: typeof fetch = async (input, init = {}) => {
  if (input instanceof Request) return globalThis.fetch(input, init);
  const url = new URL(String(input));
  const body = init.body;
  const client = url.protocol === 'http:' ? http : url.protocol === 'https:' ? https : null;
  if (!client || (body != null && typeof body !== 'string')) return globalThis.fetch(input, init);
  const signal = init.signal ?? undefined;
  signal?.throwIfAborted();
  const method = (init.method ?? 'GET').toUpperCase();
  return new Promise<Response>((resolve, reject) => {
    const request = client.request(url, { method, headers: Object.fromEntries(new Headers(init.headers)), signal }, (response) => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400 && init.redirect === 'error') {
        response.resume();
        reject(new TypeError('fetch failed', { cause: new Error(`unexpected redirect (${status})`) }));
        return;
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(response.headers)) {
        for (const item of ([] as string[]).concat(value ?? [])) headers.append(name, item);
      }
      const empty = method === 'HEAD' || status === 204 || status === 304;
      if (empty) response.resume();
      try {
        resolve(new Response(empty ? null : (Readable.toWeb(response) as ReadableStream<Uint8Array>), {
          status, statusText: response.statusMessage ?? '', headers
        }));
      } catch (error) {
        response.destroy();
        reject(new TypeError('fetch failed', { cause: error }));
      }
    });
    request.on('error', (error) => reject(signal?.aborted ? signal.reason : new TypeError('fetch failed', { cause: error })));
    request.end(body ?? undefined);
  });
};
