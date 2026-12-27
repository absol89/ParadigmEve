import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, mkdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runProjectAgentReview } from '../src/main/codex/project-agent-review-flow.js';
import { freezeReviewPacket } from '../src/main/codex/project-agent-review.js';
import { nativeCommandDetail, type NativeApprovalRequest } from '../src/main/codex/command-approval-native.js';
import { createProviderCliService, type ProviderSessionRecord } from '../src/main/mcp/provider-cli-tool.js';
import {
  assertMacPublisher, assertWindowsPublisher, isNativeExecutableHeader, parseClaudeResult, parseCodexEvents,
  providerChildEnvironment, providerCliCandidates, providerRunArguments, providerSignInArguments, subjectFields, summarizeLogin
} from '../src/main/provider-cli.js';
import { validateNewRoot } from '../src/main/sandbox.js';
import type { Root } from '../src/shared/types.js';

describe('provider CLI discovery', () => {
  it('looks only in official install locations, never PATH or script shims', () => {
    const win = { platform: 'win32' as const, arch: 'x64', home: 'C:\\Users\\example', appData: 'C:\\Users\\example\\AppData\\Roaming' };
    expect(providerCliCandidates('claude', win)[0]).toBe('C:\\Users\\example\\.local\\bin\\claude.exe');
    expect(providerCliCandidates('codex', win)[0]).toBe('C:\\Users\\example\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe');
    for (const provider of ['codex', 'claude'] as const) {
      for (const env of [win, { platform: 'darwin' as const, arch: 'arm64', home: '/Users/example' }, { platform: 'linux' as const, arch: 'x64', home: '/home/example' }]) {
        const candidates = providerCliCandidates(provider, env);
        expect(candidates.length).toBeGreaterThan(0);
        expect(candidates.every(candidate => !/\.(?:cmd|ps1|js|bat)$/i.test(candidate))).toBe(true);
      }
    }
    expect(providerCliCandidates('codex', { platform: 'linux', arch: 'x64', home: '/home/example' }))
      .toContain('/usr/local/lib/node_modules/@openai/codex/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex');
    expect(providerCliCandidates('claude', { platform: 'darwin', arch: 'arm64', home: '/Users/example' })).toContain('/opt/homebrew/bin/claude');
  });

  it('accepts only native executable headers for each platform', () => {
    expect(isNativeExecutableHeader(Buffer.from('MZ\x90\x00', 'latin1'), 'win32')).toBe(true);
    expect(isNativeExecutableHeader(Buffer.from('#!/u'), 'linux')).toBe(false);
    expect(isNativeExecutableHeader(Buffer.from([0x7f, 0x45, 0x4c, 0x46]), 'linux')).toBe(true);
    expect(isNativeExecutableHeader(Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), 'darwin')).toBe(true);
    expect(isNativeExecutableHeader(Buffer.from('#!/usr/bin/env node'), 'darwin')).toBe(false);
  });

  it('checks the exact publisher, including quoted certificate names', () => {
    const openai = 'CN="OpenAI OpCo, LLC", O="OpenAI OpCo, LLC", L=San Francisco, S=California, C=US';
    expect(subjectFields(openai).get('CN')).toBe('openai opco, llc');
    expect(() => assertWindowsPublisher('codex', { status: 'Valid', subject: openai })).not.toThrow();
    expect(() => assertWindowsPublisher('claude', { status: 'Valid', subject: openai })).toThrow('PROVIDER_CLI_SIGNATURE_NOT_VERIFIED');
    expect(() => assertWindowsPublisher('codex', { status: 'HashMismatch', subject: openai })).toThrow('PROVIDER_CLI_SIGNATURE_NOT_VERIFIED');
    expect(() => assertWindowsPublisher('claude', { status: 'Valid',
      subject: 'CN="Anthropic, PBC", O="Anthropic, PBC", L=San Francisco, S=California, C=US, SERIALNUMBER=1' })).not.toThrow();
    expect(() => assertWindowsPublisher('claude', { status: 'Valid', subject: 'CN=Anthropic PBC Fake, O="Anthropic, PBC"' }))
      .toThrow('PROVIDER_CLI_SIGNATURE_NOT_VERIFIED');
    const mac = 'Authority=Developer ID Application: Anthropic, PBC (ABCDE12345)\nTeamIdentifier=ABCDE12345\n';
    expect(() => assertMacPublisher('claude', mac)).not.toThrow();
    expect(() => assertMacPublisher('claude', mac.replace('TeamIdentifier=ABCDE12345', 'TeamIdentifier=ZZZZZ99999'))).toThrow();
    expect(() => assertMacPublisher('codex', mac)).toThrow();
  });
});

