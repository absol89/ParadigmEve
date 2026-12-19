#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = JSON.parse(readFileSync(path.join(root, 'src/shared/parakeet-ui-locales.json'), 'utf8'));
const languageSource = readFileSync(path.join(root, 'src/shared/ui-language.ts'), 'utf8');
const catalogSource = readFileSync(path.join(root, 'src/renderer/i18n.ts'), 'utf8');
const index = readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
const source = JSON.parse(readFileSync(path.join(root, 'src/renderer/locales/sv-SE.json'), 'utf8'));
const keys = Object.keys(source);
const assertComplete = process.argv.includes('--require-all');
const placeholders = text => [...text.matchAll(/\{\d+\}/g)].map(match => match[0]).sort().join(',');
const voiceSource = readFileSync(path.join(root, 'src/renderer/local-voice-lab.ts'), 'utf8');
const markup = voiceSource.match(/dialog\.innerHTML\s*=\s*`([\s\S]*?)`;/);
if (!markup) throw new Error('FreeFall dialog HTML cannot be inventoried');
const voiceDom = new JSDOM(markup[1]).window.document;
const missingVoice = new Set();
const knownBrand = new Set(['FreeFall', 'Ollama', 'llama.cpp', "Plato's Key (beta) · Off"]);
const verifySource = raw => {
  const key = raw?.replace(/\s+/g, ' ').trim();
  if (key && /\p{L}/u.test(key) && !knownBrand.has(key) && !Object.hasOwn(source, key)) {
    missingVoice.add(key);
  }
};
const textWalker = voiceDom.createTreeWalker(voiceDom.body, 4);
while (textWalker.nextNode()) {
  const node = textWalker.currentNode;
  if (!node.parentElement?.closest('script,style,svg,code,kbd,textarea,[translate="no"]')) verifySource(node.textContent);
}
for (const node of voiceDom.querySelectorAll('[title],[placeholder],[aria-label]')) {
  for (const attr of ['title', 'placeholder', 'aria-label']) verifySource(node.getAttribute(attr));
}
const listed = new Set();
const speech = new Set();
const missing = [];
let failures = 0;

for (const { speech: code, ui, name } of target) {
  if (!/^[a-z]{2}$/.test(code) || !/^[a-z]{2}(?:-[A-Z]{2})?$/.test(ui) || typeof name !== 'string' || !name.trim()
    || listed.has(ui) || speech.has(code)) {
    throw new Error(`Invalid/duplicate Parakeet localization entry: ${code}/${ui}`);
  }
  listed.add(ui);
  speech.add(code);
  const file = path.join(root, 'src/renderer/locales', ui + '.json');
  if (ui === 'en') continue;
  if (!existsSync(file)) {
    missing.push(ui);
    continue;
  }
  const catalog = JSON.parse(readFileSync(file, 'utf8'));
  const bad = keys.filter(key => !Object.hasOwn(catalog, key) ||
    typeof catalog[key] !== 'string' || !catalog[key].trim() ||
    placeholders(catalog[key]) !== placeholders(key));
  const unknown = Object.keys(catalog).filter(key => !Object.hasOwn(source, key));
  const copied = keys.filter(key => catalog[key] === key);
  const copiedTooMany = copied.length > Math.floor(keys.length * 0.25);
  const registered = languageSource.includes(`'${ui}'`) &&
    (catalogSource.includes(`'${ui}'`) || catalogSource.includes(`  ${ui},`)) &&
    index.includes(`value="${ui}"`) && index.includes(`data-language-flag-art="${ui}"`);
  if (bad.length || unknown.length || !registered || copiedTooMany) {
    failures += bad.length + unknown.length + (registered ? 0 : 1) + (copiedTooMany ? 1 : 0);
    console.error(`INCOMPLETE ${ui}: ${bad.length} missing/invalid values, ${unknown.length} unknown keys, English copies=${copied.length}, registered=${registered}`);
  }
}
if (target.length !== 25 || new Set(target.map(row => row.speech)).size !== 25) throw new Error('Expected exactly 25 distinct Parakeet v3 speech languages');
console.log(`Parakeet v3 UI locales: ${target.length - missing.length}/25 catalogs exist; ${keys.length} canonical strings; missing: ${missing.join(', ') || 'none'}`);
console.log(`FreeFall static dialog strings not yet in canonical catalog: ${missingVoice.size}` + (missingVoice.size ? `; examples: ${[...missingVoice].slice(0, 5).join(' | ')}` : ''));
if (assertComplete && (missing.length || failures || missingVoice.size)) {
  console.error(`Parakeet UI localization is NOT ready: ${missing.length} missing catalogs, ${failures} validation failures and ${missingVoice.size} uncatalogued FreeFall labels. Do not ship English-copy placeholders as completed translations.`);
  process.exitCode = 1;
}
