import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { rawPromises as fs } from './rawfs.js';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  beginTest, cancelTeamworkState, failTest, finishTest, importReview, newTeamwork, registerPacket,
  repairTeamwork, retryTeamworkRole, teamworkPacketRequest, teamworkReviewRequest,
  currentRoleRoute, teamworkTaskContext,teamworkTaskMaterial, type TeamworkTaskContext, type TeamworkConsentEpoch, type TeamworkPacket, type TeamworkPacketRequest, type TeamworkReviewInput, type TeamworkState, type TeamworkTestReceipt
} from '../shared/teamwork.js';
import { getTeamworkState, settleTeamworkState, currentPrimeRecoveryCandidate, currentRunId } from './agents.js';
import { effectiveCapabilities, getConfig, getTeamworkAuthorityRevision } from './config.js';
import { resolvePath, resolveRoot, isContained, RESERVED_ROOT_NAMES } from './sandbox.js';
import { captureSessionTeamworkConsent } from './session/store.js';
import { currentAgentConversationId } from './agent-identity.js';
import { selfMaintenanceRoots } from './self-maintenance.js';
export { getTeamworkState };

function assertSelected(runId:string) {
  if (getConfig().multiAgent.enabled!==true) throw new Error('TEAMWORK_WORKERS_DISABLED');
  const who=currentPrimeRecoveryCandidate();
  if(!who || currentRunId(who)!==runId) throw new Error('TEAMWORK_ACTIVE_OWNER_REQUIRED');
}
const WORKER_AUTHORITY=['multiAgent','agentRuntime','execution','roots','capabilities','readOnly','eveAuthority','containedProgramsEnabled',
  'containedProgramsAutoApprove','unsandboxedProgramsEnabled','unsandboxedProgramsAutoApprove'] as const;
type HeldConfig=ReturnType<typeof getConfig>;
const sameWorkerAuthority=(held:HeldConfig,now:HeldConfig)=>held===now || WORKER_AUTHORITY.every(k=>isDeepStrictEqual(held[k],now[k]));
export async function captureTeamworkConsent(runId:string,sessionId?:string,expected?:TeamworkConsentEpoch,_span:'admission'|'worker'='admission') {
  assertSelected(runId);
  const config=getConfig(), chat=currentPrimeRecoveryCandidate();
  const authorityRevision=getTeamworkAuthorityRevision();
  if (!chat || currentAgentConversationId()!==chat) throw new Error('TEAMWORK_ACTIVE_OWNER_REQUIRED');
  const globalGeneration=config.multiAgent.teamworkGeneration;
  if (!globalGeneration) throw new Error('TEAMWORK_CONSENT_CHANGED');
  if (expected && expected.globalGeneration!==globalGeneration) throw new Error('TEAMWORK_CONSENT_CHANGED');
  const currentPreference=await captureSessionTeamworkConsent(chat,globalGeneration,sessionId,expected?.chatGeneration);
  const sameConfig=()=>getTeamworkAuthorityRevision()===authorityRevision && sameWorkerAuthority(config,getConfig());
  const current=()=>sameConfig() && getConfig().multiAgent.enabled===true &&
    currentAgentConversationId()===chat && currentPrimeRecoveryCandidate()===chat && currentRunId(chat)===runId && currentPreference();
  if (!current()) throw new Error('TEAMWORK_CONSENT_CHANGED');
  return current;
}
function selected(runId:string,id:string,revision:number) {
  assertSelected(runId);
  const held=getTeamworkState(runId);
  if(!held || held.id!==id || held.revision!==revision || held.runId!==runId) throw new Error('TEAMWORK_STATE_CHANGED');
  return held;
}
const sha=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
const refused=()=>new Error('TEAMWORK_APPROVED_TEST_PACKET_REQUIRED');
type PacketIdentity = Omit<TeamworkPacket,'scope'|'digest'>;
export const hostCommandDigest=(cmd:string)=>sha(JSON.stringify(['host-command-v1',cmd]));
export function teamworkPacketReadFlags(
  platform:NodeJS.Platform=process.platform,
  flags:Pick<typeof constants,'O_RDONLY'|'O_NOFOLLOW'|'O_NONBLOCK'>=constants,
):number {
  if(platform==='win32')return flags.O_RDONLY;
  if(!flags.O_NOFOLLOW || !flags.O_NONBLOCK)throw refused();
  return flags.O_RDONLY|flags.O_NOFOLLOW|flags.O_NONBLOCK;
}

