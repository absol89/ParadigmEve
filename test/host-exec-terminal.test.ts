import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultConfig, effectiveCapabilities, getConfig, initConfigPath, saveConfig } from '../src/main/config.js';
import { initDurableStore, resetDurableForTests } from '../src/main/durable.js';
import {
  approveHostExecLaunch,
  hostExecLaunchPrompt,
  installHostExecPresenter,
  type HostExecPrompt
} from '../src/main/codex/host-exec-approval.js';
import { restoreNativeDelegations } from '../src/main/native-delegation.js';
import { joinDeferred, setDeferredWaitForTests } from '../src/main/mcp/deferred-call.js';
import type { ProjectSandbox } from '../src/main/codex/project-sandbox.js';
import { forgetExposedSurface, startMcpServer, type McpEndpoint } from '../src/main/mcp/server.js';
import { validateNewRoot } from '../src/main/sandbox.js';
import { initSessionStore, resetSessionStoreForTests, unsetSessionRootForTests } from '../src/main/session/store.js';

let project = '';
let outside = '';
let endpoint: McpEndpoint | null = null;
let prompts: HostExecPrompt[] = [];
let answer = true;
let projectSandbox: ProjectSandbox | null = null;
const node = process.execPath;

afterEach(async () => {
  if (endpoint) await endpoint.stop().catch(() => undefined);
  endpoint = null;
  installHostExecPresenter(null);
  setDeferredWaitForTests(null);
  forgetExposedSurface();
  projectSandbox = null;
  resetSessionStoreForTests();
  unsetSessionRootForTests();
  resetDurableForTests();
  for (const dir of [project, outside]) if (dir) await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  project = outside = '';
  prompts = [];
  answer = true;
});

async function serve(options: { host: boolean; auto: boolean }): Promise<string> {
  project = await validateNewRoot(await fs.mkdtemp(path.join(os.tmpdir(), 'eve-term-')), []);
  outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'eve-outside-')));
  initConfigPath(project);
  initSessionStore(project);
  initDurableStore(project);
  await restoreNativeDelegations();
  await saveConfig({
    ...defaultConfig(),
    roots: [{ name: 'proj', path: project }],
    readOnly: false,
    unsandboxedProgramsEnabled: options.host,
    unsandboxedProgramsAutoApprove: options.auto
  });
  installHostExecPresenter(async prompt => {
    prompts.push(prompt);
    return answer;
  });
  endpoint = await startMcpServer(() => ({
    roots: getConfig().roots,
    caps: effectiveCapabilities(getConfig()),
    readOnly: false,
    sessionTools: false,
    agentTools: false,
    ...(projectSandbox ? { projectSandbox } : {})
  }));
  return endpoint.url;
}

function sseJson(body: string): any {
  const data = body.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
  return JSON.parse(data === '' ? body : data);
}

async function rpc(url: string, method: string, params: object, headers: Record<string, string> = {}): Promise<any> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  });
  expect(response.status).toBe(200);
  return sseJson(await response.text()).result;
}

async function call(url: string, name: string, args: object, headers: Record<string, string> = {}): Promise<{ text: string; isError: boolean; structured: any }> {
  const result = await rpc(url, 'tools/call', { name, arguments: args }, headers);
  return {
    text: result.content?.map((part: { text?: string }) => part.text ?? '').join('\n') ?? '',
    isError: result.isError === true,
    structured: result.structuredContent
  };
}

const enter = process.platform === 'win32' ? '\r' : '\n';
const quoted = (file: string) => process.platform === 'win32' ? `& '${node}' '${file}'` : `'${node}' '${file}'`;

