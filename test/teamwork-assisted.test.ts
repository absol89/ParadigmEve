import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { validateNewRoot } from '../src/main/sandbox.js';
import { beginTest,finishTest,newTeamwork,restoreTeamwork,teamworkPacketRequest,type TeamworkState } from '../src/shared/teamwork.js';
const env=vi.hoisted(()=>({run:'',state:null as TeamworkState|null,owner:'prime-chat',config:{roots:[] as {name:string;path:string}[],multiAgent:{enabled:true,teamworkGeneration:''},read:true}}));
vi.mock('../src/main/config.js',()=>({getConfig:()=>env.config,getTeamworkAuthorityRevision:()=>0,effectiveCapabilities:()=>({read:env.config.read})}));
vi.mock('../src/main/agent-identity.js',()=>({currentAgentConversationId:()=>env.owner}));
vi.mock('../src/main/session/store.js',()=>({captureSessionTeamworkConsent:async()=>()=>true}));
vi.mock('../src/main/provider-cli-app.js',()=>({cancelTeamworkCli:vi.fn()}));
vi.mock('../src/main/self-maintenance.js',()=>({selfMaintenanceRoots:()=>[]}));
vi.mock('../src/main/agents.js',()=>({
  getTeamworkState:(run:string)=>run===env.run?structuredClone(env.state):null,
  currentPrimeRecoveryCandidate:()=>env.owner,currentRunId:(who:string)=>who===env.owner?env.run:null,
  settleTeamworkState:async(run:string,old:TeamworkState|null,next:TeamworkState)=>{
    if(run!==env.run || old?.id!==env.state?.id || old?.revision!==env.state?.revision)throw Error('stale');
    env.state=structuredClone(next);
  }
}));
import {captureTeamworkConsent,startTeamwork,cancelTeamwork,registerTeamworkPacket,admitTeamworkTest,recordTeamworkTest,importTeamworkReview,blockTeamworkTest,teamworkPacketReadFlags,inspectTeamworkPacket} from '../src/main/teamwork-service.js';
const epoch=()=>({globalGeneration:env.config.multiAgent.teamworkGeneration,chatGeneration:null});
const h=(s:string)=>createHash('sha256').update(s).digest('hex');
let dir:string;
const files={workdir:'/test/fixture',inputs:['calc.js','check.cjs'],script:'check.cjs'};
const task=()=>({turnId:randomUUID(),brief:'Test the scoped fixture and preserve its public behavior',workdir:files.workdir});
beforeEach(async()=>{
  dir=await validateNewRoot(await mkdtemp(path.join(os.tmpdir(),'eve-teamwork-')),[]);
  env.config.roots=[{name:'test',path:dir}];env.config.read=true;env.config.multiAgent.teamworkGeneration=randomUUID();env.run=randomUUID();env.state=null;
  await mkdir(path.join(dir,'fixture'));
  await writeFile(path.join(dir,'fixture','calc.js'),'module.exports = 42;');
  await writeFile(path.join(dir,'fixture','check.cjs'),"require('node:assert').equal(require('./calc'),42)");
});
afterEach(async()=>{await rm(dir,{recursive:true,force:true});});
async function startPacket(){
  const s=await startTeamwork(env.run,epoch(),task());
  return registerTeamworkPacket(env.run,s.id,s.revision,files,()=>true);
}
async function receipt(s:TeamworkState,exitCode=0){
  const pend=await admitTeamworkTest(env.run,s),p=s.packet!;
  await recordTeamworkTest(env.run,pend,{id:randomUUID(),scope:p.scope,digest:p.digest,exitCode,approval:'run-once',at:Date.now()});
  return env.state!;
}
function review(s:TeamworkState,role:'system'|'integration',body:string,verdict:'pass'|'repair'='pass'){
  return importTeamworkReview(env.run,s.id,s.revision,{role,candidateDigest:s.packet!.digest,verdict,review:body},epoch());
}
describe('assisted Teamwork stages',()=>{
  it('keeps a running worker through an unrelated settings save but revokes it when its authority changes',async()=>{
    const held=env.config;
    try{
      const admission=await captureTeamworkConsent(env.run),worker=await captureTeamworkConsent(env.run,undefined,undefined,'worker');
      env.config={...structuredClone(held),ui:{chatModel:'another'}} as typeof held;
      expect(admission()).toBe(true);expect(worker()).toBe(true);
      const changes:Record<string,unknown>[]=[{roots:[]},{readOnly:true},{capabilities:{edit:false}},{unsandboxedProgramsEnabled:true},
        {agentRuntime:{antigravity:{authMode:'oauth-personal'}}},{multiAgent:{...held.multiAgent,workerAccess:'read-only'}},
        {multiAgent:{...held.multiAgent,enabled:false}},{multiAgent:{...held.multiAgent,teamworkGeneration:randomUUID()}}];
      for(const change of changes){
        env.config={...structuredClone(held),...change} as typeof held;
        expect(worker(),JSON.stringify(change)).toBe(false);
        expect(admission(),JSON.stringify(change)).toBe(false);
      }
      env.config=structuredClone(held);env.owner='another-chat';
      expect(worker()).toBe(false);
    }finally{env.config=held;env.owner='prime-chat';}
  });
  it('refuses a stale native review even when the workflow phase, candidate and revision remain current',async()=>{
    const s=await receipt(await startPacket()), prior=epoch();
    const input={role:'integration' as const,candidateDigest:s.packet!.digest,verdict:'pass' as const,review:'Review complete'};
    env.config.multiAgent.teamworkGeneration=randomUUID();
    await expect(importTeamworkReview(env.run,s.id,s.revision,input,prior)).rejects.toThrow('TEAMWORK_CONSENT_CHANGED');
    expect(env.state).toEqual(s);
    expect((await importTeamworkReview(env.run,s.id,s.revision,input,epoch())).phase).toBe('system');
  });
  it('requires nonblocking and no-follow flags on POSIX while preserving Windows read-only opens',()=>{
    const fixture={O_RDONLY:0,O_NOFOLLOW:0x20000,O_NONBLOCK:0x800};
    for(const platform of ['darwin','linux'] as const){
      expect(teamworkPacketReadFlags(platform,fixture)).toBe(fixture.O_NOFOLLOW|fixture.O_NONBLOCK);
      expect(()=>teamworkPacketReadFlags(platform,{...fixture,O_NONBLOCK:0})).toThrow(/APPROVED_TEST_PACKET_REQUIRED/);
      expect(()=>teamworkPacketReadFlags(platform,{...fixture,O_NOFOLLOW:0})).toThrow(/APPROVED_TEST_PACKET_REQUIRED/);
    }
    expect(teamworkPacketReadFlags('win32',fixture)).toBe(fixture.O_RDONLY);
    expect(teamworkPacketReadFlags()).toBe(process.platform==='win32'?constants.O_RDONLY:
      constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  });
  it('refuses nonregular packet inputs without advancing the selected stage',async()=>{
    await mkdir(path.join(dir,'fixture','not-file.js'));
    const s=await startTeamwork(env.run,epoch(),task()), nonregular={...files,inputs:['not-file.js','check.cjs']};
    await expect(inspectTeamworkPacket(nonregular)).rejects.toThrow();
    await expect(registerTeamworkPacket(env.run,s.id,s.revision,nonregular,()=>true)).rejects.toThrow();
    expect(env.state).toEqual(s);
    expect((await registerTeamworkPacket(env.run,s.id,s.revision,files,()=>true)).phase).toBe('integration');
  });
  it('pins real fixture bytes; test then independent imported reviews, no auto-promotion',async()=>{
    const s=await startPacket();
    expect(s.packet!.digest).toBe(h(JSON.stringify([['calc.js',h('module.exports = 42;')],['check.cjs',h("require('node:assert').equal(require('./calc'),42)")]])));
    await expect(review(s,'integration','premature')).rejects.toThrow();
    const tested=await receipt(s);
    await expect(review(tested,'system','out of order')).rejects.toThrow();
    const checked=await review(tested,'integration','Verified edge case independently');
    await expect(review(checked,'system','Verified edge case independently')).rejects.toThrow();
    const final=await review(checked,'system','System contract and tests inspected');
    expect(final.phase).toBe('reviewed');
    expect(final.final?.source).toBe('user-imported');
    expect(JSON.stringify(final)).not.toContain('System contract and tests inspected');
    expect(restoreTeamwork(final,env.run)).toEqual(final);
  });
  it('persists actual imported review gaps before re-registration and leaves test evidence native',async()=>{
    const s=await receipt(await startPacket()), findings='A concurrent duplicate update loses state; add an overlapping-call test.';
    const repaired=await review(s,'integration',findings,'repair');
    expect(repaired).toMatchObject({phase:'builder',attempt:2,packet:null,test:null,repairs:[{findings,review:{
      reviewDigest:h(findings),source:'user-imported',verdict:'repair'}}]});
    expect(restoreTeamwork(JSON.parse(JSON.stringify(repaired)),env.run)).toEqual(repaired);
    const invalid=structuredClone(repaired);
    invalid.repairs[0]!.reason='test-failed';
    invalid.repairs[0]!.review=null;
    expect(restoreTeamwork(invalid,env.run)).toBeUndefined();
  });
  it('changed bytes invalidate both old stage and test before a vote; re-registration needs new proof',async()=>{
    const s=await receipt(await startPacket());
    await writeFile(path.join(dir,'fixture','calc.js'),'module.exports = 43;');
    await expect(review(s,'integration','old review')).rejects.toThrow(/PACKET_CHANGED/);
    expect(env.state).toMatchObject({phase:'builder',attempt:2,packet:null,test:null});
    await expect(review(s,'integration','replay')).rejects.toThrow();
  });
  it('denial and crash after admission never rerun the test',async()=>{
    const s=await startPacket(), p=await admitTeamworkTest(env.run,s);
    expect(restoreTeamwork(JSON.parse(JSON.stringify(p)),env.run)).toMatchObject({phase:'blocked',blocker:'unknown',pending:false});
    await blockTeamworkTest(env.run,p,'denied');
    expect(env.state).toMatchObject({phase:'blocked',blocker:'denied'});
    await expect(admitTeamworkTest(env.run,s)).rejects.toThrow();
    await expect(review(s,'integration','model prose')).rejects.toThrow();
  });
  it('rejects closed authority and refuses worker-manufactured result digests',async()=>{
    const s=await startTeamwork(env.run,epoch(),task());
    await expect(registerTeamworkPacket(env.run,s.id,s.revision,files,()=>false)).rejects.toThrow();
    const p=await registerTeamworkPacket(env.run,s.id,s.revision,files,()=>true);
    const pend=beginTest(p);
    expect(()=>finishTest(pend,{id:randomUUID(),scope:p.packet!.scope,digest:h('wrong candidate'),
      exitCode:0,approval:'run-once',at:Date.now()})).toThrow();
    await expect(cancelTeamwork(randomUUID(),p.id,p.revision)).rejects.toThrow();
  });
  it('limits repairs to two and enforces cancellation even while pending',async()=>{
    let s=await startPacket();
    for(let i=1;i<=3;i++){
      s=await receipt(s,1);
      if(i<3)s=await registerTeamworkPacket(env.run,s.id,s.revision,files,()=>true);
    }
    expect(s).toMatchObject({phase:'blocked',blocker:'repair-limit',attempt:3});
    expect(s.repairs.map(r=>r.test?.exitCode)).toEqual([1,1,1]);
    expect(restoreTeamwork(s,env.run)).toEqual(s);
    const newRun=await startTeamwork(env.run,epoch(),task()),p=await registerTeamworkPacket(env.run,newRun.id,newRun.revision,files,()=>true);
    const pending=await admitTeamworkTest(env.run,p);
    await cancelTeamwork(env.run,pending.id,pending.revision);
    await expect(recordTeamworkTest(env.run,pending,{id:randomUUID(),scope:p.packet!.scope,digest:p.packet!.digest,exitCode:0,approval:'run-once',at:Date.now()})).rejects.toThrow();
  });
  it('rejects secrets, duplicate case variants, unknown kinds, missing script, traversal and malformed restored evidence',async()=>{
    for(const inputs of [['../calc.js','check.cjs'],['SECRET.txt','check.cjs'],['calc.js'],['CHECK.cjs','check.cjs']]){
      expect(teamworkPacketRequest.safeParse({...files,inputs}).success).toBe(false);
    }
    const s=await startPacket();
    expect(restoreTeamwork({...s,phase:'promoted'},s.runId)).toBeUndefined();
    expect(restoreTeamwork({...s,phase:'reviewed'},s.runId)).toBeUndefined();
    expect(restoreTeamwork({...s,spurious:'accepted'},s.runId)).toBeUndefined();
    expect(restoreTeamwork(s,randomUUID())).toMatchObject({phase:'blocked',blocker:'generation-changed'});
    env.config.read=false;
    const t=newTeamwork(randomUUID(),randomUUID());
    expect(t.packet).toBeNull();
    await expect(registerTeamworkPacket(env.run,s.id,s.revision,files,()=>true)).rejects.toThrow();
  });
  it('hashes a truthful 100-file packet, including a file larger than the previous 2 MB cap',async()=>{
    const names=Array.from({length:98},(_,i)=>'input-'+i+'.js');
    await Promise.all(names.map(n=>writeFile(path.join(dir,'fixture',n),'// input')));
    await writeFile(path.join(dir,'fixture','calc.js'),Buffer.alloc(2_000_001,0x61));
    const p={...files,inputs:[...files.inputs,...names]};
    const accepted=await inspectTeamworkPacket(p);
    expect(accepted.inputs).toEqual(p.inputs);
    expect(teamworkPacketRequest.safeParse({...p,inputs:[...p.inputs,'extra.js']}).success).toBe(false);
    await writeFile(path.join(dir,'fixture','calc.js'),Buffer.alloc(12_000_001,0x61));
    await expect(inspectTeamworkPacket(p)).rejects.toThrow('TEAMWORK_PACKET_BUDGET');
  });
  it('arms an empty workflow and binds exactly one authenticated task without replacing its routes or ID',async()=>{
    const armed=await startTeamwork(env.run,epoch());
    expect(armed.taskArmed).toBe(true);
    await expect(registerTeamworkPacket(env.run,armed.id,armed.revision,files,()=>true)).rejects.toThrow();
    const bound=await startTeamwork(env.run,epoch(),task());
    expect(bound.id).toBe(armed.id);expect(bound.revision).toBe(armed.revision+1);expect(bound.roleRoutes).toEqual(armed.roleRoutes);
    expect(bound.task?.brief).toContain('preserve');
    await expect(startTeamwork(env.run,epoch(),{...task(),brief:'replace the immutable task'})).rejects.toThrow('ALREADY_ACTIVE');
    expect(env.state).toEqual(bound);
    expect(restoreTeamwork(JSON.parse(JSON.stringify(bound)),env.run)).toEqual(bound);
    expect(restoreTeamwork(JSON.parse(JSON.stringify(bound)),env.run,h)).toEqual(bound);
    expect(restoreTeamwork({...bound,task:{...bound.task!,brief:'corrupted'}},env.run,h)).toBeUndefined();
  });
});
