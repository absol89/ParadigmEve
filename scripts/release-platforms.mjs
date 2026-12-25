import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const PLATFORMS = ['windows', 'macos', 'linux'];
const LABELS = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };

export const TARGETS = [
  { name: 'Windows x64', group: 'windows', platform: 'win32', arch: 'x64', runner: 'windows-2025', script: 'dist:x64', assets: ['ParadigmEve-Windows-x64-debug.exe'] },
  { name: 'Windows arm64', group: 'windows', platform: 'win32', arch: 'arm64', runner: 'windows-11-arm', script: 'dist:arm64', assets: ['ParadigmEve-Windows-arm64-debug.exe'] },
  { name: 'macOS x64', group: 'macos', platform: 'darwin', arch: 'x64', runner: 'macos-15-intel', script: 'dist:mac:x64', assets: ['ParadigmEve-macOS-x64-debug.dmg'], ciOnly: ['ParadigmEve-macOS-x64-debug.zip'] },
  { name: 'macOS arm64', group: 'macos', platform: 'darwin', arch: 'arm64', runner: 'macos-15', script: 'dist:mac:arm64', assets: ['ParadigmEve-macOS-arm64-debug.dmg'], ciOnly: ['ParadigmEve-macOS-arm64-debug.zip'] },
  { name: 'Linux x64', group: 'linux', platform: 'linux', arch: 'x64', runner: 'ubuntu-24.04', script: 'dist:linux:x64', assets: ['ParadigmEve-Linux-x64-debug.AppImage', 'ParadigmEve-Linux-x64-debug.deb'] },
  { name: 'Linux arm64', group: 'linux', platform: 'linux', arch: 'arm64', runner: 'ubuntu-24.04-arm', script: 'dist:linux:arm64', assets: ['ParadigmEve-Linux-arm64-debug.AppImage', 'ParadigmEve-Linux-arm64-debug.deb'] }
];
export const SHARED_ASSETS = ['ParadigmEve-Extension.zip', 'ParadigmEve-Native-Sources.tar.gz'];
export const CHECKSUMS = 'SHA256SUMS.txt';

export function selectedPlatforms(env = process.env) {
  const chosen = PLATFORMS.filter((platform) => {
    const value = env[`RELEASE_${platform.toUpperCase()}`] ?? '';
    if (!['', 'true', 'false'].includes(value)) throw new Error(`RELEASE_${platform.toUpperCase()} must be true or false, got ${value}`);
    return value !== 'false';
  });
  if (!chosen.length) throw new Error('Choose at least one platform');
  return chosen;
}

const targetsOf = (platforms) => TARGETS.filter((target) => platforms.includes(target.group));

export function packageMatrix(platforms) {
  return {
    include: targetsOf(platforms).map(({ name, group, platform, arch, runner, script, assets, ciOnly = [] }) => ({
      name, platform, arch, runner, script,
      artifact: `package-${group}-${arch}`,
      files: [...assets, ...ciOnly].map((file) => `release/${file}`).join('\n')
    }))
  };
}

export const packageAssets = (platforms) => targetsOf(platforms).flatMap((target) => target.assets);

export const candidateFiles = (platforms) => [
  ...targetsOf(platforms).flatMap((target) => [...target.assets, ...(target.ciOnly ?? [])]),
  ...SHARED_ASSETS
];

export function assertCandidateRun(run, commit, repository) {
  const problems = [
    [run.path?.split('@')[0] === '.github/workflows/release.yml', 'it is not a Release candidate run'],
    [run.status === 'completed' && run.conclusion === 'success', `it did not succeed (${run.conclusion ?? run.status})`],
    [run.head_sha === commit, `it built ${run.head_sha}, not the tagged commit ${commit}`],
    [run.repository?.full_name === repository && run.head_repository?.full_name === repository, `it does not belong to ${repository}`]
  ].filter(([ok]) => !ok).map(([, problem]) => problem);
  if (problems.length) throw new Error(`Refusing candidate run ${run.id}: ${problems.join('; ')}`);
}

