import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copilotGatewayTreeSha256 } from './copilot-gateway-tree.mjs';
import { safeCopilotGatewayStageTarget } from './copilot-gateway-stage.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arch = process.argv[process.argv.indexOf('--arch') + 1] || '';
if (!['x64', 'arm64'].includes(arch)) throw new Error('Expected --arch x64 or arm64');
const target = safeCopilotGatewayStageTarget(
  process.env.COPILOT_GATEWAY_STAGE_DIR?.trim() || path.join(root, 'resources', 'packaging', 'copilot', 'win32', arch), root
);
if (arch !== 'x64') {
  // Windows arm64 ships without Microsoft Copilot: the gateway is verified on x64 only, and an x64
  // binary must not ship under an arm64 label. Eve then says Copilot needs the x64 build.
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  process.stdout.write('Windows ' + arch + ' ships without the CopilotEve gateway.\n');
  process.exit(0);
}

const source = process.env.COPILOT_GATEWAY_BUNDLE_DIR?.trim();
const sourceCommit = process.env.COPILOT_GATEWAY_SOURCE_COMMIT?.trim();
if (!source || !sourceCommit || !/^[a-f0-9]{40}$/.test(sourceCommit)) {
  throw new Error(
    'Windows C2 packaging requires COPILOT_GATEWAY_BUNDLE_DIR and a 40-character ' +
    'COPILOT_GATEWAY_SOURCE_COMMIT. Refuse to ship a provider choice without the optional gateway.'
  );
}
const pin = JSON.parse(await readFile(path.join(root, 'scripts', 'copilot-gateway-pin.json'), 'utf8'));
// Local debug dogfood may build a verified but uncommitted gateway working tree.
// Never misrepresent that build as the immutable source commit or admit it in CI.
const localChanges = process.env.COPILOT_GATEWAY_LOCAL_CHANGES === '1';
const pinned = sourceCommit === pin.commit && !localChanges;
if (process.env.GITHUB_ACTIONS && localChanges) throw new Error('CI refuses a gateway with uncommitted local source changes.');
if (process.env.GITHUB_ACTIONS && !pinned) throw new Error(sourceCommit + ' is not the pinned commit in copilot-gateway-pin.json.');
const sourceRoot = path.resolve(source);
const executable = path.join(sourceRoot, 'CopilotEveGateway.exe');
const libraries = path.join(sourceRoot, '_internal');
const license = path.resolve(sourceRoot, '..', '..', 'LICENSE');
if (!existsSync(executable) || !existsSync(libraries) || !existsSync(license)) {
  throw new Error('CopilotEveGateway executable, _internal directory and source MIT LICENSE are required.');
}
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
  sourceRepo: pin.repository,
  sourceCommit,
  // False marks a local candidate whose commit was supplied, not built here from the pin.
  pinned,
  localChanges,
  executableSha256: sha256,
  treeSha256: copilotGatewayTreeSha256(target),
  platform: 'win32',
  arch,
  authorization: 'explicit; user browser profiles are not scraped'
}, null, 2) + '\n');
process.stdout.write('Staged CopilotEve gateway ' + sourceCommit.slice(0, 8) + ' sha256=' + sha256 + '\n');
