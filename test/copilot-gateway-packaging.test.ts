import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
// @ts-expect-error A packaging script, without type declarations.
import { copilotGatewayTreeSha256 } from '../scripts/copilot-gateway-tree.mjs';
// @ts-expect-error A packaging script, without type declarations.
import { safeCopilotGatewayStageTarget } from '../scripts/copilot-gateway-stage.mjs';
import { REQUIRED_GATEWAY_BUILD } from '../src/main/copilot-client.js';
import { packageAssets } from '../scripts/release-platforms.mjs';

vi.mock('../src/main/secrets.js', () => ({ getSecret: async () => null, setSecret: async () => undefined }));

const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
const pin = JSON.parse(readFileSync('scripts/copilot-gateway-pin.json', 'utf8'));
const temporary: string[] = [];
afterEach(() => { for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function prepare(arch: string, target: string, env: Record<string, string> = {}, checkOnly = false) {
  const clean: NodeJS.ProcessEnv = { ...process.env, ...env, COPILOT_GATEWAY_STAGE_DIR: target };
  if (!env.GITHUB_ACTIONS) delete clean.GITHUB_ACTIONS;
  if (!env.COPILOT_GATEWAY_BUNDLE_DIR) delete clean.COPILOT_GATEWAY_BUNDLE_DIR;
  if (!env.COPILOT_GATEWAY_SOURCE_COMMIT) delete clean.COPILOT_GATEWAY_SOURCE_COMMIT;
  // A candidate build exports this for its own gateway; it must not leak into these cases.
  if (!env.COPILOT_GATEWAY_LOCAL_CHANGES) delete clean.COPILOT_GATEWAY_LOCAL_CHANGES;
  const args = ['scripts/prepare-copilot-gateway.mjs', '--arch', arch, ...(checkOnly ? ['--check'] : [])];
  return spawnSync(process.execPath, args, { encoding: 'utf8', env: clean });
}

function stagingFolder(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'eve-gateway-stage-'));
  temporary.push(root);
  return path.join(root, 'stage');
}

function fakeBundle(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'eve-gateway-bundle-'));
  temporary.push(root);
  const bundle = path.join(root, 'dist', 'CopilotEveGateway');
  mkdirSync(path.join(bundle, '_internal'), { recursive: true });
  writeFileSync(path.join(bundle, 'CopilotEveGateway.exe'), 'exe');
  writeFileSync(path.join(bundle, '_internal', 'library.dll'), 'library');
  writeFileSync(path.join(root, 'LICENSE'), 'MIT');
  return bundle;
}

it('pins the gateway build this Eve requires, and CI builds it from that pin only on Windows x64', () => {
  expect(pin.gatewayBuild).toBe(REQUIRED_GATEWAY_BUILD);
  expect(pin.commit).toMatch(/^[a-f0-9]{40}$/);
  expect(workflow).toMatch(/Build pinned CopilotEve gateway\n\s+if: matrix\.platform == 'win32' && matrix\.arch == 'x64'\n\s+run: node scripts\/build-copilot-gateway\.mjs/);
  expect(workflow.indexOf('build-copilot-gateway')).toBeLessThan(workflow.indexOf('npm run ${{ matrix.script }}'));
  expect(packageAssets(['windows'])).toContain('ParadigmEve-Windows-arm64-debug.exe');
});

it('stages an empty gateway for Windows arm64 rather than failing the release or shipping an x64 binary', () => {
  const target = stagingFolder();
  const result = prepare('arm64', target);
  expect(result.status, result.stderr).toBe(0);
  expect(readdirSync(target)).toEqual([]);
});

it('refuses x64 without its inputs, and in CI any commit other than the pin', () => {
  const target = stagingFolder();
  expect(prepare('x64', target).status).not.toBe(0);
  const result = prepare('x64', target, { GITHUB_ACTIONS: 'true', COPILOT_GATEWAY_BUNDLE_DIR: fakeBundle(), COPILOT_GATEWAY_SOURCE_COMMIT: 'a'.repeat(40) });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('is not the pinned commit');
});

