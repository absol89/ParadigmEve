import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import process from 'node:process';
import { RIPGREP, TUNNEL_CLIENT } from './packaging-versions.mjs';
import { normalizeArch, normalizePlatform, PLATFORM_INFO } from './packaging-targets.mjs';
import { copilotGatewayTreeSha256 } from './copilot-gateway-tree.mjs';

const repository = path.resolve(import.meta.dirname, '..');
const releaseDir = path.join(repository, 'release');

function argValue(name, fallback) {
  const direct = process.argv.find((arg) => arg.startsWith(`--${name}=`));
  if (direct) return direct.slice(name.length + 3);
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const targetPlatform = normalizePlatform(argValue('platform', process.platform));
const targetArch = normalizeArch(argValue('arch', process.arch));

function packageRootCandidates() {
  if (targetPlatform === 'win32') {
    return targetArch === 'x64'
      ? [path.join(releaseDir, 'win-unpacked'), path.join(releaseDir, 'win-x64-unpacked')]
      : [path.join(releaseDir, 'win-arm64-unpacked')];
  }
  if (targetPlatform === 'darwin') {
    return targetArch === 'x64' ? [path.join(releaseDir, 'mac'), path.join(releaseDir, 'mac-x64')] : [path.join(releaseDir, 'mac-arm64')];
  }
  return targetArch === 'x64'
    ? [path.join(releaseDir, 'linux-unpacked'), path.join(releaseDir, 'linux-x64-unpacked')]
    : [path.join(releaseDir, 'linux-arm64-unpacked')];
}

const explicitRoot = argValue('root', null);
const packageRoot = explicitRoot ? path.resolve(explicitRoot) : packageRootCandidates().find((candidate) => existsSync(candidate));
if (!packageRoot) throw new Error(`Could not find unpacked ${targetPlatform}-${targetArch} package under ${releaseDir}`);

const sourcePackage = JSON.parse(readFileSync(path.join(repository, 'package.json'), 'utf8'));
const expectedVersion = sourcePackage.version;
const expectedElectronVersion = sourcePackage.devDependencies?.electron;
if (!/^\d+\.\d+\.\d+$/.test(expectedElectronVersion ?? '')) {
  throw new Error(`Electron must be pinned to an exact release version, got ${JSON.stringify(expectedElectronVersion)}`);
}
const suffix = PLATFORM_INFO[targetPlatform].executableSuffix;
const tunnelTarget = TUNNEL_CLIENT.targets[targetPlatform][targetArch];
const upstreamOs = PLATFORM_INFO[targetPlatform].upstreamOs;
const tunnelLicenseStem = `tunnel-client-${TUNNEL_CLIENT.version}-${upstreamOs}-${tunnelTarget.upstreamArch}`;
const nativeDir = `${targetPlatform}-${targetArch}`;

let resourcesDir;
let appExecutable;
if (targetPlatform === 'darwin') {
  const appBundle = path.join(packageRoot, 'ParadigmEve.app');
  resourcesDir = path.join(appBundle, 'Contents', 'Resources');
  appExecutable = path.join(appBundle, 'Contents', 'MacOS', 'ParadigmEve');
} else {
  resourcesDir = path.join(packageRoot, 'resources');
  appExecutable = path.join(packageRoot, targetPlatform === 'win32' ? 'ParadigmEve.exe' : 'paradigmeve');
}

function required(relative) {
  const target = path.join(resourcesDir, ...relative.split('/'));
  if (!statSync(target).isFile()) throw new Error(`Packaged runtime is missing ${relative}`);
  return target;
}

for (const relative of [
  'app.asar',
  'LICENSE',
  'THIRD-PARTY-NOTICES.txt',
  'LICENSE.electron.txt',
  'LICENSES.chromium.html',
  'extension/manifest.json',
  'extension/background.js',
  'extension/chatgpt-dom.js',
  'extension/content.js',
  'extension/fiber.js',
  'extension/overlay.css',
  'extension/popup.html',
  'extension/popup.css',
  'extension/popup.js',
  'extension/icons/icon16.png',
  'extension/icons/icon32.png',
  'extension/icons/icon48.png',
  'extension/icons/icon128.png',
  `tunnel/tunnel-client${suffix}`,
  `tunnel/cloudflared${suffix}`,
  'tunnel/VERSION',
  'tunnel/LICENSE',
  'tunnel/NOTICE',
  `tunnel/${tunnelLicenseStem}-licenses.txt`,
  `tunnel/${tunnelLicenseStem}.spdx.json`,
  `rg/rg${suffix}`,
  'rg/VERSION',
  'rg/COPYING',
  'rg/LICENSE-MIT',
  'rg/UNLICENSE',
  'app.asar.unpacked/node_modules/sharp/LICENSE',
  'app.asar.unpacked/node_modules/node-pty/LICENSE',
  'app.asar.unpacked/node_modules/tree-sitter/LICENSE',
  'app.asar.unpacked/node_modules/tree-sitter-bash/LICENSE',
  `app.asar.unpacked/node_modules/tree-sitter/prebuilds/${nativeDir}/tree-sitter.node`,
  `app.asar.unpacked/node_modules/tree-sitter-bash/prebuilds/${nativeDir}/tree-sitter-bash.node`
]) required(relative);

if (targetPlatform === 'win32' && targetArch === 'x64') {
  const gateway = required('copilot-gateway/CopilotEveGateway.exe');
  required('copilot-gateway/LICENSE-CopilotEve.txt');
  const manifest = JSON.parse(readFileSync(required('copilot-gateway/build-provenance.json'), 'utf8'));
  if (manifest.sourceRepo !== 'absol89/windows-copilot-api'
      || !/^[0-9a-f]{40}$/.test(manifest.sourceCommit)
      || manifest.platform !== 'win32' || manifest.arch !== 'x64') {
    throw new Error('Packaged CopilotEve gateway provenance is invalid');
  }
  const hash = createHash('sha256').update(readFileSync(gateway)).digest('hex');
  if (hash !== manifest.executableSha256 || !statSync(path.join(resourcesDir, 'copilot-gateway', '_internal')).isDirectory()
      || copilotGatewayTreeSha256(path.join(resourcesDir, 'copilot-gateway')) !== manifest.treeSha256) {
    throw new Error('Packaged CopilotEve gateway hash or onedir runtime does not match its manifest');
  }
  process.stdout.write('Verified bundled CopilotEve gateway ' + manifest.sourceCommit.slice(0, 8) + ' sha256=' + hash + '\n');
}

if (targetPlatform === 'win32' && targetArch !== 'x64' && existsSync(path.join(resourcesDir, 'copilot-gateway', 'CopilotEveGateway.exe'))) {
  throw new Error('Windows ' + targetArch + ' must not ship the x64 CopilotEve gateway');
}

const parakeetDir = path.join(resourcesDir, 'parakeet-v3');
const parakeetNames = [
  'config.json', 'vocab.txt', 'decoder_joint-model.int8.onnx', 'encoder-model.int8.onnx'
];
if (targetPlatform === 'win32' && targetArch === 'x64') {
  const sourceManifestFile = path.join(repository, 'scripts', 'parakeet-bundle-manifest.json');
  const sourceManifest = readFileSync(sourceManifestFile);
  if (!readFileSync(required('parakeet-v3/manifest.json')).equals(sourceManifest)) {
    throw new Error('Packaged Parakeet manifest differs from the tracked source');
  }
  const manifest = JSON.parse(sourceManifest.toString('utf8'));
  if (manifest.model !== 'parakeet-tdt-0.6b-v3-int8'
      || manifest.repository !== 'istupakov/parakeet-tdt-0.6b-v3-onnx'
      || manifest.revision !== '676e7dfc730a954fba4463b3c03611ab513fa273'
      || typeof manifest.license !== 'string' || !/CC[\s-]*BY[\s-]*4\.0/i.test(manifest.license)
      || !Array.isArray(manifest.files) || manifest.files.length !== parakeetNames.length) {
    throw new Error('Packaged Parakeet model provenance or license is invalid');
  }
  const actualNames = readdirSync(parakeetDir).sort();
  const expectedNames = [...parakeetNames, 'manifest.json', 'PARADIGMEVE-ATTRIBUTION.txt'].sort();
  if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames)
      || JSON.stringify(manifest.files.map((file) => file.name).sort()) !== JSON.stringify([...parakeetNames].sort())) {
    throw new Error('Packaged Parakeet files differ from the pinned four-model-file manifest');
  }
  let totalBytes = 0;
  for (const file of manifest.files) {
    if (!Number.isSafeInteger(file.size) || file.size <= 0 || !/^[a-f0-9]{64}$/.test(file.sha256)) {
      throw new Error('Invalid size or SHA-256 in pinned Parakeet manifest: ' + file.name);
    }
    const modelFile = required(`parakeet-v3/${file.name}`);
    const info = lstatSync(modelFile);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== file.size) {
      throw new Error('Packaged Parakeet file is not a regular file of expected size: ' + file.name);
    }
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(modelFile)) hash.update(chunk);
    if (hash.digest('hex') !== file.sha256) {
      throw new Error('Packaged Parakeet SHA-256 mismatch: ' + file.name);
    }
    totalBytes += info.size;
  }
  if (totalBytes !== 670_480_073) {
    throw new Error('Packaged Parakeet total model bytes differ from the pinned release');
  }
  const attribution = readFileSync(required('parakeet-v3/PARADIGMEVE-ATTRIBUTION.txt'), 'utf8');
  for (const phrase of [
    'NVIDIA', 'https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3',
    'https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx',
    manifest.revision, 'CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/legalcode'
  ]) {
    if (!attribution.includes(phrase)) throw new Error('Packaged Parakeet attribution missing: ' + phrase);
  }
  if (/not part of the ParadigmEve application package|separate optional\s+user-initiated download/i.test(attribution)) {
    throw new Error('Packaged Parakeet attribution incorrectly describes a download-only model');
  }
  const thirdPartyNotices = readFileSync(required('THIRD-PARTY-NOTICES.txt'), 'utf8');
  if (!thirdPartyNotices.includes('Parakeet TDT 0.6B v3') || !thirdPartyNotices.includes('CC BY 4.0')
      || !thirdPartyNotices.includes('Windows x64 installers include the pinned')) {
    throw new Error('Packaged third-party notices omit the bundled Parakeet model or license');
  }
  process.stdout.write('Verified Windows x64 bundled Parakeet INT8 ONNX model: four SHA-256 hashes, 670480073 bytes and CC BY 4.0 attribution.\n');
} else if (existsSync(parakeetDir) && readdirSync(parakeetDir).length > 0) {
  throw new Error(`Unsupported ${targetPlatform}-${targetArch} package must not ship Parakeet model resources`);
}

