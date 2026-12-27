import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { installHostExecPresenter, type HostExecPrompt } from '../src/main/codex/host-exec-approval.js';
import { createProjectSandbox, expandProjectInputs, sweepProjectSandbox } from '../src/main/codex/project-sandbox.js';
import { createWindowsSnapshotNode, hashFile, type ProjectSnapshotBackend } from '../src/main/codex/windows-program-snapshot.mjs';

const fixture = process.env.EVE_VERIFY_MXC_FIXTURE;
const caller = { sessionId: 'session', workerId: 'worker-1' };
let base = '', project = '';
let prompts: HostExecPrompt[] = [];
let answer = true;
let duringPrompt: (() => Promise<void>) | null = null;

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'eve-project-sandbox-')));
  project = path.join(base, 'approved', 'project');
  await mkdir(path.join(project, 'src'), { recursive: true });
  await writeFile(path.join(project, 'run.mjs'), '');
  await writeFile(path.join(project, 'src', 'edit.txt'), 'old');
  await writeFile(path.join(project, 'src', 'gone.txt'), 'delete me');
  prompts = []; answer = true; duringPrompt = null;
  installHostExecPresenter(async prompt => { prompts.push(prompt); await duringPrompt?.(); return answer; });
});
afterEach(async () => {
  installHostExecPresenter(null);
  await rm(base, { recursive: true, force: true });
});

function fakeBackend(edit: (directory: string) => Promise<void>): Required<ProjectSnapshotBackend> & { discard(): Promise<void> } {
  let directory = '';
  return {
    async prepareProject({ cwd, files }) {
      directory = path.join(base, 'copy-' + randomUUID());
      const staged = [];
      for (const file of files) {
        const target = path.join(directory, file);
        await mkdir(path.dirname(target), { recursive: true });
        await cp(path.join(cwd, file), target);
        const original = await stat(path.join(cwd,file),{bigint:true});
        staged.push({ path: file, identity: original.dev + ':' + original.ino, ...await hashFile(target) });
      }
      return { binding: {}, staged };
    },
    async dispatchProject(_binding, { collect }) {
      await edit(directory);
      const result = { exitCode: 0, stdout: '', stderr: '' };
      return { ...result, outputs: await collect(directory, result) };
    },
    async discard() {}
  };
}

function request(inputs = ['.']) {
  const rootReal = path.join(base, 'approved');
  return { root: { name: 'proj', path: rootReal }, rootReal, cwd: project, workdir: '/proj/project', caller, script: 'run.mjs', inputs, args: [] };
}

const edits = async (directory: string) => {
  await writeFile(path.join(directory, 'src', 'edit.txt'), 'new');
  await mkdir(path.join(directory, 'made'));
  await writeFile(path.join(directory, 'made', 'added.txt'), 'added');
  await rm(path.join(directory, 'src', 'gone.txt'));
};
const make = (edit = edits) => createProjectSandbox({ backend: fakeBackend(edit), directory: path.join(base, 'changes'), autoRun: () => true });
const yes = async () => true;

it('applies reviewed adds, edits and deletes, and keeps originals in a backup', async () => {
  const sandbox = make();
  const run = await sandbox.run(request(), yes);
  if (run.status !== 'finished') throw new Error('denied');
  expect(run.changes.map(change => [change.operation, change.path])).toEqual([
    ['add', 'made/added.txt'], ['modify', 'src/edit.txt'], ['delete', 'src/gone.txt']]);
  expect(await readFile(path.join(project, 'src', 'edit.txt'), 'utf8')).toBe('old');
  answer = false;
  expect(await sandbox.apply(run.proposalId!, caller, yes)).toEqual({ status: 'denied' });
  expect(await readFile(path.join(project, 'src', 'edit.txt'), 'utf8')).toBe('old');
  answer = true;
  const receipt = await sandbox.apply(run.proposalId!, caller, yes);
  expect(receipt.status).toBe('applied');
  expect(prompts.at(-1)!.detail).toContain('src/edit.txt');
  expect(await readFile(path.join(project, 'src', 'edit.txt'), 'utf8')).toBe('new');
  expect(await readFile(path.join(project, 'made', 'added.txt'), 'utf8')).toBe('added');
  expect((await readdir(path.join(project, 'src'))).sort()).toEqual(['edit.txt']);
  const backup = (receipt as { backup: string }).backup;
  expect(await readFile(path.join(backup, 'src', 'gone.txt'), 'utf8')).toBe('delete me');
  await expect(sandbox.apply(run.proposalId!, caller, yes)).rejects.toThrow('NOT_FOUND');
});