it('validates explicit gateway inputs without staging anything and does not require x64 inputs for arm64', () => {
  const bundle = fakeBundle();
  const target = stagingFolder();
  const env = { GITHUB_ACTIONS: 'true', COPILOT_GATEWAY_BUNDLE_DIR: bundle, COPILOT_GATEWAY_SOURCE_COMMIT: pin.commit };
  const x64 = prepare('x64', target, env, true);
  expect(x64.status, x64.stderr).toBe(0);
  expect(x64.stdout).toContain('pinned=true');
  const malformed = prepare('x64', target, { ...env, COPILOT_GATEWAY_SOURCE_COMMIT: 'no pin' }, true);
  expect(malformed.status).not.toBe(0);
  expect(malformed.stderr).toContain('40-character COPILOT_GATEWAY_SOURCE_COMMIT');
  const wrongPin = prepare('x64', target, { ...env, COPILOT_GATEWAY_SOURCE_COMMIT: 'a'.repeat(40) }, true);
  expect(wrongPin.status).not.toBe(0);
  expect(wrongPin.stderr).toContain('is not the pinned commit');
  const arm64 = prepare('arm64', target, {}, true);
  expect(arm64.status, arm64.stderr).toBe(0);
  expect(readdirSync(path.dirname(target))).toEqual([]);
});

it('records a digest over the whole staged tree that detects a changed dependency', () => {
  const target = stagingFolder();
  const result = prepare('x64', target, { COPILOT_GATEWAY_BUNDLE_DIR: fakeBundle(), COPILOT_GATEWAY_SOURCE_COMMIT: 'a'.repeat(40) });
  expect(result.status, result.stderr).toBe(0);
  const manifest = JSON.parse(readFileSync(path.join(target, 'build-provenance.json'), 'utf8'));
  expect(manifest).toMatchObject({ sourceCommit: 'a'.repeat(40), pinned: false, arch: 'x64' });
  expect(manifest.treeSha256).toBe(copilotGatewayTreeSha256(target));
  writeFileSync(path.join(target, '_internal', 'library.dll'), 'tampered');
  expect(copilotGatewayTreeSha256(target)).not.toBe(manifest.treeSha256);
});

it('marks explicitly uncommitted local gateway builds as not pinned and refuses them in CI', () => {
  const target = stagingFolder();
  const env = { COPILOT_GATEWAY_BUNDLE_DIR: fakeBundle(), COPILOT_GATEWAY_SOURCE_COMMIT: pin.commit, COPILOT_GATEWAY_LOCAL_CHANGES: '1' };
  const local = prepare('x64', target, env);
  expect(local.status, local.stderr).toBe(0);
  const manifest = JSON.parse(readFileSync(path.join(target, 'build-provenance.json'), 'utf8'));
  expect(manifest).toMatchObject({ sourceCommit: pin.commit, pinned: false, localChanges: true });
  const ci = prepare('x64', stagingFolder(), { ...env, GITHUB_ACTIONS: 'true' });
  expect(ci.status).not.toBe(0);
  expect(ci.stderr).toContain('CI refuses a gateway with uncommitted local source changes');
});

it('refuses broad or redirected gateway staging paths without deleting any files', () => {
  const repo = path.resolve('.');
  const temp = mkdtempSync(path.join(tmpdir(), 'eve-gateway-stage-guard-'));
  temporary.push(temp);
  const narrow = path.join(temp, 'stage');
  expect(safeCopilotGatewayStageTarget(narrow, repo)).toBe(path.resolve(narrow));
  expect(() => safeCopilotGatewayStageTarget(repo, repo)).toThrow('Unsafe Copilot gateway staging');
  expect(() => safeCopilotGatewayStageTarget(tmpdir(), repo)).toThrow('Unsafe Copilot gateway staging');
  expect(() => safeCopilotGatewayStageTarget(path.dirname(repo), repo)).toThrow('Unsafe Copilot gateway staging');
});
