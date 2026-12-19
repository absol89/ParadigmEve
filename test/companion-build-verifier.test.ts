import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';

const verifier = fileURLToPath(new URL('../scripts/verify-companion-build.mjs', import.meta.url));
const fixtures: string[] = [];
afterEach(() => {
  for (const root of fixtures.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eve-companion-verifier-'));
  fixtures.push(root);
  const write = (target: string, value: string) => {
    const file = path.join(root, target);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  };
  write('package.json', '{"version":"2.5.1"}');
  write('package-lock.json', '{"version":"2.5.1","packages":{"":{"version":"2.5.1"}}}');
  write('src/main/version.ts', "export const APP_VERSION = '2.5.1';\r\nexport const BRIDGE_PROTOCOL = 15;\r\n");
  write('extension/manifest.json', '{"version":"2.5.1"}');
  write('extension/background.js', 'const BRIDGE_PROTOCOL = 15;\r\n');
  write('extension/chatgpt-dom.js', 'new picker behavior\n');
  write('extension/icons/logo.bin', 'fixture bytes');
  const packaged = path.join(root, 'resources', 'extension');
  fs.cpSync(path.join(root, 'extension'), packaged, { recursive: true });
  const check = (...args: string[]) => spawnSync(process.execPath, [verifier, '--root', root, ...args], { encoding: 'utf8' });
  return { write, check, packaged };
}

it('checks all versions cheaply, including a CRLF version source, then verifies complete packaged bytes', () => {
  const { check, packaged } = fixture();
  expect(check()).toMatchObject({ status: 0, stdout: expect.stringContaining('source versions agree') });
  expect(check('--packaged', packaged)).toMatchObject({
    status: 0, stdout: expect.stringMatching(/2\.5\.1, bridge 15: packaged bytes match \(build [0-9a-f]{12}\)/)
  });
});

it('reports the same build fingerprint that runtime materializes for Chrome', async () => {
  const { check, packaged } = fixture();
  const result = check('--packaged', packaged);
  expect(result.status).toBe(0);
  const fingerprint = result.stdout.match(/build ([0-9a-f]{12})\)/)?.[1];
  expect(fingerprint).toMatch(/^[0-9a-f]{12}$/);
  const resources = path.dirname(packaged);
  const userData = path.join(path.dirname(resources), 'eve-user-data');
  const previous = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
  Object.defineProperty(process, 'resourcesPath', { configurable: true, writable: true, value: resources });
  vi.doMock('electron', () => ({ app: { isPackaged: true, getPath: () => userData } }));
  try {
    const { companionBuild, extensionDir } = await import('../src/main/extension-path.js');
    expect(companionBuild(extensionDir())).toBe(`2.5.1 build ${fingerprint}`);
  } finally {
    vi.doUnmock('electron');
    vi.resetModules();
    if (previous) Object.defineProperty(process, 'resourcesPath', previous);
    else Reflect.deleteProperty(process, 'resourcesPath');
  }
});

it('fails source preflight on an extension manifest drift before reading any package', () => {
  const { check, write } = fixture();
  write('extension/manifest.json', '{"version":"2.5.0"}');
  expect(check()).toMatchObject({ status: 1, stderr: expect.stringContaining('extension/manifest.json version = "2.5.0"') });
});

it('fails if the lockfile root or bridge protocol differs', () => {
  const { check, write } = fixture();
  write('package-lock.json', '{"version":"2.5.1","packages":{"":{"version":"2.5.0"}}}');
  expect(check()).toMatchObject({ status: 1, stderr: expect.stringContaining('package-lock.json root version = "2.5.0"') });
  write('package-lock.json', '{"version":"2.5.1","packages":{"":{"version":"2.5.1"}}}');
  write('extension/background.js', 'const BRIDGE_PROTOCOL = 14;\n');
  expect(check()).toMatchObject({ status: 1, stderr: expect.stringContaining('Bridge protocol mismatch: app 15, Companion 14') });
});

it('rejects both a stale packaged version and stale same-version picker bytes', () => {
  const { check, write, packaged } = fixture();
  write('resources/extension/manifest.json', '{"version":"2.5.0"}');
  expect(check('--packaged', packaged)).toMatchObject({ status: 1, stderr: expect.stringContaining('Packaged Companion version "2.5.0"') });
  write('resources/extension/manifest.json', '{"version":"2.5.1"}');
  write('resources/extension/chatgpt-dom.js', 'previous picker behavior\n');
  expect(check('--packaged', packaged)).toMatchObject({ status: 1, stderr: expect.stringContaining('Packaged Companion bytes differ from source') });
});

it('rejects a missing packaged argument rather than silently running source-only checks', () => {
  const { check } = fixture();
  expect(check('--packaged')).toMatchObject({ status: 1, stderr: expect.stringContaining('Usage:') });
});
