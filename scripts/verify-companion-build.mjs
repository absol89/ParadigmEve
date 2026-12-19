import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

function treeFingerprint(root) {
  const hash = createHash('sha256');
  const visit = (dir, relativeDir = '') => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = path.posix.join(relativeDir, entry.name);
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        hash.update(`d\0${relative}\0`);
        visit(absolute, relative);
      } else if (entry.isFile()) {
        hash.update(`f\0${relative}\0`);
        hash.update(readFileSync(absolute));
        hash.update('\0');
      } else {
        throw new Error(`Unsupported Companion entry: ${relative}`);
      }
    }
  };
  visit(root);
  return hash.digest('hex');
}

function verify(root, packaged) {
  const read = relative => readFileSync(path.join(root, relative), 'utf8');
  const json = relative => JSON.parse(read(relative));
  const pkg = json('package.json');
  const lock = json('package-lock.json');
  const versionSource = read('src/main/version.ts');
  const manifest = json('extension/manifest.json');
  if (typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(pkg.version)) {
    throw new Error('package.json requires a numeric three-part release version');
  }
  const versions = {
    'package-lock.json version': lock.version,
    'package-lock.json root version': lock.packages?.['']?.version,
    'APP_VERSION': versionSource.match(/^export const APP_VERSION = '([^']+)';$/m)?.[1],
    'extension/manifest.json version': manifest.version
  };
  const mismatches = Object.entries(versions).filter(([, value]) => value !== pkg.version);
  if (mismatches.length) {
    throw new Error(`Companion versions disagree (package.json ${pkg.version}): ${mismatches.map(([name, value]) => `${name} = ${JSON.stringify(value) ?? '<missing>'}`).join(', ')}`);
  }
  const appProtocol = versionSource.match(/^export const BRIDGE_PROTOCOL = (\d+);$/m)?.[1];
  const companionProtocol = read('extension/background.js').match(/^const BRIDGE_PROTOCOL = (\d+);$/m)?.[1];
  if (!appProtocol || companionProtocol !== appProtocol) {
    throw new Error(`Bridge protocol mismatch: app ${appProtocol ?? '<missing>'}, Companion ${companionProtocol ?? '<missing>'}`);
  }
  const identity = `Companion ${pkg.version}, bridge ${appProtocol}`;
  if (!packaged) return `${identity}: source versions agree`;
  const packagedVersion = JSON.parse(readFileSync(path.join(packaged, 'manifest.json'), 'utf8')).version;
  if (packagedVersion !== pkg.version) {
    throw new Error(`Packaged Companion version ${JSON.stringify(packagedVersion) ?? '<missing>'} does not match app ${pkg.version}`);
  }
  const expected = treeFingerprint(path.join(root, 'extension'));
  const actual = treeFingerprint(packaged);
  if (actual !== expected) {
    throw new Error(`Packaged Companion bytes differ from source: expected ${expected}, got ${actual}`);
  }
  return `${identity}: packaged bytes match (build ${actual.slice(0, 12)})`;
}

try {
  const args = process.argv.slice(2);
  const options = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const [key, value] = args.slice(i, i + 2);
    if (!['--root', '--packaged'].includes(key) || !value || value.startsWith('--') || options.has(key)) {
      throw new Error('Usage: node scripts/verify-companion-build.mjs [--root <checkout>] [--packaged <extension-directory>]');
    }
    options.set(key, path.resolve(value));
  }
  console.log(verify(options.get('--root') ?? path.resolve(import.meta.dirname, '..'), options.get('--packaged')));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
