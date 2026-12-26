import { z } from 'zod';
import { PROVIDER_CLI_EFFORTS } from './agent-backends.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const token = z.string().uuid();
export const teamworkConsentEpoch = z.object({ globalGeneration: token.nullable(), chatGeneration: token.nullable() }).strict();
export type TeamworkConsentEpoch = z.infer<typeof teamworkConsentEpoch>;
const positive = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const segment = /^[a-z0-9_][a-z0-9_. -]{0,119}$/i;
function validSegments(value: string) {
  return value.split('/').every(part => segment.test(part) && !/[. ]$/.test(part) &&
    !/^(?:aux|prn|con|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}
const fileFields = {
  workdir: z.string().max(500).refine(v => v.startsWith('/') && validSegments(v.slice(1))),
  inputs: z.array(z.string().max(179).refine(v => validSegments(v) &&
    !/(?:^|\/)(?:credentials|secrets?|tokens?|node_modules)(?:\/|\.|$)/i.test(v))).min(1).max(100),
  script: z.string().max(179).regex(/\.(?:[cm]?js)$/i).optional()
};
function validPacket(v:{workdir:string;inputs:string[];script?:string}, host:boolean) {
  return host === (v.script === undefined) && new Set(v.inputs.map(p=>p.toLowerCase())).size===v.inputs.length &&
    (host || (v.workdir.slice(1).includes('/') && v.inputs.includes(v.script!) && v.inputs.every(p=>/\.(?:[cm]?js|json|ts|txt|md)$/i.test(p))));
}
export const teamworkPacketRequest = z.object({...fileFields,
  cmd:z.string().min(1).max(6000).refine(v=>!!v.trim() && !v.includes('\0')).optional()
}).strict().refine(v=>validPacket(v,v.cmd!==undefined));
const packetSchema = z.object({...fileFields,hostCommandDigest:digest.optional(),scope:digest,digest}).strict()
  .refine(v=>validPacket(v,v.hostCommandDigest!==undefined));
const receiptSchema = z.object({ id:token, scope:digest, digest, exitCode:z.number().int(), approval:z.enum(['run-once','auto-approved']), at:positive,
  mode:z.enum(['contained','unsandboxed']).optional(), commandDigest:digest.optional(), launchDigest:digest.optional(), taskDigest:digest.optional()
}).strict().refine(v=>v.mode==='unsandboxed' ? !!v.commandDigest && !!v.launchDigest : !v.commandDigest && !v.launchDigest);
export const teamworkReviewRequest = z.object({
  role:z.enum(['integration','system']), candidateDigest:digest, verdict:z.enum(['pass','repair']), review:z.string().trim().min(1).max(8000)
}).strict();
const voteFields={role:z.enum(['integration','system']),candidateDigest:digest,verdict:z.enum(['pass','repair']),reviewDigest:digest};
const cliReviewReceipt=z.object({workflowId:token,attempt:z.number().int().min(1).max(3),provider:z.enum(['codex','claude']),runReference:token,
  sessionId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{7,79}$/),model:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),scope:digest,testReceiptId:token,
  taskDigest:digest.optional(),requestedEffort:z.enum(PROVIDER_CLI_EFFORTS).optional(),
  observedEfforts:z.array(z.enum(PROVIDER_CLI_EFFORTS)).optional(),effortVerified:z.boolean().nullable().optional()}).strict();
const vote=z.discriminatedUnion('source',[
  z.object({...voteFields,source:z.literal('user-imported')}).strict(),
  z.object({...voteFields,source:z.literal('provider-cli'),receipt:cliReviewReceipt}).strict()
]);
const repair = z.object({ attempt:z.number().int().min(1).max(3),digest,scope:digest,
  reason:z.enum(['packet-changed','test-failed','review-request']),test:receiptSchema.nullable(),review:vote.nullable(),
  workdir:fileFields.workdir.optional(), inputs:fileFields.inputs.optional(),script:fileFields.script,hostCommandDigest:digest.optional(),
  findings:z.string().trim().min(1).max(8000).optional() }).strict();
export const teamworkTaskContext=z.object({turnId:z.string().min(1).max(200),brief:z.string().min(1).max(96000),
  workdir:fileFields.workdir.optional()}).strict();
