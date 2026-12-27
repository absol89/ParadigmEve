import { randomUUID, createHash } from 'node:crypto';
import { constants, lstatSync, realpathSync, renameSync, linkSync, unlinkSync, openSync, fstatSync, readSync, closeSync, type BigIntStats } from 'node:fs';
import { copyFile, lstat, mkdir, open, realpath, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { PROJECT_CHANGE_LIMITS } from './project-change-manifest.js';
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

async function info(file: string): Promise<BigIntStats | null> {
  return lstat(file, { bigint: true }).catch((error: unknown) => { if (missing(error)) return null; throw error; });
}

function infoSync(file: string): BigIntStats | null {
  try { return lstatSync(file, { bigint:true }); }
  catch (error) { if (missing(error)) return null; throw error; }
}

function sameFileVersion(a: BigIntStats, b: BigIntStats): boolean {
  return a.isFile() && b.isFile() && a.nlink === 1n && b.nlink === 1n && a.dev === b.dev && a.ino === b.ino &&
    a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function matchesVersion(expected: BigIntStats | null | undefined, current: BigIntStats | null): boolean {
  return expected === null ? current === null : expected !== undefined && current !== null && sameFileVersion(expected,current);
}

function checkTargetNow(target: string, expected: BigIntStats | null | undefined, reason: string, sha256?: string): void {
  const parent = path.dirname(target);
  if (realpathSync(parent) !== parent || !lstatSync(parent).isDirectory()) throw new Error('folder-changed');
  if (!matchesVersion(expected,infoSync(target))) throw new Error(reason);
  if (sha256 === undefined) return;
  if (!expected || expected.size < 0n || expected.size > BigInt(PROJECT_CHANGE_LIMITS.maxFileBytes)) throw new Error(reason);
  const fd = openSync(target, 'r');
  try {
    if (!matchesVersion(expected,fstatSync(fd,{bigint:true}))) throw new Error(reason);
    const hash = createHash('sha256');
    const size = Number(expected.size), buffer = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(1,size)));
    for (let offset=0;offset<size;) {
      const read=readSync(fd,buffer,0,Math.min(buffer.length,size-offset),offset);
      if (!read) throw new Error(reason);
      hash.update(buffer.subarray(0,read)); offset+=read;
    }
    if (hash.digest('hex')!==sha256 || !matchesVersion(expected,fstatSync(fd,{bigint:true})) ||
        !matchesVersion(expected,infoSync(target))) throw new Error(reason);
  } finally { closeSync(fd); }
}

export async function projectChangeTarget(root: string, change: Change): Promise<string | null> {
  const target = path.join(root, ...change.path.split('/'));
  let parent = path.dirname(target);
  while (parent !== root && !await info(parent)) {
    const next = path.dirname(parent);
    if (parent === next) return null;
    parent = next;
  }
  const relative = path.relative(root, parent);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null;
  if (await realpath(parent) !== parent || !(await lstat(parent)).isDirectory()) return null;
  return target;
}

interface BaselineCheck { reason: string | null; version: BigIntStats | null }

async function conflictFor(root: string, change: Change, checkDigest = true): Promise<BaselineCheck> {
  const rejected = (reason:string): BaselineCheck => ({reason,version:null});
  const target = await projectChangeTarget(root, change);
  if (!target) return rejected('folder-changed');
  const current = await info(target);
  if (!change.before) return current ? rejected('already-exists') : {reason:null,version:null};
  if (!current) return rejected('deleted-in-project');
  if (!current.isFile() || current.nlink !== 1n || await realpath(target) !== target) return rejected('not-an-ordinary-file');
  if (current.size !== BigInt(change.before.bytes) || current.dev + ':' + current.ino !== change.before.identity) return rejected('edited-in-project');
  if (!checkDigest) return {reason:null,version:current};
  const file = await open(target, 'r');
  try {
    if (!sameFileVersion(current, await file.stat({ bigint: true }))) return rejected('edited-in-project');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(1, change.before.bytes)));
    for (let offset = 0; offset < change.before.bytes;) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, change.before.bytes - offset), offset);
      if (!bytesRead) return rejected('edited-in-project');
      hash.update(buffer.subarray(0,bytesRead));
      offset += bytesRead;
    }
    const final = await info(target);
    if (!final || !sameFileVersion(current,final) || !sameFileVersion(current,await file.stat({ bigint:true })) ||
        hash.digest('hex') !== change.before.sha256) return rejected('edited-in-project');
    return {reason:null,version:current};
  } finally { await file.close(); }
}

