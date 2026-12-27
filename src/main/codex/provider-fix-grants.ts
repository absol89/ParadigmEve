import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Root } from '../../shared/types.js';
import { rawPromises as fs } from '../rawfs.js';
import { RESERVED_ROOT_NAMES, isContained, resolvePath, resolveRoot } from '../sandbox.js';
import type { FixBinding } from './provider-fix-envelope.js';

type Provider = FixBinding['provider'];
export interface FixGrantContext {
  readonly ownerIdentity:string;
  readonly sessionId:string;
  readonly readOnly:boolean;
  readonly project:Readonly<{id:string;path:string}>;
  readonly root:Readonly<Root>;
  readonly rootGeneration:string;
}
export interface FixGrantView {
  readonly projectId:string; readonly provider:Provider;
  readonly configured:boolean; readonly enabled:boolean;
  readonly generation:number; readonly grantRevision:string|null;
}
interface Scope {
  key:string; contextStamp:string; owner:string; session:string; readOnly:boolean; projectId:string;
  projectPath:string; rootPath:string; rootIdentity:string; projectIdentity:string;
}
export interface FixGrantPrompt {
  readonly provider:Provider; readonly projectId:string; readonly projectPath:string; readonly rootPath:string;
  readonly rootIdentity:string; readonly projectIdentity:string; readonly enable:boolean;
}
interface Host {
  readonly userData:string;
  current():FixGrantContext|null;
  confirm(change:FixGrantPrompt):Promise<boolean>;
}
const uuid=z.string().uuid();
const digest=z.string().regex(/^[0-9a-f]{64}$/);
const token=z.string().min(1).max(256).regex(/^[\x21-\x7e]+$/);
const rowSchema=z.object({scope:digest,enabled:z.union([z.literal(0),z.literal(1)]),generation:z.number().int().positive().safe(),nonce:uuid}).strict();
type Row=z.infer<typeof rowSchema>;
const sql='CREATE TABLE grants (project TEXT NOT NULL, provider TEXT NOT NULL, scope TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), generation INTEGER NOT NULL CHECK(generation>0), nonce TEXT NOT NULL, PRIMARY KEY(project,provider)) STRICT, WITHOUT ROWID';
const fail=(reason:string):never=>{throw new Error('PROVIDER_FIX_GRANT_'+reason);};
const hash=(xs:unknown[])=>createHash('sha256').update(JSON.stringify(xs)).digest('hex');
const isProvider=(v:unknown):v is Provider=>v==='claude'||v==='codex';
const samePath=(a:string,b:string)=>isContained(a,b)&&isContained(b,a);
function contextKey(c:FixGrantContext|null,id:string):string|null {
  if(!c||!c.project||!c.root||c.project.id!==id||!uuid.safeParse(id).success||
    !token.safeParse(c.ownerIdentity).success||!token.safeParse(c.sessionId).success||
    typeof c.readOnly!=='boolean'||!uuid.safeParse(c.rootGeneration).success||
    !c.root.name||RESERVED_ROOT_NAMES.has(c.root.name.toLowerCase())||
    !path.isAbsolute(c.root.path)||!path.isAbsolute(c.project.path)) return null;
  return hash([c.ownerIdentity,c.sessionId,c.readOnly,c.rootGeneration,c.root.name,c.root.path,id,c.project.path]);
}
async function scopeFor(host:Host,id:string):Promise<Scope|null>{
  try {
    const c=host.current(), before=contextKey(c,id);
    if(!c||!before)return null;
    const roots=[c.root];
    const target=await resolvePath(roots,c.project.path), root=await resolveRoot(roots,c.root.name);
    if(target.root!==root.root||!samePath(target.real,c.project.path))return null;
    const [r,p]=await Promise.all([fs.lstat(root.real,{bigint:true}),fs.lstat(target.real,{bigint:true})]);
    if(!r.isDirectory()||!p.isDirectory()||r.ino===0n||p.ino===0n||before!==contextKey(host.current(),id))return null;
    const rootIdentity=r.dev+':'+r.ino, projectIdentity=p.dev+':'+p.ino;
    const key=hash([c.ownerIdentity,c.rootGeneration,c.root.name,root.real,rootIdentity,r.birthtimeNs.toString(),id,target.real,projectIdentity,p.birthtimeNs.toString()]);
    return {key,contextStamp:before,owner:c.ownerIdentity,session:c.sessionId,readOnly:c.readOnly,projectId:id,projectPath:target.real,rootPath:root.real,rootIdentity,projectIdentity};
  }catch{return null;}
}
function statIfPresent(p:string){
  try{return lstatSync(p);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}
}
function access(file:string,project:string,provider:Provider,replace?:{previous:string|null;scope:string;enable:boolean}):Row|null{
  let db:DatabaseSync|undefined;
  try {
    const parent=path.dirname(file), dir=statIfPresent(parent);
    if(dir&&!dir.isDirectory())return fail('STORAGE');
    const before=statIfPresent(file);
    if(before&&!before.isFile())return fail('STORAGE');
    if(!before&&!replace)return null;
    if(!before&&replace?.previous!=null)return fail('STALE');
    if(replace&&!dir)mkdirSync(parent,{recursive:true,mode:0o700});
    db=new DatabaseSync(file,{readOnly:!replace,allowExtension:false});
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=250');
    if(replace)db.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    let objects=db.prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all();
    if(!before&&replace&&objects.length===0){
      db.exec(sql); objects=db.prepare("SELECT name,sql FROM sqlite_schema WHERE name='grants'").all();
    }
    if(objects.length!==1||objects[0]?.name!=='grants'||objects[0]?.sql!==sql)return fail('STORAGE');
    const raw=db.prepare('SELECT scope,enabled,generation,nonce FROM grants WHERE project=? AND provider=?').get(project,provider);
    const prior=raw?rowSchema.parse(raw):null;
    if(!replace)return prior;
    if((prior?.nonce??null)!==replace.previous)return fail('STALE');
    const next=rowSchema.parse({scope:replace.scope,enabled:replace.enable?1:0,generation:(prior?.generation??0)+1,nonce:randomUUID()});
    db.prepare('INSERT OR REPLACE INTO grants(project,provider,scope,enabled,generation,nonce) VALUES(?,?,?,?,?,?)')
      .run(project,provider,next.scope,next.enabled,next.generation,next.nonce);
    db.exec('COMMIT');
    return next;
  }catch(e){if(e instanceof Error&&e.message==='PROVIDER_FIX_GRANT_STALE')throw e;return fail('STORAGE');}
  finally{db?.close();}
}

