import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { rawPromises as fs } from './rawfs.js';
import path from 'node:path';
import {
  beginTest, cancelTeamworkState, failTest, finishTest, importReview, newTeamwork, registerPacket,
  repairTeamwork, teamworkPacketRequest, teamworkReviewRequest,
  type TeamworkPacket, type TeamworkReviewInput, type TeamworkState, type TeamworkTestReceipt
} from '../shared/teamwork.js';
import { getTeamworkState, settleTeamworkState, currentPrimeRecoveryCandidate, currentRunId } from './agents.js';
import { effectiveCapabilities, getConfig } from './config.js';
import { resolvePath, resolveRoot, isContained, RESERVED_ROOT_NAMES } from './sandbox.js';
import { selfMaintenanceRoots } from './self-maintenance.js';
export { getTeamworkState };

function assertSelected(runId:string) {
  const who=currentPrimeRecoveryCandidate();
  if(!who || currentRunId(who)!==runId || getConfig().multiAgent.enabled!==true) throw new Error('TEAMWORK_ACTIVE_OWNER_REQUIRED');
}
function selected(runId:string,id:string,revision:number) {
  assertSelected(runId);
  const held=getTeamworkState(runId);
  if(!held || held.id!==id || held.revision!==revision || held.runId!==runId) throw new Error('TEAMWORK_STATE_CHANGED');
  return held;
}
const sha=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
const refused=()=>new Error('TEAMWORK_APPROVED_TEST_PACKET_REQUIRED');
type PacketRequest=Pick<TeamworkPacket,'workdir'|'inputs'|'script'>;
export function teamworkPacketReadFlags(
  platform:NodeJS.Platform=process.platform,
  flags:Pick<typeof constants,'O_RDONLY'|'O_NOFOLLOW'|'O_NONBLOCK'>=constants,
):number {
  if(platform==='win32')return flags.O_RDONLY;
  if(!flags.O_NOFOLLOW || !flags.O_NONBLOCK)throw refused();
  return flags.O_RDONLY|flags.O_NOFOLLOW|flags.O_NONBLOCK;
}

