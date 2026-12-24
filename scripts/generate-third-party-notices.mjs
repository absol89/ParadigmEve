import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'));
const notices = [
  'Chat On Steroids — Third-party Notices',
  '',
  'CoS remains MIT licensed; see LICENSE. This inventory preserves the license and notice texts',
  'of the production npm components present when this build was prepared. Platform-specific',
  'Electron/Chromium, native image libraries, ripgrep and tunnel-client notices also accompany',
  'their respective packaged binaries. Optional packages for other targets are supplied by',
  'the packaging pipeline together with their notices.',
  '',
  'Catalog artwork: Copyright (c) 2026 Chat On Steroids contributors. MIT licensed, see LICENSE.',
  'Original illustrations are not official product logos. Product names identify independent',
  'integrations and do not imply affiliation or endorsement. External plugins installed by users',
  'are not bundled with CoS; their package directories retain their own licenses and notices.',
  ''
];
const missing = [];
notices.push('='.repeat(80), 'OpenAI Codex — adapted coding instructions and update_plan contract',
  'Source: https://github.com/openai/codex/tree/1a4096e273e80da30947e57fdfa45be92858ca91',
  'CoS adapts identity and available tools, removes Codex-specific facilities and adds bounded plan details and session storage.', '');
for (const file of ['LICENSE', 'NOTICE']) {
  notices.push(`--- Codex ${file} ---`, await fs.readFile(path.join(root, 'docs/licenses/codex', file), 'utf8'), '');
}
notices.push('='.repeat(80), 'AndrewFrames — optional external video renderer',
  'Source: https://github.com/Bndrwe/andrewframes',
  'Copyright and licensing belong to the upstream author. AndrewFrames source and binary are not bundled with ParadigmEve.',
  'Upstream main had no project LICENSE file or declared GitHub license when inspected on 19 December 2026.',
  'No license terms are inferred. If a later revision publishes a LICENSE, Eve fetches the exact upstream file at that revision on demand via video upstream.',
  'Users fetch source from the upstream GitHub repository into their own approved external folders; this notice is attribution, not an upstream license grant.',
  '');
notices.push('='.repeat(80), 'Freefall — independent optional voice and computer-control application',
  'Source: https://github.com/walidboulanouar/freefall',
  'Copyright (c) 2026 Freefall contributors. License: MIT.',
  'The Freefall application, its agent, CLI and installers are NOT bundled in ParadigmEve.',
  'Eve’s FreeFall tab (formerly Local Voice (test)) optionally downloads a checksum-verified official release package separately.',
  'The application must be installed, configured and permissioned by the user. No Freefall code was copied into Eve.',
  'License: https://github.com/walidboulanouar/freefall/blob/main/LICENSE',
  '', '='.repeat(80), 'NVIDIA Parakeet TDT 0.6B v3 - optional local speech recognition model',
  'Original model: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3',
  'ONNX conversion: https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx',
  'Freefall-compatible pinned revision: 676e7dfc730a954fba4463b3c03611ab513fa273',
  'License: Creative Commons Attribution 4.0 International (CC BY 4.0).',
  'License text and conditions: https://creativecommons.org/licenses/by/4.0/legalcode',
  'Model weights are not part of any ParadigmEve application installer.',
  'The optional ZIP is acquired separately through user-initiated download or offline import.',
  'Its license attribution accompanies the archive and verified Freefall cache files.',
  'ParadigmEve has made no changes to the upstream ONNX model files.',
  '', '='.repeat(80), 'Supertonic 3 - optional voice of the separate Echo app',
  'Original model: https://huggingface.co/Supertone/supertonic-3 by Supertone Inc.',
  'Pinned revision: 724fb5abbf5502583fb520898d45929e62f02c0b',
  'License: BigScience Open RAIL-M License, dated August 18, 2022.',
  'The model may not be used for the purposes listed in Attachment A of that license. This applies to every user.',
  'License text and rules for use: https://github.com/absol89/echo/blob/eve/licenses/Supertonic-3-NOTICE.txt',
  'Model weights are not part of any ParadigmEve application installer.',
  'They are downloaded separately, unchanged, after the user accepts the license. The license and notice come with them.',
  'Supertone Inc. does not endorse ParadigmEve or Echo.',
  '');
