import type { MessageBoxOptions } from 'electron';
import { type ProviderCliEffort } from '../../shared/agent-backends.js';
import type {UiLanguage} from '../../shared/ui-language.js';
import { PROVIDER_CLI_LABELS, type ProviderCliId } from '../provider-cli.js';
import { type ProviderCliService } from '../mcp/provider-cli-tool.js';
import { collectReviewReceipt } from './project-agent-review.js';
import { reviewAgentLabels } from './project-agent-review-labels.js';
import { projectReviewLabels } from './project-review-labels.js';
import { reviewPages } from './project-review-dialog.js';
import type {ReviewTicket} from './project-sandbox.js';
type Route=NonNullable<Awaited<ReturnType<ProviderCliService['reviewRoute']>>>;
type Choice={provider:ProviderCliId;model:string;effort:ProviderCliEffort|null;auth:Route['auth']};
type Show=(o:MessageBoxOptions,current:()=>boolean)=>Promise<{response:number}>;
export async function runProjectAgentReview(ticket:ReviewTicket,current:()=>Promise<boolean>,fresh:()=>Promise<boolean>,
  service:Pick<ProviderCliService,'reviewRoute'|'reviewAuthCurrent'|'start'|'waitBoundReview'|'stopBoundReview'>,lang:UiLanguage,show:Show,
  configured:(provider:ProviderCliId)=>boolean,policy:()=>boolean){
  let authCurrent=async()=>true,authStillCurrent=()=>true;
  async function execute(){
  const jobId=ticket.id,packet=ticket.packet,b=packet.binding;
  const base={jobId,packetDigest:packet.digest,proposalId:b.proposalId,baselineSha256:b.baselineSha256,manifestSha256:b.manifestSha256,
    projectIdentity:b.projectIdentity,issuerSessionId:b.issuerSessionId,issuerWorkerId:b.issuerWorkerId,primeSessionId:b.primeSessionId};
  const active=()=>!ticket.signal.aborted && policy() && Date.now()<ticket.expires;
  const choices:Choice[]=[];
  if(!active() || !await current())return {...base,status:'revoked'};
  for(const provider of ['codex','claude'] as const){
    if(!configured(provider))continue;
    const route=await service.reviewRoute(provider,b.cwd).catch(()=>null);
    if(!active() || !await current())return {...base,status:'revoked'};
    if(route)choices.push({provider,...route});
  }
  if(!choices.length)return {...base,status:'no-eligible-provider'};
  const labels=projectReviewLabels(lang),[title,warning,send,authWarning]=reviewAgentLabels(lang);
  const titleOf=(r:Choice)=>[PROVIDER_CLI_LABELS[r.provider],r.model,r.effort,r.auth.method,r.auth.apiProvider,r.auth.subscription].filter(Boolean).join(' / ');
  const signal=AbortSignal.any([ticket.signal,AbortSignal.timeout(Math.max(1,ticket.expires-Date.now()))]);
  const ask=async(o:MessageBoxOptions)=>!active()||!await current()?0:(await show({...o,title,defaultId:0,cancelId:0,noLink:true,normalizeAccessKeys:false,signal},active)).response;
  const choice=choices[(await ask({type:'question',message:title,detail:warning+'\n'+authWarning+'\n\n'+b.cwd,buttons:[labels.deny,...choices.map(titleOf)]}))-1];
  if(!choice)return {...base,status:'denied'};
  const {auth, ...selected}=choice;
  const consent={...selected,cliLoginMethod:auth.method,cliLoginApiProvider:auth.apiProvider,cliReportedSubscription:auth.subscription,
    executingAccount:null,actualBilling:null};
  authStillCurrent=()=>active()&&configured(choice.provider)&&service.reviewAuthCurrent(choice.provider,auth);
  authCurrent=async()=>{
    if(!active()||!configured(choice.provider))return false;
    const route=await service.reviewRoute(choice.provider,b.cwd).catch(()=>null);
    return authStillCurrent()&&route?.auth.proof===auth.proof&&route.model===choice.model&&route.effort===choice.effort;
  };
  const pages=reviewPages(packet.prompt),buttonsFor=(i:number)=>[labels.deny,...(i>0?[labels.previousPage]:[]),i+1===pages.length?send:labels.nextPage];
  for(let i=0;;){
    const choices=buttonsFor(i);
    const n=await ask({type:'warning',message:titleOf(choice),detail:warning+'\n'+authWarning+'\n'+b.cwd+'\nSHA-256: '+packet.digest+'\n'+(i+1)+'/'+pages.length+'\n\n'+pages[i],
      buttons:choices});
    if(n===0 || n>=choices.length || n<0)return {...base,...consent,status:'denied'};
    if(i>0 && n===1){i--;continue;}
    if(i+1===pages.length)break;i++;
  }
  if(!active() || !await fresh())return {...base,...consent,status:'revoked'};
  if(!await authCurrent()||!active())return {...base,...consent,status:'route-changed'};
  const start=await service.start({provider:choice.provider,workdir:b.workdir,prompt:packet.prompt,resumeSessionId:null,maxTurns:8,timeoutMinutes:5,
    review:{jobId,digest:packet.digest,authProof:auth.proof,model:choice.model,effort:choice.effort,cwd:b.cwd,rootIdentity:b.rootIdentity,projectIdentity:b.projectIdentity,live:fresh,active,signal}});
  if(!start.ok)return {...base,...consent,status:start.notLaunched??'not-started',error:start.error};
  const job={jobId,packetDigest:packet.digest,...consent,cliRunId:start.run.run_id,complete:packet.complete};
  let run:Awaited<ReturnType<ProviderCliService['waitBoundReview']>>=start.run;
  try{
    while(active() && await current() && run && !run.process_exited && run.state==='running'){
      run=await service.waitBoundReview(job.cliRunId,jobId,packet.digest,2);
    }
    const ok=active()&&await fresh()&&await authCurrent()&&active();
    return ticket.signal.aborted?{...base,...job,status:'cancelled',processExited:run?.process_exited??null}:{...base,...collectReviewReceipt(job,run,ok)};
  }finally{if(!run?.process_exited)service.stopBoundReview(job.cliRunId,jobId,packet.digest);}
  }
  const result=await execute();
  return {result,authCurrent,authStillCurrent};
}
