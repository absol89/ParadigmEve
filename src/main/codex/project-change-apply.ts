import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { copyFile, link, lstat, mkdir, open, realpath, rename, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { collectProjectChangeProposal } from './project-change-collect.js';
import { hashFile } from './windows-program-snapshot.mjs';

export type ProjectChangeProposal = NonNullable<Awaited<ReturnType<typeof collectProjectChangeProposal>>>;
type Change = ProjectChangeProposal['manifest']['changes'][number];

export interface ProjectApplyReceipt {
  readonly status: 'applied' | 'conflict' | 'failed-rolled-back' | 'failed-partial';
  readonly applied: readonly string[];
  readonly conflicts: readonly { path: string; reason: string }[];
  readonly backup: string | null;
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

async function info(file: string): Promise<Stats | null> {
  return lstat(file).catch((error: unknown) => { if (missing(error)) return null; throw error; });
}

async function conflictFor(root: string, change: Change): Promise<string | null> {
  const target = path.join(root, ...change.path.split('/'));
  let parent = path.dirname(target);
  while (!await info(parent)) parent = path.dirname(parent);
  const relative = path.relative(root, parent);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return 'folder-missing';
  if (await realpath(parent) !== parent || !(await lstat(parent)).isDirectory()) return 'folder-changed';
  const current = await info(target);
  if (!change.before) return current ? 'already-exists' : null;
  if (!current) return 'deleted-in-project';
  if (!current.isFile() || current.nlink !== 1) return 'not-an-ordinary-file';
  if (current.size !== change.before.bytes) return 'edited-in-project';
  return (await hashFile(target)).sha256 === change.before.sha256 ? null : 'edited-in-project';
}

export async function applyProjectChanges(
  proposal: ProjectChangeProposal, root: string, backupParent: string, stillAllowed: () => Promise<boolean>
): Promise<ProjectApplyReceipt> {
  const conflicts: { path: string; reason: string }[] = [];
  for (const change of proposal.manifest.changes) {
    const reason = await conflictFor(root, change);
    if (reason) conflicts.push({ path: change.path, reason });
  }
  if (conflicts.length) return { status: 'conflict', applied: [], conflicts, backup: null };
  const backup = path.join(backupParent, 'apply-' + randomUUID());
  await mkdir(backup, { recursive: true });
  const done: { change: Change; target: string; saved: string | null }[] = [];
  const createdDirectories: string[] = [];
  let failure: { path: string; reason: string } | null = null;
  for (const change of proposal.manifest.changes) {
    const target = path.join(root, ...change.path.split('/'));
    const saved = change.before ? path.join(backup, ...change.path.split('/')) : null;
    let temporary: string | null = null;
    try {
      if (!await stillAllowed()) throw new Error('permission-changed');
      if (saved) {
        await mkdir(path.dirname(saved), { recursive: true });
        await copyFile(target, saved, constants.COPYFILE_EXCL);
        if ((await hashFile(saved)).sha256 !== change.before!.sha256) throw new Error('edited-in-project');
      }
      if (change.after) {
        const missingDirectories: string[] = [];
        for (let at = path.dirname(target); !await info(at); at = path.dirname(at)) missingDirectories.unshift(at);
        for (const directory of missingDirectories) { await mkdir(directory); createdDirectories.push(directory); }
        temporary = path.join(path.dirname(target), '.eve-' + randomUUID() + '.tmp');
        const mode = change.before ? (await lstat(target)).mode & 0o777 : 0o644;
        const output = await open(temporary, 'wx', mode);
        try {
          await proposal.withVerifiedContent(change.after, async source => {
            const buffer = Buffer.allocUnsafe(1024 * 1024);
            for (let offset = 0; offset < change.after!.bytes;) {
              const { bytesRead } = await source.read(buffer, 0, buffer.length, offset);
              if (!bytesRead) throw new Error('staged-content-changed');
              await output.writeFile(buffer.subarray(0, bytesRead));
              offset += bytesRead;
            }
          });
          await output.sync();
        } finally { await output.close(); }
        if ((await hashFile(temporary)).sha256 !== change.after.sha256) throw new Error('staged-content-changed');
      }
      const late = await conflictFor(root, change);
      if (late) throw new Error(late);
      if (change.after && temporary) {
        if (change.before) { await rename(temporary, target); temporary = null; }
        else await link(temporary, target);
      } else await unlink(target);
      done.push({ change, target, saved });
    } catch (error) {
      failure = { path: change.path, reason: error instanceof Error ? error.message : String(error) };
      break;
    } finally {
      if (temporary) await unlink(temporary).catch(() => undefined);
    }
  }
  if (!failure) return { status: 'applied', applied: done.map(item => item.change.path), conflicts: [], backup };
  conflicts.push(failure);
  const kept: string[] = [];
  for (const { change, target, saved } of done.reverse()) {
    try {
      const current = await info(target);
      const ours = change.after
        ? current !== null && current.isFile() && (await hashFile(target)).sha256 === change.after.sha256
        : current === null;
      if (!ours) throw new Error('edited-during-apply');
      if (!saved) await unlink(target);
      else {
        const restore = path.join(path.dirname(target), '.eve-' + randomUUID() + '.tmp');
        await copyFile(saved, restore, constants.COPYFILE_EXCL);
        await rename(restore, target);
      }
    } catch (error) {
      kept.push(change.path);
      conflicts.push({ path: change.path, reason: 'not-rolled-back: ' + (error instanceof Error ? error.message : String(error)) });
    }
  }
  for (const directory of createdDirectories.reverse()) await rmdir(directory).catch(() => undefined);
  return { status: kept.length ? 'failed-partial' : 'failed-rolled-back', applied: kept, conflicts, backup };
}