describe('restored host terminal', () => {
  it('stays absent until the user opts in', async () => {
    const url = await serve({ host: false, auto: false });
    const names = (await rpc(url, 'tools/list', {})).tools.map((tool: { name: string }) => tool.name);
    expect(names).not.toContain('exec_command');
    expect(names).not.toContain('write_stdin');
  });

  it('runs general shell work in approved folders without a prompt when auto-approve is on', async () => {
    const url = await serve({ host: true, auto: true });
    const names = (await rpc(url, 'tools/list', {})).tools.map((tool: { name: string }) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['exec_command', 'write_stdin']));
    const command = process.platform === 'win32'
      ? "$env:EVE_SETUP = 'ready'; Set-Content -LiteralPath made.txt -Value $env:EVE_SETUP; Get-Content made.txt"
      : 'export EVE_SETUP=ready; echo "$EVE_SETUP" > made.txt; cat made.txt';
    const result = await call(url, 'exec_command', { cmd: command, workdir: '/proj' });
    expect(result.isError, result.text).toBe(false);
    expect(result.text).toContain('ready');
    expect(result.text).toContain('auto-approved');
    expect((await fs.readFile(path.join(project, 'made.txt'), 'utf8')).trim()).toBe('ready');
    expect(prompts).toHaveLength(0);
  });

  it('asks Run once in approved folders when auto-approve is off, and runs nothing on Deny', async () => {
    const url = await serve({ host: true, auto: false });
    const command = process.platform === 'win32' ? 'Set-Content -LiteralPath denied.txt -Value x' : 'echo x > denied.txt';
    answer = false;
    const denied = await call(url, 'exec_command', { cmd: command, workdir: '/proj' });
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('EXEC_APPROVAL_DENIED');
    await expect(fs.access(path.join(project, 'denied.txt'))).rejects.toThrow();
    expect(prompts[0]!.detail).toContain(command);
    expect(prompts[0]!.detail).toContain(project);
    answer = true;
    const allowed = await call(url, 'exec_command', { cmd: command, workdir: '/proj' });
    expect(allowed.isError, allowed.text).toBe(false);
    expect(allowed.text).toContain('Run once');
    await fs.access(path.join(project, 'denied.txt'));
    expect(prompts).toHaveLength(2);
  });

  it('always asks for an exact native folder outside approved folders, even with auto-approve on', async () => {
    const url = await serve({ host: true, auto: true });
    const command = process.platform === 'win32' ? '(Get-Location).Path' : 'pwd -P';
    answer = false;
    const denied = await call(url, 'exec_command', { cmd: command, workdir: outside });
    expect(denied.text).toContain('EXEC_APPROVAL_DENIED');
    expect(prompts[0]!.title).toContain('outside approved folders');
    expect(prompts[0]!.detail).toContain('Outside approved folders');
    answer = true;
    const allowed = await call(url, 'exec_command', { cmd: command, workdir: outside });
    expect(allowed.isError, allowed.text).toBe(false);
    expect(allowed.text.toLowerCase()).toContain(outside.toLowerCase());
    expect(allowed.text).toContain('No folder grant was added');
    expect(prompts).toHaveLength(2);
  });

  it('keeps a live session with stdin and polling, and gates input only when prompts apply', async () => {
    const url = await serve({ host: true, auto: true });
    await fs.writeFile(path.join(project, 'echo.js'),
      "process.stdin.setEncoding('utf8'); console.log('READY'); process.stdin.on('data', d => { if (d.includes('quit')) { console.log('BYE'); process.exit(0); } console.log('GOT:' + d.trim()); });");
    const started = await call(url, 'exec_command', { cmd: quoted('echo.js'), workdir: '/proj', tty: true, yield_time_ms: 1500 });
    const session = started.structured?.session_id;
    expect(typeof session, started.text).toBe('number');
    const poll = await call(url, 'write_stdin', { session_id: session, chars: '', yield_time_ms: 1000 });
    expect(poll.isError, poll.text).toBe(false);
    const sent = await call(url, 'write_stdin', { session_id: session, chars: 'hello' + enter, yield_time_ms: 1500 });
    expect(sent.text).toContain('GOT:hello');
    expect(prompts).toHaveLength(0);
    await saveConfig({ ...getConfig(), unsandboxedProgramsAutoApprove: false });
    answer = false;
    const refused = await call(url, 'write_stdin', { session_id: session, chars: 'secret' + enter });
    expect(refused.text).toContain('WRITE_STDIN_DENIED');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.detail).toContain('secret');
    answer = true;
    const finished = await call(url, 'write_stdin', { session_id: session, chars: 'quit' + enter, yield_time_ms: 5000 });
    expect(finished.text).toContain('BYE');
    expect(finished.text).not.toContain('GOT:secret');
    expect(prompts).toHaveLength(2);
  });
});

describe('switching Run unsandboxed while Eve runs', () => {
  it('keeps the terminal in the advertised list across a switch, so ChatGPT needs no Refresh to get it back', async () => {
    const url = await serve({ host: true, auto: true });
    const sandbox = { run: async () => { throw new Error('unused'); } } as unknown as ProjectSandbox;
    projectSandbox = sandbox;
    const advertised = () => {
      const names: string[] = [];
      endpoint!.publication!('core', (_name, _version, _instructions, tools) => { names.push(...tools.map(tool => tool.name)); });
      return names;
    };
    const args = { action: 'run', workdir: '/proj', script: 'a.mjs', inputs: ['.'] };
    expect(advertised()).toContain('exec_command');
    expect(advertised()).not.toContain('sandbox_project');
    await saveConfig({ ...getConfig(), unsandboxedProgramsEnabled: false, unsandboxedProgramsAutoApprove: false });
    expect(advertised()).toContain('sandbox_project');
    expect(advertised()).toContain('exec_command');
    expect((await call(url, 'sandbox_project', args)).text).toContain('SANDBOX_UNAVAILABLE');
    expect((await call(url, 'exec_command', { cmd: 'echo no', workdir: '/proj' })).isError).toBe(true);
    await saveConfig({ ...getConfig(), unsandboxedProgramsEnabled: true });
    expect(advertised()).toEqual(expect.arrayContaining(['exec_command', 'write_stdin', 'sandbox_project']));
    expect((await call(url, 'sandbox_project', args)).text).toContain('SANDBOX_UNAVAILABLE');
  });
});

