const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const PORTS = [18765, 18766, 18767, 18768, 18769];
const source = fs.readFileSync('extension/background.js', 'utf8');
const manifest = JSON.parse(fs.readFileSync('extension/manifest.json', 'utf8'));
const bridge = fs.readFileSync('src/main/bridge.ts', 'utf8');
const reinstall = fs.readFileSync('scripts/windows-self-reinstall.ps1', 'utf8');
const vault01 = fs.readFileSync('docs/vault/01-system-map.md', 'utf8');
const vault02 = fs.readFileSync('docs/vault/02-runtime-browser-recovery.md', 'utf8');

assert.deepEqual(
  manifest.host_permissions.filter(host => host.startsWith('http://127.0.0.1:')),
  PORTS.map(port => `http://127.0.0.1:${port}/*`)
);
assert.match(bridge, /DEFAULT_PORTS = \[18765, 18766, 18767, 18768, 18769\]/);
assert.match(bridge, /export function bridgePortCandidates\(raw: string \| undefined\)/);
assert.match(bridge, /if \(raw === undefined\) return DEFAULT_PORTS/);
assert.match(bridge, /\.filter\(\(value\) => value === 0 \|\| DEFAULT_PORTS\.includes\(value\)\)/);
assert.doesNotMatch(bridge, /parsed\.length > 0 \? parsed : DEFAULT_PORTS/);
assert.match(bridge, /if \(PORTS\.length === 0\) \{\s*bridgeRecovering = false;/);
assert.match(reinstall, /foreach \(\$port in 18765\.\.18769\)/);
assert.match(reinstall, /\$recovery\.product -eq 'paradigmeve'/);
assert.match(reinstall, /\$recovery\.ready -eq \$true/);
assert.doesNotMatch(reinstall, /foreach \(\$port in 8765\.\.8769\)/);
assert.match(vault01, /127\.0\.0\.1:18765-18769/);
assert.match(vault02, /18765–18769/);

const candidateStart = bridge.indexOf('export function bridgePortCandidates(');
const candidateEnd = bridge.indexOf('const PORTS = bridgePortCandidates(');
assert(candidateStart !== -1 && candidateEnd > candidateStart);
const candidateSource = bridge.slice(candidateStart, candidateEnd).replace(
  'export function bridgePortCandidates(raw: string | undefined): number[]',
  'function bridgePortCandidates(raw)'
);
const bridgePortCandidates = vm.runInNewContext(
  `${candidateSource}\nbridgePortCandidates`, { DEFAULT_PORTS: PORTS }
);
assert.deepEqual([...bridgePortCandidates(undefined)], PORTS);
for (const invalid of ['', ' ', '8765', '8765,8769', 'invalid', '18765junk', '18770']) {
  assert.deepEqual([...bridgePortCandidates(invalid)], [], `invalid explicit override: ${JSON.stringify(invalid)}`);
}
assert.deepEqual([...bridgePortCandidates('0')], [0]);
assert.deepEqual([...bridgePortCandidates('8765, 18766, 0')], [18766, 0]);

function response(status, data) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}
function storage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(keys) {
      if (typeof keys === 'string') return { [keys]: data[keys] };
      return Object.fromEntries((keys || []).map(key => [key, data[key]]));
    },
    async set(fields) { Object.assign(data, fields); },
    async remove(keys) { for (const key of [keys].flat()) delete data[key]; }
  };
}
function worker(initial, fetch) {
  const local = storage(initial);
  const session = storage();
  let message = null;
  const page = {
    tab: { id: 47 },
    documentId: 'smoke-companion-document',
    frameId: 0,
    url: 'https://chatgpt.com/?clf=existing'
  };
  const chrome = {
    storage: { local, session },
    runtime: {
      getManifest: () => ({ version: manifest.version }),
      reload() {},
      onMessage: { addListener(fn) { message = fn; } },
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} }
    },
    tabs: {
      query: async () => [], get: async (id) => {
        if (id !== page.tab.id) throw Error('no tab');
        return { id, url: page.url, status: 'complete' };
      },
      sendMessage: async () => ({}), create: async () => ({}), update: async () => ({}),
      remove: async () => {}, reload: async () => {},
      onCreated: { addListener() {} }, onUpdated: { addListener() {} },
      onRemoved: { addListener() {} }
    },
    alarms: { create() {}, clear: async () => true, onAlarm: { addListener() {} } },
    windows: { get: async () => ({}), update: async () => ({}) },
    scripting: { executeScript: async () => [], insertCSS: async () => {} }
  };
  vm.runInNewContext(source, {
    chrome, fetch, AbortController, setTimeout, clearTimeout, URL, TextEncoder, console
  }, { filename: 'background.js' });
  assert.equal(typeof message, 'function');
  return {
    local,
    send(payload, fromPage = false) {
      return new Promise((resolve, reject) => {
        try {
          assert.equal(message(payload, fromPage ? page : {}, resolve), true);
        } catch (error) { reject(error); }
      });
    }
  };
}