it('human handoff grants a separate one-shot Prime read review, not worker, foreign Prime or Apply',async()=>{
  const box=make(),run=await box.run(request(),yes);
  if(run.status!=='finished'||!run.proposalId)throw Error('missing proposal');
  const id=run.proposalId,prime={sessionId:'owning-prime',workerId:null},family={primeSessionId:prime.sessionId,primeConversationId:'pc',workerConversationId:'wc',runId:'family'};
  answer=false;duringPrompt=async()=>prompts.at(-1)?.projectReview?.requestAgentReview?.();
  const handoff=await box.apply(id,caller,yes,family,true);
  if(handoff.status!=='review-requested')throw Error('missing handoff');
  const ticket=handoff.ticketId, consume=async()=>true;
  await expect(box.review(id,ticket,caller,yes,consume)).rejects.toThrow('UNAVAILABLE');
  await expect(box.review(id,ticket,{...prime,sessionId:'foreign'},yes,consume)).rejects.toThrow('UNAVAILABLE');
  await expect(box.review(id,'forged',prime,yes,consume)).rejects.toThrow('UNAVAILABLE');
  expect(await box.review(id,ticket,prime,async(f,source)=>f.runId==='family' && source.workerId===caller.workerId,async(t,current,fresh)=>{
    expect(t.packet.binding).toMatchObject({issuerWorkerId:caller.workerId,primeSessionId:prime.sessionId});
    expect(await current()).toBe(true);expect(await fresh()).toBe(true);
    await expect(box.review(id,ticket,prime,yes,consume)).rejects.toThrow('UNAVAILABLE');return 'review-only';})).toBe('review-only');
  expect(await readFile(path.join(project,'src','edit.txt'),'utf8')).toBe('old');
  expect(await box.reviewResultCurrent(id,ticket,prime,async()=>false)).toBe(false);
  await writeFile(path.join(project,'src','edit.txt'),'external change');expect(await box.reviewResultCurrent(id,ticket,prime,yes)).toBe(false);
});
it('does not deliver later results after revocation or cancellation; a review-only dialog cannot apply',async()=>{
  const box=make(),run=await box.run(request(),yes);if(run.status!=='finished'||!run.proposalId)throw Error();
  const id=run.proposalId,prime={sessionId:'prime',workerId:null},family={primeSessionId:prime.sessionId,primeConversationId:'pc',workerConversationId:'wc',runId:'family'};
  expect((await box.apply(id,caller,yes,family,true)).status).toBe('denied');answer=false;
  duringPrompt=async()=>prompts.at(-1)?.projectReview?.requestAgentReview?.();
  const grant=await box.apply(id,caller,yes,family,true);if(grant.status!=='review-requested')throw Error();
  await expect(box.review(id,grant.ticketId,prime,async()=>false,async()=>{throw Error('dispatched');})).rejects.toThrow('REVOKED');
  const next=await box.apply(id,caller,yes,family,true);if(next.status!=='review-requested')throw Error();
  await box.review(id,next.ticketId,prime,yes,async(t,current)=>{
    await box.cancelReview(id,next.ticketId,prime,yes);expect(t.signal.aborted).toBe(true);expect(await current()).toBe(false);
  });
  expect(await box.reviewResultCurrent(id,next.ticketId,prime,yes)).toBe(false);expect(await readFile(path.join(project,'src','edit.txt'),'utf8')).toBe('old');
});
it('withholds a result when cancelled during the final awaited authorization check',async()=>{
  const box=make(),run=await box.run(request(),yes);if(run.status!=='finished'||!run.proposalId)throw Error();
  const id=run.proposalId,prime={sessionId:'prime',workerId:null},family={primeSessionId:prime.sessionId,primeConversationId:'pc',workerConversationId:'wc',runId:'family'};
  answer=false;duringPrompt=async()=>prompts.at(-1)?.projectReview?.requestAgentReview?.();
  const grant=await box.apply(id,caller,yes,family,true);if(grant.status!=='review-requested')throw Error();
  await box.review(id,grant.ticketId,prime,yes,async()=>true);
  let checks=0;
  expect(await box.reviewResultCurrent(id,grant.ticketId,prime,async()=>{
    if(++checks===5)await box.cancelReview(id,grant.ticketId,prime,yes);
    return true;
  })).toBe(false);
  expect(checks).toBe(5);
});
it('exposes local verified text only to the same live apply prompt, not ordinary tool output', async () => {
  const box = make(), run = await box.run(request(),yes);
  if (run.status !== 'finished') throw new Error('denied');
  const id = run.proposalId!;
  expect(JSON.stringify(run)).not.toContain('delete me');
  const wrong = { sessionId: caller.sessionId, workerId: 'other' };
  await expect(box.apply(id,wrong,yes)).rejects.toThrow('NOT_FOUND');
  let open = true;
  answer = false;
  duringPrompt = async () => {
    const review = prompts.at(-1)!.projectReview!;
    expect(review.request).toMatchObject({proposalId:id,files:3,manifestSha256:expect.stringMatching(/^[a-f0-9]{64}$/)});
    expect(await review.read(review.request,1)).toMatchObject({path:'src/edit.txt',kind:'text',text:expect.stringContaining('-old')});
    await expect(review.read({...review.request,manifestSha256:'0'.repeat(64)},0)).rejects.toThrow('REVIEW_CHANGED');
    open = false;
    await expect(review.read(review.request,0)).rejects.toThrow('REVIEW_CHANGED');
  };
  expect(await box.apply(id,caller,async()=>open)).toEqual({status:'denied'});
  const old = prompts.at(-1)!.projectReview!;
  open=true;
  duringPrompt=async()=>{ await expect(old.read(old.request,0)).rejects.toThrow('REVIEW_CHANGED'); };
  expect(await box.apply(id,caller,yes)).toEqual({status:'denied'});
  expect(await readFile(path.join(project,'src/edit.txt'),'utf8')).toBe('old');
});

