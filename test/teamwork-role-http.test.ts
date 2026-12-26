import { randomUUID } from 'node:crypto';
import { mkdir,writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { makeTempDir,removeTempDir } from './helpers.js';
import { defaultConfig,effectiveCapabilities,getConfig,initConfigPath,saveConfig } from '../src/main/config.js';
import { flushDurable,initDurableStore,resetDurableForTests } from '../src/main/durable.js';
import { restoreNativeDelegations } from '../src/main/native-delegation.js';
import { resetAgentIdentityForTests,restoreAgentIdentity } from '../src/main/agent-identity.js';
import { resetAgentsForTests,onSwarmPersistNow,spawn,getTeamworkState,acpGrantForWorker } from '../src/main/agents.js';
import { startTeamwork } from '../src/main/teamwork-service.js';
import { initSessionStore,resetSessionStoreForTests,setSessionTeamworkPreference,unsetSessionRootForTests } from '../src/main/session/store.js';
import { resetRecorderForTests,sessionForConversation } from '../src/main/session/recorder.js';
import { observeRequestCorrelation } from '../src/main/session/correlation.js';
import { forgetExposedSurface,startMcpServer,type McpEndpoint } from '../src/main/mcp/server.js';
import { setWorkspaceFor } from '../src/main/workspace.js';
import { defaultUserShell } from '../src/main/codex/shell.js';
import { installHostExecPresenter } from '../src/main/codex/host-exec-approval.js';

const h=vi.hoisted(()=>({start:vi.fn(),catalog:vi.fn(),wait:vi.fn()}));
vi.mock('../src/main/provider-cli-app.js',()=>({appProviderCliService:()=>({
  status:async(p:string)=>({installed:true,login:{loggedIn:true},approvedModel:p==='codex'?'gpt-6.3-astra':'claude-opus-5-6'}),
  start:h.start,wait:h.wait
})}));
vi.mock('../src/main/secrets.js',async original=>({...await original<typeof import('../src/main/secrets.js')>(),
  hasSecret:async(name:string)=>name==='antigravityGeminiApiKey'}));
vi.mock('../src/main/gemini-acp-service.js',async original=>({...await original<typeof import('../src/main/gemini-acp-service.js')>(),listGeminiModels:h.catalog}));

let base='',endpoint:McpEndpoint|undefined;
afterEach(async()=>{
  await endpoint?.stop();endpoint=undefined;installHostExecPresenter(null);forgetExposedSurface();resetAgentsForTests();resetAgentIdentityForTests();
  resetRecorderForTests();resetSessionStoreForTests();unsetSessionRootForTests();await flushDurable();resetDurableForTests();
  if(base)await removeTempDir(base);base='';vi.clearAllMocks();
});

it.each(['codex','antigravity'] as const)('dispatches the selected %s builder through the real Core HTTP tool without changing ordinary workers',async provider=>{
  const writable=provider==='antigravity',model=writable?'gemini-4-neon-high':'gpt-6.3-astra';
  base=await makeTempDir('eve-teamwork-role-http-');
  const root=path.join(base,'approved'),cwd=path.join(root,'demo');await mkdir(cwd,{recursive:true});
  await writeFile(path.join(cwd,'proof.mjs'),"console.log('TEAMWORK_RECEIPT_HTTP_OK');");
  initConfigPath(base);initSessionStore(base);initDurableStore(base);await restoreNativeDelegations();
  const c=defaultConfig();
  await saveConfig({...c,readOnly:false,roots:[{name:'project',path:root}],unsandboxedProgramsEnabled:!writable,unsandboxedProgramsAutoApprove:false,
    capabilities:{...c.capabilities,read:true,edit:true},
    agentRuntime:{...c.agentRuntime,codex:{model:'gpt-6.3-astra'},claude:{model:'claude-opus-5-6'},
      antigravity:{executablePath:'fixture-agy',authMode:writable?'gemini-api-key':'oauth-personal',shell:'off'}},
    multiAgent:{...c.multiAgent,enabled:true,workerRuntime:'chatgpt',workerAccess:writable?'read-write':'read-only',
      experimentalApiWorkers:{enabled:writable,provider:'antigravity',model:'gemini-4-neon-high'}}});
  h.catalog.mockResolvedValue({hasKey:true,authMode:'gemini-api-key',models:[{id:'gemini-4-neon-high'}]});
  h.start.mockImplementation(async request=>({ok:request.teamwork.current(),run:{run_id:'fixture-provider-run'}}));
  resetAgentsForTests();onSwarmPersistNow(async()=>{});
  const chat='tw-'+randomUUID(),session=(await sessionForConversation(chat))!;
  restoreAgentIdentity({version:1,conversationId:chat});
  const consent=await setSessionTeamworkPreference(session,chat,true,{globalGeneration:getConfig().multiAgent.teamworkGeneration??null,chatGeneration:null},()=>true);
  setWorkspaceFor('chat:'+chat,{real:cwd,virtual:'/project/demo'});
  endpoint=await startMcpServer(()=>({roots:getConfig().roots,caps:effectiveCapabilities(getConfig()),readOnly:false,sessionTools:false,agentTools:true}));
  const run=spawn({workers:[{task:'ordinary worker'}],caller:{conversationId:chat}}).runId;
  const workflow=await startTeamwork(run,consent,{turnId:'fixture-role-http-user-turn',brief:'Inspect and review the test fixture'});
  expect(workflow.roleRoutes?.builder).toMatchObject({provider,model});
  expect(h.start).not.toHaveBeenCalled();
  async function call(name:string,args:object) {
    const requestId='wfr_'+randomUUID().replaceAll('-','');
    observeRequestCorrelation({requestId,sessionId:session,conversationId:chat,messageId:'message-'+requestId,tool:name,observedAt:Date.now()});
    const response=await fetch(endpoint!.urls.core,{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream','x-request-id':requestId+'/hop'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    expect(response.status).toBe(200);
    const body=await response.text(),sse=body.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5)).join('\n');
    return JSON.parse(sse||body).result as {isError?:boolean;content:Array<{text:string}>};
  }
  const dispatch=(revision:number)=>call('agents',{action:'teamwork',teamwork:{id:workflow.id,revision},text:'Assess the fixture.'});
  const receipt=await dispatch(workflow.revision);
  expect(receipt.isError,receipt.content[0]?.text).not.toBe(true);
  const started=JSON.parse(receipt.content[0]!.text);
  expect(started).toMatchObject({id:workflow.id,role:'builder',provider,requested_model:model,native_gate_passed:false});
  expect(getTeamworkState(run)?.roleDispatch).toMatchObject({role:'builder',state:'launched',reference:started.reference});
  if(writable){
    expect(h.start).not.toHaveBeenCalled();
    expect(acpGrantForWorker(run,started.reference)).toMatchObject({projectReal:cwd,projectVirtual:'/project/demo',access:'read-write'});
  }else{
    expect(started.reference).toBe('fixture-provider-run');
    expect(h.start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({provider:'codex',workdir:'/project/demo',resumeSessionId:null,
      prompt:expect.stringContaining('read-only'),teamwork:expect.objectContaining({model})}));
  }
  const settled=getTeamworkState(run)!;
  expect((await dispatch(settled.revision)).isError).toBe(true);
  expect(getTeamworkState(run)).toEqual(settled);
  expect(getConfig().multiAgent.workerRuntime).toBe('chatgpt');
  if(writable)return;
  const workdir='/project/demo',shell=defaultUserShell();
  const cmd=shell.shellType==='powershell'?`& '${process.execPath}' proof.mjs`:shell.shellType==='cmd'?`"${process.execPath}" proof.mjs`:`'${process.execPath}' proof.mjs`;
  const show=vi.fn(async()=>true);installHostExecPresenter(show);
  const registration=await call('agents',{action:'teamwork',teamwork:{id:workflow.id,revision:settled.revision,packet:{workdir,cmd,inputs:['proof.mjs']}}});
  expect(registration.isError,registration.content[0]?.text).not.toBe(true);
  const result=await call('exec_command',{workdir,cmd,teamwork:{id:workflow.id,revision:JSON.parse(registration.content[0]!.text).revision},yield_time_ms:10_000});
  expect(result.isError,result.content[0]?.text).not.toBe(true);
  expect(result.content.map(x=>x.text).join(' ')).toContain('TEAMWORK_RECEIPT_HTTP_OK');
  expect(show).toHaveBeenCalledOnce();
  expect(getTeamworkState(run)?.test).toMatchObject({exitCode:0,approval:'run-once'});
  h.start.mockImplementation(async request=>({ok:request.teamwork.current(),run:{run_id:randomUUID()}}));
  for(const role of ['integration','system'] as const){
    const pre=getTeamworkState(run)!;
    const reviewStart=await dispatch(pre.revision);
    expect(reviewStart.isError,reviewStart.content[0]?.text).not.toBe(true);
    const held=getTeamworkState(run)!,ref=held.roleDispatch!.reference!,p=held.packet!;
    expect(held.phase).toBe(role);expect(held[role==='integration'?'integration':'final']).toBeNull();
    const route=held.roleRoutes![role];expect(route.provider).toBe('claude');
    h.wait.mockResolvedValue({provider:route.provider,run_id:ref,state:'finished',workdir,process_exited:true,requested_model:route.model,
      observed_models:[route.model],model_verified:true,exit_code:0,ok:true,session_id:randomUUID(),answer_truncated:false,
      answer:JSON.stringify({workflow:held.id,attempt:held.attempt,role,candidate:p.digest,scope:p.scope,test_receipt:held.test!.id,
        task_digest:held.task?.digest,verdict:'pass',review:'The scoped fixture is correct.'})});
    const collected=await call('agents',{action:'teamwork',teamwork:{id:held.id,revision:held.revision,collect_review:true}});
    expect(collected.isError,collected.content[0]?.text).not.toBe(true);
    expect(JSON.parse(collected.content[0]!.text)).toMatchObject({native_review_imported:true,source:'provider-cli',publication_authorized:false,role});
    expect(getTeamworkState(run)?.[role==='integration'?'integration':'final']).toMatchObject({receipt:{runReference:ref,testReceiptId:held.test!.id,model:route.model}});
    const replay=await call('agents',{action:'teamwork',teamwork:{id:held.id,revision:held.revision,collect_review:true}});
    expect(replay.isError).toBe(true);
  }
  expect(getTeamworkState(run)?.phase).toBe('reviewed');
});
