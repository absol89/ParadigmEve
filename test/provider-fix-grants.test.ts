import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rename, rm, readdir, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProviderFixGrants, type FixGrantContext } from '../src/main/codex/provider-fix-grants.js';
import { validateNewRoot } from '../src/main/sandbox.js';

const projectId = randomUUID(), secondId = randomUUID();
let dir:string, profile:string, storeFile:string;
let context:FixGrantContext|null;
const decide = vi.fn(async (_:unknown) => true);
const create = () => createProviderFixGrants({ userData:profile, current:()=>context, confirm:decide });
beforeEach(async () => {
  dir=await mkdtemp(path.join(os.tmpdir(),'eve-fix-grants-'));
  const rootPath=path.join(dir,'projects');
  profile=path.join(dir,'profile'); storeFile=path.join(profile,'state','provider-fix-grants.sqlite');
  await mkdir(path.join(rootPath,'first'),{recursive:true}); await mkdir(path.join(rootPath,'second')); await mkdir(profile);
  const root=await validateNewRoot(rootPath,[]), project=path.join(root,'first');
  context={ ownerIdentity:'installed-owner', sessionId:'prime-1', readOnly:false, rootGeneration:randomUUID(),
    root:{name:'projects',path:root}, project:{id:projectId,path:project} };
  decide.mockReset(); decide.mockResolvedValue(true);
});
afterEach(async () => { await rm(dir,{recursive:true,force:true}); });

