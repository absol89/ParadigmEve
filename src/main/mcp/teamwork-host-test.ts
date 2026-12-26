import { createHash, randomUUID } from 'node:crypto';
import { currentRunId, primeForOwnedConversation } from '../agents.js';
import { getConfig, hostShellLive } from '../config.js';
import { exactPrimeSession } from '../codex/contained-program-app.js';
import { resolvePath } from '../sandbox.js';
import { admitTeamworkTest, blockTeamworkTest, captureTeamworkConsent, getTeamworkState, hostCommandDigest,
  inspectPinnedTeamworkFiles, recordTeamworkTest } from '../teamwork-service.js';
import { currentCaller } from './call-context.js';
import type { Root } from '../../shared/types.js';

export const launchDigest=(argv:readonly string[])=>createHash('sha256').update(JSON.stringify(argv)).digest('hex');

export async function prepareTeamworkHostTest(selection:{id:string;revision:number},actual:{
  cmd:string;workdir:string;realCwd:string;sessionId:string|null;roots:readonly Root[];endpointAllows:()=>boolean
}) {
  const caller=currentCaller(),chat=caller.conversationId,session=exactPrimeSession();
  if (caller.directProofMissing || !chat || !session || session!==actual.sessionId || primeForOwnedConversation(chat)!==chat)
    throw Error('TEAMWORK_EXACT_PRIME_REQUIRED');
  const run=currentRunId(chat), config=getConfig();
  const state=run && getTeamworkState(run), packet=state && state.packet;
  if (!run || !state || !packet || state.id!==selection.id || state.revision!==selection.revision ||
      state.phase!=='integration' || state.pending || state.test || packet.workdir!==actual.workdir ||
      packet.hostCommandDigest!==hostCommandDigest(actual.cmd)) throw Error('TEAMWORK_HOST_COMMAND_NOT_CURRENT');
  const rootName=packet.workdir.split('/')[1];
  if (!actual.roots.some(r=>r.name===rootName && config.roots.some(c=>c.name===r.name && c.path===r.path)))
    throw Error('TEAMWORK_APPROVED_TEST_PACKET_REQUIRED');
  const consent=await captureTeamworkConsent(run,session);
  const allowed=()=>consent() && hostShellLive(getConfig()) && actual.endpointAllows() &&
    primeForOwnedConversation(chat)===chat && currentRunId(chat)===run;
  const current=(rev:number)=>allowed() && getTeamworkState(run)?.id===state.id && getTeamworkState(run)?.revision===rev;
  const matches=async(rev:number)=>{
    if (!current(rev)) return false;
    const cwd=await resolvePath(config.roots,packet.workdir);
    if(cwd.real!==actual.realCwd) return false;
    const check=await inspectPinnedTeamworkFiles(packet,()=>current(rev));
    return check.digest===packet.digest && check.scope===packet.scope && current(rev);
  };
  if(!await matches(state.revision)) throw Error('TEAMWORK_PACKET_CHANGED: register the intended candidate in a fresh workflow.');
  return {
    current:()=>current(state.revision),
    async admit(){
      if(!await matches(state.revision) || exactPrimeSession()!==session) throw Error('TEAMWORK_HOST_APPROVAL_STALE: nothing ran.');
      const pending=await admitTeamworkTest(run,state,allowed);
      const block=async(reason:'denied'|'unknown')=>{
        const samePendingOwner=()=>primeForOwnedConversation(chat)===chat && currentRunId(chat)===run &&
          getTeamworkState(run)?.id===pending.id && getTeamworkState(run)?.revision===pending.revision;
        if(samePendingOwner()) await blockTeamworkTest(run,pending,reason,samePendingOwner);
      };
      return {
        block,
        async beforeLaunch() {
          if(!await matches(pending.revision) || exactPrimeSession()!==session) throw Error('TEAMWORK_HOST_APPROVAL_STALE: nothing ran.');
        },
        async completed(exitCode:number|null,approval:'native-allow-once'|'auto-approved',argv:readonly string[]) {
          try {
            if(exitCode===null || !Number.isSafeInteger(exitCode) || !await matches(pending.revision))
              throw Error('TEAMWORK_HOST_RECEIPT_WITHHELD');
            await recordTeamworkTest(run,pending,{id:randomUUID(),scope:packet.scope,digest:packet.digest,mode:'unsandboxed',
              commandDigest:packet.hostCommandDigest,launchDigest:launchDigest(argv),exitCode,
              approval:approval==='auto-approved'?'auto-approved':'run-once',at:Date.now()},allowed);
          } catch (e) { await block('unknown'); throw e; }
        }
      };
    }
  };
}
