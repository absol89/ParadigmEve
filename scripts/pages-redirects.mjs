#!/usr/bin/env node
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SUITE = 'agent-arena';

function walk(dir, base = '') {
  const out = [];
  for (const name of readdirSync(dir)) {
    const rel = base ? `${base}/${name}` : name;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push({ rel, dir: true }, ...walk(full, rel));
    else out.push({ rel, dir: false });
  }
  return out;
}

const escape = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function htmlStub(target) {
  const href = escape(target);
  return '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">\n' +
    `<title>Moved to the EVE-Al suite</title>\n<meta name="robots" content="noindex">\n` +
    `<link rel="canonical" href="${href}">\n<meta http-equiv="refresh" content="0; url=${href}">\n` +
    `<script>location.replace(${JSON.stringify(target)} + location.search + location.hash)</script>\n` +
    `</head><body><p>This page moved to <a href="${href}">${href}</a>.</p></body></html>\n`;
}

function markdownStub(target) {
  return `# Moved\n\nThis EVE-Al document now lives at [${target}](${target}) (relative to this address).\n` +
    'Open that address and follow it instead; nothing else changed.\n';
}

function writePagesRedirects(site) {
  const suite = path.join(site, SUITE);
  if (!existsSync(suite)) throw new Error(`${SUITE}/ is missing from ${site}`);
  const written = [];
  for (const entry of walk(suite)) {
    if (!entry.dir && !/\.(html|md)$/i.test(entry.rel)) continue;
    let destination = `${SUITE}/${entry.rel}`;
    if (entry.dir) {
      if (existsSync(path.join(suite, entry.rel, 'index.html'))) destination += '/';
      else if (!entry.rel.includes('/') && existsSync(path.join(suite, entry.rel, 'README.md'))) destination += '/README.md';
      else continue;
    }
    const stub = entry.dir ? `${entry.rel}/index.html` : entry.rel;
    if (existsSync(path.join(site, stub))) continue;
    const from = path.posix.dirname(stub);
    const relative = path.posix.relative(from === '.' ? '' : from, destination) + (destination.endsWith('/') ? '/' : '');
    mkdirSync(path.join(site, from), { recursive: true });
    writeFileSync(path.join(site, stub), /\.md$/i.test(stub) ? markdownStub(relative) : htmlStub(relative));
    written.push(stub);
  }
  return written;
}

const site = process.argv[2];
if (!site) throw new Error('usage: node scripts/pages-redirects.mjs <site-dir>');
console.log(`Wrote ${writePagesRedirects(path.resolve(site)).length} EVE-Al redirect stubs`);
