import {currentCaller} from './call-context.js';
import {exactPrimeSession} from '../codex/contained-program-app.js';
import {currentAgentConversationId} from '../agent-identity.js';
import {statusForCaller} from '../agents.js';
import {isChatBlocked} from '../session/blocked-chats.js';
import {sessionIdForConversation} from '../session/recorder.js';
import {getSession} from '../session/store.js';
import type {ProjectSandboxCaller,ReviewFamily} from '../codex/project-sandbox.js';
const allowsProvider=async(id:string,chat:string)=>{const s=await getSession(id);return !!s && s.endedAt===null && s.conversationId===chat && s.localOnly!==true && !isChatBlocked(chat);};
export async function makeReviewFamily(issuer:ProjectSandboxCaller):Promise<ReviewFamily|null>{
  const actual=currentCaller(), prime=currentAgentConversationId();
  if(!prime||!actual.conversationId || actual.sessionId!==issuer.sessionId)return null;
  try{
    if(!issuer.workerId)return exactPrimeSession()===issuer.sessionId && await allowsProvider(issuer.sessionId,prime)?
      {primeConversationId:prime,primeSessionId:issuer.sessionId,workerConversationId:null,runId:null}:null;
    const s=statusForCaller(actual), primeSessionId=sessionIdForConversation(prime);
    if(!primeSessionId||!s.runId || s.self.primeConversationId!==prime || s.self.id!==issuer.workerId || s.self.workerAccess!=='read-write' ||
       s.self.conversationId!==actual.conversationId || !await allowsProvider(issuer.sessionId,actual.conversationId) || !await allowsProvider(primeSessionId,prime))return null;
    return {primeConversationId:prime,primeSessionId,workerConversationId:actual.conversationId,runId:s.runId};
  }catch{return null;}
}
export function reviewFamilyLive(family:Readonly<ReviewFamily>,issuer:ProjectSandboxCaller):boolean{
  const actual=currentCaller();
  if(exactPrimeSession()!==family.primeSessionId || actual.conversationId!==family.primeConversationId || isChatBlocked(family.primeConversationId))return false;
  if(!issuer.workerId)return issuer.sessionId===family.primeSessionId && family.runId===null && family.workerConversationId===null;
  if(!family.workerConversationId || !family.runId || sessionIdForConversation(family.workerConversationId)!==issuer.sessionId ||
    isChatBlocked(family.workerConversationId))return false;
  try{
    const s=statusForCaller(actual);
    return s.runId===family.runId && s.self.role==='prime' && s.state.agents.some(w=>w.role==='worker' && w.id===issuer.workerId && w.runId===family.runId &&
      w.conversationId===family.workerConversationId && w.primeConversationId===family.primeConversationId && w.workerAccess==='read-write' &&
      w.maintenanceKind!=='heartbeat-review' && (w.state==='active'||w.state==='sleeping'));
  }catch{return false;}
}
export async function reviewFamilyCurrent(family:Readonly<ReviewFamily>,issuer:ProjectSandboxCaller){
  return reviewFamilyLive(family,issuer) && await allowsProvider(family.primeSessionId,family.primeConversationId) &&
    (!family.workerConversationId || await allowsProvider(issuer.sessionId,family.workerConversationId)) && reviewFamilyLive(family,issuer);
}