it.each([false,true])('refuses same-content replacement of an original (after inspection: %s)', async (afterInspection) => {
  const box = make(), run = await box.run(request(),yes);
  if (run.status !== 'finished') throw new Error('denied');
  const target = path.join(project,'src','edit.txt');
  const replace = async () => {
    await rename(target,path.join(base,'saved-original.txt'));
    await writeFile(target,'old');
  };
  if (afterInspection) duringPrompt=async()=>{
    const review=prompts.at(-1)!.projectReview!;
    expect((await review.read(review.request,1)).kind).toBe('text');
    await replace();
    expect((await review.read(review.request,1)).kind).toBe('baseline-unavailable');
  };
  else await replace();
  expect(await box.apply(run.proposalId!,caller,yes)).toMatchObject({
    status:'conflict',applied:[],backup:null,conflicts:[{path:'src/edit.txt',reason:'edited-in-project'}]
  });
  expect(await readFile(target,'utf8')).toBe('old');
  expect(await readFile(path.join(project,'src','gone.txt'),'utf8')).toBe('delete me');
  expect(await readdir(project)).not.toContain('made');
});

it('writes nothing when the user edited a file while the review was open', async () => {
  const sandbox = make();
  const run = await sandbox.run(request(), yes);
  if (run.status !== 'finished') throw new Error('denied');
  duringPrompt = () => writeFile(path.join(project, 'src', 'edit.txt'), 'mine');
  expect(await sandbox.apply(run.proposalId!, caller, yes)).toMatchObject({
    status: 'conflict', conflicts: [{ path: 'src/edit.txt', reason: 'edited-in-project' }] });
  expect(await readFile(path.join(project, 'src', 'edit.txt'), 'utf8')).toBe('mine');
  expect(await readdir(project)).not.toContain('made');
  expect(sandbox.status(run.proposalId!, caller)).toHaveLength(3);
});

it('rolls back when permission is withdrawn part way, and hides proposals from other callers', async () => {
  const sandbox = make();
  const run = await sandbox.run(request(), yes);
  if (run.status !== 'finished') throw new Error('denied');
  expect(() => sandbox.status(run.proposalId!, { sessionId: 'session', workerId: null })).toThrow('NOT_FOUND');
  let checks = 0;
  const receipt = await sandbox.apply(run.proposalId!, caller, async () => ++checks <= 4);
  expect(receipt.status).toBe('failed-rolled-back');
  expect(await readFile(path.join(project, 'src', 'edit.txt'), 'utf8')).toBe('old');
  expect(await readFile(path.join(project, 'src', 'gone.txt'), 'utf8')).toBe('delete me');
  expect((await readdir(project)).sort()).toEqual(['run.mjs', 'src']);
});

