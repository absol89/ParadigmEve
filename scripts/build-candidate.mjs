#!/usr/bin/env node
// Builds a numbered Windows x64 debug candidate from the files in this checkout, as they are, on the
// current branch: no extra worktree, no build branch, no commit. Dogfood the candidate, then commit what
// passed or revert what broke, so nothing broken gets committed.
// Windows x64 candidates include the Vulkan GPU transcription engine (EVE_PACKAGE_VULKAN=1) so
// Settings > Transcription can detect and enable the GPU; --cpu-only leaves it out. CI release
// packaging is unaffected: prepare-transcription-runtime never includes Vulkan under CI.
// Output goes to <installers>/<version>/<label>, where installers is PARADIGMEVE_INSTALLERS or
// `git config paradigmeve.installers` (default: ParadigmEve-installers next to this checkout): the installer, blockmap, .sha256, COMMIT.txt and, when files were
// uncommitted, uncommitted.patch (every change against HEAD, untracked files included; `git apply` it on
// the recorded commit to get exactly the built source). Uses the existing node_modules; run `npm ci`
// yourself after a lockfile change. Nothing is installed, committed or published.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { aheadBehind, compareWithRemote, dirtyLines, fail, git, localSetting, parseFlags } from './release-checkout.mjs';
import { candidateStepFailure, prepareCandidateEnvironment, runCandidateBuildPhases } from './candidate-build-phases.mjs';
import { assertCopilotGatewayBundle, localCopilotGatewayEnvironment } from './local-copilot-gateway-env.mjs';

const { flags, positional } = parseFlags(process.argv.slice(2), { remote: 'string', 'skip-verify': 'boolean', 'cpu-only': 'boolean', 'dry-run': 'boolean' });
const label = positional[0];
if (!/^c\d+(?:-r\d+)?$/.test(label ?? '')) fail('usage: node scripts/build-candidate.mjs c<N> [--skip-verify] [--cpu-only] [--remote NAME] [--dry-run]');

const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).stdout;
const remote = flags.remote ?? localSetting(root, 'remote', 'PARADIGMEVE_REMOTE', 'origin');
const branch = git(root, ['branch', '--show-current']).stdout || '(detached)';
const base = git(root, ['rev-parse', 'HEAD']).stdout;
const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const installers = localSetting(root, 'installers', 'PARADIGMEVE_INSTALLERS', path.join(path.dirname(root), 'ParadigmEve-installers'));
const dest = path.join(installers, version, label);
if (existsSync(dest) && readdirSync(dest).length) fail(`${dest} already has files; pick the next candidate number.`);
if (!existsSync(path.join(root, 'node_modules'))) fail('node_modules is missing; run `npm ci` first.');

const dirty = dirtyLines(root);
if (dirty.some(line => line.endsWith('package-lock.json'))) fail('package-lock.json has uncommitted changes; run `npm ci` and commit the lockfile before building.');
let published = `branch ${branch}`;
if (branch !== '(detached)' && git(root, ['remote']).stdout.split(/\s+/).includes(remote)) {
  const tip = compareWithRemote(root, { remote, branch });
  const counts = tip.remote ? aheadBehind(root, tip.ref) : null;
  published = !counts ? `not on ${tip.ref}` : !counts.ahead && !counts.behind ? `= ${tip.ref}`
    : `${counts.ahead} unpublished commit(s) ahead of ${tip.ref}${counts.behind ? `, ${counts.behind} behind` : ''}`;
}

// The exact built source as a patch on HEAD, made through a temporary index so the real one is untouched.
function uncommittedPatch() {
  const tmpIndex = path.join(os.tmpdir(), `paradigmeve-candidate-${process.pid}.index`);
  const realIndex = path.resolve(root, git(root, ['rev-parse', '--git-path', 'index']).stdout);
  if (existsSync(realIndex)) copyFileSync(realIndex, tmpIndex);
  try {
    const env = { GIT_INDEX_FILE: tmpIndex };
    git(root, ['add', '-A'], { env });
    return { tree: git(root, ['write-tree'], { env }).stdout, patch: git(root, ['diff', '--cached', '--binary', 'HEAD'], { env }).stdout };
  } finally { rmSync(tmpIndex, { force: true }); }
}
const snapshot = dirty.length ? uncommittedPatch() : null;

console.log(`candidate ${version} ${label}: ${branch} @ ${base.slice(0, 12)} (${published})` +
  (dirty.length ? ` + ${dirty.length} uncommitted path(s):\n    ${dirty.join('\n    ')}` : ', clean'));
console.log(`  output to ${dest}`);
if (flags['dry-run']) process.exit(0);