const sourceVaultDir = path.join(repository, 'docs', 'vault');
const packagedVaultDir = path.join(resourcesDir, 'docs', 'vault');
const sourceVaultPages = readdirSync(sourceVaultDir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
  .map((entry) => entry.name)
  .sort();
const packagedVaultPages = readdirSync(packagedVaultDir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
  .map((entry) => entry.name)
  .sort();
if (JSON.stringify(packagedVaultPages) !== JSON.stringify(sourceVaultPages)) {
  throw new Error(`Packaged Vault page set ${JSON.stringify(packagedVaultPages)} != source ${JSON.stringify(sourceVaultPages)}`);
}
for (const name of sourceVaultPages) {
  const packaged = required(`docs/vault/${name}`);
  const source = path.join(sourceVaultDir, name);
  if (!readFileSync(packaged).equals(readFileSync(source))) {
    throw new Error(`Packaged Vault page ${name} does not match the source bytes`);
  }
}

// The EVE-Al suite ships as its contestant files only, byte for byte. Eve can read anything
// installed, so an answer key or scoring tool in the package would make every %eveal run worthless.
const evealFiles = (directory) => readdirSync(directory, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .sort();
const sourceEvealDir = path.join(repository, 'eveal');
const packagedEvealDir = path.join(resourcesDir, 'eveal');
const sourceEveal = evealFiles(sourceEvealDir);
const packagedEveal = evealFiles(packagedEvealDir);
const evealAnswerMaterial = packagedEveal.filter((name) => /(^|\/)reviewer\//i.test(name) || /^tools\//i.test(name));
if (evealAnswerMaterial.length > 0) {
  throw new Error(`Packaged EVE-Al suite contains answer material: ${evealAnswerMaterial.join(', ')}`);
}
if (!packagedEveal.includes('EVEAL.md') || JSON.stringify(packagedEveal) !== JSON.stringify(sourceEveal)) {
  throw new Error(`Packaged EVE-Al file set ${JSON.stringify(packagedEveal)} != source ${JSON.stringify(sourceEveal)}`);
}
for (const name of sourceEveal) {
  if (!readFileSync(required(`eveal/${name}`)).equals(readFileSync(path.join(sourceEvealDir, name)))) {
    throw new Error(`Packaged EVE-Al file ${name} does not match the source bytes`);
  }
}

const sourcePetsDir = path.join(repository, 'pets');
const sourcePets = readdirSync(sourcePetsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
const packagedPets = readdirSync(path.join(resourcesDir, 'pets'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
if (JSON.stringify(packagedPets) !== JSON.stringify(sourcePets)) {
  throw new Error(`Packaged pet set ${JSON.stringify(packagedPets)} != source ${JSON.stringify(sourcePets)}`);
}
for (const id of sourcePets) {
  for (const file of ['pet.json', 'atlas.png', 'animations.json']) {
    if (!readFileSync(required(`pets/${id}/${file}`)).equals(readFileSync(path.join(sourcePetsDir, id, file)))) {
      throw new Error(`Packaged pet file ${id}/${file} does not match the source bytes`);
    }
  }
}

if (targetPlatform === 'win32') {
  required(`THIRD-PARTY-NOTICES-sharp-win32-${targetArch}.md`);
  required(`app.asar.unpacked/node_modules/@img/sharp-win32-${targetArch}/LICENSE`);
  required(`app.asar.unpacked/node_modules/node-pty/prebuilds/${nativeDir}/conpty.node`);
  required(`app.asar.unpacked/node_modules/node-pty/prebuilds/${nativeDir}/conpty_console_list.node`);
  required(`app.asar.unpacked/node_modules/node-pty/prebuilds/${nativeDir}/conpty/OpenConsole.exe`);
  if (targetArch === 'x64') {
    for (const relative of [
      'transcription-engine/runtime/python.exe',
      'transcription-engine/runtime/LICENSE.txt',
      'transcription-engine/ldw/__main__.py',
      'transcription-engine/lock/components.json',
      'transcription-engine/upstream/src/local_diarization/__init__.py',
      'transcription-engine/.vendor/whisper.cpp/build/bin/Release/whisper-cli.exe',
      'transcription-engine/LICENSE.local-diarization.txt',
      'transcription-engine/LICENSE.whisper-cpp.txt',
      'transcription-engine/LICENSE.sherpa-onnx-core.txt',
      'transcription-engine/LICENSE.onnxruntime.txt'
    ]) required(relative);
    if (existsSync(path.join(resourcesDir, 'transcription-engine', 'runtime', 'pyvenv.cfg'))) {
      throw new Error('Packaged transcription runtime must not contain pyvenv.cfg');
    }
  } else {
    required('transcription-engine/UNAVAILABLE.txt');
  }
} else {
  required(`THIRD-PARTY-NOTICES-sharp-libvips-${targetPlatform}-${targetArch}.md`);
  required(`app.asar.unpacked/node_modules/@img/sharp-${targetPlatform}-${targetArch}/LICENSE`);
  // The pinned sharp-libvips 1.3.2 npm packages declare LGPL-3.0-or-later in package.json
  // but do not ship a LICENSE file. Require the metadata + version manifest they actually
  // publish instead of making every macOS/Linux smoke test fail on an invented file.
  required(`app.asar.unpacked/node_modules/@img/sharp-libvips-${targetPlatform}-${targetArch}/package.json`);
  required(`app.asar.unpacked/node_modules/@img/sharp-libvips-${targetPlatform}-${targetArch}/versions.json`);
  required(`app.asar.unpacked/node_modules/node-pty/prebuilds/${nativeDir}/pty.node`);
  if (targetPlatform === 'darwin') required(`app.asar.unpacked/node_modules/node-pty/prebuilds/${nativeDir}/spawn-helper`);
  if (targetPlatform === 'darwin') {
    required('desktop/macos-desktop-addon.node');
    required('desktop/libcos-desktop.dylib');
  }
}

const companion = spawnSync(process.execPath, [
  path.join(repository, 'scripts', 'verify-companion-build.mjs'), '--packaged', path.join(resourcesDir, 'extension')
], { stdio: 'inherit' });
if (companion.error) throw companion.error;
if (companion.status !== 0) throw new Error('Packaged Companion verification failed');
const tunnelVersion = readFileSync(path.join(resourcesDir, 'tunnel', 'VERSION'), 'utf8').trim();
const rgVersion = readFileSync(path.join(resourcesDir, 'rg', 'VERSION'), 'utf8').trim();
if (tunnelVersion !== TUNNEL_CLIENT.version) throw new Error(`Packaged tunnel-client ${tunnelVersion} != ${TUNNEL_CLIENT.version}`);
if (rgVersion !== RIPGREP.version) throw new Error(`Packaged ripgrep ${rgVersion} != ${RIPGREP.version}`);

for (const packageName of readdirSync(path.join(resourcesDir, 'app.asar.unpacked', 'node_modules', '@img')).filter((name) => name.startsWith('sharp-'))) {
  const expected = targetPlatform === 'win32'
    ? new Set([`sharp-win32-${targetArch}`])
    : new Set([`sharp-${targetPlatform}-${targetArch}`, `sharp-libvips-${targetPlatform}-${targetArch}`]);
  if (!expected.has(packageName)) throw new Error(`Packaged wrong-target Sharp payload ${packageName}`);
}

for (const dependency of ['node-pty', 'tree-sitter', 'tree-sitter-bash']) {
  const prebuilds = path.join(resourcesDir, 'app.asar.unpacked', 'node_modules', dependency, 'prebuilds');
  const directories = readdirSync(prebuilds, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (directories.length !== 1 || directories[0] !== nativeDir) {
    throw new Error(`Packaged ${dependency} prebuilds are ${directories.join(',') || '(none)'}, expected only ${nativeDir}`);
  }
}

for (const forbidden of [
  'app.asar.unpacked/node_modules/node-pty/build/Release',
  'app.asar.unpacked/node_modules/node-pty/build/Debug',
  'app.asar.unpacked/node_modules/node-pty/third_party/conpty'
]) {
  if (existsSync(path.join(resourcesDir, ...forbidden.split('/')))) {
    throw new Error(`Packaged node-pty host build leaked into target package: ${forbidden}`);
  }
}

function runExecutable(executable, args, expectedText, input) {
  const result = spawnSync(executable, args, { cwd: packageRoot, encoding: 'utf8', timeout: 15_000, input });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${executable} exited ${result.status}: ${result.stderr || result.stdout}`);
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (expectedText && !output.includes(expectedText)) throw new Error(`${executable} output did not contain ${expectedText}: ${output}`);
}

if (process.platform !== targetPlatform || process.arch !== targetArch) {
  process.stdout.write(`Packaged ${targetPlatform}-${targetArch} resources verified for ${expectedVersion}; native execution skipped on ${process.platform}-${process.arch}.\n`);
  process.exit(0);
}

runExecutable(path.join(resourcesDir, 'rg', `rg${suffix}`), ['--version'], RIPGREP.version);
runExecutable(path.join(resourcesDir, 'tunnel', `tunnel-client${suffix}`), ['--version'], TUNNEL_CLIENT.version.replace(/^v/, ''));
runExecutable(path.join(resourcesDir, 'tunnel', `cloudflared${suffix}`), ['--version']);
if (targetPlatform === 'win32' && targetArch === 'x64') {
  const transcription = path.join(resourcesDir, 'transcription-engine');
  runExecutable(path.join(transcription, 'runtime', 'python.exe'), [
    '-c', 'import cffi,numpy,sherpa_onnx,soundfile; print("transcription-python-ok")'
  ], 'transcription-python-ok');
  runExecutable(path.join(transcription, '.vendor', 'whisper.cpp', 'build', 'bin', 'Release', 'whisper-cli.exe'),
    ['--version'], '1.9.4');
}
const probe = String.raw`
(async () => {
  const base = process.env.COS_RESOURCES_DIR;
  const sharp = require(base + '/app.asar/node_modules/sharp');
  const pty = require(base + '/app.asar/node_modules/node-pty');
  const Parser = require(base + '/app.asar/node_modules/tree-sitter');
  const Bash = require(base + '/app.asar/node_modules/tree-sitter-bash');
  const manifest = require(base + '/app.asar/package.json');
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } } }).png().toBuffer();
  const parser = new Parser();
  parser.setLanguage(Bash);
  const tree = parser.parse('echo packaged-tree-sitter');
  let desktop = null;
  if (process.platform === 'darwin') {
    const addon = require(base + '/desktop/macos-desktop-addon.node');
    addon.initialize(base + '/desktop/libcos-desktop.dylib');
    desktop = JSON.parse(addon.handle('{"op":"warm"}')).ready === true;
  }
  const win = process.platform === 'win32';
  const terminal = pty.spawn(win ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh', win ? ['/d', '/s', '/c', 'echo packaged-pty'] : ['-lc', 'printf packaged-pty'], {
    cols: 80, rows: 24, cwd: process.cwd(), env: process.env
  });
  let output = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('node-pty packaged spawn timed out')), 10000);
    terminal.onData((data) => { output += data; });
    terminal.onExit(({ exitCode }) => { clearTimeout(timer); exitCode === 0 ? resolve() : reject(new Error('node-pty child exited ' + exitCode)); });
  });
  process.stdout.write(JSON.stringify({ version: manifest.version, electron: process.versions.electron, sharp: sharp.versions.sharp, vips: sharp.versions.vips, png: png.length, pty: output.includes('packaged-pty'), tree: tree.rootNode.type, desktop }) + '\n');
  process.exit(0);
})().catch((error) => process.stderr.write(String(error?.stack || error) + '\n', () => process.exit(1)));`;

const result = spawnSync(appExecutable, ['-e', probe], {
  cwd: packageRoot,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', COS_RESOURCES_DIR: resourcesDir },
  encoding: 'utf8',
  timeout: 30_000
});
if (result.error) throw result.error;
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.status !== 0) process.exit(result.status ?? 1);
const runtime = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
if (runtime.version !== expectedVersion || runtime.electron !== expectedElectronVersion || !runtime.sharp || !runtime.vips || runtime.png <= 0 || !runtime.pty || runtime.tree !== 'program' || (targetPlatform === 'darwin' && runtime.desktop !== true)) {
  throw new Error(`Packaged native runtime probe failed: ${JSON.stringify(runtime)}`);
}
process.stdout.write(`Packaged ${targetPlatform}-${targetArch} resources and native runtimes verified for ${expectedVersion}.\n`);
