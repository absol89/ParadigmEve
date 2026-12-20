import { afterEach, beforeEach, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { knowledgeDirectory, ensureKnowledgeDirectory, importKnowledge } from '../src/main/knowledge.js';
import { resolvePath, RESERVED_ROOT_NAMES } from '../src/main/sandbox.js';

let fixture: string;
let workspace: string;
let appdata: string;

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'eve-knowledge-'));
  workspace = path.join(fixture, 'workspace');
  appdata = path.join(fixture, 'userData');
  await fs.mkdir(workspace);
  await fs.mkdir(appdata);
});

afterEach(async () => {
  await fs.rm(fixture, { recursive: true, force: true });
});

function roots() { return [{ name: 'workspace', path: workspace }]; }

it('creates a persistent AppData root separate from the Vault and reserves its virtual name', async () => {
  const saved = await ensureKnowledgeDirectory(appdata);
  expect(saved).toBe(await fs.realpath(knowledgeDirectory(appdata)));
  expect(RESERVED_ROOT_NAMES.has('knowledge')).toBe(true);
  expect(await fs.readdir(saved)).toEqual([]);
  expect(await fs.readdir(appdata)).toEqual(['knowledge']);
});

it('imports entire Markdown knowledge trees into a named collection without touching originals', async () => {
  const source = path.join(workspace, 'notes');
  await fs.mkdir(path.join(source, 'sub'), { recursive: true });
  await fs.writeFile(path.join(source, 'README.md'), '# Learning\n', 'utf8');
  await fs.writeFile(path.join(source, 'sub', 'source.md'), 'Reusable details\n', 'utf8');
  const target = await ensureKnowledgeDirectory(appdata);
  const imported = await importKnowledge(roots(), '/workspace/notes', 'RoboNuggets', target);
  expect(imported.virtual).toBe('/knowledge/RoboNuggets');
  expect(imported.files).toBe(2);
  expect(imported.bytes).toBe(Buffer.byteLength('# Learning\nReusable details\n'));
  expect(await fs.readFile(path.join(target, 'RoboNuggets', 'sub', 'source.md'), 'utf8')).toBe('Reusable details\n');
  expect(await fs.readFile(path.join(source, 'sub', 'source.md'), 'utf8')).toBe('Reusable details\n');
  await expect(importKnowledge(roots(), '/workspace/notes', 'RoboNuggets', target)).rejects.toThrow('already exists');
  expect(await fs.readdir(target)).toEqual(['RoboNuggets']);
  const resolved = await resolvePath([{ name: 'knowledge', path: target }], '/knowledge/RoboNuggets/README.md');
  expect(await fs.readFile(resolved.real, 'utf8')).toBe('# Learning\n');
});

it('imports a single large file without attempting to parse or duplicate it into Git', async () => {
  await fs.writeFile(path.join(workspace, 'reference.pdf'), Buffer.alloc(512 * 1024, 17));
  const target = await ensureKnowledgeDirectory(appdata);
  const result = await importKnowledge(roots(), path.join(workspace, 'reference.pdf'), 'PDFs', target);
  expect(result.files).toBe(1);
  expect(result.bytes).toBe(512 * 1024);
  expect((await fs.stat(path.join(target, 'PDFs', 'reference.pdf'))).size).toBe(result.bytes);
  expect((await fs.stat(path.join(workspace, 'reference.pdf'))).size).toBe(result.bytes);
});

it('refuses traversal, unsafe collection names, and a replaced AppData Knowledge junction', async () => {
  const target = await ensureKnowledgeDirectory(appdata);
  await expect(importKnowledge(roots(), '/workspace/..', 'Other', target)).rejects.toThrow();
  await expect(importKnowledge(roots(), '/workspace', '../bad', target)).rejects.toThrow();
  await expect(importKnowledge(roots(), '/workspace', 'CON', target)).rejects.toThrow();
  const outside = path.join(fixture, 'outside');
  await fs.mkdir(outside);
  await fs.rmdir(target);
  await fs.symlink(outside, target, process.platform === 'win32' ? 'junction' : 'dir');
  await expect(ensureKnowledgeDirectory(appdata)).rejects.toThrow('Knowledge changed');
});

it('rejects source symlinks and leaves no partial collection behind', async () => {
  const source = path.join(workspace, 'source');
  await fs.mkdir(path.join(source, 'real'), { recursive: true });
  await fs.writeFile(path.join(source, 'real', 'notes.txt'), 'original');
  await fs.symlink(path.join(source, 'real'), path.join(source, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const target = await ensureKnowledgeDirectory(appdata);
  await expect(importKnowledge(roots(), '/workspace/source', 'RejectLinks', target)).rejects.toThrow('symlinks');
  expect((await fs.readdir(target)).filter((name) => name !== '.' && name !== '..')).toEqual([]);
});
