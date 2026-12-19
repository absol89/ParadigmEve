#!/usr/bin/env node
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = JSON.parse(readFileSync(path.join(root, 'src/renderer/locales/sv-SE.json'), 'utf8'));
const languages = JSON.parse(readFileSync(path.join(root, 'src/shared/parakeet-ui-locales.json'), 'utf8'));
const flag = name => {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
};
const locale = flag('--locale');
const target = languages.find(item => item.ui === locale);
if (!target || target.ui === 'en') throw new Error('Provide --locale with a known non-English Parakeet UI locale.');
const keys = Object.keys(source);
const placeholders = text => [...text.matchAll(/\{\d+\}/g)].map(match => match[0]).sort().join(',');

if (process.argv.includes('--export')) {
  const batchSize = Number(flag('--batch-size') ?? 80);
  const batch = Number(flag('--batch') ?? 0);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 120 || !Number.isInteger(batch) || batch < 0 || batch >= Math.ceil(keys.length / batchSize)) {
    throw new Error('Expected --batch N and optional --batch-size 1..120 within the source catalog range.');
  }
  const segment = keys.slice(batch * batchSize, (batch + 1) * batchSize);
  process.stdout.write(JSON.stringify({
    locale, nativeLanguage: target.name, sourceLanguage: 'English',
    batch, totalBatches: Math.ceil(keys.length / batchSize),
    instructions: 'Translate values for ParadigmEve UI into the named native language. Preserve {0}, {1} placeholders, URLs, product names, #Concepts and %Threads, Unicode, keyboard shortcuts, and punctuation meaning. Return the same JSON object keys with localized string values. No English copies except genuine names.',
    strings: Object.fromEntries(segment.map(key => [key, key]))
  }, null, 2) + '\n');
} else if (process.argv.includes('--assemble')) {
  const directory = flag('--parts');
  if (!directory) throw new Error('Provide --parts DIRECTORY containing reviewed JSON translation batches.');
  const parts = readdirSync(directory).filter(name => name.endsWith('.json')).sort();
  if (!parts.length) throw new Error('No JSON batches were supplied.');
  const merged = Object.create(null);
  for (const name of parts) {
    const part = JSON.parse(readFileSync(path.join(directory, name), 'utf8'));
    if (part.locale !== locale || !part.strings || Array.isArray(part.strings)) throw new Error(`Invalid locale/strings in ${name}`);
    for (const [key, value] of Object.entries(part.strings)) {
      if (!Object.hasOwn(source, key) || Object.hasOwn(merged, key) || typeof value !== 'string' || !value.trim() ||
          placeholders(value) !== placeholders(key)) {
        throw new Error(`Invalid, duplicated, or mismatched translation in ${name}: ${key}`);
      }
      merged[key] = value;
    }
  }
  const missing = keys.filter(key => !Object.hasOwn(merged, key));
  if (missing.length) throw new Error(`Incomplete ${locale} catalog: ${missing.length} missing keys, first: ${missing[0]}`);
  const copied = keys.filter(key => merged[key] === key);
  if (copied.length > Math.floor(keys.length * 0.25)) throw new Error(`Refusing a mostly English ${locale} catalog (${copied.length} copies).`);
  const output = path.join(root, 'src/renderer/locales', locale + '.json');
  if (existsSync(output)) throw new Error(`Refusing to overwrite an existing catalog: ${output}`);
  writeFileSync(output, JSON.stringify(Object.fromEntries(keys.map(key => [key, merged[key]])), null, 2) + '\n', { flag: 'wx' });
  process.stdout.write(`Created ${locale} catalog with ${keys.length} verified keys; register its UI selector and splash after review.\n`);
} else {
  throw new Error('Use --locale CODE --export --batch N or --locale CODE --assemble --parts DIR.');
}
