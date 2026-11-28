import { createHash } from 'node:crypto';
import path from 'node:path';
import { rawPromises as fs } from './rawfs.js';
import { isContained } from './sandbox.js';

const SKIPPED_DIRECTORIES = new Set(['node_modules', '.venv', 'venv', '__pycache__', 'target', 'dist', 'build', '.next', 'out']);
const GIT_WATCHED = ['config', 'hooks', 'info/attributes'];
const MAX_ENTRIES = 20_000;
const MAX_HASH_BYTES = 4 * 1024 * 1024;

export interface ProjectInventory {
  root: string;
  entries: Map<string, string>;
  complete: boolean;
  skipped: string[];
}

export interface InventoryChange {
  path: string;
  change: 'added' | 'removed' | 'modified';
}

async function fingerprint(real: string, size: number, mtimeMs: number): Promise<string> {
  if (size > MAX_HASH_BYTES) return `big:${size}:${Math.trunc(mtimeMs)}`;
  const bytes = await fs.readFile(real);
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

export async function takeInventory(root: string): Promise<ProjectInventory> {
  const inventory: ProjectInventory = { root, entries: new Map(), complete: true, skipped: [] };
  const visit = async (directory: string, relative: string): Promise<void> => {
    if (!inventory.complete) return;
    let names: string[];
    try {
      names = (await fs.readdir(directory)).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (inventory.entries.size >= MAX_ENTRIES) {
        inventory.complete = false;
        return;
      }
      const real = path.join(directory, name);
      const key = relative ? `${relative}/${name}` : name;
      let stat;
      try { stat = await fs.lstat(real); } catch { continue; }
      if (stat.isSymbolicLink()) {
        const target = await fs.readlink(real).catch(() => '');
        inventory.entries.set(key, `link:${target}`);
        continue;
      }
      if (stat.isDirectory()) {
        if (!relative && name === '.git') {
          for (const watched of GIT_WATCHED) await visitGit(path.join(real, watched), `.git/${watched}`);
          continue;
        }
        if (SKIPPED_DIRECTORIES.has(name)) {
          inventory.skipped.push(key);
          continue;
        }
        inventory.entries.set(key, 'dir');
        await visit(real, key);
        continue;
      }
      if (stat.isFile()) inventory.entries.set(key, await fingerprint(real, stat.size, stat.mtimeMs).catch(() => 'unreadable'));
    }
  };
  const visitGit = async (real: string, key: string): Promise<void> => {
    const stat = await fs.lstat(real).catch(() => null);
    if (!stat) return;
    if (stat.isFile()) inventory.entries.set(key, await fingerprint(real, stat.size, stat.mtimeMs).catch(() => 'unreadable'));
    else if (stat.isDirectory()) {
      inventory.entries.set(key, 'dir');
      for (const name of (await fs.readdir(real).catch(() => [] as string[])).sort()) {
        await visitGit(path.join(real, name), `${key}/${name}`);
      }
    } else inventory.entries.set(key, 'other');
  };
  await visit(root, '');
  return inventory;
}

export function compareInventories(before: ProjectInventory, after: ProjectInventory): InventoryChange[] {
  const changes: InventoryChange[] = [];
  for (const [key, value] of after.entries) {
    const previous = before.entries.get(key);
    if (previous === undefined) changes.push({ path: key, change: 'added' });
    else if (previous !== value && value !== 'dir') changes.push({ path: key, change: 'modified' });
  }
  for (const key of before.entries.keys()) if (!after.entries.has(key)) changes.push({ path: key, change: 'removed' });
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

export function unapprovedChanges(root: string, changes: readonly InventoryChange[], approved: readonly string[]): InventoryChange[] {
  return changes.filter(change => {
    const real = path.join(root, ...change.path.split('/'));
    return !approved.some(allowed => isContained(allowed, real) || isContained(real, allowed));
  });
}