export async function inspectTeamworkPacket(raw:TeamworkPacketRequest, allowed:()=>boolean=()=>true):Promise<TeamworkPacket> {
  const {workdir,inputs,script,cmd}=teamworkPacketRequest.parse(raw);
  return inspectPinnedTeamworkFiles({workdir,inputs,...(cmd===undefined?{script}:{hostCommandDigest:hostCommandDigest(cmd)})},allowed);
}
async function openTeamworkProject(workdir:string,allowed:()=>boolean){
  const config=getConfig(), roots=config.roots;
  const authorityRevision=getTeamworkAuthorityRevision();
  const live=()=>allowed() && getTeamworkAuthorityRevision()===authorityRevision && sameWorkerAuthority(config,getConfig()) &&
    config.multiAgent.enabled && effectiveCapabilities(config).read;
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
  if(!live())throw refused();
  return {scope,scopeIdentity,live,cwd,grant,roots};
}
export async function inspectTeamworkProject(workdir:string,allowed:()=>boolean):Promise<string>{
  const project=await openTeamworkProject(workdir,allowed);
  if(!project.live() || await project.scopeIdentity()!==project.scope)throw refused();
  return project.scope;
}
export async function inspectPinnedTeamworkFiles(identity:PacketIdentity, allowed:()=>boolean):Promise<TeamworkPacket> {
  const {workdir,inputs}=identity;
  const {scope,scopeIdentity,live,cwd,grant,roots}=await openTeamworkProject(workdir,allowed);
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
      if(!file.isFile() || !file.ino || file.nlink!==1n || !await sameName())throw refused();
      if(file.size>12_000_000n || (total+=Number(file.size))>1_200_000_000)
        throw new Error('TEAMWORK_PACKET_BUDGET: at most 12 MB per declared file and 1.2 GB per packet. Register a truthful narrower scope.');
      const bytes=Buffer.alloc(Math.min(256*1024,Number(file.size))), hash=createHash('sha256');
      let offset=0;
      while(offset<Number(file.size)){
        if(!live())throw refused();
        const {bytesRead}=await handle.read(bytes,0,Math.min(bytes.length,Number(file.size)-offset),offset);
        if(!bytesRead)throw refused();
        hash.update(bytes.subarray(0,bytesRead));
        offset+=bytesRead;
      }
      if(!await sameName())throw refused();
      pairs.push([relative,hash.digest('hex')]);
    }finally{await handle.close();}
  }
  if(!live() || scope!==await scopeIdentity())throw refused();
  return {workdir,inputs,...(identity.hostCommandDigest?{hostCommandDigest:identity.hostCommandDigest}:{script:identity.script}),scope,
    digest:sha(JSON.stringify(identity.hostCommandDigest?['host-observed-v1',identity.hostCommandDigest,pairs]:pairs))};
}
async function publish(runId:string,prior:TeamworkState|null,next:TeamworkState,allowed:()=>boolean) {
  assertSelected(runId);
  if (!allowed()) throw new Error('TEAMWORK_CONSENT_CHANGED');
  await settleTeamworkState(runId,prior,next,allowed);
  return next;
}
export async function startTeamwork(runId:string,expected:TeamworkConsentEpoch,task?:TeamworkTaskContext):Promise<TeamworkState> {
  assertSelected(runId);
  const held=getTeamworkState(runId);
  const context=task?teamworkTaskContext.parse(task):undefined;
  const binding=context?{...context,digest:sha(teamworkTaskMaterial(context))}:undefined;
  if(binding && held?.phase==='builder' && held.taskArmed && !held.task && !held.packet && !held.roleDispatch && held.attempt===1 && !held.repairs.length){
    const allowed=await captureTeamworkConsent(runId,undefined,expected);
    const {taskArmed:_,...prior}=held;
    const project=binding.workdir?{workdir:binding.workdir,scope:await inspectTeamworkProject(binding.workdir,allowed)}:undefined;
    return publish(runId,held,{...prior,revision:held.revision+1,task:binding,...(project?{project}:{})},allowed);
  }
  if(held && !['blocked','cancelled','reviewed'].includes(held.phase)) throw new Error('TEAMWORK_ALREADY_ACTIVE');
  const allowed=await captureTeamworkConsent(runId,undefined,expected);
  const {inspectTeamworkInventory,rankTeamworkRoutes}=await import('./teamwork-routing.js');
  const inventory=await inspectTeamworkInventory();
  const next=newTeamwork(runId,randomUUID(),(held?.revision??0)+1,rankTeamworkRoutes(inventory),inventory.geminiStatus,binding);
  const project=binding?.workdir?{workdir:binding.workdir,scope:await inspectTeamworkProject(binding.workdir,allowed)}:undefined;
  return publish(runId,held,binding?{...next,...(project?{project}:{})}:{...next,taskArmed:true},allowed);
}
export async function cancelTeamwork(runId:string,id:string,revision:number):Promise<TeamworkState> {
  const held=selected(runId,id,revision);
  const owner=currentPrimeRecoveryCandidate();
  const cancelled=await publish(runId,held,cancelTeamworkState(held),()=>!!owner && currentAgentConversationId()===owner &&
    currentPrimeRecoveryCandidate()===owner && currentRunId(owner)===runId);
  const {cancelTeamworkCli}=await import('./provider-cli-app.js');
  cancelTeamworkCli({runId,workflowId:id});
  return cancelled;
}
export async function retryTeamworkDispatch(runId:string,id:string,revision:number,expected:TeamworkConsentEpoch):Promise<TeamworkState> {
  const held=selected(runId,id,revision);
  const next=retryTeamworkRole(held);
  const allowed=await captureTeamworkConsent(runId,undefined,expected);
  const role=held.roleDispatch!.role, route=currentRoleRoute(held,role);
  if (!route || (route.provider!=='codex' && route.provider!=='claude')) throw new Error('TEAMWORK_PROVIDER_UNAVAILABLE');
  if (held.roleDispatch?.noLaunch==='busy') {
    const {appProviderCliService}=await import('./provider-cli-app.js');
    if(appProviderCliService().isBusy(route.provider)) throw new Error('PROVIDER_CLI_BUSY');
  }
  return publish(runId,held,next,allowed);
}
export async function registerTeamworkPacket(runId:string,id:string,revision:number,raw:TeamworkPacketRequest,stillOwner:()=>boolean) {
  const held=selected(runId,id,revision);
  if(!stillOwner() || held.phase!=='builder')throw new Error('TEAMWORK_BUILDER_STAGE_REQUIRED');
  const allowed=await captureTeamworkConsent(runId);
  if ((raw.cmd!==undefined)!==(getConfig().unsandboxedProgramsEnabled===true))
    throw new Error('TEAMWORK_ROUTE_MISMATCH: register cmd for opted-in host execution, or script for contained execution.');
  const packet=await inspectTeamworkPacket(raw,()=>allowed() && stillOwner());
  if(!stillOwner())throw new Error('TEAMWORK_EXACT_PRIME_REQUIRED');
  selected(runId,id,revision);
  return publish(runId,held,registerPacket(held,packet),()=>allowed() && stillOwner());
}
export async function admitTeamworkTest(runId:string,held:TeamworkState,allowed?:()=>boolean){
  selected(runId,held.id,held.revision);
  return publish(runId,held,beginTest(held),allowed ?? await captureTeamworkConsent(runId));
}
export async function recordTeamworkTest(runId:string,held:TeamworkState,receipt:TeamworkTestReceipt,allowed?:()=>boolean){
  selected(runId,held.id,held.revision);
  await publish(runId,held,finishTest(held,{...receipt,...(held.task?{taskDigest:held.task.digest}:{})}),allowed ?? await captureTeamworkConsent(runId));
}
export async function blockTeamworkTest(runId:string,held:TeamworkState,reason:'denied'|'unknown',allowed?:()=>boolean){
  selected(runId,held.id,held.revision);
  await publish(runId,held,failTest(held,reason),allowed ?? await captureTeamworkConsent(runId));
}
export async function importTeamworkReview(runId:string,id:string,revision:number,input:TeamworkReviewInput,expected:TeamworkConsentEpoch) {
  const v=teamworkReviewRequest.parse(input);
  const held=selected(runId,id,revision),p=held.packet;
  if(!p || held.phase!==v.role || v.candidateDigest!==p.digest || held.pending || held.test?.exitCode!==0) throw new Error('TEAMWORK_REVIEW_NOT_CURRENT');
  const allowed=await captureTeamworkConsent(runId,undefined,expected);
  const current=await inspectPinnedTeamworkFiles(p,allowed).catch(()=>null);
  selected(runId,id,revision);
  if(!current||p.scope!==current.scope||p.digest!==current.digest){
    await publish(runId,held,repairTeamwork(held),allowed);
    throw new Error('TEAMWORK_PACKET_CHANGED: prior reviews do not apply. Register the revised packet before testing again.');
  }
  return publish(runId,held,importReview(held,{role:v.role,verdict:v.verdict,candidateDigest:v.candidateDigest,
    reviewDigest:sha(v.review),source:'user-imported'},v.review),allowed);
}
