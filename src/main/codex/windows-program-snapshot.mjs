
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {constants as fsConstants,createReadStream} from 'node:fs';
import {copyFile,lstat,mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import path from 'node:path';
const MXC_SHA256='99D697F3A29B16432ED6E53B339302ACB554CF7750526A9815416E4311BC1BB5';
const NODE_SHA256='D702DAA815EABBFF763C7D3808E235CF031CF2CA70211B56847BC72F51E240E5';
const QUALIFIED_NODE='C:\\Program Files\\nodejs\\node.exe';
const GUARD_SHA='277496EC94A9AF33922F04A231B8FF3B5F650F5E76909DC4DA7C1FB25066411F';
const SYSTEM_DIR='C:\\Windows';
const MAX_BYTES=12_000_000, MAX_FILE_BYTES=2_000_000, MAX_LOG_BYTES=96_000, MAX_KEPT=4, MAX_KEPT_BYTES=4_000_000;
export const PROJECT_LIMITS=Object.freeze({files:5000,fileBytes:12_000_000,totalBytes:1_500_000_000,runMs:600_000,logBytes:2_000_000});
const BLOCKED_UI=['canBlockClipboardRead','canBlockClipboardWrite','canBlockInputInjection','canBlockInputMethodChanges','canBlockExternalUiObjects','canBlockGlobalUiNamespace','canBlockDesktopSwitching','canBlockLogoffOrShutdown','canBlockSystemParameterChanges','canBlockDisplaySettingsChanges'];
const requireOk=(ok,msg)=>{if(!ok)throw Error(msg)};
const ci=p=>p.toLowerCase();
const hash=b=>createHash('sha256').update(b).digest('hex').toUpperCase();
function abs(p){
 requireOk(typeof p==='string' && /^[a-z]:\\(?:[^<>:"|?*\x00-\x1f]+)?$/i.test(p)&&path.normalize(p)===p,
  'Expected absolute normalized local Windows path');
 return p;
}
function rel(p){
 requireOk(typeof p==='string'&&p.length<180&&/^[a-z0-9_][a-z0-9_./ -]*$/i.test(p)&&path.posix.normalize(p)===p,
   'Expected explicit normalized project-relative filename');
 for(const s of p.split('/'))requireOk(s!=='.'&&s!=='..'&&!s.endsWith('.')&&!s.endsWith(' ')&&!/^(aux|prn|con|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s),'Reserved path component');
 requireOk(/\.(mjs|cjs|js|json|ts|txt|md)$/i.test(p)&&!/\/(?:credentials|secrets?|tokens?|node_modules)(?:\/|\.|$)/i.test('/'+p),'Unapproved input class');
 return p;
}
export function projectName(p){
 requireOk(typeof p==='string'&&p.length>0&&p.length<=400&&path.posix.normalize(p)===p&&!p.startsWith('/')&&!/[<>:"|?*\\\x00-\x1f]/.test(p),
   'Expected explicit normalized project-relative filename');
 for(const s of p.split('/'))requireOk(s!=='.'&&s!=='..'&&!s.endsWith('.')&&!s.endsWith(' ')&&!/^(aux|prn|con|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s)&&
   !/^(?:\.git|\.git-credentials|\.env(?:\..*)?|node_modules)$/i.test(s),'Reserved or private path component');
 return p;
}
export async function hashFile(file){
 const h=createHash('sha256');let bytes=0;
 for await(const chunk of createReadStream(file)){h.update(chunk);bytes+=chunk.length}
 return {sha256:h.digest('hex'),bytes};
}
function inside(root,p){const r=path.relative(root,p);return r!==''&&!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..\\');}
function roots(p){const a=[];while(path.dirname(p)!==p){a.unshift(p);p=path.dirname(p)}return a;}
function pins(dirs,files){
 const m=new Map();
 for(const d of dirs.concat(files.map(x=>path.dirname(x)))) for(const a of roots(d))m.set(ci(a),['D',a]);
 for(const f of files)m.set(ci(f),['F',f]);
 return [...m.values()].map(([t,p])=>t+'|'+p).join('\n')+'\n';
}
async function canonical(p){abs(p);requireOk(ci(await realpath(p))===ci(p),'Canonical path mismatch');return p;}
async function confirmHash(p,wanted){await canonical(p);const st=await lstat(p);requireOk(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&hash(await readFile(p))===wanted,'Pinned executable mismatch');}
function windowsArg(v) {
 requireOk(typeof v==='string' && v.length<=2048 && !/[\x00-\x1f]/.test(v),'Invalid literal argv token');
 return '"'+v.replace(/(\\*)"/g,'$1$1\\"').replace(/\\+$/g,m=>m+m)+'"';
}
function envFor(scratch){return {SYSTEMROOT:SYSTEM_DIR,SystemDrive:'C:',LOCALAPPDATA:scratch,TEMP:scratch,TMP:scratch};}
function readWithDeadline(child,signal,ms,ignoreOutput=false,maxLog=MAX_LOG_BYTES){
 return new Promise((resolve,reject)=>{
  let out=[],err=[],bytes=0, stopReason=null;
  const halt=(message)=>{stopReason??=message;child.kill();};
  const timer=setTimeout(()=>halt('MXC launcher deadline exceeded'),ms);
  const onAbort=()=>halt('Program cancelled');
  const end=()=>{clearTimeout(timer);signal?.removeEventListener('abort',onAbort)};
  if(signal?.aborted)onAbort();
  else signal?.addEventListener('abort',onAbort,{once:true});
  for(const [stream,list] of [[child.stdout,out],[child.stderr,err]])stream.on('data',b=>{
   bytes+=b.length;if(bytes>maxLog) halt('Program exceeded output limit');
   else if(!ignoreOutput) list.push(b);
  });
  child.once('error',()=>{end();reject(Error('MXC launcher failed to start'))});
  child.once('close',(code,s)=>{end();if(stopReason||s)reject(Error(stopReason||'MXC launch interrupted'));
   else resolve({exitCode:code,stdout:Buffer.concat(out).toString('utf8'),stderr:Buffer.concat(err).toString('utf8')})});
 });
}
function launch(exe,argv,opts){return spawn(exe,argv,{...opts,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});}

export async function collectKept(scratch,names,exitCode){
 const kept=[],notKept=[];
 let total=0;
 for(const name of names){
  if(exitCode!==0){notKept.push({name,reason:'program-failed'});continue}
  const file=path.join(scratch,name);
  const st=await lstat(file).catch(()=>null);
  if(!st){notKept.push({name,reason:'missing'});continue}
  if(!st.isFile()||st.nlink!==1){notKept.push({name,reason:'not-a-file'});continue}
  if(st.size>MAX_FILE_BYTES||total+st.size>MAX_KEPT_BYTES){notKept.push({name,reason:'too-large'});continue}
  const bytes=await readFile(file);
  if(bytes.length!==st.size||bytes.length>MAX_FILE_BYTES||total+bytes.length>MAX_KEPT_BYTES){notKept.push({name,reason:'too-large'});continue}
  total+=bytes.length;
  kept.push(Object.freeze({name,bytes:new Uint8Array(bytes),sha256:hash(bytes).toLowerCase()}));
 }
 return {kept:Object.freeze(kept),notKept:Object.freeze(notKept)};
}

export async function createWindowsSnapshotNode({stageBase,trustedToolDirectory}) {
 requireOk(process.platform==='win32','Windows-only backend');
 const base=await canonical(stageBase), trusted=await canonical(trustedToolDirectory);
 requireOk(ci(base)!==ci(trusted)&&!inside(base,trusted)&&!inside(trusted,base),'Trusted tools and staging must be disjoint');
 const launcher=path.join(trusted,'wxc-exec.exe'),node=QUALIFIED_NODE,guard=path.join(trusted,'pin-handles.exe');
 await confirmHash(launcher,MXC_SHA256); await confirmHash(node,NODE_SHA256); await confirmHash(guard,GUARD_SHA);
 const grants=new WeakMap();

 async function lock(owner,dirs,files,signal){
  signal?.throwIfAborted(); await confirmHash(guard,GUARD_SHA);
  const manifest=path.join(owner,randomUUID()+'.pins');
  await writeFile(manifest,pins(dirs,files),{flag:'wx'});
  const g=spawn(guard,[manifest],{cwd:owner,env:envFor(owner),shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
  let text='',why='',armed=false;
  const close=once(g,'close');
  close.catch(()=>{});
  const release=async()=>{
   try{g.stdin.end(); await close;} finally{await rm(manifest,{force:true});}
  };
  g.stdin.on('error',()=>{});
  let timer;
  const stop=()=>g.kill();
  try{
   if(signal?.aborted){stop();signal.throwIfAborted()}
   signal?.addEventListener('abort',stop,{once:true});
   const ready=new Promise((res,rej)=>{
    timer=setTimeout(()=>{stop();rej(Error('Windows handle guard deadline exceeded'))},12000);
    g.stdout.on('data',b=>{text+=b.toString();if(text.trim()==='PINNED'){armed=true;res()}else if(text.length>512){stop();rej(Error('Unexpected handle guard output'))}});
    g.stderr.on('data',b=>{why=(why+b.toString()).slice(0,512)});
    g.once('error',()=>rej(Error('Windows handle guard failed to start')));
    g.once('close',code=>{if(!armed)rej(Error('Windows handle guard refused '+code+': '+why.trim()))});
   });
   await ready; signal?.throwIfAborted();
   return {assertAlive(){requireOk(g.exitCode===null&&g.signalCode===null,'Windows handle guard died; dispatch refused')},release};
  }catch(e){await release();throw e;}
  finally{clearTimeout(timer);signal?.removeEventListener('abort',stop);}
 }
 async function deleteOwn(owner){
  if(!(await lstat(owner).catch(()=>null)))return;
  await canonical(owner);
  requireOk(ci(path.dirname(owner))===ci(base)&&path.basename(owner).startsWith('eve-mxc-snapshot-'),'Unsafe cleanup target');
  await rm(owner,{recursive:true,force:true,maxRetries:12,retryDelay:200});
 }

 async function prepare({approvedRoot,cwd,files,argv,signal,keep}){
  signal?.throwIfAborted();
  const root=await canonical(approvedRoot),selected=await canonical(cwd);
  requireOk(inside(root,selected),'Approved root must contain selected cwd');
  requireOk(Array.isArray(files)&&files.length>=1&&files.length<=48&&Array.isArray(argv)&&argv.length>=1&&argv.length<=32,'Malformed input lists');
  const typedArgs=argv.map(a=>{windowsArg(a);return a});
  const script=rel(typedArgs[0]);
  requireOk(/\.(?:mjs|cjs|js)$/i.test(script),'Node entry must be an explicit input script; flags/options cannot be the entry');
  const names=files.map(rel);
  requireOk(new Set(names.map(ci)).size===names.length&&names.includes(script),'Missing explicit entry or duplicate input');
  const kept=keep===undefined?null:Object.freeze(keep.map(rel));
  if(kept)requireOk(kept.length>=1&&kept.length<=MAX_KEPT&&kept.every(n=>!n.includes('/'))&&new Set([...names,...kept].map(ci)).size===names.length+kept.length,'Invalid kept file selection');
  const sources=names.map(n=>path.join(selected,n));
  for(const p of sources)requireOk(inside(selected,p),'Input outside selected cwd');
  const owner=await mkdtemp(path.join(base,'eve-mxc-snapshot-'));
  const stage=path.join(owner,'stage'),scratch=path.join(owner,'scratch');
  try{
   await mkdir(stage);await mkdir(scratch);
   const pin=await lock(owner,[root,selected],sources,signal);
   const digests=[];
   try{
    let bytes=0;
    for(let i=0;i<names.length;i++){
     signal?.throwIfAborted();pin.assertAlive(); const origin=await canonical(sources[i]);
     const st=await lstat(origin);requireOk(st.size<=MAX_FILE_BYTES,'One input exceeds snapshot cap');
     const data=await readFile(origin);bytes+=data.length;requireOk(bytes<=MAX_BYTES,'Snapshot exceeds total input cap');
     const dest=path.join(stage,names[i]);
     await mkdir(path.dirname(dest),{recursive:true});await writeFile(dest,data,{flag:'wx'});
     digests.push(Object.freeze({relativePath:names[i],sha256:hash(data)}));
    }
   }finally{await pin.release();}
   const binding=Object.freeze({});
   const preview=Object.freeze({program:'node',argv:Object.freeze([...typedArgs]),approvedRoot:root,cwd:selected,stagedInputDigests:Object.freeze(digests),originalWrites:false});
   grants.set(binding,{owner,stage,scratch,preview,kept,until:Date.now()+120000});
   return {binding,preview};
  }catch(e){await deleteOwn(owner);throw e;}
 }

 async function discard(binding){
  const g=grants.get(binding);
  if(g){grants.delete(binding);await deleteOwn(g.owner)}
 }

 async function runPolicy({owner,stage,scratch,approvedRoot,cwd,args,extraEnv,pinned,timeout,deadline,maxLog,signal,beforeLaunch,verify,after}){
  let barrier;
  try{
   signal?.throwIfAborted();
   const options={cwd:owner,env:envFor(scratch)};
   const request={
    version:'1.0.0',containment:'processcontainer',
    process:{commandLine:args.map(windowsArg).join(' '),cwd,inheritDefaultEnv:false,timeout,
             env:Object.entries({...options.env,...extraEnv}).map(([k,v])=>k+'='+v)},
    filesystem:{readonlyPaths:[stage,node],readwritePaths:[scratch],deniedPaths:[approvedRoot]},
    network:{egress:{default:'deny'},ingress:{default:'deny',hostLoopback:'deny'}},
    ui:{disable:false,clipboard:'none',injection:false},
    processContainer:{ui:{isolation:'container',desktopSystemControl:false,ime:false,systemSettings:'none'}},
    telemetry:{enabled:false}
   };
   const cfg=path.join(owner,'policy.json'), json=JSON.stringify(request);
   requireOk(!inside(approvedRoot,owner),'Snapshot must be separate from original approved tree');
   await writeFile(cfg,json,{flag:'wx'});
   barrier=await lock(owner,[stage,scratch],[...pinned,launcher,node,cfg],signal);
   await verify();
   await confirmHash(launcher,MXC_SHA256);await confirmHash(node,NODE_SHA256);
   const go=(a,ms,log)=>{barrier.assertAlive();signal?.throwIfAborted();return readWithDeadline(launch(launcher,a,options),signal,ms,false,log)};
   const probe=await go(['--probe',cfg],23000,MAX_LOG_BYTES);
   requireOk(probe.exitCode===0,'MXC capability probe refused');
   const report=JSON.parse(probe.stdout);
   requireOk(report?.tier==='base-container'&&report.needsDaclAugmentation===false&&report.warnings?.length===0&&
      report.probes?.baseContainerSupportsDenyPaths===true&&BLOCKED_UI.every(x=>report.probes?.uiCapabilities?.[x]===true),'Policy-aware MXC capabilities do not match');
   if(beforeLaunch!==undefined){
    requireOk(typeof beforeLaunch==='function','Invalid last-moment launch guard');
    const allowed=await beforeLaunch();
    requireOk(allowed===true,'Live scope revoked before launch');
   }
   const result=await go([cfg],deadline,maxLog);
   barrier.assertAlive();
   signal?.throwIfAborted();
   return {result,outputs:await after(result)};
  }finally{
   if(barrier)await barrier.release();
   await deleteOwn(owner);
  }
 }

 async function dispatch(binding,{signal,beforeLaunch}={}){
  const g=grants.get(binding);requireOk(g?.preview,'Unknown or consumed launch binding');
  grants.delete(binding);
  try{requireOk(Date.now()<=g.until,'Staged approval expired');}
  catch(e){await deleteOwn(g.owner);throw e;}
  const {stage,scratch,owner,preview}=g;
  const files=preview.stagedInputDigests.map(x=>path.join(stage,x.relativePath));
  const {result,outputs}=await runPolicy({
   owner,stage,scratch,approvedRoot:preview.approvedRoot,cwd:stage,
   args:[node,path.join(stage,preview.argv[0]),...preview.argv.slice(1)],
   extraEnv:{EVE_PROGRAM_SCRATCH:scratch},pinned:files,timeout:14000,deadline:23000,maxLog:MAX_LOG_BYTES,signal,beforeLaunch,
   verify:async()=>{for(let i=0;i<files.length;i++)requireOk(hash(await readFile(files[i]))===preview.stagedInputDigests[i].sha256,'Staged file changed');},
   after:result=>g.kept?collectKept(scratch,g.kept,result.exitCode):null
  });
  return {...result,originalWrites:false,staging:'copy',...(outputs??{})};
 }

 async function prepareProject({approvedRoot,cwd,files,script,args,signal}){
  signal?.throwIfAborted();
  const root=await canonical(approvedRoot),selected=await canonical(cwd);
  requireOk(ci(root)===ci(selected)||inside(root,selected),'Approved root must contain selected cwd');
  requireOk(Array.isArray(files)&&files.length>=1&&files.length<=PROJECT_LIMITS.files&&Array.isArray(args)&&args.length<=32,'Malformed input lists');
  args.forEach(windowsArg);
  const names=files.map(projectName);
  requireOk(new Set(names.map(ci)).size===names.length&&names.includes(script)&&/\.(?:mjs|cjs|js)$/i.test(script),'Missing explicit entry or duplicate input');
  const sources=names.map(n=>path.join(selected,...n.split('/')));
  const owner=await mkdtemp(path.join(base,'eve-mxc-snapshot-'));
  const stage=path.join(owner,'stage'),scratch=path.join(owner,'scratch'),project=path.join(scratch,'project');
  try{
   await mkdir(stage);await mkdir(project,{recursive:true});await mkdir(path.join(scratch,'tmp'));
   const pin=await lock(owner,[root,selected],sources,signal);
   const staged=[];
   try{
    let total=0;
    for(let i=0;i<names.length;i++){
     signal?.throwIfAborted();pin.assertAlive();
     const origin=await canonical(sources[i]);
     const st=await lstat(origin,{bigint:true});
     requireOk(st.isFile()&&st.nlink===1n,'Input is not an ordinary file');
     requireOk(st.size<=BigInt(PROJECT_LIMITS.fileBytes),'One input exceeds the 12 MB file cap');
     total+=Number(st.size);requireOk(total<=PROJECT_LIMITS.totalBytes,'Inputs exceed the 1.5 GB project cap');
     const dest=path.join(project,...names[i].split('/'));
     await mkdir(path.dirname(dest),{recursive:true});
     await copyFile(origin,dest,fsConstants.COPYFILE_EXCL);
     const copy=await hashFile(dest);
     requireOk(copy.bytes===Number(st.size),'Input changed while staging');
     staged.push(Object.freeze({path:names[i],bytes:copy.bytes,sha256:copy.sha256,identity:st.dev+':'+st.ino}));
    }
   }finally{await pin.release();}
   const binding=Object.freeze({});
   grants.set(binding,{owner,stage,scratch,project,script,args:Object.freeze([...args]),approvedRoot:root,until:Date.now()+300000});
   return {binding,staged:Object.freeze(staged)};
  }catch(e){await deleteOwn(owner);throw e;}
 }

 async function dispatchProject(binding,{signal,beforeLaunch,collect}={}){
  const g=grants.get(binding);requireOk(g?.project,'Unknown or consumed launch binding');
  grants.delete(binding);
  try{requireOk(Date.now()<=g.until&&typeof collect==='function','Staged approval expired');}
  catch(e){await deleteOwn(g.owner);throw e;}
  const {result,outputs}=await runPolicy({
   owner:g.owner,stage:g.stage,scratch:g.scratch,approvedRoot:g.approvedRoot,cwd:g.project,
   args:[node,path.join(g.project,...g.script.split('/')),...g.args],
   extraEnv:{EVE_PROGRAM_SCRATCH:g.scratch,TEMP:path.join(g.scratch,'tmp'),TMP:path.join(g.scratch,'tmp')},
   pinned:[],timeout:PROJECT_LIMITS.runMs,deadline:PROJECT_LIMITS.runMs+20000,maxLog:PROJECT_LIMITS.logBytes,signal,beforeLaunch,
   verify:async()=>{},after:result=>collect(g.project,result)
  });
  return {...result,outputs};
 }
 return Object.freeze({prepare,dispatch,discard,prepareProject,dispatchProject});
}
