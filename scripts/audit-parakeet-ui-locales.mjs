#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => readFileSync(path.join(root, file), 'utf8');
const inventory = JSON.parse(read('src/shared/parakeet-ui-locales.json'));
const languageSource = read('src/shared/ui-language.ts');
const registration = languageSource.match(/UI_LANGUAGES\s*=\s*\[([\s\S]*?)\]\s*as const/);
if (!registration) throw new Error('Cannot inventory registered UI languages');
const languages = [...registration[1].matchAll(/'([^']+)'/g)].map(entry => entry[1]);
const catalogSource = read('src/renderer/i18n.ts');
const source = JSON.parse(read('src/renderer/locales/sv-SE.json'));
const keys = Object.keys(source);
const strict = process.argv.includes('--require-all') || process.argv.includes('--strict');
const placeholders = text => [...text.matchAll(/\{\d+\}/g)].map(match => match[0]).sort().join(',');

const voice = read('src/renderer/local-voice-lab.ts');
const brokenVoiceEncoding = /[\u2500-\u257F\uFFFD]/u;
if (brokenVoiceEncoding.test(voice)) throw new Error('Invalid character encoding in the FreeFall renderer');
const markup = voice.match(/dialog\.innerHTML\s*=\s*\x60([\s\S]*?)\x60;/);
if (!markup) throw new Error('Cannot inventory FreeFall dialog markup');
const { document } = new JSDOM(markup[1]).window;
const voiceKeys = new Set();
const addVoiceKey = raw => {
  const key = raw?.replace(/\s+/g, ' ').trim();
  if (key && key !== 'FreeFall') voiceKeys.add(key);
};
const walker = document.createTreeWalker(document.body, 4);
while (walker.nextNode()) {
  const node = walker.currentNode;
  if (!node.parentElement?.closest('script,style,svg,code,kbd,textarea,output,[data-voice="voice"],[translate="no"]')) {
    addVoiceKey(node.textContent);
  }
}
for (const node of document.querySelectorAll('[title],[placeholder],[aria-label]')) {
  for (const attr of ['title', 'placeholder', 'aria-label']) addVoiceKey(node.getAttribute(attr));
}
for (const match of voice.matchAll(/\bt\(\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")/g)) {
  addVoiceKey(match[1].slice(1, -1).replace(/\\(['"\\])/g, '$1'));
}
const untabulated = [...voiceKeys].filter(key => !Object.hasOwn(source, key));
if (untabulated.length) console.error('Uncatalogued FreeFall messages:', untabulated);
if (!languages.includes('en') || new Set(languages).size !== languages.length) throw new Error('Invalid or duplicate UI languages');
if (inventory.length !== 25 || new Set(inventory.map(row => row.speech)).size !== 25 ||
    new Set(inventory.map(row => row.ui)).size !== 25) throw new Error('Expected 25 distinct Parakeet targets');
for (const { speech, ui, name } of inventory) {
  if (!/^[a-z]{2}$/.test(speech) || !languages.includes(ui) || typeof name !== 'string' || !name.trim()) {
    throw new Error('Invalid or unregistered Parakeet language: ' + ui);
  }
}

const appDom = new JSDOM(read('src/renderer/index.html')).window.document;
const selectors = [...appDom.querySelectorAll('select[data-language-select]')];
const flags = [...appDom.querySelectorAll('[data-language-picker]')];
if (selectors.length !== 2 || flags.length !== 2) throw new Error('Missing Setup or Settings language picker');
const sharedVoiceTerms = new Set([
  'Ollama: {0} · {1} · {2} · {3}.', '{0} s', '{0} tokens', 'Ollama · local', 'llama.cpp · local'
]);
const geminiSetupKeys = [
  'Use Google Gemini (Antigravity)',
  'Choose a folder',
  'Install in PowerShell',
  'Copy command',
  'Check again',
  'Sign in with Google',
  'Reconnect Google',
  'Use API key',
  'Use Google sign-in',
  'Sign out',
  'Reload Gemini models',
  'Gemini thinking effort',
  'Sign in with Google to unlock Extra',
  'Not available for this model',
  'Gemini Antigravity setup verified',
  'Gemini Antigravity setup not verified',
  'Checking Google Antigravity CLI and folder setup…',
  'Checking Google Antigravity CLI and approved folders…',
  'Gemini needs at least one approved Eve folder (same prerequisite as ChatGPT setup).',
  'Run the official PowerShell install command below to install agy.exe, then click Check again.',
  'Your default browser is opening so you can sign in to Google for Antigravity. No API key or Cloud billing is required for chat.',
  'Google Gemini is ready for the next new chat: {0}',
  'Install the official Antigravity CLI, then click Reload.',
  'Signed in with Google (Antigravity ACP). No API key or Cloud billing needed for chat.',
  'Sign in with Google in your default browser (no API key required) or add an API key in Settings.'
];
let failures = untabulated.length;
for (const ui of languages) {
  const registered = selectors.every(select => [...select.options].some(option => option.value === ui)) &&
    flags.every(picker => picker.querySelector('[data-language-flag-art="' + ui + '"]'));
  if (!registered) {
    failures++;
    console.error('Missing language picker option or flag: ' + ui);
  }
  if (ui === 'en') continue;
  const file = 'src/renderer/locales/' + ui + '.json';
  if (!existsSync(path.join(root, file)) || !catalogSource.includes('./locales/' + ui + '.json')) {
    failures++;
    console.error('Missing or unwired translation catalog: ' + ui);
    continue;
  }
  const catalog = JSON.parse(read(file));
  const bad = keys.filter(key => typeof catalog[key] !== 'string' || !catalog[key].trim() ||
    placeholders(catalog[key]) !== placeholders(key));
  const unknown = Object.keys(catalog).filter(key => !Object.hasOwn(source, key));
  const copied = keys.filter(key => catalog[key] === key);
  const copiedTooMany = copied.length > Math.floor(keys.length * 0.25);
  const untranslatedVoice = [...voiceKeys].filter(key => catalog[key] === key && !sharedVoiceTerms.has(key));
  const untranslatedGemini = geminiSetupKeys.filter(key => !Object.hasOwn(catalog, key) || catalog[key] === key);
  const brokenVoice = [...voiceKeys, ...geminiSetupKeys].filter(key => brokenVoiceEncoding.test(catalog[key] ?? ''));
  if (bad.length || unknown.length || copiedTooMany || untranslatedVoice.length || untranslatedGemini.length || brokenVoice.length) {
    failures += bad.length + unknown.length + untranslatedVoice.length + untranslatedGemini.length + brokenVoice.length + Number(copiedTooMany);
    console.error(ui + ': invalid keys=' + bad.length + ', unknown=' + unknown.length +
      ', English-identical FreeFall messages=' + untranslatedVoice.length +
      ', English-identical Gemini setup messages=' + untranslatedGemini.length +
      ', damaged encoding=' + brokenVoice.length);
    for (const key of [...bad, ...unknown, ...untranslatedVoice, ...untranslatedGemini, ...brokenVoice].slice(0, 5)) console.error('  ' + key);
  }
}
console.log(languages.length + ' selectable app languages, ' + inventory.length + ' Parakeet targets, ' +
  keys.length + ' catalog keys, ' + voiceKeys.size + ' FreeFall messages (including runtime and accessibility).');
if (strict && failures) {
  console.error('Full language preflight failed: ' + failures + ' issue(s).');
  process.exitCode = 1;
}
