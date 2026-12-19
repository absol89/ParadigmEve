#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'src', 'renderer', 'locales');
const source = JSON.parse(readFileSync(path.join(dir, 'sv-SE.json'), 'utf8'));
const keys = Object.keys(source);
const strict = process.argv.includes('--strict');
let strictFailures = 0;
const placeholders = text => [...text.matchAll(/\{\d+\}/g)].map(match => match[0]).sort().join(',');
const languages = ['sv-SE', 'es-419', 'de', 'fr', 'pt-BR', 'ja', 'ko', 'zh-CN', 'zh-TW', 'ru', 'tr', 'vi'];

for (const language of languages) {
  const catalog = JSON.parse(readFileSync(path.join(dir, language + '.json'), 'utf8'));
  const missing = keys.filter(key => !Object.hasOwn(catalog, key));
  const identical = keys.filter(key => Object.hasOwn(catalog, key) && catalog[key] === key);
  if (strict) {
    const invalid = Object.entries(catalog).flatMap(([key, value]) => {
      if (!Object.hasOwn(source, key)) return ['unknown key ' + key];
      if (typeof value !== 'string' || !value.trim()) return ['invalid or empty value ' + key];
      if (placeholders(key) !== placeholders(value)) return ['placeholder mismatch ' + key];
      return [];
    });
    if (missing.length || invalid.length) {
      strictFailures += missing.length + invalid.length;
      console.error(`ERROR [locales] ${language}: ${missing.length} missing and ${invalid.length} invalid translation keys.`);
      for (const entry of [...missing.map(key => 'missing key ' + key), ...invalid].slice(0, 8)) console.error('  ' + entry);
    }
  }
  const summary = `[locales] ${language}: ${keys.length - missing.length}/${keys.length} keys; ${missing.length} English fallbacks; ${identical.length} English-identical translations`;
  if (missing.length || identical.length) {
    console.warn('WARN ' + summary);
    if (missing.length) console.warn('  Missing examples: ' + missing.slice(0, 3).map(x => JSON.stringify(x)).join(', '));
    if (identical.length) console.warn('  Identical examples (may be proper names): ' + identical.slice(0, 3).map(x => JSON.stringify(x)).join(', '));
  } else {
    console.log('OK   ' + summary);
  }
}

const guidedSetup = readFileSync(path.join(root, 'src', 'main', 'setup-assistant.ts'), 'utf8');
const setupStatusLiterals = new Set([
  ...[...guidedSetup.matchAll(/\bdetail:\s*'([^'\r\n]+)'/g)].map(match => match[1]),
  ...[...guidedSetup.matchAll(/\bupdate\(\s*'[^']+'\s*,\s*'([^'\r\n]+)'/g)].map(match => match[1]),
  ...[...guidedSetup.matchAll(/\bupdate\(\s*'[^']+'\s*,\s*`([^`\r\n]+)`/g)]
    .map(match => match[1].replaceAll('${options.coreConnectorName}', '{0}')),
]);
const unmatchedSetupStatuses = [...setupStatusLiterals].filter(value => !Object.hasOwn(source, value));
if (unmatchedSetupStatuses.length) {
  if (strict) strictFailures += unmatchedSetupStatuses.length;
  console.warn(`WARN [locales] ${unmatchedSetupStatuses.length} main-process guided-setup status template(s) lack an exact translation key:`);
  for (const value of unmatchedSetupStatuses.slice(0, 8)) console.warn('  ' + JSON.stringify(value));
} else {
  console.log(`OK   [locales] ${setupStatusLiterals.size} guided-setup status strings/templates match translation keys`);
}
if (strict) {
  await import('./audit-parakeet-ui-locales.mjs');
  if (strictFailures) {
    console.error(`[locales] Strict preflight failed: ${strictFailures} translation issue(s).`);
    process.exitCode = 1;
  } else if (!process.exitCode) console.log('[locales] Strict preflight passed. Identical translated terms are advisory.');
} else console.log('[locales] Advisory only; this audit never fails a build for fallback text.');
