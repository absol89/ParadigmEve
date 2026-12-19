import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { copilotGatewayTreeSha256 } from './copilot-gateway-tree.mjs';

export function assertCopilotGatewayBundle(root, env = process.env) {
  const source = env.COPILOT_GATEWAY_BUNDLE_DIR?.trim();
  const sourceCommit = env.COPILOT_GATEWAY_SOURCE_COMMIT?.trim();
  if (!source || !sourceCommit || !/^[a-f0-9]{40}$/.test(sourceCommit)) {
    throw new Error('Windows x64 packaging requires COPILOT_GATEWAY_BUNDLE_DIR and a 40-character COPILOT_GATEWAY_SOURCE_COMMIT.');
  }
  const pin = JSON.parse(readFileSync(path.join(root, 'scripts', 'copilot-gateway-pin.json'), 'utf8'));
  const localChangesFlag = env.COPILOT_GATEWAY_LOCAL_CHANGES?.trim() || '0';
  if (!['0', '1'].includes(localChangesFlag)) {
    throw new Error('COPILOT_GATEWAY_LOCAL_CHANGES must be 0 (clean) or 1 (uncommitted local source).');
  }
  const localChanges = localChangesFlag === '1';
  const pinned = sourceCommit === pin.commit && !localChanges;
  if (env.GITHUB_ACTIONS && localChanges) throw new Error('CI refuses a gateway with uncommitted local source changes.');
  if (env.GITHUB_ACTIONS && !pinned) throw new Error(sourceCommit + ' is not the pinned commit in copilot-gateway-pin.json.');

  const sourceRoot = path.resolve(source);
  const executable = path.join(sourceRoot, 'CopilotEveGateway.exe');
  const libraries = path.join(sourceRoot, '_internal');
  const license = path.resolve(sourceRoot, '..', '..', 'LICENSE');
  if (!statSync(executable, { throwIfNoEntry: false })?.isFile() ||
      !statSync(libraries, { throwIfNoEntry: false })?.isDirectory() ||
      !statSync(license, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('CopilotEveGateway executable, _internal directory and source MIT LICENSE are required.');
  }
  return { pin, sourceCommit, pinned, localChanges, executable, libraries, license };
}

/**
 * Local Windows candidates may reuse an already staged, explicitly uncommitted Copilot gateway.
 * Every descendant packaging process then receives the required shell variables. Never infer a
 * gateway in CI, accept a partial override, or turn a local binary into pinned source provenance.
 */
export function localCopilotGatewayEnvironment(root, env = process.env, platform = process.platform) {
  if (platform !== 'win32' || env.GITHUB_ACTIONS || env.COPILOT_GATEWAY_BUNDLE_DIR || env.COPILOT_GATEWAY_SOURCE_COMMIT) return {};
  const staged = path.join(root, 'resources', 'packaging', 'copilot', 'win32', 'x64');
  const manifestPath = path.join(staged, 'build-provenance.json');
  if (!existsSync(manifestPath)) return {};
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.platform !== 'win32' || manifest.arch !== 'x64' ||
      !/^[a-f0-9]{40}$/.test(manifest.sourceCommit ?? '') ||
      !/^[a-f0-9]{64}$/.test(manifest.executableSha256 ?? '') ||
      !/^[a-f0-9]{64}$/.test(manifest.treeSha256 ?? '') ||
      !manifest.localChanges || copilotGatewayTreeSha256(staged) !== manifest.treeSha256) {
    throw new Error('Previously staged local Copilot gateway has unverified provenance; set the gateway variables to a verified bundle explicitly.');
  }
  const workspace = path.join(path.dirname(root), 'CopilotEve', 'Windows-Copilot-API');
  if (!existsSync(workspace)) return {};
  const commit = spawnSync('git', ['-C', workspace, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true });
  if (commit.status !== 0 || commit.stdout.trim() !== manifest.sourceCommit) {
    throw new Error('Local Copilot gateway checkout no longer matches the staged source commit.');
  }
  const bundles = readdirSync(workspace, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^dist(?:-c\d+)?$/.test(entry.name))
    .map(entry => path.join(workspace, entry.name, 'CopilotEveGateway'));
  for (const bundle of bundles) {
    const executable = path.join(bundle, 'CopilotEveGateway.exe');
    if (!existsSync(executable) || !existsSync(path.join(bundle, '_internal')) ||
        !existsSync(path.join(workspace, 'LICENSE'))) continue;
    const sha = createHash('sha256').update(readFileSync(executable)).digest('hex');
    if (sha !== manifest.executableSha256) continue;
    return {
      COPILOT_GATEWAY_BUNDLE_DIR: bundle,
      COPILOT_GATEWAY_SOURCE_COMMIT: manifest.sourceCommit,
      COPILOT_GATEWAY_LOCAL_CHANGES: '1'
    };
  }
  throw new Error('No local Copilot gateway bundle matches the verified staged SHA-256; rebuild it or supply an explicit bundle.');
}