export function parseChecksums(text) {
  const sums = new Map();
  for (const line of text.split(/\r?\n/).filter(Boolean)) {
    const match = /^([0-9a-f]{64})  ([^\s/\\]+)$/.exec(line);
    if (!match) throw new Error(`Unreadable checksum line: ${line}`);
    if (sums.has(match[2])) throw new Error(`${match[2]} is listed twice`);
    sums.set(match[2], match[1]);
  }
  return sums;
}

export function assertCanAdd(platforms, releasedNames) {
  const present = packageAssets(platforms).filter((name) => releasedNames.includes(name));
  if (present.length) throw new Error(`The release already has ${present.join(', ')}; refusing to replace them. If an earlier try stopped halfway, delete them on GitHub first.`);
}

export function publicChecksums(platforms, candidateText, releasedText = null) {
  const candidate = parseChecksums(candidateText);
  const released = releasedText === null ? new Map() : parseChecksums(releasedText);
  if (releasedText !== null) assertCanAdd(platforms, [...released.keys()]);
  const added = releasedText === null ? [...packageAssets(platforms), ...SHARED_ASSETS] : packageAssets(platforms);
  for (const name of added) {
    if (!candidate.has(name)) throw new Error(`The candidate has no checksum for ${name}`);
    released.set(name, candidate.get(name));
  }
  const order = [...packageAssets(PLATFORMS), ...SHARED_ASSETS];
  const names = [...order.filter((name) => released.has(name)), ...[...released.keys()].filter((name) => !order.includes(name))];
  return names.map((name) => `${released.get(name)}  ${name}\n`).join('');
}

export function releaseNotes(notes, publishedNames) {
  const missing = PLATFORMS.filter((platform) => packageAssets([platform]).some((name) => !publishedNames.includes(name)));
  if (!missing.length) return notes;
  const names = missing.map((platform) => LABELS[platform]).join(' and ');
  return `> **Not in this release yet: ${names}.** The ${names} files named below are not attached. On ${names}, please keep the version you have.\n\n${notes}`;
}

function main([command, ...args]) {
  const platforms = selectedPlatforms();
  const lines = (values) => process.stdout.write(`${values.join('\n')}\n`);
  if (command === 'plan') {
    const output = `matrix=${JSON.stringify(packageMatrix(platforms))}\n`;
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output);
    lines([`Platforms: ${platforms.map((platform) => LABELS[platform]).join(', ')}`]);
  } else if (command === 'candidate-files') {
    lines(candidateFiles(platforms));
  } else if (command === 'package-assets') {
    lines(packageAssets(platforms));
  } else if (command === 'release-assets') {
    lines([...packageAssets(platforms), ...SHARED_ASSETS, CHECKSUMS]);
  } else if (command === 'check-add') {
    assertCanAdd(platforms, readFileSync(args[0], 'utf8').split(/\r?\n/).filter(Boolean));
    lines(['The chosen platforms are not in the release yet.']);
  } else if (command === 'check-run') {
    const [run, commit, repository] = args;
    assertCandidateRun(JSON.parse(readFileSync(run, 'utf8')), commit, repository);
    lines([`The candidate was built from ${commit}.`]);
  } else if (command === 'checksums') {
    const [candidate, output, released] = args;
    writeFileSync(output, publicChecksums(platforms, readFileSync(candidate, 'utf8'), released ? readFileSync(released, 'utf8') : null));
  } else if (command === 'notes') {
    const [notes, checksums, output] = args;
    writeFileSync(output, releaseNotes(readFileSync(notes, 'utf8'), [...parseChecksums(readFileSync(checksums, 'utf8')).keys()]));
  } else {
    throw new Error(`Unknown command ${command ?? '<none>'}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error?.stack || error}\n`);
    process.exitCode = 1;
  }
}