// Windows tar.exe must win over Git Bash's GNU tar, which treats "C:" as a remote host.
const env = { ...process.env };
env.EVE_TRANSCRIPTION_CACHE_NAMESPACE ||= label;
const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'PATH';
if (process.platform === 'win32') env[pathKey] = `${path.join(env.SystemRoot ?? 'C:\\Windows', 'System32')};${env[pathKey]}`;
const withGpu = process.platform === 'win32' && !flags['cpu-only'];
prepareCandidateEnvironment(env, withGpu);

function step(name, command) {
  console.log(`\n== ${name}: ${command}`);
  const started = Date.now();
  const result = spawnSync(command, { cwd: root, env, shell: true, stdio: 'inherit', windowsHide: true });
  const failure = candidateStepFailure(result);
  if (failure) fail(`${name} ${failure}; nothing was copied to ${dest}.`);
  return Math.round((Date.now() - started) / 1000);
}

const withContainedPrograms = env.EVE_REQUIRE_CONTAINED_PROGRAMS === '1' ||
  existsSync(path.join(root, 'build', 'contained-programs', 'x64'));
if (withContainedPrograms) {
  step('contained programs preflight', 'node scripts/verify-contained-programs-package.mjs build/contained-programs/x64');
}


const { verifySeconds, packageSeconds } = runCandidateBuildPhases({
  step,
  checkGateway: () => {
    Object.assign(env, localCopilotGatewayEnvironment(root, env));
    const gateway = assertCopilotGatewayBundle(root, env);
    console.log(`  Copilot gateway inputs: ${gateway.sourceCommit} (pinned=${gateway.pinned})`);
  },
  hasElectron: () => existsSync(path.join(root, 'node_modules', 'electron', 'dist', 'LICENSE')),
  skipVerify: flags['skip-verify'],
  dirty: dirty.length !== 0,
  localMainCandidate: branch === 'main' && dirty.length === 0
});

const exe = 'ParadigmEve-Windows-x64-debug.exe';
for (const name of [exe, `${exe}.blockmap`]) {
  const artifact = path.join(root, 'release', name);
  if (!existsSync(artifact)) fail(`${artifact} was not produced.`);
}
step('packaged Companion verification', 'node scripts/verify-companion-build.mjs --packaged release/win-unpacked/resources/extension');
if (withContainedPrograms) {
  step('packaged contained programs', 'node scripts/verify-contained-programs-package.mjs release/win-unpacked/resources/contained-programs');
}
// Prove the packaged app really carries the GPU engine, not only that staging was asked for it.
const gpuProbe = path.join(root, 'release', 'win-unpacked', 'resources', 'transcription-engine', '.vendor', 'whisper.cpp',
  'build-vulkan', 'bin', 'Release', 'ggml-probe.exe');
if (withGpu && !existsSync(gpuProbe)) fail(`the GPU transcription engine is missing from the packaged app (${gpuProbe}).`);
mkdirSync(dest, { recursive: true });
for (const name of [exe, `${exe}.blockmap`]) copyFileSync(path.join(root, 'release', name), path.join(dest, name));
const sha256 = createHash('sha256').update(readFileSync(path.join(dest, exe))).digest('hex').toUpperCase();
writeFileSync(path.join(dest, `${exe}.sha256`), `${sha256}  ${exe}\n`);
if (snapshot) writeFileSync(path.join(dest, 'uncommitted.patch'), `${snapshot.patch}\n`);
const builtAt = new Date().toISOString();
const verifyNote = verifySeconds === null ? 'SKIPPED (--skip-verify)' : `npm run verify:ci passed (${verifySeconds}s)`;
writeFileSync(path.join(dest, 'COMMIT.txt'), [
  `ParadigmEve ${version} ${label} local Windows x64 debug candidate`,
  `Branch: ${branch}`,
  `Commit: ${base} (${published} when built)`,
  ...(snapshot ? [`Uncommitted work included (source tree ${snapshot.tree}, see uncommitted.patch):`, ...dirty.map(line => `  ${line}`)] : ['Working tree: clean']),
  `Built: ${builtAt} in ${root}`,
  `Verify: ${verifyNote}`,
  `Package: win32 x64 passed (${packageSeconds}s)`,
  `GPU transcription engine: ${withGpu ? 'included (Vulkan whisper.cpp)' : 'not included (--cpu-only)'}`,
  `Installer SHA256: ${sha256}`,
  withContainedPrograms ? 'Contained programs: package resources verified.' : 'Contained programs: not staged.',
  'Not a public release. Not installed.', ''
].join('\n'));

console.log(`\n${dest}\n  ${exe}\n  SHA256 ${sha256}\n\nchecklist row:`);
console.log(`| ${version} ${label} | ${base.slice(0, 12)}${dirty.length ? ` +${dirty.length} uncommitted` : ''} | ${branch} | ${builtAt.slice(0, 16).replace('T', ' ')} | ${verifySeconds === null ? 'verify skipped' : 'verify passed'} | ${sha256.slice(0, 16)}… | not installed |`);
if (dirty.length) console.log('\nAfter dogfooding: commit what passed, or revert what broke.');
