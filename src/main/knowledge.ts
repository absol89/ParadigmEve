import path from 'node:path';
import { constants as fsConstants } from 'node:fs';
import { rawPromises as fs } from './rawfs.js';
import { isContained, resolvePath, SandboxError } from './sandbox.js';
import type { Root } from '../shared/types.js';

export const KNOWLEDGE_ROOT = 'knowledge';
export const KNOWLEDGE_FOLDER = 'knowledge';
const MAX_IMPORT_FILES = 50_000;
const MAX_IMPORT_BYTES = 50 * 1024 ** 3;
const MAX_IMPORT_DEPTH = 64;

export function knowledgeDirectory(userData: string): string {
  return path.join(path.resolve(userData), KNOWLEDGE_FOLDER);
}
export async function ensureKnowledgeDirectory(userData: string): Promise<string> {
  const root = knowledgeDirectory(userData);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const real = await fs.realpath(root);
  if (!isContained(root, real) || !isContained(real, root)) {
    throw new SandboxError('Knowledge changed on disk; refusing to follow a link.');
  }
  return real;
}

function importName(value: string): string {
  const name = value.trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,79}$/u.test(name) ||
      /[. ]$/.test(name) || name === '.' || name === '..' ||
      /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name)) {
    throw new SandboxError('Knowledge collection name contains invalid filesystem characters.');
  }
  return name;
}

export interface KnowledgeImport {
  collection: string;
  virtual: string;
  files: number;
  bytes: number;
}
export async function importKnowledge(
  roots: readonly Root[],
  source: string,
  name: string,
  knowledgeRoot: string
): Promise<KnowledgeImport> {
  const collection = importName(name);
  const sourceFile = await resolvePath(roots, source);
  const knowledge = await fs.realpath(knowledgeRoot);
  if (!isContained(knowledgeRoot, knowledge) || !isContained(knowledge, knowledgeRoot)) {
    throw new SandboxError('Knowledge root has changed on disk.');
  }
  if (isContained(knowledge, sourceFile.real)) {
    throw new SandboxError('Import source must be outside Knowledge.');
  }
  const target = path.join(knowledge, collection);
  const reservationPath = path.join(knowledge, `.import-lock-${collection}`);
  let reservation;
  try {
    reservation = await fs.open(reservationPath, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new SandboxError('A Knowledge import for this collection is already in progress.');
    }
    throw error;
  }
  let stage: string | null = null;
  const totals = { files: 0, bytes: 0 };
  const copy = async (from: string, to: string, depth: number): Promise<void> => {
    if (depth > MAX_IMPORT_DEPTH) throw new SandboxError('Knowledge import exceeds the maximum folder depth.');
    const stat = await fs.lstat(from);
    if (stat.isSymbolicLink()) throw new SandboxError('Knowledge imports cannot contain symlinks or junctions.');
    if (stat.isDirectory()) {
      await fs.mkdir(to, { mode: 0o700 });
      for (const entry of await fs.readdir(from)) {
        const child = path.join(from, entry);
        if ((await fs.lstat(child)).isSymbolicLink()) {
          throw new SandboxError('Knowledge imports cannot contain symlinks or junctions.');
        }
        const resolved = await resolvePath(roots, child);
        if (!isContained(sourceFile.real, resolved.real)) {
          throw new SandboxError('Knowledge import would escape its selected source folder.');
        }
        await copy(resolved.real, path.join(to, entry), depth + 1);
      }
    } else if (stat.isFile()) {
      totals.files++;
      totals.bytes += stat.size;
      if (totals.files > MAX_IMPORT_FILES || totals.bytes > MAX_IMPORT_BYTES) {
        throw new SandboxError('Knowledge import is too large; split the knowledgebase into collections.');
      }
      await fs.copyFile(from, to, fsConstants.COPYFILE_EXCL);
    } else {
      throw new SandboxError('Knowledge imports accept regular files and directories only.');
    }
  };
  try {
    try {
      await fs.lstat(target);
      throw new SandboxError('Knowledge collection already exists; choose a different name. No files were overwritten.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    stage = await fs.mkdtemp(path.join(knowledge, '.import-'));
    const stat = await fs.lstat(sourceFile.real);
    if (stat.isDirectory()) {
      for (const entry of await fs.readdir(sourceFile.real)) {
        if ((await fs.lstat(path.join(sourceFile.real, entry))).isSymbolicLink()) {
          throw new SandboxError('Knowledge imports cannot contain symlinks or junctions.');
        }
        const resolved = await resolvePath(roots, path.join(sourceFile.real, entry));
        if (!isContained(sourceFile.real, resolved.real)) throw new SandboxError('Import source escaped its folder.');
        await copy(resolved.real, path.join(stage, entry), 1);
      }
    } else {
      await copy(sourceFile.real, path.join(stage, path.basename(sourceFile.real)), 1);
    }
    try {
      await fs.lstat(target);
      throw new SandboxError('Knowledge collection was created during import; refusing to overwrite it.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await fs.rename(stage, target);
    stage = null;
    return { collection, virtual: `/${KNOWLEDGE_ROOT}/${collection}`, ...totals };
  } finally {
    if (stage !== null) await fs.rm(stage, { recursive: true, force: true });
    await reservation.close();
    await fs.unlink(reservationPath);
  }
}
