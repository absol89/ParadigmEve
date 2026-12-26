import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir, removeTempDir } from './helpers.js';
import { restoreTeamwork } from '../src/shared/teamwork.js';
import { UnifiedExecProcessManager } from '../src/main/codex/unified-exec.js';
const identity=vi.hoisted(()=>({chat:'prime-teamwork-host',session:''}));
vi.mock('electron',()=>({app:{getPath:()=>'',getVersion:()=>'0.0.0',getAppPath:()=>process.cwd(),isPackaged:false}}));
vi.mock('../src/main/mcp/call-context.js',async original=>({...await original<object>(), currentCaller:()=>({conversationId:identity.chat})}));
vi.mock('../src/main/codex/contained-program-app.js',()=>({exactPrimeSession:()=>identity.session}));
const {initConfigPath,defaultConfig,getConfig,saveConfig}=await import('../src/main/config.js');
const {resetAgentsForTests,onSwarmPersistNow,spawn,getTeamworkState}=await import('../src/main/agents.js');
const {initSessionStore,resetSessionStoreForTests,createSession,setSessionTeamworkPreference}=await import('../src/main/session/store.js');
const {restoreAgentIdentity}=await import('../src/main/agent-identity.js');
const {startTeamwork,registerTeamworkPacket,inspectTeamworkPacket,hostCommandDigest,importTeamworkReview}=await import('../src/main/teamwork-service.js');
const {prepareTeamworkHostTest,launchDigest}=await import('../src/main/mcp/teamwork-host-test.js');
const workdir='/project/demo',inputs=['build.gradle','integration.lua'],cmd='gradle check --no-daemon';
let base='', root='',child='', run='',session='';
let epoch:{globalGeneration:string|null;chatGeneration:string|null};
beforeEach(async()=>{
  base=await makeTempDir('eve-teamwork-host-');root=path.join(base,'approved');child=path.join(root,'demo');
  await mkdir(child,{recursive:true});await writeFile(path.join(child,inputs[0]!),"apply plugin: 'java'");await writeFile(path.join(child,inputs[1]!),"print('hello world')");
  initSessionStore(base);initConfigPath(base);resetAgentsForTests();onSwarmPersistNow(async()=>{});
  const conf=defaultConfig();await saveConfig({...conf,roots:[{name:'project',path:root}],capabilities:{...conf.capabilities,read:true},
    readOnly:false,unsandboxedProgramsEnabled:true,multiAgent:{...conf.multiAgent,enabled:true}});
  session=(await createSession({conversationId:'prime-teamwork-host'})).id;identity.session=session;identity.chat='prime-teamwork-host';
  restoreAgentIdentity({version:1,conversationId:'prime-teamwork-host'},null);
  epoch=await setSessionTeamworkPreference(session,'prime-teamwork-host',true,{globalGeneration:getConfig().multiAgent.teamworkGeneration??null,chatGeneration:null},()=>true);
  run=spawn({workers:[{task:'integration'}],caller:{conversationId:'prime-teamwork-host'}}).runId;
});
afterEach(async()=>{resetAgentsForTests();resetSessionStoreForTests();restoreAgentIdentity(null,null);await removeTempDir(base);});
async function fixture(command=cmd){
  const first=await startTeamwork(run,epoch,{turnId:'fixture-host-test',brief:'Run the registered host test',workdir});
  const registered=await registerTeamworkPacket(run,first.id,first.revision,{cmd:command,workdir,inputs},()=>true);
  const selection={id:registered.id,revision:registered.revision};
  const actual={cmd:command,workdir,realCwd:child,sessionId:session,roots:getConfig().roots,endpointAllows:()=>true};
  return {registered,selection,actual,prepare:()=>prepareTeamworkHostTest(selection,actual)};
}
const tmpInput=()=>writeFile(path.join(child,inputs[0]!),'changed while running');
describe('Teamwork host execution evidence',()=>{
  it('pins command, declared bytes and their order; normal project files need not be JavaScript',async()=>{
    const f=await fixture(),p=f.registered.packet!;
    expect(p.hostCommandDigest).toBe(hostCommandDigest(cmd));
    for(const packet of [{workdir,inputs,cmd:cmd+' '},{workdir,inputs:[...inputs].reverse(),cmd}])
      expect((await inspectTeamworkPacket(packet)).digest).not.toBe(p.digest);
    expect(JSON.stringify(f.registered)).not.toContain(cmd);
    await expect(prepareTeamworkHostTest(f.selection,{...f.actual,cmd:cmd+' '})).rejects.toThrow('COMMAND_NOT_CURRENT');
    await expect(prepareTeamworkHostTest(f.selection,{...f.actual,realCwd:root})).rejects.toThrow('PACKET_CHANGED');
    identity.chat='other';await expect(f.prepare()).rejects.toThrow('PRIME_REQUIRED');identity.chat='prime-teamwork-host';
    identity.session='other';await expect(f.prepare()).rejects.toThrow('PRIME_REQUIRED');identity.session=session;
    await expect(prepareTeamworkHostTest(f.selection,{...f.actual,endpointAllows:()=>false})).rejects.toThrow();
    expect(getTeamworkState(run)).toEqual(f.registered);
  });
  it('never promotes an approval across a file change, stale workflow or OFF/ON epoch',async()=>{
    const f=await fixture(),gate=await f.prepare();await tmpInput();
    await expect(gate.admit()).rejects.toThrow('STALE');expect(getTeamworkState(run)?.pending).toBe(false);
    await writeFile(path.join(child,inputs[0]!),"apply plugin: 'java'");
    epoch=await setSessionTeamworkPreference(session,'prime-teamwork-host',false,epoch,()=>true);
    epoch=await setSessionTeamworkPreference(session,'prime-teamwork-host',true,epoch,()=>true);
    expect(gate.current()).toBe(false);await expect(gate.admit()).rejects.toThrow('STALE');
  });
  it('requires matching route at registration, and authenticates a contained receipt separately',async()=>{
    const s=await startTeamwork(run,epoch,{turnId:'fixture-route-test',brief:'Verify the selected test backend',workdir});
    await expect(registerTeamworkPacket(run,s.id,s.revision,{workdir,inputs:['a.js'],script:'a.js'},()=>true)).rejects.toThrow('ROUTE_MISMATCH');
    await saveConfig({...getConfig(),unsandboxedProgramsEnabled:false});
    await expect(registerTeamworkPacket(run,s.id,s.revision,{workdir,inputs,cmd},()=>true)).rejects.toThrow('ROUTE_MISMATCH');
  });
  it('retains the admitted receipt through a cosmetic save but not a revoked and reenabled host grant',async()=>{
    for (const revoke of [false,true]){
      const argv=[process.execPath,'-e','console.log("real exit receipt")'];
      const f=await fixture(JSON.stringify(argv)),admitted=await(await f.prepare()).admit();
      await admitted.beforeLaunch();
      const manager=new UnifiedExecProcessManager(1000),id=manager.allocateProcessId();
      let resolveExit!:(exit:number|null)=>void;
      const exit=new Promise<number|null>(resolve=>{resolveExit=resolve;});
      const runResult=await manager.execCommand({command:argv,shellType:process.platform==='win32'?'powershell':'bash',hookCommand:'C6',processId:id,
        yieldTimeMs:100,maxOutputTokens:undefined,truncationPolicy:{kind:'tokens',tokens:100},cwd:child,displayCwd:workdir,env:process.env,tty:false,
        onExit:result=>resolveExit(result)});
      if(runResult.processId!==null)await manager.writeStdin({processId:id,input:'',yieldTimeMs:5000,maxOutputTokens:undefined,truncationPolicy:{kind:'tokens',tokens:100}});
      const code=await exit;
      expect(code).toBe(0);
      if(revoke){
        await saveConfig({...getConfig(),unsandboxedProgramsEnabled:false});
        await saveConfig({...getConfig(),unsandboxedProgramsEnabled:true});
        await expect(admitted.completed(code,'auto-approved',argv)).rejects.toThrow('WITHHELD');
        expect(getTeamworkState(run)).toMatchObject({phase:'blocked',pending:false,test:null,blocker:'unknown'});
      }else{
        await saveConfig({...getConfig(),ui:{...getConfig().ui,theme:getConfig().ui.theme==='dark'?'light':'dark'}});
        await admitted.completed(code,'auto-approved',argv);
        expect(getTeamworkState(run)).toMatchObject({phase:'integration',pending:false,test:{exitCode:0}});
        const held=getTeamworkState(run)!;
        const passed=await importTeamworkReview(run,held.id,held.revision,{role:'integration',candidateDigest:held.packet!.digest,verdict:'pass',review:'Scoped independent evidence'},epoch);
        await importTeamworkReview(run,passed.id,passed.revision,{role:'system',candidateDigest:passed.packet!.digest,verdict:'pass',review:'Separate scoped evidence'},epoch);
      }
      await manager.terminateAllProcesses();
    }
  });
  it.each(['nonzero','mutated','interrupted','passed'] as const)('settles real process exit: %s',async scenario=>{
    const code=scenario==='mutated'?"require('node:fs').writeFileSync('build.gradle','changed in test')":scenario==='nonzero'?'process.exit(7)':scenario==='interrupted'?'setInterval(()=>{},1000)':"console.log('PASS')";
    const argv=[process.execPath,'-e',code],f=await fixture(JSON.stringify(argv)),admitted=await(await f.prepare()).admit();
    await admitted.beforeLaunch();const manager=new UnifiedExecProcessManager(1000),id=manager.allocateProcessId();
    const completions:Array<Promise<void>>=[],observed:Array<number|null>=[];
    try {
      const out=await manager.execCommand({command:argv,shellType:process.platform==='win32'?'powershell':'bash',hookCommand:'C3',processId:id,
        yieldTimeMs:100,maxOutputTokens:undefined,truncationPolicy:{kind:'tokens',tokens:100},cwd:child,displayCwd:workdir,env:process.env,tty:false,
        onExit:(exit,launched)=>{observed.push(exit);const p=admitted.completed(exit,'auto-approved',launched);p.catch(()=>{});completions.push(p);}});
      if(scenario==='interrupted'){expect(out.processId).toBe(id);await manager.terminateProcess(id);}
      if(out.processId!==null && scenario!=='interrupted')await manager.writeStdin({processId:id,input:'',yieldTimeMs:5000,maxOutputTokens:undefined,truncationPolicy:{kind:'tokens',tokens:100}});
      expect(completions).toHaveLength(1);
      const passed=scenario==='passed'||scenario==='nonzero';
      if(passed)await completions[0];else await expect(completions[0]).rejects.toThrow('WITHHELD');
      const s=getTeamworkState(run)!;
      if(scenario==='interrupted')expect(observed).toEqual([null]);
      if(!passed){expect(s).toMatchObject({phase:'blocked',pending:false,test:null,blocker:'unknown'});return;}
      const t=scenario==='passed'?s.test:s.repairs[0]?.test;
      expect(t).toMatchObject({mode:'unsandboxed',approval:'auto-approved',commandDigest:f.registered.packet!.hostCommandDigest,
        launchDigest:launchDigest(argv),exitCode:scenario==='passed'?0:7});
      expect(restoreTeamwork(s,run)).toEqual(s);
      if(scenario==='passed'){
        expect(restoreTeamwork({...s,test:{...t,mode:'contained'}},run)).toBeUndefined();
        expect(restoreTeamwork({...s,test:{...t,commandDigest:'0'.repeat(64)}},run)).toBeUndefined();
        await tmpInput();await expect(importTeamworkReview(run,s.id,s.revision,{role:'integration',candidateDigest:s.packet!.digest,verdict:'pass',review:'Independent check'},epoch)).rejects.toThrow('PACKET_CHANGED');
        expect(getTeamworkState(run)).toMatchObject({phase:'builder',integration:null,test:null});
      }
    }finally{await manager.terminateAllProcesses();}
  });
});
