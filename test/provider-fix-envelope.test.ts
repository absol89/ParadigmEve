import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { freezeProviderFixInput, validateProviderFix, PROVIDER_FIX_MAX_REPLY_BYTES,
  type FixBinding, type FixFile, type FixAuthority, type FixReceipt } from '../src/main/codex/provider-fix-envelope.js';

const h = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const binding: FixBinding = { jobId: 'job-42', sessionId: 'prime-1', provider: 'claude', model: 'model-1',
  expectedProviderSession: null, projectId: 'e3dbabcc-b6bb-4208-bf41-70098b1e9579', rootIdentity: '6:1',
  projectIdentity: '6:2', grantRevision: 'grant-2', policyFingerprint: h('policy'),
  baselineSha256: h('baseline manifest'), candidateSha256: h('candidate manifest') };
const version = (s: string, id: string) => ({ kind: 'ordinary' as const, identity: id, bytes: Buffer.from(s), sha256: h(s) });
const scoped = (path: string, before: string | null, candidate: string | null): FixFile => ({
  path, ancestorsVerified: true, parentIdentity: '6:9', allowedOps: candidate === null ? ['add'] : ['modify','delete'],
  base: before === null ? null : version(before, 'original-' + path),
  candidate: candidate === null ? null : version(candidate, 'candidate-' + path)
});
const paths = [scoped('src/a.ts', 'original', 'prior candidate'), scoped('src/b.ts', null, null), scoped('old.txt', 'remove', 'remove')];
const edits = [['src/a.ts', 'modify', h('prior candidate'), 'café\n'], ['src/b.ts', 'add', null, ''],
  ['old.txt', 'delete', h('remove'), null]];
