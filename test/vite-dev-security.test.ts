import { request } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'vite';
import {
  assertViteLoopbackHost,
  viteDevelopmentSecurityPlugin,
  viteIncidentRemoteScope,
  viteIncidentSignature,
  type ViteIncidentEvent
} from '../src/shared/vite-dev-security.js';

describe('CVE-2026-140097 development-server safeguards', () => {
  it('refuses wildcard and network-facing hosts, including CLI overrides', () => {
    for (const host of ['127.0.0.1', 'localhost', '::1']) {
      expect(() => assertViteLoopbackHost(host)).not.toThrow();
    }
    for (const host of ['0.0.0.0', '::', '192.168.1.4', true, undefined]) {
      expect(() => assertViteLoopbackHost(host)).toThrow('VITE_SECURITY_NON_LOOPBACK_HOST_REFUSED');
    }
  });

  it('detects observed backdoor and Vite exploit-probe indicators, including encoded forms', () => {
    expect(viteIncidentSignature('/_sw_rpc')).toBe('sw-rpc-route');
    expect(viteIncidentSignature('/other/%5fsw_rpc?x=secret')).toBe('sw-rpc-route');
    expect(viteIncidentSignature('/%255fsw_rpc')).toBe('sw-rpc-route');
    expect(viteIncidentSignature('/@id/__vite-browser-external:node:fs')).toBe('virtual-module-probe');
    expect(viteIncidentSignature('/@id/__vite-optional-peer-dep:loader')).toBe('virtual-module-probe');
    expect(viteIncidentSignature('/ordinary/path?q=not-the-exploit')).toBeNull();
    expect(viteIncidentSignature('a'.repeat(16_385))).toBeNull();
  });

  it('classifies connection scope without recording the remote address', () => {
    expect(viteIncidentRemoteScope('::ffff:127.0.0.1')).toBe('loopback');
    expect(viteIncidentRemoteScope('127.0.0.1')).toBe('loopback');
    expect(viteIncidentRemoteScope('::1')).toBe('loopback');
    expect(viteIncidentRemoteScope('192.168.1.27')).toBe('non-loopback');
    expect(viteIncidentRemoteScope(undefined)).toBe('unknown');
  });

  it('records only a redacted signature and keeps the existing dev request chain running', () => {
    const observed: ViteIncidentEvent[] = [];
    const warns: string[] = [];
    let middleware: ((req: unknown, res: unknown, next: () => void) => void) | null = null;
    const fakeServer = {
      config: { server: { host: '127.0.0.1' }, logger: { warn: (line: string) => warns.push(line) } },
      middlewares: { use: (fn: typeof middleware) => { middleware = fn; } }
    };
    const plugin = viteDevelopmentSecurityPlugin(event => observed.push(event));
    const configure = plugin.configureServer as unknown as (server: typeof fakeServer) => void;
    configure(fakeServer);
    const next = vi.fn();
    expect(middleware).not.toBeNull();
    const serve = middleware! as (req: unknown, res: unknown, next: () => void) => void;
    serve({ url: '/_sw_rpc?token=VERY_SECRET_VALUE', method: 'POST', socket: { remoteAddress: '10.20.30.40' } }, {}, next);
    serve({ url: '/welcome', method: 'GET', socket: { remoteAddress: '127.0.0.1' } }, {}, next);
    expect(next).toHaveBeenCalledTimes(2);
    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatchObject({ signature: 'sw-rpc-route', method: 'POST', remote: 'non-loopback' });
    expect(JSON.stringify({ observed, warns })).not.toContain('VERY_SECRET_VALUE');
    expect(JSON.stringify({ observed, warns })).not.toContain('10.20.30.40');
    expect(warns).toHaveLength(1);
  });

  it('dogfoods a real loopback-only patched Vite server without leaking query contents', async () => {
    const observed: ViteIncidentEvent[] = [];
    const server = await createServer({
      configFile: false, logLevel: 'silent',
      plugins: [viteDevelopmentSecurityPlugin(event => observed.push(event))],
      server: { host: '127.0.0.1', port: 0, strictPort: true }
    });
    try {
      await server.listen();
      const address = server.httpServer?.address();
      expect(address).not.toBeNull();
      if (!address || typeof address === 'string') throw new Error('VITE_LOOPBACK_LISTENER_MISSING');
      expect(address.address).toBe('127.0.0.1');
      await new Promise<void>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port: address.port, path: '/_sw_rpc?token=DO_NOT_LOG_ME', method: 'GET' }, res => {
          res.resume();
          res.on('end', resolve);
        });
        req.on('error', reject);
        req.end();
      });
      expect(observed).toHaveLength(1);
      expect(observed[0]).toMatchObject({ signature: 'sw-rpc-route', method: 'GET', remote: 'loopback' });
      expect(JSON.stringify(observed)).not.toContain('DO_NOT_LOG_ME');
    } finally {
      await server.close();
    }
  });
});
