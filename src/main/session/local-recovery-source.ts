import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { planRecordSchema } from '../../shared/plans.js';
import { getConfig } from '../config.js';
import { readRecoveryPlanCandidate } from '../durable.js';
import { cachedRecoveryInputMetadata } from './input.js';
import { currentRecoveryIndex, currentLocalRecoveryOwner, sessionsRoot } from './store.js';
import { buildLocalRecoveryPreview, buildLocalOnlyRecoveryPreview, type LocalRecoveryScope, type LocalOnlyRecoveryScope, type LocalRecoveryEvidence, type RecoveryPreviewSelection } from './local-recovery-packet.js';

export interface LocalRecoveryHostBinding extends LocalRecoveryScope { provider: string; generation: string }
type HostState = { current: LocalRecoveryHostBinding; recorded: LocalRecoveryHostBinding | null };
type Authority = () => HostState | Promise<HostState>;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const binding = (b: unknown) => validBinding(b) ? JSON.stringify([b.sessionId,b.conversationId,b.projectId,b.accountBinding,b.provider,b.generation]) : null;
const id = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255}$/;
const valid = (v:unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const obj = (v:unknown): v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const validId = (v:unknown): v is string => typeof v === 'string' && id.test(v);
function validBinding(b: unknown): b is LocalRecoveryHostBinding {
  return obj(b) && typeof b.sessionId === 'string' && /^[0-9a-z-]{8,64}$/i.test(b.sessionId) &&
    validId(b.conversationId) && validId(b.accountBinding) && validId(b.provider) &&
    ['chatgpt','ollama','llamacpp','openrouter','copilot','gemini'].includes(b.provider) && validId(b.generation) &&
    (b.projectId === null || validId(b.projectId)) &&
    ['sessionId','conversationId','projectId','accountBinding','provider','generation'].every(key => Object.hasOwn(b,key));
}
const missing = (e:unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

async function durableOwner(sessionId: string): Promise<unknown> {
  const root=sessionsRoot(), dir=path.join(root,sessionId);
  if (!(await fs.lstat(root)).isDirectory() || !(await fs.lstat(dir)).isDirectory() ||
      await fs.realpath(dir)!==path.join(await fs.realpath(root),sessionId)) throw new Error('Invalid recording root');
  return JSON.parse((await readFile(path.join(dir,'meta.json'),128*1024)).text ?? 'null') as unknown;
}

async function readFile(file: string, limit: number, tail = false) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Invalid recording path');
  const fd = await fs.open(file,'r');
  try {
    const actual = await fd.stat();
    if (!actual.isFile() || actual.dev !== stat.dev || actual.ino !== stat.ino || actual.size !== stat.size) throw new Error('Recording changed');
    if (actual.size > limit && !tail) return { text: null, clipped: true };
    const n = Math.min(actual.size, limit);
    const buf = Buffer.alloc(n);
    let at = 0;
    while (at < n) {
      const {bytesRead} = await fd.read(buf, at, n-at, actual.size-n+at);
      if (!bytesRead) throw new Error('Short recording read');
      at += bytesRead;
    }
    const after = await fd.stat();
    if (after.size !== actual.size || after.mtimeMs !== actual.mtimeMs) throw new Error('Recording changed');
    const clipped = n !== actual.size, first = clipped ? buf.indexOf(10) : -1;
    return { text: new TextDecoder('utf-8',{fatal:true}).decode(clipped ? (first<0 ? buf.subarray(n) : buf.subarray(first+1)) : buf), clipped };
  } finally { await fd.close(); }
}

async function currentPlan(scope: LocalRecoveryEvidence['scope']): Promise<LocalRecoveryEvidence['plan']> {
  const raw = await readRecoveryPlanCandidate(scope.sessionId, scope.conversationId);
  if (raw === null) return null;
  const r = planRecordSchema.parse(raw);
  if (!r.revision || r.cancelledAt !== undefined || r.archivedAt !== null) return null;
  const item = r.items.find(i=>i.status === 'in_progress') ?? r.items.find(i=>i.status === 'todo');
  return { scope, planId:r.id, revision:r.revision, state:'active',
    next:item && item.status !== 'done' ? {itemId:item.id,status:item.status,text:item.text} : null };
}

export async function readLocalRecoveryPreview(host: Authority, selection: RecoveryPreviewSelection = {}) {
  const start = await host();
  if (!obj(start) || !validBinding(start.current)) throw new Error('No current recovery owner');
  const {sessionId,conversationId,projectId,accountBinding,provider} = start.current;
  const scope = {sessionId,conversationId,projectId,accountBinding};
  const ticket = binding(start.current), provenance = binding(start.recorded);
  return readBoundedPreview(scope, [ticket, provenance], provider === 'chatgpt' && !!provenance && provenance === ticket,
    selection, async () => {
      const end = await host();
      if (!obj(end) || !validBinding(end.current) || binding(end.current) !== ticket || binding(end.recorded) !== provenance)
        throw new Error('Recovery owner changed; preview again');
    }, (evidence, choices) => buildLocalRecoveryPreview(scope,evidence,choices));
}

/** Local, user-selected transcript preview. The exact durable session is an authority for
 * local viewing only; it is not an account proof, and cannot authorize a provider send. */
export async function readLocalOnlyRecoveryPreview(sessionId: string, selection: RecoveryPreviewSelection = {}) {
  if (!/^[0-9a-z-]{8,64}$/i.test(sessionId)) throw new Error('Invalid recovery session');
  const authority = async () => {
    const project = currentLocalRecoveryOwner(sessionId);
    const s = project ?? await durableOwner(sessionId);
    if (!obj(s) || s.id !== sessionId || !validId(s.conversationId) || s.provider || s.localOnly ||
        (s.projectId !== undefined && !validId(s.projectId)) ||
        !Array.isArray(s.chatIds) || s.chatIds.length>65536 || !s.chatIds.every(validId)) throw new Error('No current recovery owner');
    return { scope:{sessionId:s.id,conversationId:s.conversationId,projectId:s.projectId??null,accountBinding:null} satisfies LocalOnlyRecoveryScope,
      chatIds:s.chatIds };
  };
  const owner=await authority(), ticket=JSON.stringify(owner);
  const {scope}=owner;
  return readBoundedPreview(scope, ['local-only', ticket], owner.chatIds.length===1 && owner.chatIds[0]===scope.conversationId,
    selection, async () => {
      if (JSON.stringify(await authority())!==ticket) throw new Error('Recovery owner changed; preview again');
    }, (evidence,choices)=>buildLocalOnlyRecoveryPreview(scope,evidence,choices));
}

async function readBoundedPreview<P>(scope: LocalRecoveryEvidence['scope'], stampOwner: unknown, provenSingleChat: boolean,
  selection: RecoveryPreviewSelection, recheckOwner: () => Promise<void>,
  build: (evidence: LocalRecoveryEvidence, selection: RecoveryPreviewSelection) => P): Promise<P> {
  const {sessionId,conversationId,projectId}=scope;
  const recording = getConfig().sessions.record === true;
  const evidence: LocalRecoveryEvidence = {scope, messages:[], plan:null, outbox:[], coverage:{
    status:'partial',firstSeq:null,lastSeq:null, omittedBefore:false,omittedAfter:false,gaps:[],scanRevision:hash('none')}};
  const c = evidence.coverage;
  const finish = async (stamp:unknown, noteOnly=false) => {
    await recheckOwner();
    if (recording !== (getConfig().sessions.record === true)) throw new Error('Recovery owner changed; preview again');
    c.scanRevision = hash(JSON.stringify([stampOwner, stamp]));
    return build(evidence,noteOnly ? {note:selection.note} : selection);
  };
  if (!recording) { c.status = 'not-recorded'; return finish('recording-off',true); }
  if (!provenSingleChat) return finish('unverified-recorded-owner',true);
  const index = () => currentRecoveryIndex(sessionId,conversationId,projectId);
  const snapshot = index();
  if (!snapshot) return finish('unavailable-same-chat-index',true);
  const root = sessionsRoot(), dir = path.join(root,sessionId);
  const ledger = cachedRecoveryInputMetadata(sessionId,conversationId,projectId);
  const flags:string[] = [];
  const seqs:number[] = [];
  const fault = (label:string) => {flags.push(label); c.status='corrupt';};
  try {
    const meta = await durableOwner(sessionId);
    if (!obj(meta) || meta.id !== sessionId || meta.conversationId !== conversationId || (meta.projectId ?? null)!==projectId ||
        meta.provider || meta.localOnly || !Array.isArray(meta.chatIds) || meta.chatIds.length !==1 || meta.chatIds[0] !== conversationId) return finish('durable-binding-unavailable',true);
  } catch { c.status='corrupt'; return finish('unreadable-durable-binding',true); }
  try {
    const j = await readFile(path.join(dir,'events.jsonl'),256*1024,true); c.omittedBefore = j.clipped;
    const lines=(j.text ?? '').split('\n'); if (lines.length > 1025) c.omittedBefore=true;
    for (const line of lines.slice(-1025)) {
      if (!line) continue;
      try {
        const row:unknown = JSON.parse(line);
        if (!obj(row) || !valid(row.seq) || typeof row.kind !== 'string') throw new Error();
        seqs.push(row.seq);
        if(row.kind==='assistant_message'||row.kind==='user_message') flags.push('legacy-journal-content-omitted');
      } catch { fault('invalid-event'); }
    }
  } catch { fault('unreadable-journal'); }
  c.omittedBefore ||= snapshot.total > snapshot.rows.length;
  const shards=path.join(dir,'messages');
  let shardDirOk=false;
  try {shardDirOk=(await fs.lstat(shards)).isDirectory() && await fs.realpath(shards) === path.join(await fs.realpath(dir),'messages');}
  catch(e) { if (!missing(e)) fault('unreadable-shard-directory'); }
  for(const entry of snapshot.rows) {
    if (!shardDirOk) { fault('missing-shard-directory'); break; }
    try {
      const {text,clipped} = await readFile(path.join(shards,hash(entry.key)+'.json'),128*1024);
      if (clipped) {c.omittedAfter=true; flags.push('oversize-shard'); continue;}
      const r:unknown = JSON.parse(text!);
      if (!obj(r) || (r.kind!=='assistant_message' && r.kind!=='user_message') || typeof r.messageId!=='string' ||
          !id.test(r.messageId) || r.kind+'\0'+r.messageId!==entry.key || !valid(r.seq) || r.seq!==entry.seq ||
          (r.origin??r.seq)!==entry.origin || !valid(entry.origin) || entry.origin>r.seq || !obj(r.message) ||
          typeof r.message.text!=='string' || typeof r.message.truncated!=='boolean') throw new Error();
      if(r.provider || (r.agent && r.agent!=='prime') || (r.conversationId && r.conversationId!==conversationId)) {flags.push('unproven-message-owner');continue;}
      const user = r.kind==='user_message';
      const delivery = typeof r.inputId==='string' && id.test(r.inputId) && (r.inputDelivery==='confirmed'||r.inputDelivery==='offered') ? r.inputDelivery : 'unknown';
      const f = user ? 'recorded' : r.final===true && (r.state==='final'||r.state===undefined) ? 'final' :
          r.final===false && r.state==='streaming' ? 'streaming' : 'unknown';
      const human = user && delivery==='confirmed' && ledger?.rows.some(e=>e.id===r.inputId && e.humanReceipt===r.messageId);
      const content = human && typeof r.authoredText==='string' ? r.authoredText :
          !user && f==='final' && r.source==='extension' ? r.message.text : null;
      const truncated = r.message.truncated || (content!==null && content.length>8192);
      evidence.messages.push({scope,kind:r.kind,messageId:r.messageId,originSeq:entry.origin,revision:hash(JSON.stringify([r.seq,valid(r.finalContentSeq)?r.finalContentSeq:null,f,delivery,content===null||truncated?null:hash(content),truncated])),
        finality:f,...(user?{inputDelivery:delivery}:{}),truncated,publicText:truncated ? null : content});
      seqs.push(entry.origin,r.seq);
    } catch { fault('invalid-or-missing-shard'); }
  }
  if(seqs.length) {
    const seen = [...new Set(seqs)].sort((a,b)=>a-b);
    c.firstSeq=seen[0]!; c.lastSeq=seen[seen.length-1]!;
    for(let i=1;i<seen.length && c.gaps.length<32;i++) {
      if(seen[i]! > seen[i-1]! + 1) c.gaps.push({firstSeq:seen[i-1]!+1,lastSeq:seen[i]!-1});
    }
  }
  if(ledger) evidence.outbox=ledger.rows.map(({id,state,offered,sendAuthorized})=>({scope,id,state,offered,sendAuthorized}));
  try {evidence.plan=await currentPlan(scope);} catch {flags.push('plan-unavailable');}
  const verifiedPlan = await currentPlan(scope).catch(() => null);
  if (JSON.stringify(evidence.plan)!==JSON.stringify(verifiedPlan)) throw new Error('Recorded Plan changed; preview again');
  if(JSON.stringify(snapshot)!==JSON.stringify(index()) ||
      JSON.stringify(ledger)!==JSON.stringify(cachedRecoveryInputMetadata(sessionId,conversationId,projectId))) throw new Error('Recording changed; preview again');
  return finish([snapshot.historySeq,snapshot.rows,seqs,ledger===null?'no-ledger':ledger.omitted,flags]);
}
