import type {TeamworkConsentEpoch} from '../shared/teamwork.js';
import type {InputEntry} from './session/input.js';
import { currentAgentConversationId } from './agent-identity.js';
import { ensureTeamworkRun } from './agents.js';
import { getConfig,getTeamworkAuthorityRevision } from './config.js';
import { captureSessionTeamworkConsent } from './session/store.js';
import { getSessionProject } from './projects.js';
import { workspaceForChat } from './workspace.js';
import { startTeamwork } from './teamwork-service.js';
import { isChatBlocked } from './session/blocked-chats.js';

export interface DesktopTeamworkIntent {conversationId:string; expected:TeamworkConsentEpoch}
export interface DesktopTeamworkResult {id?:string; revision?:number; blocker?:string}
/** Called only for a newly authored foreground send, never a queue refresh, recovery or checkbox click. */
export async function beginDesktopTeamwork(entry:InputEntry, request:DesktopTeamworkIntent,
  reserve:(id:string)=>Promise<boolean>):Promise<DesktopTeamworkResult>{
  try{
    const chat=request.conversationId, session=entry.sessionId, epoch=request.expected;
    if(!session || entry.conversationId!==chat || entry.provider || entry.mode==='finish' || entry.finishOwner || entry.restartWake || entry.stages?.length ||
      (entry.purpose!==undefined && entry.purpose!=='user') || ['failed','cancelled','decision'].includes(entry.state))
      throw new Error('TEAMWORK_USER_TURN_REQUIRED');
    if(!epoch.globalGeneration || !epoch.chatGeneration)throw new Error('TEAMWORK_CONSENT_CHANGED');
    const revision=getTeamworkAuthorityRevision(), consent=await captureSessionTeamworkConsent(chat,epoch.globalGeneration,session,epoch.chatGeneration);
    const allowed=()=>currentAgentConversationId()===chat && !isChatBlocked(chat) && getTeamworkAuthorityRevision()===revision &&
      getConfig().multiAgent.enabled && getConfig().multiAgent.teamworkGeneration===epoch.globalGeneration && consent();
    if(!allowed())throw new Error('TEAMWORK_CONSENT_CHANGED');
    const project=await getSessionProject(session), workdir=project?.virtual ?? workspaceForChat(chat)?.virtual;
    if(!allowed())throw new Error('TEAMWORK_CONSENT_CHANGED');
    if(!await reserve(entry.id)) throw new Error('TEAMWORK_INPUT_ALREADY_RESERVED');
    const run=ensureTeamworkRun(chat,allowed);
    const workflow=await startTeamwork(run,epoch,{turnId:entry.id,brief:entry.text,...(workdir?{workdir}:{})});
    return {id:workflow.id,revision:workflow.revision,...(workflow.roleRoutes?.builder.provider==='unavailable'?{blocker:'TEAMWORK_PROVIDER_UNAVAILABLE'}:{})};
  }catch(e){return {blocker:e instanceof Error?e.message:'TEAMWORK_START_UNCONFIRMED'};}
}
