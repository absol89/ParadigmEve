import type { TeamworkRoleRoutes } from '../shared/teamwork.js';
import { agentBackendExecutionStatus,type ProviderCliEffort,cliEffortSupported } from '../shared/agent-backends.js';
import { effectiveCapabilities, getConfig } from './config.js';

type Route = TeamworkRoleRoutes['builder'];
export interface TeamworkInventory {
  codex:string|null; claude:string|null; neon:string|null; writableGemini:boolean;
  codexEffort?:ProviderCliEffort; claudeEffort?:ProviderCliEffort;
  geminiStatus:'ready'|'oauth-external-only'|'not-enabled'|'no-model'|'not-authenticated'|'unavailable';
}
const exact=(s:unknown):s is string=>typeof s==='string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(s);
export function rankTeamworkRoutes(i:TeamworkInventory):TeamworkRoleRoutes {
  const available=(provider:'claude'|'codex'|'antigravity',model:string|null):Route|null=>exact(model)?{provider,model}:null;
  const cli=(provider:'codex'|'claude',model:string|null,effort?:ProviderCliEffort):Route|null=>{
    if(!exact(model) || (effort && !cliEffortSupported(provider,effort)))return null;
    return {provider,model,...(effort?{reasoningEffort:effort}:{})};
  };
  const codex=cli('codex',i.codex,i.codexEffort), claude=cli('claude',i.claude,i.claudeEffort);
  const agy=i.geminiStatus==='ready'?available('antigravity',i.neon):null;
  const none:Route={provider:'unavailable',model:null};
  const builder=(i.writableGemini && agy?.provider==='antigravity'?{...agy,projectWrite:true as const}:null)??codex??claude??agy??none;
  const system=claude??codex??agy??none;
  const reviewers=[agy,codex,claude].filter((r):r is Route=>r!==null), independent=reviewers.filter(r=>r.provider!==builder.provider);
  const integration=independent.find(r=>r.provider!==system.provider)??independent[0]??reviewers[0]??none;
  return {builder,integration,system};
}
export async function inspectTeamworkInventory():Promise<TeamworkInventory> {
  const c=getConfig();
  const service=(exact(c.agentRuntime?.claude?.model)||exact(c.agentRuntime?.codex?.model))
    ? import('./provider-cli-app.js').then(m=>m.appProviderCliService()).catch(()=>null) : null;
  const cli=async (provider:'codex'|'claude'):Promise<string|null>=>{
    const model=c.agentRuntime?.[provider]?.model;
    if (!exact(model)) return null;
    const adapter=await service;if(!adapter)return null;
    const status=await adapter.status(provider);
    return status.installed && status.login?.loggedIn===true && status.approvedModel===model &&
      (status.approvedEffort??undefined)===c.agentRuntime?.[provider]?.reasoningEffort ? model : null;
  };
  const agy=async ():Promise<Pick<TeamworkInventory,'neon'|'geminiStatus'>>=>{
    const a=c.agentRuntime?.antigravity, opt=c.multiAgent.experimentalApiWorkers;
    if(a?.authMode==='oauth-personal') return {neon:null,geminiStatus:'oauth-external-only'};
    if(!a?.executablePath?.trim() || agentBackendExecutionStatus('antigravity').support!=='supported' ||
       !(c.multiAgent.workerRuntime==='antigravity' || (opt?.enabled && opt.provider==='antigravity')))
      return {neon:null,geminiStatus:'not-enabled'};
    const {hasSecret}=await import('./secrets.js');
    if(!await hasSecret('antigravityGeminiApiKey'))return {neon:null,geminiStatus:'not-authenticated'};
    const {listGeminiModels}=await import('./gemini-acp-service.js');
    const catalog=await listGeminiModels({authMode:'gemini-api-key',projectReal:null});
    if(!catalog.hasKey || catalog.authMode!=='gemini-api-key')return {neon:null,geminiStatus:'not-authenticated'};
    const observed=new Set(catalog.models.map(m=>m.id));
    const selected=['gemini-4-neon-high','gemini-4-neon-xhigh','gemini-4-neon','gemini-4-neon-medium','gemini-4-neon-low','gemini-helium-high','gemini-helium'].find(m=>observed.has(m));
    return {neon:selected??null,geminiStatus:selected?'ready':'no-model'};
  };
  const [codex,claude,g]=await Promise.all([cli('codex').catch(()=>null),cli('claude').catch(()=>null),
    agy().catch(()=>({neon:null,geminiStatus:'unavailable' as const}))]);
  return {codex,claude,...g,codexEffort:c.agentRuntime?.codex?.reasoningEffort,claudeEffort:c.agentRuntime?.claude?.reasoningEffort,
    writableGemini:c.multiAgent.workerAccess==='read-write' && !c.readOnly && effectiveCapabilities(c).edit===true};
}
