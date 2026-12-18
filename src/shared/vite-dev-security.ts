import { appendFile, mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';

export type ViteIncidentSignature = 'sw-rpc-route' | 'virtual-module-probe';

export interface ViteIncidentEvent {
  time: string;
  signature: ViteIncidentSignature;
  method: 'GET' | 'POST' | 'OTHER';
  remote: 'loopback' | 'non-loopback' | 'unknown';
}

const MAX_EVENTS = 200;
const MAX_LOG_BYTES = 1_048_576;

export function viteIncidentSignature(rawUrl: string | undefined): ViteIncidentSignature | null {
  if (!rawUrl || rawUrl.length > 16_384) return null;
  let decoded = rawUrl;
  for (let i = 0; i < 2; i++) {
    try { decoded = decodeURIComponent(decoded); } catch { break; }
  }
  const lowered = decoded.toLowerCase();
  if (/(?:^|\/)\_sw_rpc(?:[/?#]|$)/.test(lowered)) return 'sw-rpc-route';
  if (lowered.includes('__vite-browser-external') || lowered.includes('__vite-optional-peer-dep')) return 'virtual-module-probe';
  return null;
}

export function viteIncidentRemoteScope(address: string | undefined): ViteIncidentEvent['remote'] {
  if (!address) return 'unknown';
  const lower = address.toLowerCase();
  return lower === '::1' || lower === 'localhost' || /^127\./.test(lower) || /^::ffff:127\./.test(lower)
    ? 'loopback' : 'non-loopback';
}

export function assertViteLoopbackHost(host: unknown): void {
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new Error('VITE_SECURITY_NON_LOOPBACK_HOST_REFUSED');
  }
}

function diagnosticLogPath(): string {
  return path.join(process.env.APPDATA ?? homedir(), 'ParadigmEve', 'diagnostics', 'vite-security-debug.jsonl');
}

export function viteDevelopmentSecurityPlugin(
  report: (event: ViteIncidentEvent) => void = (event) => {
    const destination = diagnosticLogPath();
    void (async () => {
      await mkdir(path.dirname(destination), { recursive: true });
      const current = await stat(destination).catch(() => null);
      if (current && current.size >= MAX_LOG_BYTES) return;
      await appendFile(destination, JSON.stringify(event) + '\n', { encoding: 'utf8', mode: 0o600 });
    })().catch(() => process.stderr.write('[VITE_SECURITY_DEBUG] diagnostic write failed\n'));
  }
): Plugin {
  let observed = 0;
  return {
    name: 'paradigmeve-vite-security-debug',
    apply: 'serve',
    configureServer(server) {
      assertViteLoopbackHost(server.config.server.host);
      server.middlewares.use((request, _response, next) => {
        const signature = viteIncidentSignature(request.url);
        if (signature && observed++ < MAX_EVENTS) {
          const event: ViteIncidentEvent = {
            time: new Date().toISOString(), signature,
            method: request.method === 'GET' || request.method === 'POST' ? request.method : 'OTHER',
            remote: viteIncidentRemoteScope(request.socket.remoteAddress)
          };
          report(event);
          server.config.logger.warn(`[VITE_SECURITY_DEBUG] ${event.signature} method=${event.method} remote=${event.remote}`);
        }
        next();
      });
    }
  };
}