describe('host-owned fit-to-project provider Fix consent', () => {
  it('creates no configuration or database to inspect or decline the first grant',async()=>{
    const store=create(), view=await store.inspect('codex',projectId);
    expect(view).toMatchObject({configured:false,enabled:false,grantRevision:null,generation:0});
    decide.mockResolvedValue(false);
    await expect(store.setFromHuman(view!,true)).rejects.toThrow('DENIED');
    expect(decide).toHaveBeenCalledOnce();
    expect(await readdir(profile)).toEqual([]);
  });
  it('checks both independent provider checkboxes on both projects across host restart',async()=>{
    const store=create(), first=context!;
    const second={...first,project:{id:secondId,path:path.join(first.root.path,'second')}};
    for (const [ctx,provider] of [[first,'claude'],[second,'codex']] as const) {
      context=ctx; const changed=await store.setFromHuman((await store.inspect(provider,ctx.project.id))!,true);
      expect(changed).toMatchObject({enabled:true,generation:1});
    }
    const reopened=create();
    for(const ctx of [first,second]){
      context=ctx;
      for(const provider of ['claude','codex'] as const) {
        const view=await reopened.inspect(provider,ctx.project.id);
        expect(view?.enabled).toBe(ctx===first ? provider==='claude' : provider==='codex');
      }
    }
  });
  it('invalidates an in-flight job on revoke/regrant or deletion and fresh consent',async()=>{
    const store=create(); const read=async()=>(await store.inspect('claude',projectId))!;
    const on=await store.setFromHuman(await read(),true);
    const off=await store.setFromHuman(on,false);
    expect(off).toMatchObject({generation:2,grantRevision:null});
    await expect(store.setFromHuman(on,true)).rejects.toThrow('STALE');
    const again=await store.setFromHuman(await read(),true);
    expect(again.generation).toBe(3); expect(again.grantRevision).not.toBe(on.grantRevision);
    await rm(storeFile);
    expect((await read()).enabled).toBe(false);
    await expect(store.setFromHuman(again,true)).rejects.toThrow('STALE');
    expect((await store.setFromHuman(await read(),true)).grantRevision).not.toBe(again.grantRevision);
  });
  it('does not silently follow moved/recreated projects or reuse changed approval or owner',async()=>{
    const store=create(), original=context!;
    const on=await store.setFromHuman((await store.inspect('claude',projectId))!,true);
    const read=()=>store.inspect('claude',projectId);
    context={...original,readOnly:true}; expect((await read())?.enabled).toBe(false);
    await expect(store.setFromHuman((await read())!,true)).rejects.toThrow();
    context={...original,rootGeneration:randomUUID()}; expect((await read())?.enabled).toBe(false);
    context={...original,ownerIdentity:'other-install'}; expect((await read())?.enabled).toBe(false);
    context=original;
    await rename(original.project.path,original.project.path+'.old'); await mkdir(original.project.path);
    expect((await read())?.grantRevision).toBe(null);
    await expect(store.setFromHuman(on,true)).rejects.toThrow('STALE');
  });
  it('detects replacement of the actual approved root even at identical path and alias',async()=>{
    const store=create(), a=context!;
    await store.setFromHuman((await store.inspect('claude',projectId))!,true);
    await rename(a.root.path,a.root.path+'-old'); await mkdir(a.project.path,{recursive:true});
    expect((await store.inspect('claude',projectId))?.enabled).toBe(false);
  });
  it('fails closed outside the root, without a current project/host grant, or on fabricated snapshots',async()=>{
    const original=context!, store=create(), view=(await store.inspect('codex',projectId))!;
    await expect(store.setFromHuman({...view},true)).rejects.toThrow('STALE');
    context={...original,root:{name:'elsewhere',path:profile}}; expect(await store.inspect('codex',projectId)).toBeNull();
    context={...original,root:{...original.root,name:'knowledge'}}; expect(await store.inspect('codex',projectId)).toBeNull();
    context={...original,rootGeneration:''}; expect(await store.inspect('codex',projectId)).toBeNull();
    context=null; expect(await store.inspect('codex',projectId)).toBeNull();
    await expect(store.setFromHuman(view,true)).rejects.toThrow('STALE');
    expect(decide).not.toHaveBeenCalled();
  });
  it('rechecks the requesting owner and current permission when the human answers',async()=>{
    const store=create(), original=context!, view=(await store.inspect('codex',projectId))!;
    decide.mockImplementationOnce(async()=>{ context={...original,sessionId:'wrong-prime'}; return true; });
    await expect(store.setFromHuman(view,true)).rejects.toThrow('STALE');
    expect(await readdir(profile)).toEqual([]);
  });
  it('performs one state transition for racing identical clicks across two consumers',async()=>{
    const a=create(), b=create(), va=(await a.inspect('codex',projectId))!, vb=(await b.inspect('codex',projectId))!;
    const races=await Promise.allSettled([a.setFromHuman(va,true),b.setFromHuman(vb,true)]);
    expect(races.filter(x=>x.status==='fulfilled')).toHaveLength(1);
    expect((await a.inspect('codex',projectId))?.generation).toBe(1);
  });
  it('coalesces repeated clicks in one host presenter without prompting twice',async()=>{
    const s=create(), a=(await s.inspect('claude',projectId))!, b=(await s.inspect('claude',projectId))!;
    const both=await Promise.all([s.setFromHuman(a,true),s.setFromHuman(b,true)]);
    expect(decide).toHaveBeenCalledOnce(); expect(both[0].grantRevision).toBe(both[1].grantRevision);
  });
  it('allows the user to revoke an existing permission while read-only is on',async()=>{
    const s=create(), ctx=context!;
    await s.setFromHuman((await s.inspect('claude',projectId))!,true);
    context={...ctx,readOnly:true};
    const ro=(await s.inspect('claude',projectId))!;
    expect(ro).toMatchObject({configured:true,enabled:false,grantRevision:null});
    expect(await s.setFromHuman(ro,false)).toMatchObject({configured:false,generation:2});
    context=ctx; expect((await s.inspect('claude',projectId))?.enabled).toBe(false);
  });
  it('does not lose an unrelated provider mutation when they race',async()=>{
    const s=create(); const a=(await s.inspect('codex',projectId))!, b=(await s.inspect('claude',projectId))!;
    const result=await Promise.all([s.setFromHuman(a,true),s.setFromHuman(b,true)]);
    expect(result.map(r=>r.enabled)).toEqual([true,true]); expect(result[0]!.grantRevision).not.toBe(result[1]!.grantRevision);
  });
  it('preserves unreadable or corrupt state without issuing a new approval',async()=>{
    const store=create(), view=(await store.inspect('codex',projectId))!;
    await mkdir(path.dirname(storeFile)); await writeFile(storeFile,'private damaged data');
    await expect(store.inspect('codex',projectId)).rejects.toThrow('STORAGE');
    await expect(store.setFromHuman(view,true)).rejects.toThrow('STORAGE');
    expect(await readFile(storeFile,'utf8')).toBe('private damaged data'); expect(decide).not.toHaveBeenCalled();
  });
});