export async function applyProjectChanges(
  proposal: ProjectChangeProposal, root: string, backupParent: string, stillAllowed: () => Promise<boolean>
): Promise<ProjectApplyReceipt> {
  const conflicts: { path: string; reason: string }[] = [];
  for (const change of proposal.manifest.changes) {
    const {reason} = await conflictFor(root, change);
    if (reason) conflicts.push({ path: change.path, reason });
  }
  if (conflicts.length) return { status: 'conflict', applied: [], conflicts, backup: null };
  const backup = path.join(backupParent, 'apply-' + randomUUID());
  await mkdir(backup, { recursive: true });
  type Publication = { change: Change; target: string; saved: string | null; published: BigIntStats | null | undefined };
  const done: Publication[] = [];
  const createdDirectories: string[] = [];
  let failure: { path: string; reason: string } | null = null;
  for (const change of proposal.manifest.changes) {
    const target = path.join(root, ...change.path.split('/'));
    const saved = change.before ? path.join(backup, ...change.path.split('/')) : null;
    let temporary: string | null = null;
    let prepared: BigIntStats | null = null;
    try {
      if (!await stillAllowed()) throw new Error('permission-changed');
      const observed = await conflictFor(root, change, false);
      if (observed.reason) throw new Error(observed.reason);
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
        prepared = await info(temporary);
        if (!prepared?.isFile() || prepared.nlink !== 1n || prepared.size !== BigInt(change.after.bytes)) throw new Error('staged-content-changed');
      }
      const late = await conflictFor(root, change, false);
      if (late.reason) throw new Error(late.reason);
      if (!await stillAllowed()) throw new Error('permission-changed');
      if (temporary) checkTargetNow(temporary,prepared,'staged-content-changed',change.after!.sha256);
      checkTargetNow(target, late.version, 'edited-in-project',change.before?.sha256);
      if (temporary && !matchesVersion(prepared,infoSync(temporary))) throw new Error('staged-content-changed');
      const record: Publication = { change, target, saved, published:undefined };
      if (change.after && temporary && prepared) {
        if (change.before) {
          renameSync(temporary, target); temporary = null;
          done.push(record);
        } else {
          linkSync(temporary, target);
          done.push(record);
          unlinkSync(temporary); temporary = null;
        }
        const now = infoSync(target);
        if (!now?.isFile() || now.nlink !== 1n || now.dev !== prepared.dev || now.ino !== prepared.ino ||
            now.size !== prepared.size || now.mtimeNs !== prepared.mtimeNs) throw new Error('edited-during-apply');
        record.published = now;
      } else if (!change.after) {
        unlinkSync(target);
        done.push(record);
        if (infoSync(target) !== null) throw new Error('edited-during-apply');
        record.published = null;
      } else throw new Error('staged-content-changed');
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
  for (const { change, target, saved, published } of done.reverse()) {
    let restore: string | null = null;
    try {
      if (!await projectChangeTarget(root, change) || !matchesVersion(published,await info(target))) throw new Error('edited-during-apply');
      if (saved) {
        restore = path.join(path.dirname(target), '.eve-' + randomUUID() + '.tmp');
        await copyFile(saved, restore, constants.COPYFILE_EXCL);
        if ((await hashFile(restore)).sha256 !== change.before!.sha256) throw new Error('backup-content-changed');
      }
      checkTargetNow(target, published, 'edited-during-apply',change.after?.sha256);
      if (!restore) unlinkSync(target);
      else if (published === null) linkSync(restore,target);
      else { renameSync(restore,target); restore=null; }
    } catch (error) {
      kept.push(change.path);
      conflicts.push({ path: change.path, reason: 'not-rolled-back: ' + (error instanceof Error ? error.message : String(error)) });
    } finally {
      if (restore) await unlink(restore).catch(() => undefined);
    }
  }
  for (const directory of createdDirectories.reverse()) await rmdir(directory).catch(() => undefined);
  return { status: kept.length ? 'failed-partial' : 'failed-rolled-back', applied: kept, conflicts, backup };
}