let count = 0;
for (const [relative, entry] of Object.entries(lock.packages).sort(([a], [b]) => a.localeCompare(b))) {
  if (!relative || entry.dev === true) continue;
  const directory = path.join(root, relative);
  let manifest;
  try { manifest = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8')); }
  catch (error) { if (entry.optional && error.code === 'ENOENT') continue; throw new Error(`Missing or invalid production dependency: ${relative}`); }
  if (manifest.version !== entry.version) throw new Error(`Production dependency version differs from lockfile: ${relative}`);
  const files = [];
  // Include package-supplied notices in subdirectories too. Nested dependencies are inventoried
  // separately, avoiding accidentally attributing a dependency's license to its parent package.
  async function walk(folder, depth = 0) {
    for (const item of await fs.readdir(folder, { withFileTypes: true })) {
      if (item.isDirectory() && !['node_modules', '.git'].includes(item.name) && depth < 4) await walk(path.join(folder, item.name), depth + 1);
      else if (item.isFile() && /^(licen[sc]e|notice|copying|copyright)([._-].*)?$/i.test(item.name)) files.push(path.join(folder, item.name));
    }
  }
  await walk(directory);
  if (manifest.name === 'flora-colossus' && !files.length) files.push(path.join(root, 'docs/licenses/flora-colossus-LICENSE'));
  if (manifest.name === 'standardwebhooks' && !files.length) files.push(path.join(root, 'docs/licenses/standardwebhooks-LICENSE'));
  if (manifest.name.startsWith('@img/')) {
    // libvips distributions publish their composite attribution in README.md.
    try { await fs.access(path.join(directory, 'README.md')); files.push(path.join(directory, 'README.md')); } catch { /* package has separate licenses */ }
  }
  if (!files.length) missing.push(`${manifest.name}@${manifest.version}`);
  const license = typeof manifest.license === 'string' ? manifest.license : JSON.stringify(manifest.license ?? manifest.licenses ?? 'Not declared');
  notices.push('='.repeat(80), `${manifest.name}@${manifest.version}`, `Declared license: ${license}`, `Package: https://www.npmjs.com/package/${manifest.name}/v/${manifest.version}`, '');
  for (const file of files.sort()) notices.push(`--- ${file.startsWith(directory + path.sep) ? path.relative(directory, file).replaceAll('\\', '/') : 'Upstream license supplement (see docs/licenses/README.md)'} ---`, await fs.readFile(file, 'utf8'), '');
  count++;
}
if (missing.length) throw new Error(`Missing license texts for production packages: ${missing.join(', ')}`);
notices.push('='.repeat(80), 'Native image-library license supplements', 'The following texts accompany the LGPL/MPL components listed in the platform-specific sharp/libvips notices. They do not replace component copyright notices or corresponding-source obligations.', '');
for (const file of ['README.md', 'COMPONENT-NOTICES.txt', 'LGPL-3.0.txt', 'GPL-3.0.txt', 'MPL-2.0.txt']) {
  notices.push(`--- ${file} ---`, await fs.readFile(path.join(root, 'docs/licenses/native', file), 'utf8'), '');
}
// These non-npm native/Python components are distributed by the Windows x64
// transcription package. Its runtime also retains each installed wheel's own
// dist-info license files. sherpa-onnx-core declares Apache-2.0 but omits a
// license file from its wheel, so ship a separately reviewed exact supplement.
notices.push('='.repeat(80), 'Windows x64 optional transcription runtime',
  'whisper.cpp v1.9.4 (pinned commit 927cfce34f31707e17f2bff35c349632fb9e2c3a): MIT.',
  'Source: https://github.com/ggml-org/whisper.cpp',
  'local-diarization (pinned commit 77d570ed4f00e67a32cc244e1ce11570a353f051): MIT.',
  'Source: https://github.com/PatrikHolopainen/local-diarization',
  'sherpa-onnx 1.13.8 and sherpa-onnx-core 1.13.8: Apache-2.0.',
  'Source: https://github.com/k2-fsa/sherpa-onnx',
  'ONNX Runtime DLL bundled by sherpa-onnx-core: MIT.',
  'Source: https://github.com/microsoft/onnxruntime',
  'Other pinned Python wheels retain their respective dist-info licenses inside the embedded runtime.', '');
for (const file of ['LICENSE.whisper-cpp.txt', 'LICENSE.local-diarization.txt',
  'LICENSE.sherpa-onnx-core.txt', 'LICENSE.onnxruntime.txt']) {
  notices.push(`--- transcription-engine/${file} ---`,
    await fs.readFile(path.join(root, 'transcription-engine', file), 'utf8'), '');
}
// Catalog packages are optional downloads, but their reviewed license texts must
// also be reachable from the app's Legal Notices action before installation.
const catalogLicenses = JSON.parse(await fs.readFile(path.join(root, 'docs/licenses/plugins/inventory.json'), 'utf8'));
notices.push('='.repeat(80), 'Optional plugin catalog — separate installations and hosted services', 'Reviewed package licenses and hosted-service references follow. External server code is not bundled with CoS; custom installations and updates retain their own notices.', '');
for (const entry of catalogLicenses) {
  notices.push('='.repeat(80), entry.name ?? `${entry.package}@${entry.version}`, `License: ${entry.license}`, `Source: ${entry.repository}`);
  if (entry.endpoint) notices.push(`MCP endpoint: ${entry.endpoint}`);
  if (entry.terms) notices.push(`Service terms: ${entry.terms}`);
  notices.push('');
  for (const notice of entry.notices) {
    const bytes = await fs.readFile(path.join(root, 'docs/licenses/plugins', notice.file));
    if (createHash('sha256').update(bytes).digest('hex') !== notice.sha256) throw new Error(`Catalog license hash mismatch: ${notice.file}`);
    notices.push(`--- ${notice.file} ---`, bytes.toString('utf8'), '');
  }
}
// Each CI host inventories its own optional native packages. Packaging regenerates the
// shipped file on that host; comparing against another platform's text is not meaningful.
if (!process.argv.includes('--check')) await fs.writeFile(path.join(root, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n'));
console.log(`Validated license notices for ${count} production packages and ${catalogLicenses.length} catalog entries.`);
