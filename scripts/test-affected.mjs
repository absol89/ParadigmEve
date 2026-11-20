#!/usr/bin/env node
// Local fast feedback only. Release/CI acceptance still runs verify:ci.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
let base = 'HEAD';
let listOnly = false;

function fail(message) {
  console.error(`test:affected: ${message}`);
  process.exit(1);
}

for (let i = 2; i < process.argv.length; i += 1) {
  const argument = process.argv[i];
  if (argument === '--list') {
    listOnly = true;
  } else if (argument === '--base') {
    base = process.argv[++i];
  } else if (argument.startsWith('--base=')) {
    base = argument.slice('--base='.length);
  } else {
    fail(`Unknown argument ${argument}. Use --list or --base <git-commit>.`);
  }
}
if (!base || base.startsWith('-')) fail('Pass an existing commit to --base.');
if (!existsSync(vitest)) fail('Vitest is missing. Install locked dependencies with npm ci.');

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
}

let reference;
let changed;
try {
  reference = git('rev-parse', '--verify', `${base}^{commit}`).trim();
  const tracked = git('diff', '--name-only', '--no-renames', '-z', reference, '--');
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z');
  changed = [...new Set([...tracked.split('\0'), ...untracked.split('\0')].filter(Boolean))];
} catch {
  fail(`Cannot compare with ${base}. Ensure this commit exists in the checkout (fetch history in cloud sandboxes).`);
}

if (changed.length === 0) {
  console.log(`No changes relative to ${base}; no affected tests to run. Use --base HEAD~1 after a commit.`);
  process.exit(0);
}

// Vitest's import graph cannot see dynamically read assets, generated inputs,
// or changes to the test runner itself. These edits require the whole suite.
const needsFullSuite = changed.filter((file) =>
  /^(?:scripts|extension|native|resources|\.github)\//.test(file) ||
  /^(?:package(?:-lock)?\.json|vitest\.config\.ts|tsconfig\.json|electron\.vite\.config\.ts)$/.test(file) ||
  /^test\/(?![^/]+\.test\.ts$)/.test(file)
);

function run(files) {
  if (!files.length) return;
  const result = spawnSync(process.execPath, [vitest, 'run', ...files], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) fail(result.error.message);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function runFull() {
  run(['--exclude', 'test/computer.test.ts', '--exclude', 'test/mcp-shutdown.test.ts']);
  run(['test/computer.test.ts']);
  run(['test/mcp-shutdown.test.ts']);
}

if (needsFullSuite.length) {
  console.log(`Full Vitest suite required: ${needsFullSuite.join(', ')}`);
  if (!listOnly) runFull();
  process.exit(0);
}

const selection = spawnSync(process.execPath, [
  vitest, 'list', '--changed', reference, '--filesOnly', '--json',
], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true });

if (selection.error) fail(selection.error.message);
if (selection.status !== 0) fail(`Vitest could not discover affected tests: ${selection.stderr.trim()}`);

let files;
try {
  const entries = JSON.parse(selection.stdout);
  if (!Array.isArray(entries)) throw new Error('Expected a list');
  files = [...new Set(entries.map((entry) => {
    const name = typeof entry === 'string' ? entry : entry.file;
    if (typeof name !== 'string') throw new Error('Missing test file');
    const relative = path.relative(root, path.resolve(root, name)).replaceAll('\\', '/');
    if (!/^test\/[^/]+\.test\.ts$/.test(relative)) throw new Error(`Unexpected test path: ${name}`);
    return relative;
  }))].sort();
} catch (error) {
  fail(`Vitest's affected-test list was invalid: ${error.message}`);
}

if (files.length === 0 && changed.some((file) => /^(?:src|test)\//.test(file))) {
  console.log('No tests mapped to changed source/test files; falling back to the full Vitest suite.');
  if (!listOnly) runFull();
  process.exit(0);
}

console.log(`Affected tests vs ${base}: ${files.length} file(s) for ${changed.length} changed path(s).`);
if (listOnly) {
  for (const file of files) console.log(`  ${file}`);
} else {
  const isolated = new Set(['test/computer.test.ts', 'test/mcp-shutdown.test.ts']);
  const regular = files.filter((file) => !isolated.has(file));
  // Preserve the same dedicated process isolation as verify:ci.
  if (regular.length) run(regular);
  if (files.includes('test/computer.test.ts')) run(['test/computer.test.ts']);
  if (files.includes('test/mcp-shutdown.test.ts')) run(['test/mcp-shutdown.test.ts']);
}