it.each(['added','modified'] as const)('rollback refuses a user replacement of identical bytes (%s)', async (kind) => {
  const box=make(), run=await box.run(request(),yes);
  if(run.status!=='finished') throw new Error('denied');
  const target=kind==='added'?path.join(project,'made','added.txt'):path.join(project,'src','edit.txt');
  const data=kind==='added'?'added':'new';
  let checks=0;
  let externalIdentity='';
  const receipt=await box.apply(run.proposalId!,caller,async()=>{
    if(++checks !== (kind==='added'?5:7)) return true;
    expect(await readFile(target,'utf8')).toBe(data);
    await rename(target,path.join(base,'previous-published.txt'));
    await writeFile(target,data);
    const external=await stat(target,{bigint:true});
    externalIdentity=external.dev+':'+external.ino;
    return false;
  });
  expect(receipt).toMatchObject({status:'failed-partial',applied:[kind==='added'?'made/added.txt':'src/edit.txt']});
  expect(await readFile(target,'utf8')).toBe(data);
  const external=await stat(target,{bigint:true});
  expect(external.dev+':'+external.ino).toBe(externalIdentity);
  expect(await readFile(path.join(project,'src','gone.txt'),'utf8')).toBe('delete me');
  if(kind==='modified') expect(await readdir(project)).not.toContain('made');
});
it('skips private folders and refuses paths that leave the project', async () => {
  await mkdir(path.join(project, '.git'));
  await writeFile(path.join(project, '.git', 'config'), 'private');
  await writeFile(path.join(project, '.env'), 'private');
  expect(await expandProjectInputs(project, ['.'])).toEqual(['run.mjs', 'src/edit.txt', 'src/gone.txt']);
  await expect(expandProjectInputs(project, ['../project/run.mjs'])).rejects.toThrow();
});

it('clears stale staging at startup and keeps recent backups', async () => {
  const changes = path.join(base, 'changes');
  await mkdir(path.join(changes, 'project-changes-old'), { recursive: true });
  await mkdir(path.join(changes, 'backups', 'apply-1'), { recursive: true });
  await sweepProjectSandbox(changes);
  expect(await readdir(changes)).toEqual(['backups']);
  expect(await readdir(path.join(changes, 'backups'))).toEqual(['apply-1']);
  await sweepProjectSandbox(changes, Date.now() + 15 * 86_400_000);
  expect(await readdir(path.join(changes, 'backups'))).toEqual([]);
});

it.runIf(process.platform === 'win32' && Boolean(fixture))('edits 100 existing 12 MB files in the real sandbox and applies them', async () => {
  const content = Buffer.alloc(12_000_000, 97);
  await mkdir(path.join(project, 'big'));
  for (let i = 0; i < 100; i++) await writeFile(path.join(project, 'big', `f${i}.bin`), content);
  await writeFile(path.join(project, 'run.mjs'), [
    "import { openSync, writeSync, closeSync, readdirSync, readFileSync } from 'node:fs';",
    `try { readFileSync(${JSON.stringify(path.join(project, 'src', 'edit.txt'))}); process.exit(3); } catch {}`,
    "for (const name of readdirSync('big')) { const f = openSync('big/' + name, 'r+'); writeSync(f, 'EDITED', 0); closeSync(f); }"
  ].join('\n'));
  const stage = path.join(base, 'stage');
  await mkdir(stage);
  const native = await createWindowsSnapshotNode({ stageBase: stage, trustedToolDirectory: fixture! });
  const sandbox = createProjectSandbox({ backend: native as Parameters<typeof createProjectSandbox>[0]['backend'],
    directory: path.join(base, 'changes'), autoRun: () => true });
  const run = await sandbox.run(request(['run.mjs', 'big']), yes);
  if (run.status !== 'finished') throw new Error('denied');
  expect(run.exitCode, run.stderr).toBe(0);
  expect(run.changes).toHaveLength(100);
  expect((await sandbox.apply(run.proposalId!, caller, yes)).status).toBe('applied');
  for (const i of [0, 50, 99]) {
    const file = await readFile(path.join(project, 'big', `f${i}.bin`));
    expect(file.length).toBe(12_000_000);
    expect(file.subarray(0, 7).toString()).toBe('EDITEDa');
  }
  expect(await readdir(stage)).toEqual([]);
}, 600_000);