export function createProviderFixGrants(host:Host){
  if(!path.isAbsolute(host.userData))return fail('STORAGE');
  const file=path.join(host.userData,'state','provider-fix-grants.sqlite');
  const pending=new Map<string,Promise<FixGrantView>>();
  const evidence=new WeakMap<FixGrantView,{scope:Scope;nonce:string|null}>();
  function view(scope:Scope,provider:Provider,row:Row|null):FixGrantView{
    const configured=row?.scope===scope.key&&row.enabled===1,enabled=configured&&!scope.readOnly;
    const result=Object.freeze({provider,projectId:scope.projectId,configured,enabled,generation:row?.generation??0,
      grantRevision:enabled?row!.generation+':'+row!.nonce:null});
    evidence.set(result,{scope,nonce:row?.nonce??null});return result;
  }
  async function inspect(provider:Provider,projectId:string):Promise<FixGrantView|null>{
    if(!isProvider(provider)||!uuid.safeParse(projectId).success)return null;
    const scope=await scopeFor(host,projectId);
    return scope?view(scope,provider,access(file,projectId,provider)):null;
  }
  async function mutate(shown:FixGrantView,enable:boolean):Promise<FixGrantView>{
    const old=evidence.get(shown);
    if(!old||typeof enable!=='boolean')return fail('STALE');
    const {provider,projectId}=shown;
    async function check():Promise<Scope>{
      const s=await scopeFor(host,projectId);
      if(!s||s.key!==old!.scope.key||s.owner!==old!.scope.owner||s.session!==old!.scope.session||
        (enable&&s.readOnly)||s.readOnly!==old!.scope.readOnly||
        (access(file,projectId,provider)?.nonce??null)!==old!.nonce)return fail('STALE');
      return s;
    }
    const before=await check();
    if(enable===shown.configured)return shown;
    const permission=await host.confirm(Object.freeze({provider,projectId,projectPath:before.projectPath,rootPath:before.rootPath,
      rootIdentity:before.rootIdentity,projectIdentity:before.projectIdentity,enable}));
    if(permission!==true)return fail('DENIED');
    const now=await check();
    if(now.contextStamp!==contextKey(host.current(),projectId))return fail('STALE');
    return view(now,provider,access(file,projectId,provider,{previous:old.nonce,scope:now.key,enable}));
  }
  async function setFromHuman(shown:FixGrantView,enable:boolean):Promise<FixGrantView>{
    const old=evidence.get(shown);
    if(!old||typeof enable!=='boolean'||old.scope.contextStamp!==contextKey(host.current(),shown.projectId))return fail('STALE');
    const key=hash([shown.provider,old.scope.contextStamp,old.scope.key,old.nonce,enable]);
    const running=pending.get(key);
    if(running)return running;
    const job=mutate(shown,enable);
    pending.set(key,job);
    try{return await job;}finally{pending.delete(key);}
  }
  return {inspect,setFromHuman};
}