export type TeamworkTaskContext=z.infer<typeof teamworkTaskContext>;
export const teamworkTaskMaterial=(task:TeamworkTaskContext)=>JSON.stringify([task.turnId,task.brief,task.workdir??null]);
const taskContext=teamworkTaskContext.extend({digest});
const project=z.object({workdir:fileFields.workdir,scope:digest.optional()}).strict();
const roster = z.object({ builder:z.literal('selected-eve-chat-or-external-handoff'),integration:z.literal('external-neon-review'),system:z.literal('external-opus-review') }).strict();
export const teamworkRole = z.enum(['builder','integration','system']);
export type TeamworkRole = z.infer<typeof teamworkRole>;
const route = z.discriminatedUnion('provider', [
  z.object({ provider:z.literal('unavailable'), model:z.null() }).strict(),
  z.object({provider:z.literal('antigravity'),model:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),projectWrite:z.literal(true).optional()}).strict(),
  ...(['codex','claude'] as const).map(provider =>
    z.object({ provider:z.literal(provider), model:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),reasoningEffort:z.enum(PROVIDER_CLI_EFFORTS).optional() }).strict())
]);
const routes = z.object({builder:route,integration:route,system:route}).strict().refine(r=>
  ![r.integration,r.system].some(x=>x.provider==='antigravity' && x.projectWrite));
export type TeamworkRoleRoutes = z.infer<typeof routes>;
const roleDispatch = z.object({role:teamworkRole,attempt:z.number().int().min(1).max(3),
  state:z.enum(['reserved','launched','blocked']),reference:z.string().max(80).optional(),
  findingCheck:z.literal(true).optional(),
  noLaunch:z.enum(['busy','denied']).optional(),reviewReceiptUnavailable:z.literal(true).optional()}).strict().refine(d=>
  (!d.noLaunch || d.state==='blocked') && (!d.reviewReceiptUnavailable || (d.state==='launched' && d.role!=='builder')));
const findingCheck=z.object({attempt:z.number().int().min(1).max(3),vote:vote,findings:z.string().trim().min(1).max(8000),
  disposition:z.enum(['confirmed','dissent','needs-human','owner-confirmed','owner-overruled','candidate-changed']).optional(),
  evidence:z.string().max(8000).optional(),adjudicator:vote.optional()}).strict();
const state = z.object({
  version:z.literal(1), id:token, runId:token, revision:positive, attempt:z.number().int().min(1).max(3),
  phase:z.enum(['builder','integration','system','reviewed','blocked','cancelled']),
  roster:roster.optional(), roleRoutes:routes.optional(), geminiRouteStatus:z.enum(['ready','oauth-external-only','not-enabled','no-model','not-authenticated','unavailable']).optional(), roleDispatch:roleDispatch.optional(), repairs:z.array(repair).max(3), packet:packetSchema.nullable(), pending:z.boolean(), test:receiptSchema.nullable(), integration:vote.nullable(), final:vote.nullable(),
  task:taskContext.optional(),taskArmed:z.literal(true).optional(), project:project.optional(), findingChecks:z.array(findingCheck).max(6).optional(),
  blocker:z.enum(['denied','unknown','repair-limit','generation-changed','invalid-evidence']).nullable()
}).strict();
export type TeamworkPacketRequest = z.infer<typeof teamworkPacketRequest>;
export type TeamworkState = z.infer<typeof state>;
export type TeamworkPacket = z.infer<typeof packetSchema>;
export type TeamworkTestReceipt = z.infer<typeof receiptSchema>;
export type TeamworkReview = z.infer<typeof vote>;
export type TeamworkReviewInput = z.infer<typeof teamworkReviewRequest>;

