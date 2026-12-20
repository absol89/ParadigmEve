import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ARTIFACT_FLAVOR_SUFFIX_ENV,
  BUILD_FLAVOR_ENV,
  artifactFlavorSuffix,
  buildEnvironmentForFlavor,
  normalizeBuildFlavor
} from './build-flavor.mjs';
import { normalizeArch, normalizePlatform, PLATFORM_INFO } from './packaging-targets.mjs';
import { assertPackageGitProvenance } from './package-git-provenance.mjs';
import { assertCopilotGatewayBundle, localCopilotGatewayEnvironment } from './local-copilot-gateway-env.mjs';
import { acquirePackagingLock } from './package-run-lock.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

// Electron Builder must enumerate actual runtime dependencies inside this checkout.
// A Windows junction into another worktree's node_modules can pass every source test
// yet package sharp without detect-libc and other dependencies. Fail before creating
// an installable-looking but broken executable rather than following the junction.
if (lstatSync(path.join(root, 'node_modules')).isSymbolicLink()) {
  throw new Error('Packaging requires a local node_modules install; a shared symlink or Windows junction drops runtime dependencies. Preserve the link and run npm ci in this worktree before packaging.');
}
// Electron 43's npm package supplies an explicit install-electron command, not a
// postinstall lifecycle script. npm ci alone does not populate dist; without it,
// builder silently omits both license files and the packaged-runtime smoke fails.
if (process.platform === 'win32' && ![
  'electron.exe', 'LICENSE', 'LICENSES.chromium.html'
].every((name) => existsSync(path.join(root, 'node_modules', 'electron', 'dist', name)))) {
  throw new Error('Electron runtime distribution is missing. Run node node_modules/electron/install.js in this worktree before packaging.');
}

function value(name, fallback) {
  const direct = args.find((arg) => arg.startsWith(`--${name}=`));
  if (direct) return direct.slice(name.length + 3);
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
}

const platform = normalizePlatform(value('platform', process.platform));
const arches = value('arch', process.arch).split(',').map((item) => normalizeArch(item.trim()));
if (platform === 'win32' && arches.includes('x64')) {
  const gatewayVariables = localCopilotGatewayEnvironment(root);
  // A new PowerShell session does not inherit an earlier candidate's $env: settings.
  // Populate the environment of this process before any child packager is spawned.
  Object.assign(process.env, gatewayVariables);
  assertCopilotGatewayBundle(root);
  if (gatewayVariables.COPILOT_GATEWAY_BUNDLE_DIR) {
    process.stdout.write('Using SHA-256-verified local Copilot gateway; packaging provenance remains localChanges=true.\n');
  }
}
const dirOnly = args.includes('--dir');
const flavor = normalizeBuildFlavor(value('flavor', process.env[BUILD_FLAVOR_ENV]));
const allowUncheckpointed = args.includes('--allow-uncheckpointed');
const localMainCandidate = args.includes('--local-main-candidate');
const provenance = assertPackageGitProvenance({ root, allowUncheckpointed, localMainCandidate });
acquirePackagingLock(root, { version: provenance.version, branch: provenance.branch });
if (allowUncheckpointed) {
  process.stderr.write(`WARNING: packaging uncheckpointed development state for ${provenance.version}; do not present this artifact as release provenance.\n`);
} else {
  process.stdout.write(`Packaging ${localMainCandidate ? 'local candidate' : 'Git checkpoint'} ${provenance.commit} on ${provenance.branch || `v${provenance.version}`}.\n`);
}
const preparedBuild = await buildEnvironmentForFlavor(flavor, { cwd: root });
if (preparedBuild.repository) {
  process.stdout.write(`Dev package authorized by public GitHub repository ${preparedBuild.repository}.\n`);
}
const artifactSuffix = artifactFlavorSuffix(flavor);

