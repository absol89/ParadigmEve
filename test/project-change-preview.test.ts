import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createProjectContentStore } from '../src/main/codex/project-content-store.js';
import { collectProjectChangeProposal, projectBaselineDigest } from '../src/main/codex/project-change-collect.js';
import { PROJECT_CHANGE_LIMITS } from '../src/main/codex/project-change-manifest.js';
import { applyProjectChanges } from '../src/main/codex/project-change-apply.js';
import { previewProjectChange, textHunks, REVIEW_FILE_BYTES } from '../src/main/codex/project-change-preview.js';

const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
let base = '', root = '';
const name = 'review.txt';
beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'eve-diff-')));
  root = path.join(base, 'project'); await mkdir(root);
});
afterEach(() => rm(base, { recursive: true, force: true }));
async function proposal(before: Buffer | null, after: Buffer | null) {
  const file = path.join(root, name);
  if (before) await writeFile(file, before);
  const s = before && await stat(file, { bigint: true });
  const original = before && s ? [{ path: name, bytes: before.length, sha256: sha(before), identity: s.dev + ':' + s.ino }] : [];
  const output = after ? [{ path: name, bytes: after.length, sha256: sha(after), open: async function* () { yield after; } }] : [];
  return (await collectProjectChangeProposal({ proposalId:'p1', sessionId:'session', runId:null, workerId:null, rootIdentity:'root',
    projectIdentity:'project', grantRevision:'grant', policyFingerprint:'a'.repeat(64), baselineSha256:projectBaselineDigest(original)
  }, original, output, await createProjectContentStore(base)))!;
}
it('shows verified removed/added lines with positional hunks, never writes originals', async () => {
  const p = await proposal(Buffer.from('alpha\nbefore\n'), Buffer.from('alpha\nafter\n'));
  const got = await previewProjectChange(p, root, 0);
  expect(got).toMatchObject({ kind: 'text', path: name, operation: 'modify' });
  expect(got.text).toContain('-before'); expect(got.text).toContain('+after'); expect(got.text).toContain('@@');
  expect(await readFile(path.join(root,name),'utf8')).toBe('alpha\nbefore\n');
  await expect(previewProjectChange(p, root, -1)).rejects.toThrow();
});
it('does not present a stale or missing original as the baseline', async () => {
  const p = await proposal(Buffer.from('old'),Buffer.from('new'));
  await writeFile(path.join(root,name),'NOW');
  expect(await previewProjectChange(p,root,0)).toMatchObject({kind:'baseline-unavailable',text:''});
  await rm(path.join(root,name));
  expect(await previewProjectChange(p,root,0)).toMatchObject({kind:'baseline-unavailable',text:''});
});
it('rejects replacement identities even with identical bytes and rejects a multiply-linked original', async () => {
  const p = await proposal(Buffer.from('same'),Buffer.from('next'));
  const target=path.join(root,name), saved=path.join(base,'saved.txt');
  await rename(target,saved); await writeFile(target,'same');
  expect((await previewProjectChange(p,root,0)).kind).toBe('baseline-unavailable');
  await rm(target); await link(saved,target);
  expect((await previewProjectChange(p,root,0)).kind).toBe('baseline-unavailable');
});
it('rejects identity changes during final file preparation even if bytes match', async () => {
  const p = await proposal(Buffer.from('same'),Buffer.from('next'));
  const wrapped:typeof p={...p,withVerifiedContent:async(receipt,use)=>{
    const value=await p.withVerifiedContent(receipt,use);
    const target=path.join(root,name);
    await rename(target,path.join(base,'previous-original.txt'));
    await writeFile(target,'same');
    return value;
  }};
  const applied=await applyProjectChanges(wrapped,root,path.join(base,'backups'),async()=>true);
  expect(applied).toMatchObject({status:'failed-rolled-back',applied:[],conflicts:[{path:name,reason:'edited-in-project'}]});
  expect(await readFile(path.join(root,name),'utf8')).toBe('same');
});