function refuse(): never { throw new Error('TEAMWORK_EVIDENCE_OR_STAGE_MISMATCH'); }
export function newTeamwork(runId:string, id:string, revision=1, roleRoutes?:TeamworkRoleRoutes,geminiRouteStatus?:TeamworkState['geminiRouteStatus'],task?:TeamworkState['task']): TeamworkState {
  return state.parse({version:1, runId,id,revision,...(roleRoutes?{roleRoutes,geminiRouteStatus}:{roster:{builder:'selected-eve-chat-or-external-handoff',
    integration:'external-neon-review',system:'external-opus-review'}}),attempt:1,phase:'builder',repairs:[],packet:null,pending:false,test:null,integration:null,final:null,blocker:null,
    ...(task?{task,...(task.workdir?{project:{workdir:task.workdir}}:{})}:{})});
}
function change(current:TeamworkState, updates: Partial<TeamworkState>): TeamworkState {
  return {...current,...updates,revision:current.revision+1};
}
export function stopForChangedGeneration(s:TeamworkState, _newRunId:string): TeamworkState {
  if(s.phase==='reviewed'||s.phase==='cancelled'||(s.phase==='blocked'&&s.blocker==='generation-changed'))return s;
  return change(s,{phase:'blocked',pending:false,blocker:'generation-changed'});
}
function matchingReceipt(p:TeamworkPacket|null,r:TeamworkTestReceipt) {
  return !!p && r.digest===p.digest && r.scope===p.scope && (p.hostCommandDigest!==undefined ?
    r.mode==='unsandboxed' && p.hostCommandDigest===r.commandDigest : r.mode!=='unsandboxed');
}
function validEffortReceipt(p:z.infer<typeof cliReviewReceipt>):boolean{
  const observed=p.observedEfforts??[];
  return p.requestedEffort
    ? observed.length===0 ? p.effortVerified!==true && p.effortVerified!==false :
      observed.length===1 && observed[0]===p.requestedEffort && p.effortVerified===true
    : p.effortVerified!==true && p.effortVerified!==false;
}
function validProviderVote(s:TeamworkState,v:TeamworkReview,attempt:number,receipt:TeamworkTestReceipt|null): boolean {
  if(v.source==='user-imported')return true;
  const p=v.receipt,route=s.roleRoutes?.[v.role];
  return !!receipt && receipt.exitCode===0 && p.workflowId===s.id && p.attempt===attempt &&
    p.scope===receipt.scope && p.testReceiptId===receipt.id && v.candidateDigest===receipt.digest && p.taskDigest===s.task?.digest &&
    route?.provider===p.provider && route.model===p.model && route.reasoningEffort===p.requestedEffort && validEffortReceipt(p);
}
function differentProviderRuns(a:TeamworkReview|null,b:TeamworkReview):boolean {
  return a?.source!=='provider-cli' || b.source!=='provider-cli' ||
    (a.receipt.runReference!==b.receipt.runReference && (a.receipt.provider!==b.receipt.provider || a.receipt.sessionId!==b.receipt.sessionId));
}
function verifiedVotes(s:TeamworkState): boolean {
  const match=(v:TeamworkReview|null,role:'integration'|'system')=>!v ||
    (v.role===role && v.candidateDigest===s.packet?.digest && validProviderVote(s,v,s.attempt,s.test));
  return match(s.integration,'integration') && match(s.final,'system') &&
    (!s.test || matchingReceipt(s.packet,s.test) && s.test.taskDigest===s.task?.digest) &&
    (!s.integration || s.test?.exitCode===0) &&
    (!s.final || (s.integration?.verdict==='pass' && s.integration.reviewDigest!==s.final.reviewDigest && differentProviderRuns(s.integration,s.final)));
}
function independentFindingRoute(s:Pick<TeamworkState,'roleRoutes'>,reviewer:'codex'|'claude'){
  return [s.roleRoutes?.builder,s.roleRoutes?.integration,s.roleRoutes?.system].find(r=>
    r && (r.provider==='codex'||r.provider==='claude') && r.provider!==reviewer);
}
function verifiedFindings(s:TeamworkState):boolean {
  const history=s.findingChecks??[], identities=new Set<string>();
  for(const [i,f] of history.entries()){
    const receipt=f.attempt===s.attempt?s.test:s.repairs.find(r=>r.attempt===f.attempt)?.test;
    const unresolved=!f.disposition||f.disposition==='dissent'||f.disposition==='needs-human';
    const prior=s.repairs.find(r=>r.attempt===f.attempt);
    if(f.vote.source!=='provider-cli'||f.vote.verdict!=='repair'||!receipt||receipt.exitCode!==0 ||
      f.attempt>s.attempt||!validProviderVote(s,f.vote,f.attempt,receipt)||
      !differentProviderRuns(f.vote,f.adjudicator??f.vote) && !!f.adjudicator ||
      (unresolved && !['cancelled','blocked'].includes(s.phase) &&
        (i!==history.length-1||f.attempt!==s.attempt||f.vote.role!==s.phase||f.vote.candidateDigest!==s.packet?.digest)))return false;
    const k=f.attempt+':'+f.vote.role;
    if(identities.has(k))return false;
    identities.add(k);
    if(f.adjudicator){
      const a=f.adjudicator, route=independentFindingRoute(s,f.vote.receipt.provider);
      if(a.source!=='provider-cli'||!route||route.provider!==a.receipt.provider||route.model!==a.receipt.model||
        route.reasoningEffort!==a.receipt.requestedEffort || !validEffortReceipt(a.receipt) || a.role!==f.vote.role ||
        a.candidateDigest!==f.vote.candidateDigest||a.receipt.workflowId!==s.id||a.receipt.attempt!==f.attempt||
        a.receipt.scope!==receipt.scope||a.receipt.testReceiptId!==receipt.id||a.receipt.taskDigest!==s.task?.digest)return false;
      if(f.disposition==='confirmed' && (a.verdict!=='repair'||prior?.review?.reviewDigest!==f.vote.reviewDigest))return false;
      if((f.disposition==='dissent'||f.disposition==='needs-human') && a.verdict!=='pass')return false;
    }else if(['confirmed','dissent','needs-human'].includes(f.disposition??''))return false;
  }
  return true;
}
export function restoreTeamwork(raw:unknown,runId:string,hashTask?:(material:string)=>string):TeamworkState|undefined {
  const parsed=state.safeParse(raw); if(!parsed.success) return undefined;
  const s=parsed.data;
  if(s.task && hashTask && hashTask(teamworkTaskMaterial(s.task))!==s.task.digest)return undefined;
  if(s.taskArmed && (s.task || s.packet || s.roleDispatch || s.attempt!==1 || s.repairs.length || !['builder','blocked','cancelled'].includes(s.phase)))return undefined;
  if((s.project && s.packet && (s.project.workdir!==s.packet.workdir || (s.project.scope!==undefined && s.project.scope!==s.packet.scope))) ||
      (s.task?.workdir && s.project?.workdir!==s.task.workdir) || !verifiedFindings(s)) return undefined;
  if((!!s.roster===!!s.roleRoutes) || (s.roleDispatch && (!s.roleRoutes || s.roleDispatch.attempt>s.attempt ||
    (s.roleDispatch.state==='launched')!==!!s.roleDispatch.reference || s.roleRoutes[s.roleDispatch.role].provider==='unavailable' ||
    ((s.roleDispatch.noLaunch || s.roleDispatch.reviewReceiptUnavailable) && !s.roleDispatch.findingCheck && s.roleRoutes[s.roleDispatch.role].provider==='antigravity'))) || s.repairs.some((r,i)=>r.attempt!==i+1 || r.attempt>s.attempt ||
      (r.test && (r.test.digest!==r.digest || r.test.scope!==r.scope)) ||
      (r.reason==='test-failed' && (!r.test||r.test.exitCode===0)) ||
      (r.reason==='review-request' && (!r.review||r.review.verdict!=='repair'||r.review.candidateDigest!==r.digest || !validProviderVote(s,r.review,r.attempt,r.test))) ||
      (r.reason!=='review-request' && (r.review!==null || r.findings!==undefined))) ||
    !verifiedVotes(s) || (s.blocker!==null)!==(s.phase==='blocked') ||
    (s.pending && (s.phase!=='integration'||!s.packet||s.test)) ||
    (s.phase==='builder' && (s.pending||s.packet||s.test||s.integration||s.final)) ||
    (['integration','system','reviewed'].includes(s.phase)&&!s.packet) ||
    (s.phase==='integration'&&(s.integration||s.final)) ||
    (s.phase==='system'&&(s.integration?.verdict!=='pass'||s.final)) ||
    (s.phase==='reviewed'&&s.final?.verdict!=='pass')) return undefined;
  if(s.runId!==runId) return stopForChangedGeneration(s,runId);
  return s.pending ? change(s,{phase:'blocked',pending:false,blocker:'unknown'}) : s;
}
export function currentFinding(s:Pick<TeamworkState,'attempt'|'phase'|'findingChecks'>){
  const f=s.findingChecks?.at(-1);
  return f && f.attempt===s.attempt && f.vote.role===s.phase && !['confirmed','owner-confirmed','owner-overruled','candidate-changed'].includes(f.disposition??'') ? f : undefined;
}
export function currentRoleRoute(s:Pick<TeamworkState,'attempt'|'phase'|'findingChecks'|'roleRoutes'>,role:TeamworkRole) {
  const finding=currentFinding(s);
  if(!finding)return s.roleRoutes?.[role];
  if(finding.disposition || finding.vote.source!=='provider-cli')return undefined;
  return independentFindingRoute(s,finding.vote.receipt.provider);
}
export function reserveTeamworkRole(s:TeamworkState):TeamworkState {
  const role = teamworkRole.parse(s.phase);
  if(s.taskArmed)throw Error('TEAMWORK_USER_TASK_REQUIRED: send the intended task from the owning human chat.');
  const finding=currentFinding(s), route=currentRoleRoute(s,role);
  if (!route || route.provider==='unavailable') throw new Error('TEAMWORK_PROVIDER_UNAVAILABLE');
  if (s.pending ||
      (role!=='builder' && (!s.packet || s.test?.exitCode!==0)) ||
      (s.roleDispatch?.role===role && s.roleDispatch.attempt===s.attempt && (!finding || s.roleDispatch.findingCheck))) return refuse();
  return change(s,{roleDispatch:{role,attempt:s.attempt,state:'reserved',...(finding?{findingCheck:true}:{})}});
}
export function recordTeamworkRole(s:TeamworkState, reference:string|null,noLaunch?:'busy'|'denied'):TeamworkState {
  const d=s.roleDispatch;
  if (!d || d.state!=='reserved' || d.role!==s.phase || d.attempt!==s.attempt || (reference && noLaunch)) return refuse();
  return change(s,{roleDispatch:roleDispatch.parse({...d,state:reference?'launched':'blocked',...(reference?{reference}:{}),...(noLaunch?{noLaunch}:{})})});
}
export function retryTeamworkRole(s:TeamworkState):TeamworkState {
  const d=s.roleDispatch,route=d && currentRoleRoute(s,d.role);
  if(!d || d.state!=='blocked' || !d.noLaunch || d.role!==s.phase || d.attempt!==s.attempt || s.pending ||
    (route?.provider!=='codex' && route?.provider!=='claude'))return refuse();
  return change(s,{roleDispatch:undefined});
}
export function requireManualTeamworkReview(s:TeamworkState):TeamworkState {
  const d=s.roleDispatch;
  if(!d || d.state!=='launched' || d.role==='builder' || d.role!==s.phase || d.attempt!==s.attempt || d.reviewReceiptUnavailable)return refuse();
  return change(s,{roleDispatch:{...d,reviewReceiptUnavailable:true}});
}
export function registerPacket(s:TeamworkState,p:TeamworkPacket):TeamworkState {
  if(!packetSchema.safeParse(p).success || s.phase!=='builder' || s.pending || s.taskArmed ||
      (s.project && (s.project.workdir!==p.workdir || (s.project.scope!==undefined && s.project.scope!==p.scope)))) return refuse();
  const prior=s.repairs.at(-1);
  if(prior?.inputs && (!prior.inputs.every(input=>p.inputs.includes(input)) || prior.script!==p.script || prior.hostCommandDigest!==p.hostCommandDigest))
    throw Error('TEAMWORK_TEST_SCOPE_CHANGED: narrowing declared inputs or replacing the test requires a new owner-authorized workflow.');
  return change(s,{packet:p,phase:'integration',project:{workdir:p.workdir,scope:p.scope}});
}
export function beginTest(s:TeamworkState):TeamworkState {
  if(!s.packet||s.phase!=='integration'||s.pending||s.test) return refuse();
  return change(s,{pending:true});
}
export function failTest(s:TeamworkState,blocker:'denied'|'unknown'):TeamworkState {
  if(s.phase!=='integration'||!s.pending) return refuse();
  return change(s,{phase:'blocked',blocker,pending:false});
}
export function repairTeamwork(s:TeamworkState,review:TeamworkReview|null=null,findings?:string):TeamworkState {
  if(!['system','integration','reviewed'].includes(s.phase)||s.pending||!s.packet)return refuse();
  const reason=review?'review-request':s.test && s.test.exitCode!==0?'test-failed':'packet-changed';
  const repairs:TeamworkState['repairs']=[...s.repairs,{attempt:s.attempt,digest:s.packet.digest,
    scope:s.packet.scope,reason,test:s.test,review,workdir:s.packet.workdir,inputs:s.packet.inputs,
    ...(s.packet.script?{script:s.packet.script}:{hostCommandDigest:s.packet.hostCommandDigest}),
    ...(review?.verdict==='repair' && findings?.trim() ? {findings:findings.trim().slice(0,8000)} : {})}];
  const pending=currentFinding(s);
  const findingChecks=pending?s.findingChecks!.map(f=>f===pending?{...f,disposition:'candidate-changed' as const}:f):s.findingChecks;
  if(s.attempt>=3)return change(s,{phase:'blocked',blocker:'repair-limit',repairs,findingChecks});
  return change(s,{phase:'builder',attempt:s.attempt+1,packet:null,test:null,integration:null,final:null,blocker:null,repairs,findingChecks});
}
export function finishTest(s:TeamworkState,receipt:TeamworkTestReceipt):TeamworkState {
  if(!receiptSchema.safeParse(receipt).success || !s.pending || s.phase!=='integration' ||
    !matchingReceipt(s.packet,receipt) || receipt.taskDigest!==s.task?.digest || s.test) return refuse();
  const next=change(s,{pending:false,test:receipt});
  if(receipt.exitCode===0)return next;
  return {...repairTeamwork(next),revision:next.revision};
}
export function importReview(s:TeamworkState,v:TeamworkReview,findings?:string):TeamworkState {
  if(!vote.safeParse(v).success || s.repairs.some(r=>r.review && !differentProviderRuns(r.review,v)) || v.role!==s.phase || v.candidateDigest!==s.packet?.digest || s.pending || s.test?.exitCode!==0 ||
    !validProviderVote(s,v,s.attempt,s.test) || (v.source==='provider-cli' && (s.roleDispatch?.state!=='launched' || s.roleDispatch.reference!==v.receipt.runReference ||
      s.roleDispatch.role!==v.role || s.roleDispatch.attempt!==s.attempt || s.roleDispatch.reviewReceiptUnavailable)) ||
    (v.role==='system'&&(s.integration?.verdict!=='pass'||s.integration.reviewDigest===v.reviewDigest || !differentProviderRuns(s.integration,v)))) return refuse();
  const pending=currentFinding(s);
  if(pending){
    if(v.source!=='user-imported')return refuse();
    s={...s,findingChecks:s.findingChecks!.map(f=>f===pending?{...f,disposition:v.verdict==='repair'?'owner-confirmed':'owner-overruled',
      evidence:findings?.slice(0,8000)}:f)};
  }
  if(v.verdict==='repair' && v.source==='provider-cli'){
    if(!findings?.trim() || (s.findingChecks?.length??0)>=6)return refuse();
    return change(s,{findingChecks:[...(s.findingChecks??[]),{attempt:s.attempt,vote:v,findings:findings.trim().slice(0,8000)}]});
  }
  if(v.verdict==='repair')return repairTeamwork(s,v,findings);
  return v.role==='integration'?change(s,{phase:'system',integration:v}):change(s,{phase:'reviewed',final:v});
}
export function adjudicateFinding(s:TeamworkState,v:TeamworkReview,disposition:'confirmed'|'dissent'|'needs-human',evidence:string):TeamworkState {
  const f=currentFinding(s), d=s.roleDispatch, route=currentRoleRoute(s,teamworkRole.parse(s.phase));
  if(!f || f.disposition || f.vote.source!=='provider-cli' || v.source!=='provider-cli' || !evidence.trim() ||
      !d?.findingCheck || d.state!=='launched' || d.reference!==v.receipt.runReference ||
      !vote.safeParse(v).success || v.role!==s.phase || v.candidateDigest!==s.packet?.digest || s.test?.exitCode!==0 ||
      v.receipt.workflowId!==s.id || v.receipt.scope!==s.packet.scope || v.receipt.testReceiptId!==s.test.id || v.receipt.attempt!==s.attempt || v.receipt.taskDigest!==s.task?.digest ||
      route?.provider!==v.receipt.provider || !('reasoningEffort' in route || route.provider==='codex' || route.provider==='claude') ||
      route.model!==v.receipt.model || route.reasoningEffort!==v.receipt.requestedEffort || !validEffortReceipt(v.receipt) || f.vote.receipt.provider===v.receipt.provider ||
      !differentProviderRuns(f.vote,v) || (disposition==='confirmed')!==(v.verdict==='repair')) return refuse();
  const next={...s,findingChecks:s.findingChecks!.map(x=>x===f?{...x,disposition,evidence:evidence.trim().slice(0,8000),adjudicator:v}:x)};
  return disposition==='confirmed'?repairTeamwork(next,f.vote,f.findings):change(next,{});
}
export function cancelTeamworkState(s:TeamworkState):TeamworkState {
  if(s.phase==='cancelled')return refuse();
  return change(s,{phase:'cancelled',pending:false,blocker:null});
}
