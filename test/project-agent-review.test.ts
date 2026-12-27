import { expect, it, vi } from 'vitest';
import { freezeReviewPacket, collectReviewReceipt, type ReviewBinding } from '../src/main/codex/project-agent-review.js';
const b:ReviewBinding={proposalId:'p',manifestSha256:'a'.repeat(64),baselineSha256:'b'.repeat(64),rootIdentity:'r',projectIdentity:'i',cwd:'X:/one',workdir:'/projects/one',issuerSessionId:'s',issuerWorkerId:null,primeSessionId:'s'};
const rows=[{path:'a.ts',operation:'add' as const,kind:'text' as const,text:'@@ +1 @@\n+hello'},{path:'b.bin',operation:'modify' as const,kind:'binary' as const,text:''}];
it('freezes exact bounded outbound bytes, omission reasons and local owner/project identity separately',async()=>{
 const make=(binding:ReviewBinding)=>freezeReviewPacket(binding,rows.length,async i=>rows[i]!,async()=>true);
 const a=await make(b), c=await make({...b,issuerSessionId:'t'}); expect(a.complete).toBe(false); expect(a.prompt).toContain('b.bin');expect(a.prompt).not.toContain('X:/one');expect(c.prompt).toBe(a.prompt);expect(c.digest).not.toBe(a.digest);
 expect((await make(b)).digest).toBe(a.digest);expect(Object.isFrozen(a.binding)).toBe(true);
});
it('does not silently clip last files, include excluded content, or return stale bytes',async()=>{
 const p=await freezeReviewPacket(b,2,async i=>i?rows[0]!:{...rows[0]!,path:'huge',text:'x'.repeat(25000)},async()=>true);
 expect(p.complete).toBe(false);expect(p.prompt).toContain('packet-limit');expect(p.prompt).toContain('+hello');expect(p.prompt.length).toBeLessThanOrEqual(24000);
 const current=vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
 await expect(freezeReviewPacket(b,1,async()=>rows[0]!,current)).rejects.toThrow();
});
const job={jobId:'j',packetDigest:'d',provider:'codex' as const,model:'astra',effort:null,cliRunId:'run',complete:true};
const raw={run_id:'run',provider:'codex',state:'finished',process_exited:true,requested_model:'astra',requested_effort:null,observed_models:[],observed_efforts:[],model_verified:null,effort_verified:null,exit_code:0,ok:true,answer_truncated:false,answer:'finding',review_job_id:'j',review_packet_digest:'d'};
it('requires a current matching terminal receipt and refuses cross-provider, late, cancelled, incomplete or clipped reviews',()=>{
 expect(collectReviewReceipt(job,raw,true)).toMatchObject({status:'reviewed',answer:'finding',observedModels:[],observedEfforts:[]});
 for(const change of [{run_id:'other'},{review_job_id:'x'},{review_packet_digest:'stale'},{provider:'claude'},{state:'cancelled'},{answer_truncated:true},{exit_code:1},{ok:false},{model_verified:false},{effort_verified:false},{process_exited:false}]){
 expect(collectReviewReceipt(job,{...raw,...change},true)).not.toHaveProperty('answer');}
 expect(collectReviewReceipt(job,raw,false)).toMatchObject({status:'revoked'});expect(collectReviewReceipt({...job,complete:false},raw,true).status).toBe('partial');
});
it('explicitly marks oversized exclusions not content-verified and limits freshness claims to included content',async()=>{
  const packet=await freezeReviewPacket(b,2,async i=>i?rows[0]!:{...rows[0]!,path:'huge',kind:'oversize',text:''},async()=>true);
  expect(packet.prompt).toContain('oversize-content-not-verified');
  expect(packet.complete).toBe(false);
  const receipt=collectReviewReceipt({...job,complete:false},raw,true);
  expect(receipt).toMatchObject({status:'partial',freshnessScope:'included-content-only'});
});