it.each(['modify','add'] as const)('rechecks authority after preparing the final file (%s)', async (operation) => {
  const p=await proposal(operation==='modify'?Buffer.from('same'):null,Buffer.from('next'));
  let live=true;
  const wrapped:typeof p={...p,withVerifiedContent:async(receipt,use)=>{
    const value=await p.withVerifiedContent(receipt,use);
    live=false;
    return value;
  }};
  const applied=await applyProjectChanges(wrapped,root,path.join(base,'backups'),async()=>live);
  expect(applied).toMatchObject({status:'failed-rolled-back',applied:[],conflicts:[{path:name,reason:'permission-changed'}]});
  if (operation==='modify') expect(await readFile(path.join(root,name),'utf8')).toBe('same');
  else await expect(readFile(path.join(root,name))).rejects.toMatchObject({code:'ENOENT'});
});

it.each(['modify','add','delete'] as const)('preserves a user save inside the final awaited authority check (%s)', async (operation) => {
  const p=await proposal(operation==='add'?null:Buffer.from('same'),operation==='delete'?null:Buffer.from('next'));
  let checks=0;
  const receipt=await applyProjectChanges(p,root,path.join(base,'backups'),async()=>{
    if (++checks===2) await writeFile(path.join(root,name),'MINE');
    return true;
  });
  expect(receipt.status).toBe('failed-rolled-back');
  expect(receipt.applied).toEqual([]);
  expect(await readFile(path.join(root,name),'utf8')).toBe('MINE');
});
it('revalidates permission before a deletion as well', async () => {
  const p=await proposal(Buffer.from('same'),null);
  let checks=0;
  const applied=await applyProjectChanges(p,root,path.join(base,'backups'),async()=>++checks===1);
  expect(applied).toMatchObject({status:'failed-rolled-back',applied:[],conflicts:[{path:name,reason:'permission-changed'}]});
  expect(await readFile(path.join(root,name),'utf8')).toBe('same');
});

it('applies a max-size file without reducing the project writeback cap', async () => {
  const size=PROJECT_CHANGE_LIMITS.maxFileBytes;
  const before=Buffer.alloc(size,97), after=Buffer.alloc(size,98);
  const p=await proposal(before,after);
  const receipt=await applyProjectChanges(p,root,path.join(base,'backups'),async()=>true);
  expect(receipt.status).toBe('applied');
  expect(sha(await readFile(path.join(root,name)))).toBe(sha(after));
});
it('refuses corrupt staged bytes and discloses none', async () => {
  const p = await proposal(null,Buffer.from('new'));
  const { readdir } = await import('node:fs/promises');
  const dir = (await readdir(base)).find(x => x.startsWith('project-changes-'))!;
  await writeFile(path.join(base,dir,p.manifest.changes[0]!.after!.contentId),'BAD');
  expect(await previewProjectChange(p,root,0)).toMatchObject({kind:'content-unavailable',text:''});
});
it('distinguishes binary, large, add and delete without leaking hidden control characters', async () => {
  const b = await proposal(null,Buffer.from([1,0,5]));
  expect((await previewProjectChange(b,root,0)).kind).toBe('binary');
  const l = await proposal(null,Buffer.alloc(REVIEW_FILE_BYTES+1));
  expect((await previewProjectChange(l,root,0)).kind).toBe('oversize');
  const a = await proposal(null,Buffer.from('data\u202e<fake>'));
  const add = await previewProjectChange(a,root,0);
  expect(add.text).toContain('+data\\u202e<fake>'); expect(add.operation).toBe('add');
  const d = await proposal(Buffer.from('removed'),null);
  expect((await previewProjectChange(d,root,0)).text).toContain('-removed');
});
it('does not hide final-newline-only and CRLF changes; splits distant edits', () => {
  expect(textHunks('a\n','a')).toBe('@@ -1,1 +1,1 @@\n-a\\n\n+a');
  expect(textHunks('a\r\n','a\n')).toContain('\\r');
  const mid = Array.from({length:20},(_,i)=>'same'+i).join('\n');
  expect(textHunks('A\n'+mid+'\nZ\n','B\n'+mid+'\nY\n').match(/^@@/gm)).toHaveLength(2);
});