function fixture() {
  const freeze = freezeProviderFixInput(binding, paths);
  const authority: FixAuthority = { current: freezeProviderFixInput(binding, paths), decision: 'allow', state: 'awaiting-result', runId: 'run-42' };
  const make = (e: unknown=edits) => JSON.stringify(['eve-provider-fix-v1', freeze.challenge, e]);
  const receipt = (raw: string): FixReceipt => ({ challenge: freeze.challenge, jobId: binding.jobId, runId: 'run-42',
    provider: binding.provider, launchedModel: binding.model, providerSessionId: 'verified-session', outcome: 'finished',
    processExited: true, exitCode: 0, ok: true, complete: true, answerSha256: h(raw), observedModels: [binding.model] });
  const submit = (raw: string, a = authority, r: FixReceipt | null = receipt(raw)) => validateProviderFix(freeze, a, r, raw);
  return { freeze, authority, make, receipt, submit };
}
describe('provider fix: terminal receipt to staged candidate data only', () => {
  it('accepts multibyte modify, zero-byte add and delete against the candidate, not the live baseline', () => {
    const { make, submit } = fixture(); const changes = submit(make());
    expect(changes.map(x => [x.path, x.operation, x.sha256])).toEqual([['src/a.ts','modify',h('café\n')],['src/b.ts','add',h('')],['old.txt','delete',null]]);
    expect(changes[0]?.text).toBe('café\n'); expect(changes[0]?.bytes).toBe(6);
    expect(Object.isFrozen(changes) && changes.every(Object.isFrozen)).toBe(true);
  });
  it.each(['deny', 'revoked'] as const)('rejects %s even with otherwise valid reply', decision => {
    const f=fixture(); expect(() => f.submit(f.make(), {...f.authority,decision})).toThrow();
  });
  it.each(['cancelled','consumed'] as const)('rejects %s jobs', state => {
    const f=fixture(); expect(() => f.submit(f.make(), {...f.authority,state})).toThrow();
  });
  it.each(['sessionId','jobId','projectId','projectIdentity','rootIdentity','grantRevision','model','baselineSha256','candidateSha256','policyFingerprint'] as const)('rejects stale %s', field => {
    const f=fixture(); const changed=field==='projectId'?'dfc00d65-1ed6-44d7-9c38-3414787dc341':h('other');
    const current=freezeProviderFixInput({...binding,[field]:changed}, paths);
    expect(() => f.submit(f.make(), {...f.authority,current})).toThrow();
  });
  it('rejects swapped provider, file identity, parent identity and a revoked session resume binding', () => {
    const f=fixture();
    for(const current of [freezeProviderFixInput({...binding,provider:'codex'}, paths), freezeProviderFixInput(binding, paths.map((x,i)=>i?x:{...x,parentIdentity:'new-parent'})),
      freezeProviderFixInput(binding, paths.map((x,i)=>i?x:{...x,base:version('original','new-id')}))])
      expect(() => f.submit(f.make(), {...f.authority,current})).toThrow();
    const current=freezeProviderFixInput({...binding,expectedProviderSession:'different-session'},paths);
    const raw=JSON.stringify(['eve-provider-fix-v1', current.challenge, edits]);
    expect(()=>validateProviderFix(current,{...f.authority,current},{...f.receipt(raw),challenge:current.challenge},raw)).toThrow();
  });
  it('rejects absent/incomplete/swapped receipts, mismatched digest and failed or mixed-model output', () => {
    const f=fixture(), raw=f.make(), r=f.receipt(raw);
    for(const receipt of [null,{...r,jobId:'other'},{...r,runId:'other'},{...r,provider:'codex' as const},{...r,launchedModel:'other'},
      {...r,challenge:h('other')},{...r,complete:false},{...r,ok:false},{...r,exitCode:1},{...r,processExited:false},
      {...r,providerSessionId:null},{...r,answerSha256:h('different')},{...r,observedModels:['model-1','unexpected']},
      {...r,outcome:'cancelled' as const}]) expect(() => f.submit(raw,f.authority,receipt)).toThrow();
  });
  it('rejects unsupported, ambiguous, overlapping, unsafe or out-of-scope paths and malformed output', () => {
    const f=fixture();
    for(const e of [[],[edits[0],edits[0]], [['../a','modify',h('prior candidate'),'x']], [['src/A.ts','modify',h('prior candidate'),'x']],
      [['src/missing','add',null,'x']], [['src/a.ts','modify',h('original'),'x']], [['src/a.ts','add',null,'x']],
      [['old.txt','delete',h('remove'),'x']], [['old.txt','rename',h('remove'),'new']], [['src/b.ts','add',null,'x','extra']],
      [['src/a.ts','modify',h('prior candidate'),'prior candidate']], [['src/b.ts','add',null,'\u0000x']], [['src/b.ts','add',null,'\ud800']],
      [['src/b.ts','add',null,'\ufefftext']], {approved:true,changes:edits}])
      expect(() => f.submit(f.make(e))).toThrow();
    for(const path of ['a/../b','NUL','C:/x','a\\b','.git/config','test/FILENA~1.txt'])
      expect(() => freezeProviderFixInput(binding,[scoped(path,null,null)])).toThrow();
    for(const [a,b] of [['src','src/x'],['SrC/a','src/b'],['same','same']])
      expect(()=>freezeProviderFixInput(binding,[scoped(a!,null,null),scoped(b!,null,null)])).toThrow();
    expect(()=>f.submit(f.make().slice(0,-1))).toThrow();
    expect(()=>f.submit(f.make()+' diagnostic')).toThrow();
    expect(()=>f.submit(JSON.stringify({version:1,authority:{approved:true},edits}))).toThrow();
    expect(()=>f.submit(' '.repeat(PROVIDER_FIX_MAX_REPLY_BYTES+1))).toThrow();
  });
  it('cannot delete a modify-only original or change the allowed operation after dispatch', () => {
    const f=fixture();
    const snapshot=freezeProviderFixInput(binding, [{...paths[2]!, allowedOps:['modify']}]);
    const raw=JSON.stringify(['eve-provider-fix-v1',snapshot.challenge,[edits[2]]]);
    expect(()=>validateProviderFix(snapshot,{...f.authority,current:snapshot},{...f.receipt(raw),challenge:snapshot.challenge},raw)).toThrow();
  });
  it('rejects a provider-supplied snapshot lookalike and a non-ordinary candidate', () => {
    const f=fixture();
    expect(()=>f.submit(f.make(),{...f.authority,current:{challenge:f.freeze.challenge}})).toThrow();
    expect(()=>freezeProviderFixInput(binding,[{...paths[0]!,candidate:{...version('same','x'),kind:'symlink' as 'ordinary'}}])).toThrow();
  });
  it('rejects unverifiable path, non-text inputs and content changes between the initial and fresh snapshot', () => {
    const f=fixture();
    expect(()=>freezeProviderFixInput(binding,[{...paths[0]!,ancestorsVerified:false}])).toThrow();
    for(const bytes of [Buffer.from([0xff,0xfe]),Buffer.from([0xc3,0x28]),Buffer.from('abc\0def')])
      expect(()=>freezeProviderFixInput(binding,[{...paths[0]!,candidate:{kind:'ordinary',identity:'x',bytes,sha256:h(bytes)}}])).toThrow();
    expect(()=>freezeProviderFixInput(binding,[{...paths[0]!,candidate:{...version('different','x'),sha256:h('old')}}])).toThrow();
    const current=freezeProviderFixInput(binding, paths.map((x,i)=>i?x:scoped(x.path,'original','changed')));
    expect(()=>f.submit(f.make(),{...f.authority,current})).toThrow();
  });
});