export async function inspectTeamworkPacket(raw:PacketRequest):Promise<TeamworkPacket> {
  const {workdir,inputs,script}=teamworkPacketRequest.parse(raw);
  const config=getConfig(), roots=config.roots;
  const live=()=>getConfig()===config && config.multiAgent.enabled && effectiveCapabilities(config).read;
  if(!live())throw refused();
  const cwd=await resolvePath(roots,workdir);
  if(cwd.virtual!==workdir || RESERVED_ROOT_NAMES.has(cwd.root.name.toLowerCase()))throw refused();
  const grant=await resolveRoot(roots,cwd.root.name);
  for(const reserved of selfMaintenanceRoots()){
    const root=await fs.realpath(reserved.path).catch((e:NodeJS.ErrnoException)=>{
      if(e.code==='ENOENT')return path.resolve(reserved.path);
      throw refused();
    });
    if(isContained(root,cwd.real)||isContained(cwd.real,root))throw refused();
  }
  const folderIdentity=async(dir:string)=>{
    const info=await fs.stat(dir,{bigint:true});
    if(!info.isDirectory()||!info.ino)throw refused();
    return [info.dev,info.ino].join(':');
  };
  const scopeIdentity=async()=>sha(JSON.stringify([grant.root.name,await folderIdentity(grant.real),await folderIdentity(cwd.real)]));
  const scope=await scopeIdentity();
  const pairs:Array<[string,string]>=[]; let total=0;
  for(const relative of inputs){
    if(!live())throw refused();
    const virtual=workdir+'/'+relative, resolved=await resolvePath(roots,virtual);
    if(resolved.virtual!==virtual||resolved.root!==grant.root||!isContained(cwd.real,resolved.real))throw refused();
    const handle=await fs.open(resolved.real,teamworkPacketReadFlags());
    try {
      const file=await handle.stat({bigint:true});
      const sameName=async()=>{
        const again=await resolvePath(roots,virtual);
        if(again.real!==resolved.real || again.virtual!==virtual || again.root!==grant.root)return false;
        const named=await fs.stat(again.real,{bigint:true});
        return named.dev===file.dev && named.ino===file.ino && named.size===file.size && named.mtimeNs===file.mtimeNs &&
          named.ctimeNs===file.ctimeNs && named.nlink===1n;
      };
      if(!file.isFile() || !file.ino || file.nlink!==1n || file.size>2_000_000n ||
        (total+=Number(file.size))>12_000_000 || !await sameName())throw refused();
      const bytes=Buffer.alloc(Number(file.size));
      let offset=0;
      while(offset<bytes.length){
        const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
        if(!bytesRead)throw refused();
        offset+=bytesRead;
      }
      if(!await sameName())throw refused();
      pairs.push([relative,sha(bytes)]);
    }finally{await handle.close();}
  }
  if(!live() || scope!==await scopeIdentity())throw refused();
  return {workdir,inputs,script,scope,digest:sha(JSON.stringify(pairs))};
}
async function publish(runId:string,prior:TeamworkState|null,next:TeamworkState) {
  assertSelected(runId);
  await settleTeamworkState(runId,prior,next);
  return next;
}
export async function startTeamwork(runId:string):Promise<TeamworkState> {
  assertSelected(runId);
  const held=getTeamworkState(runId);
  if(held && !['blocked','cancelled','reviewed'].includes(held.phase)) throw new Error('TEAMWORK_ALREADY_ACTIVE');
  return publish(runId,held,newTeamwork(runId,randomUUID(),(held?.revision??0)+1));
}
export async function cancelTeamwork(runId:string,id:string,revision:number):Promise<TeamworkState> {
  const held=selected(runId,id,revision);
  return publish(runId,held,cancelTeamworkState(held));
}
export async function registerTeamworkPacket(runId:string,id:string,revision:number,raw:PacketRequest,stillOwner:()=>boolean) {
  const held=selected(runId,id,revision);
  if(!stillOwner() || held.phase!=='builder')throw new Error('TEAMWORK_BUILDER_STAGE_REQUIRED');
  const packet=await inspectTeamworkPacket(raw);
  if(!stillOwner())throw new Error('TEAMWORK_EXACT_PRIME_REQUIRED');
  selected(runId,id,revision);
  return publish(runId,held,registerPacket(held,packet));
}
export async function admitTeamworkTest(runId:string,held:TeamworkState){
  selected(runId,held.id,held.revision);
  return publish(runId,held,beginTest(held));
}
export async function recordTeamworkTest(runId:string,held:TeamworkState,receipt:TeamworkTestReceipt){
  selected(runId,held.id,held.revision);
  await publish(runId,held,finishTest(held,receipt));
}
export async function blockTeamworkTest(runId:string,held:TeamworkState,reason:'denied'|'unknown'){
  selected(runId,held.id,held.revision);
  await publish(runId,held,failTest(held,reason));
}
export async function importTeamworkReview(runId:string,id:string,revision:number,input:TeamworkReviewInput) {
  const v=teamworkReviewRequest.parse(input);
  const held=selected(runId,id,revision),p=held.packet;
  if(!p || held.phase!==v.role || v.candidateDigest!==p.digest || held.pending || held.test?.exitCode!==0) throw new Error('TEAMWORK_REVIEW_NOT_CURRENT');
  const current=await inspectTeamworkPacket({workdir:p.workdir,inputs:p.inputs,script:p.script}).catch(()=>null);
  selected(runId,id,revision);
  if(!current||p.scope!==current.scope||p.digest!==current.digest){
    await publish(runId,held,repairTeamwork(held));
    throw new Error('TEAMWORK_PACKET_CHANGED: prior reviews do not apply. Register the revised packet before testing again.');
  }
  return publish(runId,held,importReview(held,{role:v.role,verdict:v.verdict,candidateDigest:v.candidateDigest,
    reviewDigest:sha(v.review),source:'user-imported'}));
}
