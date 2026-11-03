import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arch = process.argv[process.argv.indexOf('--arch') + 1] || '';
if (!['x64', 'arm64'].includes(arch)) throw new Error('Expected --arch x64 or arm64');
if (arch !== 'x64') {
  throw new Error('The CopilotEve gateway C2 bundle is verified for Windows x64 only. Do not silently ship it for arm64.');
}

const source = process.env.COPILOT_GATEWAY_BUNDLE_DIR?.trim();
const sourceCommit = process.env.COPILOT_GATEWAY_SOURCE_COMMIT?.trim();
if (!source || !sourceCommit || !/^[a-f0-9]{40}$/.test(sourceCommit)) {
  throw new Error(
    'Windows C2 packaging requires COPILOT_GATEWAY_BUNDLE_DIR and a 40-character ' +
    'COPILOT_GATEWAY_SOURCE_COMMIT. Refuse to ship a provider choice without the optional gateway.'
  );
}
const sourceRoot = path.resolve(source);
const executable = path.join(sourceRoot, 'CopilotEveGateway.exe');
const libraries = path.join(sourceRoot, '_internal');
const license = path.resolve(sourceRoot, '..', '..', 'LICENSE');
if (!existsSync(executable) || !existsSync(libraries) || !existsSync(license)) {
  throw new Error('CopilotEveGateway executable, _internal directory and source MIT LICENSE are required.');
}
const target = path.join(root, 'resources', 'packaging', 'copilot', 'win32', arch);
const sha256 = createHash('sha256').update(await readFile(executable)).digest('hex');
await rm(target, { recursive: true, force: true }); // exact generated staging directory only
await mkdir(target, { recursive: true });
await cp(executable, path.join(target, 'CopilotEveGateway.exe'));
await cp(license, path.join(target, 'LICENSE-CopilotEve.txt'));
await cp(libraries, path.join(target, '_internal'), {
  recursive: true,
  filter: file => !/[/\\](?:session|__pycache__)(?:[/\\]|$)/i.test(file)
});
await writeFile(path.join(target, 'build-provenance.json'), JSON.stringify({
  sourceRepo: 'absol89/windows-copilot-api',
  sourceCommit,
  executableSha256: sha256,
  platform: 'win32',
  arch,
  authorization: 'explicit; user browser profiles are not scraped'
}, null, 2) + '\n');
process.stdout.write('Staged CopilotEve gateway ' + sourceCommit.slice(0, 8) + ' sha256=' + sha256 + '\n');
