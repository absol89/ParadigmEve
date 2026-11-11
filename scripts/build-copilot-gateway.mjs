#!/usr/bin/env node
// Release builds make the Windows x64 CopilotEve gateway here, from the exact commit in
// copilot-gateway-pin.json with its own pinned requirements, so the manifest's source commit is what
// was actually built rather than a value somebody supplied. Python 3 must be on PATH.
//
//   node scripts/build-copilot-gateway.mjs [--out DIR]
//
// Prints the two variables prepare-copilot-gateway.mjs needs, and adds them to GITHUB_ENV in CI.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pin = JSON.parse(readFileSync(fileURLToPath(new URL('./copilot-gateway-pin.json', import.meta.url)), 'utf8'));
if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('The CopilotEve gateway is built on Windows x64 only.');
const outFlag = process.argv.indexOf('--out');
const out = path.resolve(outFlag >= 0 ? process.argv[outFlag + 1] : path.join(os.tmpdir(), `copilot-gateway-${pin.commit.slice(0, 12)}`));
if (existsSync(path.join(out, '.git'))) throw new Error(`${out} already holds a checkout; choose an empty folder.`);
if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} is not empty; choose an empty folder.`);
mkdirSync(out, { recursive: true });

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: out, encoding: 'utf8', stdio: options.capture ? 'pipe' : 'inherit', windowsHide: true });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited ${result.status}`);
  return (result.stdout ?? '').trim();
}

run('git', ['init', '--quiet']);
run('git', ['fetch', '--quiet', '--depth', '1', `https://github.com/${pin.repository}.git`, pin.commit]);
run('git', ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', 'FETCH_HEAD']);
if (run('git', ['rev-parse', 'HEAD'], { capture: true }) !== pin.commit) throw new Error('The fetched gateway is not the pinned commit.');
// A stale pin would package a gateway this Eve refuses at runtime; fail here instead.
const api = readFileSync(path.join(out, 'server', 'api.py'), 'utf8');
if (!api.includes(`"gateway_build": "${pin.gatewayBuild}"`)) {
  throw new Error(`Pinned commit ${pin.commit} is not gateway build ${pin.gatewayBuild}. Update copilot-gateway-pin.json.`);
}

run('python', ['-m', 'venv', '.build-venv']);
const python = path.join(out, '.build-venv', 'Scripts', 'python.exe');
run(python, ['-m', 'pip', 'install', '--quiet', '--no-deps', '-r', 'requirements-release.txt']);
run(python, ['-m', 'PyInstaller', '--noconfirm', '--clean', 'CopilotEveGateway.spec']);

const bundle = path.join(out, 'dist', 'CopilotEveGateway');
if (!existsSync(path.join(bundle, 'CopilotEveGateway.exe'))) throw new Error('PyInstaller produced no gateway executable.');
const lines = [`COPILOT_GATEWAY_BUNDLE_DIR=${bundle}`, `COPILOT_GATEWAY_SOURCE_COMMIT=${pin.commit}`];
if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `${lines.join('\n')}\n`);
process.stdout.write(`${lines.join('\n')}\n`);