describe('provider CLI arguments and results', () => {
  it('builds fixed read-only argv and keeps the prompt off the command line', () => {
    expect(providerRunArguments({ provider: 'codex', model: 'gpt-6.3-astra', resumeSessionId: null, maxTurns: 12 }))
      .toEqual(['exec', '--json', '--sandbox', 'read-only', '--skip-git-repo-check', '--ignore-user-config', '--model', 'gpt-6.3-astra', '-']);
    expect(providerRunArguments({ provider: 'codex', model: 'gpt-6.3-astra', resumeSessionId: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', maxTurns: 1 }))
      .toEqual(['exec', 'resume', '--json', '--skip-git-repo-check', '--ignore-user-config', '-c', 'sandbox_mode="read-only"',
        '--model', 'gpt-6.3-astra', '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', '-']);
    const claude = providerRunArguments({ provider: 'claude', model: 'claude-opus-5-5', resumeSessionId: null, maxTurns: 5 });
    expect(claude).toEqual(['-p', '--model', 'claude-opus-5-5', '--output-format', 'json', '--tools', 'Read,Grep,Glob',
      '--strict-mcp-config', '--disable-slash-commands', '--max-turns', '5']);
    expect(claude.join(' ')).not.toMatch(/Bash|Edit|Write|dangerously/);
    expect(() => providerRunArguments({ provider: 'claude', model: '--dangerously-skip-permissions', resumeSessionId: null, maxTurns: 1 }))
      .toThrow('PROVIDER_CLI_MODEL_INVALID');
    expect(() => providerRunArguments({ provider: 'codex', model: 'gpt-6.3-astra', resumeSessionId: '--last', maxTurns: 1 }))
      .toThrow('PROVIDER_CLI_SESSION_INVALID');
  });

  it('trusts the provider verdict, not the exit code alone', () => {
    const ok = JSON.stringify({ type: 'result', is_error: false, result: 'PE-REQ-1 done', session_id: 'abcdef12-0000-4000-8000-000000000000',
      total_cost_usd: 0.06, modelUsage: { 'claude-opus-5-5': { inputTokens: 3 } } });
    expect(parseClaudeResult(ok, 0)).toMatchObject({ ok: true, answer: 'PE-REQ-1 done', observedModels: ['claude-opus-5-5'], costUsd: 0.06 });
    expect(parseClaudeResult(ok.replace('"is_error":false', '"is_error":true'), 0)).toMatchObject({ ok: false });
    expect(parseClaudeResult('not json', 0)).toMatchObject({ ok: false, error: expect.stringContaining('without a JSON result') });
    const events = [
      { type: 'thread.started', thread_id: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' },
      { type: 'item.completed', item: { type: 'agent_message', text: 'first' } },
      { type: 'item.completed', item: { type: 'agent_message', text: 'PE-REQ-2 final' } },
      { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 2 } }
    ].map(event => JSON.stringify(event)).join('\n');
    expect(parseCodexEvents(events, 0)).toMatchObject({ ok: true, answer: 'PE-REQ-2 final', sessionId: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
      usage: { input_tokens: 10, output_tokens: 2 } });
    expect(parseCodexEvents(events + '\n' + JSON.stringify({ type: 'turn.failed', error: { message: 'model not available' } }), 1))
      .toMatchObject({ ok: false, error: 'model not available' });
  });
  it('passes only the explicitly selected reasoning effort, without weakening the read-only CLI',()=>{
    const codex={provider:'codex' as const,model:'gpt-6.3-astra',resumeSessionId:null,maxTurns:2};
    const claude={provider:'claude' as const,model:'claude-opus-5-6',resumeSessionId:null,maxTurns:2};
    expect(providerRunArguments({...codex,reasoningEffort:'ultra'})).toContain('model_reasoning_effort="ultra"');
    expect(providerRunArguments({...claude,reasoningEffort:'high'})).toEqual(expect.arrayContaining(['--effort','high','Read,Grep,Glob']));
    expect(providerRunArguments({...claude,reasoningEffort:'xhigh'})).toContain('xhigh');
    expect(providerRunArguments(codex).join(' ')).not.toContain('model_reasoning_effort');
    expect(providerRunArguments(claude)).not.toContain('--effort');
    expect(()=>providerRunArguments({...claude,reasoningEffort:'ultra'})).toThrow('EFFORT_INVALID');
    expect(()=>providerRunArguments({...codex,reasoningEffort:'max'})).toThrow('EFFORT_INVALID');
    const output={type:'result',is_error:false,result:'review',session_id:'abcdef12-0000-4000-8000-000000000000',modelUsage:{'claude-opus-5-6':{}},effort:'high'};
    expect(parseClaudeResult(JSON.stringify(output),0).observedEfforts).toEqual(['high']);
    expect(parseClaudeResult(JSON.stringify({...output,effort:undefined}),0).observedEfforts).toBeUndefined();
  });

  it('reports login state without e-mail or account details', () => {
    expect(summarizeLogin('claude', JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'a@b.example' }), '', 0))
      .toEqual({ loggedIn: true, method: 'claude.ai', detail: 'claude.ai · firstParty' });
    expect(summarizeLogin('codex', 'Logged in using ChatGPT as person@example.com', '', 0))
      .toMatchObject({ loggedIn: true, method: 'chatgpt', detail: 'Logged in using ChatGPT as <email>' });
    expect(summarizeLogin('codex', '', 'Not logged in', 1)).toMatchObject({ loggedIn: false });
  });

  it('drops start-up variables that would change how the child CLI runs', () => {
    const env = providerChildEnvironment({ PATH: 'x', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--inspect', CLAUDECODE: '1', HOME: '/h' });
    expect(env).toMatchObject({ PATH: 'x', HOME: '/h', NO_COLOR: '1' });
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.CLAUDECODE).toBeUndefined();
  });

  it('shows the prompt size, digest and start in the native approval', () => {
    const request = {
      id: 'r', expiresAt: 1,
      binding: {
        owner: { sessionId: 's', runId: null, workerId: null },
        argv: ['C:\\claude.exe', '-p', '--model', 'claude-opus-5-5'], initialInput: null, cwd: 'C:\\p', cwdIdentity: '1:2',
        root: { grantId: 'p', canonicalPath: 'C:\\p', identity: '1:1', revision: 'x' },
        policy: { backend: 'Claude Code · Read, Grep and Glob tools only', fingerprint: 'f' }
      },
      network: 'allowed',
      providerRun: { label: 'Claude Code', promptCharacters: 10, promptSha256: 'a'.repeat(64), promptStart: 'Review\nthis' }
    } as NativeApprovalRequest;
    const detail = nativeCommandDetail(request)!;
    expect(detail).toContain('Prompt on standard input: 10 characters, SHA-256 aaaaaaaaaaaaaaaa');
    expect(detail).toContain('Prompt begins: "Review\\nthis"');
    expect(detail).toContain('Claude Code cannot change files in this run');
    expect(nativeCommandDetail({ ...request, network: 'denied' })).toBeNull();
  });
});

describe('provider CLI runs', () => {
  let dir: string;
  let roots: Root[];
  beforeAll(async () => {
    dir = await validateNewRoot(await mkdtemp(path.join(tmpdir(), 'eve-provider-cli-')), []);
    await mkdir(path.join(dir, 'repo'));
    roots = [{ name: 'proj', path: dir }];
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const binary = { provider: 'claude' as const, executable: process.execPath, sha256: 'b'.repeat(64), trust: 'authenticode' as const };
  function harness(options: { model?: string; effort?:'high'|'low'; decision?: 'allow_once' | 'deny'; output?: string; autoApprove?: boolean; child?:()=>ChildProcess; authProbe?:()=>string } = {}) {
    const owner = { sessionId: 'prime', runId: null, workerId: null };
    const generation = {};
    const sessions: ProviderSessionRecord[] = [];
    const launched: string[][] = [];
    const decide = vi.fn(async (_request: NativeApprovalRequest, _signal: AbortSignal) => options.decision ?? 'allow_once' as const);
    const output = options.output ?? JSON.stringify({ type: 'result', is_error: false, result: 'ANSWER', session_id: 'abcdef12-0000-4000-8000-000000000000',
      modelUsage: { 'claude-opus-5-5': {} } });
    const service = createProviderCliService({
      authority: () => ({ owner, roots, generation }),
      approvedModel: () => options.model ?? 'claude-opus-5-5',
      approvedEffort:()=>options.effort,
      autoApprove: () => options.autoApprove === true,
      discover: async () => ({ verified: binary, rejected: [] }),
      verify: async () => binary,
      decide,
      sessions: { has: record => sessions.some(entry => JSON.stringify(entry) === JSON.stringify(record)), add: record => { sessions.push(record); } },
      spawn: ((_command: string, args: readonly string[], spawnOptions: object) => {
        if(options.authProbe && args.at(-1)==='status')return spawn(process.execPath,['-e','process.stdout.write('+JSON.stringify(options.authProbe())+')'],spawnOptions);
        if(options.authProbe && args.at(-1)==='--version')return spawn(process.execPath,['-e',"process.stdout.write('fixture-version')"],spawnOptions);
        launched.push([...args]);
        if(options.child)return options.child();
        return spawn(process.execPath, ['-e', `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write(${JSON.stringify(output)});process.stderr.write('got '+s.length)})`], spawnOptions);
      }) as unknown as typeof spawn
    });
    return { service, decide, launched, sessions };
  }

  it('refuses to run without a model the user saved', async () => {
    const { service, decide } = harness({ model: '' });
    expect(await service.start({ provider: 'claude', workdir: '/proj/repo', prompt: 'p', resumeSessionId: null, maxTurns: 3, timeoutMinutes: 1 }))
      .toMatchObject({ ok: false, error: expect.stringContaining('PROVIDER_CLI_MODEL_NOT_APPROVED') });
    expect(decide).not.toHaveBeenCalled();
  });

  it('starts the CLI own sign-in, reports the state afterwards and lets a second click replace the first', async () => {
    const calls: string[][] = [];
    const children: Array<ReturnType<typeof spawn>> = [];
    let loggedIn = false;
    const signing = createProviderCliService({
      authority: () => null, approvedModel: () => '', decide: async () => 'deny',
      discover: async provider => ({ verified: { ...binary, provider }, rejected: [] }), verify: async () => binary,
      sessions: { has: () => false, add: () => {} },
      spawn: ((_command: string, args: readonly string[], options: object) => {
        calls.push([...args]);
        const status = args.at(-1) === 'status';
        const child = spawn(process.execPath, ['-e', status
          ? `process.stdout.write(${JSON.stringify(JSON.stringify({ loggedIn }))})`
          : 'process.stdin.resume()'], options);
        if (!status) children.push(child);
        return child;
      }) as unknown as typeof spawn
    });
    expect(await signing.signInState('claude')).toEqual({ installed: true, loggedIn: false });
    const first = signing.signIn('claude');
    await vi.waitFor(() => expect(children).toHaveLength(1));
    const second = signing.signIn('claude');
    await vi.waitFor(() => expect(children).toHaveLength(2));
    expect(await first).toEqual({ installed: true, loggedIn: false });
    loggedIn = true;
    children[1]!.stdin!.end();
    expect(await second).toEqual({ installed: true, loggedIn: true });
    expect(calls.filter(args => args.at(-1) === 'login')).toEqual([['auth', 'login'], ['auth', 'login']]);
    expect(providerSignInArguments('codex')).toEqual(['login']);
  });

  it('reports a missing CLI instead of starting a sign-in', async () => {
    const launch = vi.fn();
    const service = createProviderCliService({ authority: () => null, approvedModel: () => '', decide: async () => 'deny',
      discover: async () => ({ verified: null, rejected: [] }), sessions: { has: () => false, add: () => {} }, spawn: launch as unknown as typeof spawn });
    expect(await service.signIn('codex')).toEqual({ installed: false, loggedIn: null });
    expect(launch).not.toHaveBeenCalled();
  });

  it('launches nothing when the user denies the native approval', async () => {
    const { service, launched } = harness({ decision: 'deny' });
    expect(await service.start({ provider: 'claude', workdir: '/proj/repo', prompt: 'p', resumeSessionId: null, maxTurns: 3, timeoutMinutes: 1 }))
      .toMatchObject({ ok: false,notLaunched:'denied', error: expect.stringContaining('PROVIDER_CLI_DENIED') });
    expect(launched).toEqual([]);
  });

  const request = {provider:'claude' as const,workdir:'/proj/repo',prompt:'read the project',resumeSessionId:null,maxTurns:3,timeoutMinutes:1};
  it.each(['allow','dialog-deny','launcher-deny','stale','auth-before-send','auth-after-approval','auth-account-switch','auth-after-run','auth-at-delivery'] as const)('independent review: %s never implies apply, session resume or a Teamwork gate',async mode=>{
    let auth={loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty',subscriptionType:'pro',email:'fictional@example.invalid'};
    const {service,decide,launched,sessions}=harness({effort:'high',decision:mode==='launcher-deny'?'deny':'allow_once',
      authProbe:()=>{
        if(mode==='auth-after-run' && launched.length)auth={...auth,authMethod:'api-key'};
        return JSON.stringify(auth);
      }});
    decide.mockImplementationOnce(async()=>{
      if(mode==='auth-after-approval')auth={...auth,authMethod:'api-key'};
      if(mode==='auth-account-switch')auth={...auth,email:'another@example.invalid'};
      return mode==='launcher-deny'?'deny':'allow_once';
    });
    const identity=async(p:string)=>{const s=await stat(p,{bigint:true});return s.dev+':'+s.ino;};
    const packet=await freezeReviewPacket({proposalId:'p',baselineSha256:'b'.repeat(64),manifestSha256:'a'.repeat(64),rootIdentity:await identity(dir),
      projectIdentity:await identity(path.join(dir,'repo')),cwd:path.join(dir,'repo'),workdir:'/proj/repo',issuerSessionId:'worker',issuerWorkerId:'worker-1',primeSessionId:'prime'},1,
      async()=>({operation:'modify',path:'x.txt',kind:'text',text:'-old\n+new'}),async()=>true);
    const signal=new AbortController().signal;
    const ticket={id:'review-job',family:{primeSessionId:'prime',primeConversationId:'prime-chat',workerConversationId:'worker-chat',runId:'run'},packet,
      signal,used:true,expires:Date.now()+60_000};
    let sent=false; const dialogs:string[]=[];
    const {result,authCurrent}=await runProjectAgentReview(ticket,async()=>true,async()=>mode!=='stale',service,'en',async o=>{
      dialogs.push(o.detail??'');const btns=o.buttons!;
      if(btns.includes('Send for review')){
        sent=true;
        if(mode==='auth-before-send')auth={...auth,authMethod:'api-key'};
        return {response:mode==='dialog-deny'?0:btns.indexOf('Send for review')};
      }
      return {response:1};
    },p=>p==='claude',()=>true);
    expect(sent).toBe(true);
    expect(dialogs.some(d=>d.includes('working folder is not a read boundary'))).toBe(true);
    expect(dialogs.some(d=>d.includes(packet.prompt))).toBe(true);
    const successful=mode==='allow'||mode==='auth-at-delivery';
    expect(launched.length).toBe(successful||mode==='auth-after-run'?1:0);expect(sessions).toEqual([]);
    if(successful){
      expect(decide).toHaveBeenCalledOnce();
      expect(result).toMatchObject({status:'reviewed',answer:'ANSWER',jobId:'review-job',provider:'claude',packetDigest:packet.digest,observedEfforts:[]});
      if(!('cliRunId' in result))throw Error('missing run id');
      expect(await service.wait(result.cliRunId,1)).toBeNull();
      expect(await service.waitBoundReview(result.cliRunId,'forged',packet.digest,1)).toBeNull();
      expect(await service.waitBoundReview(result.cliRunId,'review-job','wrong',1)).toBeNull();
      expect(launched[0]).toContain('Read,Grep,Glob');
      expect(result).toMatchObject({cliLoginMethod:'claude.ai',cliReportedSubscription:'pro',executingAccount:null,actualBilling:null});
      expect(dialogs.some(d=>d.includes('Confirm the active CLI account and any charges'))).toBe(true);
      expect(await authCurrent()).toBe(true);
      if(mode==='auth-at-delivery'){
        auth={...auth,email:'new-account@example.invalid'};
        expect(await authCurrent()).toBe(false);
      }
    }else expect(result).not.toHaveProperty('answer');
    expect(JSON.stringify({result,dialogs})).not.toContain('example.invalid');
  });
  const tag = {runId:'owner-run',workflowId:'workflow',model:'claude-opus-5-5',current:()=>true};
  it('pins the selected effort to the actual launcher and refuses a role-authority override',async()=>{
    const {service,decide,launched}=harness({effort:'high'});
    expect(await service.start({...request,teamwork:{...tag,reasoningEffort:'low'}})).toMatchObject({ok:false,error:'TEAMWORK_PROVIDER_ROUTE_CHANGED'});
    expect(decide).not.toHaveBeenCalled();expect(launched).toHaveLength(0);
    const good=await service.start({...request,teamwork:{...tag,reasoningEffort:'high'}});
    expect(good.ok).toBe(true);
    if(!good.ok)throw Error(good.error);
    expect(launched[0]).toEqual(expect.arrayContaining(['--effort','high','Read,Grep,Glob']));
    expect(await service.wait(good.run.run_id,20)).toMatchObject({ok:true,requested_effort:'high',observed_efforts:[],effort_verified:null});
  });
  it('keeps the provider slot while approval is pending, then cancels only the matching Teamwork claim',async()=>{
    const {service,decide,launched}=harness();
    let approve!: (result:'allow_once')=>void;
    decide.mockImplementationOnce(async()=>new Promise(resolve=>{approve=resolve;}));
    const pending=service.start({...request,teamwork:tag});
    await vi.waitFor(()=>expect(approve).toBeTypeOf('function'));
    expect(await service.start(request)).toMatchObject({ok:false,notLaunched:'busy'});
    expect(service.cancelTeamwork({runId:'another',workflowId:tag.workflowId})).toEqual({pending:0,requested:[]});
    expect(service.cancelTeamwork({runId:tag.runId,workflowId:tag.workflowId})).toEqual({pending:1,requested:[]});
    expect(await pending).toMatchObject({ok:false});
    approve('allow_once');
    expect(launched).toHaveLength(0);
    expect(service.isBusy('claude')).toBe(false);
  });

  it('requests cancellation only of tagged CLI runs and retains the slot until actual close',async()=>{
    const children:Array<EventEmitter & {kill:ReturnType<typeof vi.fn>}>=[];
    const {service}=harness({child:()=>{
      const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:vi.fn(()=>true)});
      children.push(child);
      return child as unknown as ChildProcess;
    }});
    const own=await service.start({...request,teamwork:tag});
    expect(own.ok).toBe(true);
    if(!own.ok)throw Error(own.error);
    expect(service.cancelTeamwork({runId:tag.runId,workflowId:'wrong'})).toEqual({pending:0,requested:[]});
    expect(children[0]!.kill).not.toHaveBeenCalled();
    expect(service.cancelTeamwork({sessionId:'prime'}).requested).toEqual([{run_id:own.run.run_id,state:'cancelled',process_exited:false,signal_sent:true}]);
    expect(children[0]!.kill).toHaveBeenCalledOnce();
    children[0]!.emit('error',new Error('not a close receipt'));
    expect(service.isBusy('claude')).toBe(true);
    expect(await service.start(request)).toMatchObject({ok:false,notLaunched:'busy'});
    children[0]!.emit('close',null);
    expect(await service.wait(own.run.run_id,1)).toMatchObject({state:'cancelled',process_exited:true,ok:false});
    const ordinary=await service.start(request);
    if(!ordinary.ok)throw Error(ordinary.error);
    expect(service.cancelTeamwork({all:true})).toEqual({pending:0,requested:[]});
    expect(children[1]!.kill).not.toHaveBeenCalled();
    children[1]!.emit('close',1);
  });

  it('signals a live run again only after a failed signal and can target one exact Teamwork reference',async()=>{
    const kill=vi.fn(():boolean=>true).mockReturnValueOnce(false);
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill});
    const {service}=harness({child:()=>child as unknown as ChildProcess});
    const own=await service.start({...request,teamwork:tag});
    if(!own.ok)throw Error(own.error);
    const exact={runId:tag.runId,workflowId:tag.workflowId,reference:own.run.run_id};
    expect(service.cancelTeamwork({...exact,reference:'another-run'})).toEqual({pending:0,requested:[]});
    expect(kill).not.toHaveBeenCalled();
    expect(service.cancelTeamwork(exact).requested).toMatchObject([{state:'cancelled',signal_sent:false}]);
    expect(service.isBusy('claude')).toBe(true);
    expect(service.cancel(own.run.run_id)).toMatchObject({state:'cancelled',process_exited:false,cancellation_signal_sent:true});
    service.cancel(own.run.run_id);
    expect(kill).toHaveBeenCalledTimes(2);
    child.emit('close',null);
    service.cancel(own.run.run_id);
    expect(kill).toHaveBeenCalledTimes(2);
    expect(service.isBusy('claude')).toBe(false);
  });

  it('refuses folders outside the approved roots and unknown resume sessions', async () => {
    const { service, decide } = harness();
    expect(await service.start({ provider: 'claude', workdir: '/elsewhere', prompt: 'p', resumeSessionId: null, maxTurns: 3, timeoutMinutes: 1 }))
      .toMatchObject({ ok: false, error: expect.stringContaining('PROVIDER_CLI_FOLDER_NOT_APPROVED') });
    expect(await service.start({ provider: 'claude', workdir: '/proj/repo', prompt: 'p', resumeSessionId: 'abcdef12-0000-4000-8000-000000000000', maxTurns: 3, timeoutMinutes: 1 }))
      .toMatchObject({ ok: false, error: expect.stringContaining('PROVIDER_CLI_SESSION_UNKNOWN') });
    expect(decide).not.toHaveBeenCalled();
  });

  it('runs an approved read-only packet, returns the verified answer and allows exact resume', async () => {
    const { service, decide, launched, sessions } = harness();
    const prompt = 'PE-REQ-3 review the repo';
    const started = await service.start({ provider: 'claude', workdir: '/proj/repo', prompt, resumeSessionId: null, maxTurns: 3, timeoutMinutes: 1 });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const shown = decide.mock.calls[0]![0];
    expect(shown.providerRun).toMatchObject({ label: 'Claude Code', promptCharacters: prompt.length, promptStart: prompt });
    expect(shown.binding.argv).toEqual([process.execPath, ...launched[0]!]);
    const result = await service.wait(started.run.run_id, 20);
    expect(result).toMatchObject({ state: 'finished', ok: true, answer: 'ANSWER', model_verified: true,
      session_id: 'abcdef12-0000-4000-8000-000000000000' });
    expect(sessions).toHaveLength(1);
    const resumed = await service.start({ provider: 'claude', workdir: '/proj/repo', prompt: 'follow up',
      resumeSessionId: 'abcdef12-0000-4000-8000-000000000000', maxTurns: 3, timeoutMinutes: 1 });
    expect(resumed.ok).toBe(true);
    expect(launched[1]).toContain('--resume');
    if (resumed.ok) await service.wait(resumed.run.run_id, 20);
  });

  it('follows the Run programs auto-approve setting without showing a dialog', async () => {
    const { service, decide, launched } = harness({ autoApprove: true });
    const started = await service.start({ provider: 'claude', workdir: '/proj/repo', prompt: 'auto', resumeSessionId: null, maxTurns: 3, timeoutMinutes: 1 });
    if (!started.ok) throw new Error(started.error);
    expect(decide).not.toHaveBeenCalled();
    expect(launched).toHaveLength(1);
    expect(await service.wait(started.run.run_id, 20)).toMatchObject({ state: 'finished', ok: true });
  });

  it('reports a provider error as a failed run with the model unverified', async () => {
    const { service } = harness({ output: JSON.stringify({ type: 'result', is_error: true, subtype: 'error_during_execution',
      session_id: 'abcdef12-0000-4000-8000-000000000000', modelUsage: { 'claude-fable-5-2': {} } }) });
    const started = await service.start({ provider: 'claude', workdir: '/proj/repo', prompt: 'x', resumeSessionId: null, maxTurns: 3, timeoutMinutes: 1 });
    if (!started.ok) throw new Error(started.error);
    expect(await service.wait(started.run.run_id, 20)).toMatchObject({ state: 'failed', ok: false, model_verified: false,
      error: 'error_during_execution' });
  });
});
