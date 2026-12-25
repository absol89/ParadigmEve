import { z } from 'zod';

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
    !/(?:^|\/)(?:credentials|secrets?|tokens?|node_modules)(?:\/|\.|$)/i.test(v))).min(1).max(48),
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
  mode:z.enum(['contained','unsandboxed']).optional(), commandDigest:digest.optional(), launchDigest:digest.optional()
}).strict().refine(v=>v.mode==='unsandboxed' ? !!v.commandDigest && !!v.launchDigest : !v.commandDigest && !v.launchDigest);
export const teamworkReviewRequest = z.object({
  role:z.enum(['integration','system']), candidateDigest:digest, verdict:z.enum(['pass','repair']), review:z.string().trim().min(1).max(8000)
}).strict();
const vote = z.object({ role:z.enum(['integration','system']), candidateDigest:digest, verdict:z.enum(['pass','repair']), reviewDigest:digest, source:z.literal('user-imported') }).strict();
const repair = z.object({ attempt:z.number().int().min(1).max(3),digest,scope:digest,
  reason:z.enum(['packet-changed','test-failed','review-request']),test:receiptSchema.nullable(),review:vote.nullable() }).strict();
const roster = z.object({ builder:z.literal('selected-eve-chat-or-external-handoff'),integration:z.literal('external-neon-review'),system:z.literal('external-opus-review') }).strict();
const state = z.object({
  version:z.literal(1), id:token, runId:token, revision:positive, attempt:z.number().int().min(1).max(3),
  phase:z.enum(['builder','integration','system','reviewed','blocked','cancelled']),
  roster, repairs:z.array(repair).max(3), packet:packetSchema.nullable(), pending:z.boolean(), test:receiptSchema.nullable(), integration:vote.nullable(), final:vote.nullable(),
  blocker:z.enum(['denied','unknown','repair-limit','generation-changed','invalid-evidence']).nullable()
}).strict();
export type TeamworkPacketRequest = z.infer<typeof teamworkPacketRequest>;
export type TeamworkState = z.infer<typeof state>;
export type TeamworkPacket = z.infer<typeof packetSchema>;
export type TeamworkTestReceipt = z.infer<typeof receiptSchema>;
export type TeamworkReview = z.infer<typeof vote>;
export type TeamworkReviewInput = z.infer<typeof teamworkReviewRequest>;

function refuse(): never { throw new Error('TEAMWORK_EVIDENCE_OR_STAGE_MISMATCH'); }
export function newTeamwork(runId:string, id:string, revision=1): TeamworkState {
  return state.parse({version:1, runId,id,revision,attempt:1,phase:'builder',roster:{builder:'selected-eve-chat-or-external-handoff',
    integration:'external-neon-review',system:'external-opus-review'},repairs:[],packet:null,pending:false,test:null,integration:null,final:null,blocker:null});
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
function verifiedVotes(s:TeamworkState): boolean {
  const match=(v:TeamworkReview|null,role:'integration'|'system')=>!v ||
    (v.role===role && v.candidateDigest===s.packet?.digest);
  return match(s.integration,'integration') && match(s.final,'system') &&
    (!s.test || matchingReceipt(s.packet,s.test)) &&
    (!s.integration || s.test?.exitCode===0) &&
    (!s.final || (s.integration?.verdict==='pass' && s.integration.reviewDigest!==s.final.reviewDigest));
}
export function restoreTeamwork(raw:unknown,runId:string):TeamworkState|undefined {
  const parsed=state.safeParse(raw); if(!parsed.success) return undefined;
  const s=parsed.data;
  if(s.repairs.some((r,i)=>r.attempt!==i+1 || r.attempt>s.attempt ||
      (r.test && (r.test.digest!==r.digest || r.test.scope!==r.scope)) ||
      (r.reason==='test-failed' && (!r.test||r.test.exitCode===0)) ||
      (r.reason==='review-request' && (!r.review||r.review.verdict!=='repair'||r.review.candidateDigest!==r.digest)) ||
      (r.reason!=='review-request' && r.review!==null)) ||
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
export function registerPacket(s:TeamworkState,p:TeamworkPacket):TeamworkState {
  if(!packetSchema.safeParse(p).success || s.phase!=='builder' || s.pending) return refuse();
  return change(s,{packet:p,phase:'integration'});
}
export function beginTest(s:TeamworkState):TeamworkState {
  if(!s.packet||s.phase!=='integration'||s.pending||s.test) return refuse();
  return change(s,{pending:true});
}
export function failTest(s:TeamworkState,blocker:'denied'|'unknown'):TeamworkState {
  if(s.phase!=='integration'||!s.pending) return refuse();
  return change(s,{phase:'blocked',blocker,pending:false});
}
export function repairTeamwork(s:TeamworkState,review:TeamworkReview|null=null):TeamworkState {
  if(!['system','integration','reviewed'].includes(s.phase)||s.pending||!s.packet)return refuse();
  const reason=review?'review-request':s.test && s.test.exitCode!==0?'test-failed':'packet-changed';
  const repairs:TeamworkState['repairs']=[...s.repairs,{attempt:s.attempt,digest:s.packet.digest,
    scope:s.packet.scope,reason,test:s.test,review}];
  if(s.attempt>=3)return change(s,{phase:'blocked',blocker:'repair-limit',repairs});
  return change(s,{phase:'builder',attempt:s.attempt+1,packet:null,test:null,integration:null,final:null,blocker:null,repairs});
}
export function finishTest(s:TeamworkState,receipt:TeamworkTestReceipt):TeamworkState {
  if(!receiptSchema.safeParse(receipt).success || !s.pending || s.phase!=='integration' ||
    !matchingReceipt(s.packet,receipt) || s.test) return refuse();
  const next=change(s,{pending:false,test:receipt});
  if(receipt.exitCode===0)return next;
  return {...repairTeamwork(next),revision:next.revision};
}
export function importReview(s:TeamworkState,v:TeamworkReview):TeamworkState {
  if(!vote.safeParse(v).success || v.role!==s.phase || v.candidateDigest!==s.packet?.digest || s.pending || s.test?.exitCode!==0 ||
    (v.role==='system'&&(s.integration?.verdict!=='pass'||s.integration.reviewDigest===v.reviewDigest))) return refuse();
  if(v.verdict==='repair')return repairTeamwork(s,v);
  return v.role==='integration'?change(s,{phase:'system',integration:v}):change(s,{phase:'reviewed',final:v});
}
export function cancelTeamworkState(s:TeamworkState):TeamworkState {
  if(s.phase==='cancelled')return refuse();
  return change(s,{phase:'cancelled',pending:false,blocker:null});
}