const connectorIcon = path.join(root, 'artwork', 'icon.png');
const connectorIconBytes = statSync(connectorIcon).size;
if (connectorIconBytes <= 0 || connectorIconBytes > 10 * 1024) {
  throw new Error(`artwork/icon.png must be a non-empty PNG no larger than 10 KiB; got ${connectorIconBytes} bytes`);
}
const pngSignature = readFileSync(connectorIcon).subarray(0, 8).toString('hex');
if (pngSignature !== '89504e470d0a1a0a') throw new Error('artwork/icon.png is not a PNG file');

function run(command, commandArgs, env = process.env) {
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit', env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const node = process.execPath;
const containedStage = path.join(root, 'build', 'contained-programs', 'x64');
const withHostGuard = platform === 'win32' && arches.includes('x64');
const hostGuardDigest = withHostGuard
  ? spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', 'scripts/stage-windows-host-programs.ps1'],
    { cwd: root, encoding: 'utf8', windowsHide: true })
  : null;
if (hostGuardDigest && (hostGuardDigest.error || hostGuardDigest.status !== 0 ||
    !/^[0-9a-f]{64}$/.test(hostGuardDigest.stdout.trim()))) {
  throw new Error('Windows x64 host program guard build failed: ' +
    (hostGuardDigest.stderr || hostGuardDigest.error?.message || 'missing SHA-256'));
}
const packedHostGuardSha = hostGuardDigest?.stdout.trim() ?? '';
preparedBuild.env = { ...preparedBuild.env, EVE_WINDOWS_HOST_GUARD_SHA256: packedHostGuardSha };
const requireContained = platform === 'win32' && arches.includes('x64') &&
  (process.env.EVE_REQUIRE_CONTAINED_PROGRAMS === '1' || existsSync(containedStage));
if (requireContained) {
  run(node, ['scripts/verify-contained-programs-package.mjs', containedStage]);
} else if (platform === 'win32' && arches.includes('x64')) {
  process.stdout.write('No qualified contained-program resources staged; this package leaves Run programs unavailable.\n');
}
run(node, ['scripts/verify-companion-build.mjs']);
run(node, ['scripts/audit-locales.mjs', '--strict']);
run(node, ['scripts/generate-third-party-notices.mjs']);
run(node, ['scripts/make-icon.mjs']);
if (platform === 'win32') run(node, ['scripts/make-installer-art.mjs']);
run(node, [path.join('node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build'], preparedBuild.env);

for (const arch of arches) {
  const targetArgs = ['--platform', platform, '--arch', arch];
  run(node, ['scripts/fetch-tunnel-client.mjs', ...targetArgs]);
  run(node, ['scripts/fetch-ripgrep.mjs', ...targetArgs]);
  run(node, ['scripts/prepare-packaging-native.mjs', ...targetArgs]);
  run(node, ['scripts/prepare-macos-desktop-helper.mjs', ...targetArgs]);
  run(node, ['scripts/prepare-transcription-runtime.mjs', ...targetArgs]);
  if (platform === 'win32') run(node, ['scripts/prepare-copilot-gateway.mjs', '--arch', arch]);

  const builderArgs = [
    path.join('node_modules', 'electron-builder', 'out', 'cli', 'cli.js'),
    PLATFORM_INFO[platform].builderFlag,
    `--${arch}`,
    '--publish',
    'never'
  ];
  if (dirOnly) builderArgs.push('--dir');
  run(node, builderArgs, {
    ...process.env,
    COS_PACKAGE_ARCH: arch,
    [ARTIFACT_FLAVOR_SUFFIX_ENV]: artifactSuffix
  });
  const smokeArgs = ['scripts/smoke-packaged-runtime.mjs', '--platform', platform, '--arch', arch];
  if (withHostGuard && arch === 'x64') smokeArgs.push('--host-guard-sha256', packedHostGuardSha);
  if (requireContained && arch === 'x64') smokeArgs.push('--require-contained-programs');
  run(node, smokeArgs);
  if (platform === 'win32' && !dirOnly) {
    run(node, [
      'scripts/smoke-windows-installer-vault.mjs',
      '--arch', arch,
      '--installer', path.join('release', `ParadigmEve-Windows-${arch}${artifactSuffix}.exe`)
    ]);
  }
}
