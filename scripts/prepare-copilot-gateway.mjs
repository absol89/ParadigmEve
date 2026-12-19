import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copilotGatewayTreeSha256 } from './copilot-gateway-tree.mjs';
import { safeCopilotGatewayStageTarget } from './copilot-gateway-stage.mjs';
import { assertCopilotGatewayBundle, localCopilotGatewayEnvironment } from './local-copilot-gateway-env.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arch = process.argv[process.argv.indexOf('--arch') + 1] || '';
if (!['x64', 'arm64'].includes(arch)) throw new Error('Expected --arch x64 or arm64');
if (process.argv.includes('--check')) {
  if (arch === 'x64') {
    const env = { ...process.env, ...localCopilotGatewayEnvironment(root) };
    const source = assertCopilotGatewayBundle(root, env);
    process.stdout.write('Copilot gateway inputs present for ' + source.sourceCommit + ' (pinned=' + source.pinned + ').\n');
  } else {
    process.stdout.write('No Copilot gateway inputs required for Windows arm64.\n');
  }
  process.exit(0);
}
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

const { pin, sourceCommit, pinned, localChanges, executable, libraries, license } = assertCopilotGatewayBundle(root);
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
