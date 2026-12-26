import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const finalTranscript = z.object({ kind:z.literal('final-user-transcript'), inputId:z.string().uuid(),
  text:z.string().trim().min(1).max(16000) }).strict();
export interface EchoPrimeOwner { sessionId:string; conversationId:string; providerStamp:string; consentStamp:string; target:string }
export interface EchoPrimeDraft { inputId:string; sessionId:string; conversationId:string; text:string; target:string }
const same = (a:EchoPrimeOwner,b:EchoPrimeOwner|null) => !!b && a.sessionId===b.sessionId && a.conversationId===b.conversationId &&
  a.providerStamp===b.providerStamp && a.consentStamp===b.consentStamp;
const changed = () => new Error('ECHO_PRIME_DRAFT_CHANGED');
/** Only a tombstone: no speech, goal or credentials persist here. A prior crash is never permission to resend. */
export async function reserveEchoInput(root:string,inputId:string):Promise<boolean>{
  z.string().uuid().parse(inputId);
  await mkdir(root,{recursive:true});
  const file=await open(join(root,inputId.toLowerCase()),'wx',0o600).catch((e:NodeJS.ErrnoException)=>{
    if(e.code==='EEXIST')return null; throw e;
  });
  if(!file)return false;
  try {await file.sync();} finally {await file.close();}
  return true;
}
export function createEchoPrimeHandoff(deps:{owner:()=>Promise<EchoPrimeOwner|null>;reserve:(id:string)=>Promise<boolean>;notify:()=>void}){
  let pending:{draft:EchoPrimeDraft;owner:EchoPrimeOwner;signal:AbortSignal}|null=null;
  const valid=async(row:NonNullable<typeof pending>)=>!row.signal.aborted && same(row.owner,await deps.owner()) && !row.signal.aborted;
  const bind=async(signal:AbortSignal, expectedSession?:string)=>{
    const launchOwner=await deps.owner();
    if(expectedSession && launchOwner?.sessionId!==expectedSession)throw changed();
    signal.addEventListener('abort',()=>{if(pending?.signal===signal){pending=null;deps.notify();}},{once:true});
    return async(raw:unknown)=>{
      const input=finalTranscript.parse(raw);
      const owner=await deps.owner();
      // The app mic pins settings when recording begins. A long-lived Echo launch pins only
      // the destination until a particular instruction arrives; that draft then freezes all gates.
      if(!owner || !launchOwner || owner.sessionId!==launchOwner.sessionId || owner.conversationId!==launchOwner.conversationId ||
         (expectedSession && !same(launchOwner,owner)) || signal.aborted)throw changed();
      const prior=pending;
      if(prior && await valid(prior)){
        if(prior.signal===signal && prior.draft.inputId===input.inputId && prior.draft.text===input.text)return {status:'pending_human_review' as const};
        throw new Error('ECHO_PRIME_DRAFT_BUSY');
      }
      if(pending!==prior || signal.aborted || !same(owner,await deps.owner()) || pending!==prior || signal.aborted)throw changed();
      pending={owner,signal,draft:{sessionId:owner.sessionId,conversationId:owner.conversationId,target:owner.target,inputId:input.inputId,text:input.text}};
      deps.notify();
      return {status:'pending_human_review' as const};
    };
  };
  const peek=async(sessionId:string)=>{
    const row=pending;
    return row && sessionId===row.draft.sessionId && await valid(row) && row===pending ? {...row.draft} : null;
  };
  const accept=async(id:string,text:string,sessionId:string)=>{
    const row=pending;
    if(!row || row.draft.inputId!==id || row.draft.text!==text || row.draft.sessionId!==sessionId || !await valid(row) || row!==pending)throw changed();
    pending=null; deps.notify();
    if(!await deps.reserve(id))throw new Error('ECHO_PRIME_INPUT_ALREADY_RESERVED');
    if(!await valid(row))throw changed();
    return {...row.draft, current:()=>valid(row)};
  };
  const dismiss=async(sessionId:string,id:string):Promise<boolean>=>{
    const row=pending;
    if(!row || row.draft.sessionId!==sessionId || row.draft.inputId!==id || !await valid(row) || pending!==row)return false;
    pending=null;deps.notify();
    return deps.reserve(id);
  };
  return {bind,peek,accept,dismiss};
}