async function main() {
  const calls = [];
  const existing = worker({ port: 8765, token: 'keep-token', disconnected: false, preference: 'keep' },
    async (input, init = {}) => {
      const url = new URL(input);
      calls.push({ port: Number(url.port), path: url.pathname, auth: init.headers?.authorization });
      if (url.pathname === '/hello') {
        return response(200, {
          app: 'chat-on-steroids', product: 'paradigmeve',
          bridge: 15, compatible: true, paired: true
        });
      }
      if (url.pathname === '/commands/redeem') return response(200, { command: null });
      return response(404, {});
    });
  assert.equal((await existing.send({ type: 'status' })).port, 18765);
  assert.equal((await existing.send({ type: 'register_document' }, true)).ok, true);
  assert.equal((await existing.send({ type: 'redeem', id: 'existing', client: 'page' }, true)).ok, true);
  assert(calls.every(call => PORTS.includes(call.port)));
  assert.deepEqual(calls.filter(call => call.path === '/commands/redeem').map(call => call.auth), ['Bearer keep-token']);
  assert(!calls.some(call => call.path === '/pair'));
  assert.equal(existing.local.data.port, 18765);
  assert.equal(existing.local.data.token, 'keep-token');
  assert.equal(existing.local.data.preference, 'keep');

  const fallbackCalls = [];
  const fallback = worker({}, async input => {
    const url = new URL(input);
    fallbackCalls.push(`${url.port}${url.pathname}`);
    if (url.port === '18765' && url.pathname === '/hello') {
      return response(200, { app: 'chat-on-steroids', bridge: 15, paired: true });
    }
    if (url.port === '18766' && url.pathname === '/hello') {
      return response(200, { app: 'chat-on-steroids', product: 'paradigmeve',
        bridge: 15, compatible: true, paired: false });
    }
    if (url.port === '18766' && url.pathname === '/pair') return response(200, { token: 'new-token' });
    return response(404, {});
  });
  assert.equal((await fallback.send({ type: 'status' })).port, 18766);
  assert.equal(fallback.local.data.token, 'new-token');
  assert.deepEqual(fallbackCalls.filter(call => call.endsWith('/pair')), ['18766/pair']);

  const offlineCalls = [];
  const offline = worker({ port: 8769, token: 'offline-token', disconnected: false }, async input => {
    offlineCalls.push(new URL(input).port);
    return response(503, {});
  });
  assert.equal((await offline.send({ type: 'status' })).connected, false);
  assert.deepEqual(offlineCalls, PORTS.map(String));
  assert.equal(offline.local.data.port, null);
  assert.equal(offline.local.data.token, 'offline-token');

  const disconnectedCalls = [];
  const disconnected = worker({ port: 8768, token: null, disconnected: true }, async input => {
    disconnectedCalls.push(new URL(input).pathname);
    return response(200, { app: 'chat-on-steroids', product: 'paradigmeve',
      bridge: 15, compatible: true, paired: false });
  });
  assert.equal((await disconnected.send({ type: 'status' })).disconnected, true);
  assert.deepEqual(disconnectedCalls, ['/hello']);
  assert.equal(disconnected.local.data.token, null);

  console.log('BRIDGE_PORT_MIGRATION_OK: manifest, app defaults, reinstall, Vault, stale cache, credential custody, fallback and disconnect');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