describe('slow approvals', () => {
  it('shows one popup and runs the command once when a resent call collects a late Run once', async () => {
    const url = await serve({ host: true, auto: false });
    let choose!: (value: boolean) => void;
    installHostExecPresenter(prompt => {
      prompts.push(prompt);
      return new Promise<boolean>(resolve => { choose = resolve; });
    });
    setDeferredWaitForTests(50);
    const headers = { 'x-request-id': randomUUID() };
    const command = process.platform === 'win32' ? 'Add-Content -LiteralPath runs.txt -Value ran' : 'echo ran >> runs.txt';
    const args = { cmd: command, workdir: '/proj' };
    const first = await call(url, 'exec_command', args, headers);
    expect(first.text).toContain('EXEC_APPROVAL_PENDING');
    await expect(fs.access(path.join(project, 'runs.txt'))).rejects.toThrow();
    choose(true);
    const second = await call(url, 'exec_command', args, headers);
    expect(second.isError, second.text).toBe(false);
    expect(second.text).toContain('Run once');
    expect(prompts).toHaveLength(1);
    expect((await fs.readFile(path.join(project, 'runs.txt'), 'utf8')).trim()).toBe('ran');
    expect((await call(url, 'exec_command', args, headers)).text).toContain('EXEC_APPROVAL_PENDING');
    expect(prompts).toHaveLength(2);
    choose(false);
  });

  it('answers pending, then runs once when the same call joins the popup', async () => {
    setDeferredWaitForTests(30);
    let release!: (value: string) => void;
    let starts = 0;
    const start = () => { starts++; return new Promise<string>(resolve => { release = resolve; }); };
    expect(await joinDeferred('k', start)).toEqual({ state: 'pending' });
    setDeferredWaitForTests(5_000);
    const resent = joinDeferred('k', start);
    const latest = joinDeferred('k', start);
    expect(await resent).toEqual({ state: 'pending' });
    release('approved');
    expect(await latest).toEqual({ state: 'ready', value: 'approved' });
    expect(starts).toBe(1);
    void joinDeferred('k', start);
    expect(starts).toBe(2);
  });

  it('keeps a late decision for the next identical call, then drops it', async () => {
    setDeferredWaitForTests(5);
    const dropped: string[] = [];
    const slow = () => new Promise<string>(resolve => setTimeout(() => resolve('late'), 40));
    const options = { keepMs: 60, onDrop: (value: string) => { dropped.push(value); } };
    expect((await joinDeferred('late', slow, options)).state).toBe('pending');
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(await joinDeferred('late', slow, options)).toEqual({ state: 'ready', value: 'late' });
    expect((await joinDeferred('late', slow, options)).state).toBe('pending');
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(dropped).toEqual(['late']);
  });

  it('passes a failure to the call that collects it', async () => {
    await expect(joinDeferred('broken', async () => { throw new Error('SANDBOX_BUSY'); })).rejects.toThrow('SANDBOX_BUSY');
  });
});

describe('approval policy', () => {
  const launch = { requester: 'Eve', shell: '/bin/bash', commands: ['make'], workdir: '/proj', nativeWorkdir: '/work/proj', outside: false, tty: false };

  it('refuses outside work and read-only work without the opt-in', async () => {
    const config = { ...defaultConfig(), roots: [{ name: 'proj', path: '/work/proj' }] };
    expect(await approveHostExecLaunch({ ...launch, outside: true }, config)).toEqual({ ok: false, reason: 'unavailable' });
    expect(await approveHostExecLaunch(launch, { ...config, readOnly: true, unsandboxedProgramsEnabled: true }))
      .toEqual({ ok: false, reason: 'unavailable' });
    expect(await approveHostExecLaunch(launch, { ...config, unsandboxedProgramsEnabled: true }))
      .toEqual({ ok: false, reason: 'unavailable' });
  });

  it('shows every batch command and refuses to hide an oversized one', () => {
    const prompt = hostExecLaunchPrompt({ ...launch, commands: ['npm ci', 'npm run build'], tty: true })!;
    expect(prompt.detail).toContain('1. npm ci');
    expect(prompt.detail).toContain('2. npm run build');
    expect(prompt.detail).toContain('later input from Eve');
    expect(hostExecLaunchPrompt({ ...launch, commands: ['x'.repeat(7000)] })).toBeNull();
    expect(hostExecLaunchPrompt({ ...launch, commands: ['echo \u202egnp.exe'] })!.detail).toContain('\\u202e');
  });
});
