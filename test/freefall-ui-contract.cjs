'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = name => readFileSync(path.join(root, name), 'utf8');
const voice = read('src/renderer/local-voice-lab.ts');
const source = JSON.parse(read('src/renderer/locales/sv-SE.json'));
const locales = [
  'sv-SE', 'es-419', 'de', 'fr', 'pt-BR', 'ja', 'ko', 'zh-CN', 'zh-TW', 'ru', 'tr', 'vi',
  'bg-BG', 'hr-HR', 'cs-CZ', 'da-DK', 'nl-NL', 'et-EE', 'fi-FI', 'el-GR', 'hu-HU',
  'it-IT', 'lv-LV', 'lt-LT', 'mt-MT', 'pl-PL', 'pt-PT', 'ro-RO', 'sk-SK', 'sl-SI',
  'es-ES', 'uk-UA'
];
const freefallKeys = [
  '1. Planner credentials', '2. Check installation and OS guide',
  '3. Download or import optional files', '4. Prepare a typed dry-run preview',
  'Copy result', 'Copy typed dry-run command',
  'Freefall needs its own planner configuration. Eve can show whether an OpenRouter key is encrypted in Settings; this does not give the key to Freefall.',
  'If Freefall is missing, download its installer below, install it yourself and check again.',
  'If a download fails, retry or import the pinned archive. A verified model cache does not prove that the local speech runtime works.',
  'If no key is saved, open Settings and enter it there. The Freefall brain needs a separate, explicitly authorized process-only environment; no credential transfer is available here.',
  'No OpenRouter credential saved in Eve. Add one in Settings, or choose another planner in Freefall.',
  'Official Freefall README for this OS', 'Open OpenRouter settings',
  'OpenRouter credential is present in Eve encrypted storage. It has not been shared with Freefall.',
  'OpenRouter credential not checked.',
  'Parakeet cache verified. Freefall speech runtime is not verified; check its speech-model status before opting into --stt parakeet:v3 for a separate session. The typed dry-run command does not enable speech.',
  'Before the Windows dry-run, leave port 8766 unused. Stop any listener already using it, including optional Freefall HTTP MCP. Run the copyable freefall-windows command in a terminal: when --brain is free, the installed client starts and verifies its bundled brain. Prestarting a separate brain skips that ownership check and its named-hosted-only defaults.',
  'The Windows preview plans typed tasks in dry-run mode; it does not click or type. Speech runtime has not been verified. After Freefall verifies its runtime and Parakeet cache, select parakeet:v3 for a separate session in Freefall. No voice hotkey is assumed.',
  'The example below is text to copy, never executed by Eve. Open Notepad first; --private notepad limits capture to that app. Double Esc stops a Freefall session.'
];
const placeholders = value => [...value.matchAll(/\{\d+\}/g)].map(match => match[0]).sort();
assert.equal(locales.length, 32);
assert.equal(new Set(freefallKeys).size, freefallKeys.length);
assert.equal(freefallKeys.length, 19);
for (const key of freefallKeys) {
  assert.ok(Object.hasOwn(source, key), 'Missing FreeFall source string: ' + key);
  assert.ok(voice.includes(key), 'Unreferenced FreeFall source string: ' + key);
}
const copyKeys = ['Copied to clipboard.', 'Could not copy this result.'];
for (const key of copyKeys) {
  assert.ok(Object.hasOwn(source, key), 'Missing FreeFall feedback string: ' + key);
  assert.ok(voice.includes(key), 'Unreferenced FreeFall feedback string: ' + key);
}
const sourceKeys = Object.keys(source).sort();
for (const locale of locales) {
  const catalog = JSON.parse(read(`src/renderer/locales/${locale}.json`));
  assert.deepEqual(Object.keys(catalog).sort(), sourceKeys, `Catalog key mismatch: ${locale}`);
  assert.ok(!Object.keys(catalog).some(key => key.startsWith('Start the Freefall brain separately on your selected port')),
    `Obsolete FreeFall separate-brain guidance: ${locale}`);
  for (const key of [...freefallKeys, ...copyKeys]) {
    assert.ok(typeof catalog[key] === 'string' && catalog[key].trim(), `Missing FreeFall translation: ${locale}, ${key}`);
    assert.notEqual(catalog[key], key, `Untranslated FreeFall string: ${locale}, ${key}`);
    assert.deepEqual(placeholders(catalog[key]), placeholders(key), `Placeholder mismatch: ${locale}, ${key}`);
  }
}
assert.match(voice, /'getState'|window\.api\.getState\(\)/);
assert.match(voice, /\.hasGoalKey/);
assert.doesNotMatch(voice, /\.setGoalKey\(|\.getSecret\(|OPENROUTER_API_KEY\s*=/);
assert.match(voice, /ws:\/\/127\.0\.0\.1:8766\/v1\/session/);
assert.match(voice, /--mode dry-run --private notepad --text/);
assert.doesNotMatch(voice, /freefall-brain\.cmd/);
assert.match(voice, /leave port 8766 unused/);
assert.match(voice, /starts and verifies its bundled brain/);
assert.match(voice, /Prestarting a separate brain skips that ownership check/);
assert.doesNotMatch(voice, /8765|freefall-linux|freefallBrain/);
assert.match(voice, /freefallPreview\.hidden = freefallPlatform !== 'win32'/);
assert.match(voice, /freefallDownloadButton\.hidden = freefallPlatform !== 'win32'/);
assert.match(voice, /freefallReadme\.removeAttribute\('href'\)/);
assert.match(voice, /field<HTMLButtonElement>\('freefallSettings'\)\.disabled = freefallDownloading/);
assert.match(voice, /freefallReadme\.href = readme/);
assert.match(voice, /https:\/\/github\.com\/walidboulanouar\/freefall\/blob\/v0\.3\.0\/clients\/windows\/README\.md/);
assert.match(voice, /speech runtime is not verified/);
assert.doesNotMatch(voice, /\.freefallLaunch\(|\.freefallConfigure\(/);
console.log(`PASS: 21 FreeFall keys and placeholders in ${locales.length} locales; credentials presence-only, Windows client-owned 8766 brain and dry-run, Linux AppImage guide, no launcher/config call.`);
