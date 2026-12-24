import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setDeferredWaitForTests } from '../src/main/mcp/deferred-call.js';
import { joinContainedProgramTool, runContainedProgramTool, type ContainedProgramAuthority, type ContainedProgramToolRuntime } from '../src/main/mcp/contained-program-tool.js';

const temp: string[] = [];
afterEach(async () => {
  setDeferredWaitForTests(null);
  for (const dir of temp.splice(0)) await rm(dir, { recursive: true, force: true });
});

const args = { workdir: '/project/child', script: 'probe.mjs', inputs: ['probe.mjs'], args: ['--literal', 'two words'] };

async function fixture() {
  const base = await mkdtemp(path.join(await realpath(tmpdir()), 'eve-contained-program-route-'));
  temp.push(base);
  const approved = path.join(base, 'approved');
  const child = path.join(approved, 'child');
  await mkdir(child, { recursive: true });
  await writeFile(path.join(child, 'probe.mjs'), 'console.log("contained")');
  let state: ContainedProgramAuthority | null = {
    generation: {},
    roots: [{ name: 'project', path: approved }],
    owner: { sessionId: 'live-owner', runId: null, workerId: null }
  };
  const reachedRunner = vi.fn();
  const nativeDecision = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
  const execute = vi.fn<ContainedProgramToolRuntime['execute']>(async (request, stillAuthorized) => {
    if (!await nativeDecision()) return { status: 'denied' };
    if (!await stillAuthorized()) return { status: 'changed-or-expired' };
    reachedRunner(request);
    return { status: 'finished', exitCode: 0, stdout: 'contained', stderr: '', originalWrites: false };
  });
  const runtime: ContainedProgramToolRuntime = { authority: () => state, execute };
  return { runtime, execute, reachedRunner, nativeDecision, approved, child,
    getState: () => state!, setState: (value: ContainedProgramAuthority | null) => { state = value; } };
}

describe('approved-folder program tool admission', () => {
  it.each(['unsandboxed', 'keep', 'args', 'app', 'worker', 'prime-without-call'] as const)(
    'does not launch a Teamwork test under disallowed context: %s', async which => {
      const f = await fixture();
      const request = { ...args, args: which === 'args' ? ['surprise'] : [],
        ...(which === 'keep' ? { keep: ['result.json'] } : {}), teamwork: { id: 'd496b10f-64e8-4ed1-bf1a-0aad1ecf4ca7', revision: 1 } };
      f.runtime.mode = () => which === 'unsandboxed' ? 'unsandboxed' : 'contained';
      const state = f.getState();
      if (which === 'app') f.setState({ ...state,
        appTurn: { signal: new AbortController().signal, outputRecipient: 'other', revalidate: async () => true } });
      if (which === 'worker') f.setState({ ...state, owner: { ...state.owner, workerId: 'worker-1', runId: 'other-run' } });
      expect((await runContainedProgramTool(f.runtime, request)).isError).toBe(true);
      expect(f.execute).not.toHaveBeenCalled();
    });

  it('passes only the exact approved child and structured argv to the trusted runner', async () => {
    const f = await fixture();
    const result = await runContainedProgramTool(f.runtime, args);
    expect(result.isError).not.toBe(true);
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('"originalWrites":false') });
    expect(f.reachedRunner).toHaveBeenCalledWith(expect.objectContaining({
      approvedRoot: await realpath(f.approved),
      cwd: await realpath(f.child),
      argv: ['probe.mjs', '--literal', 'two words'],
      files: ['probe.mjs']
    }));
  });

  it.each([
    { workdir: '/project' }, { workdir: '/elsewhere/child' }, { workdir: '/project/../outside' }, { workdir: '/project/missing' },
    { inputs: ['other.mjs'] }, { inputs: ['probe.mjs', 'PROBE.MJS'] }, { inputs: ['probe.mjs', '../other.js'] },
    { script: '-e' }, { args: ['has\u0000nul'] }, { env: { PATH: 'untrusted' } }, { cmd: 'node probe.mjs' }
  ])('refuses invalid or unapproved input %j before preparation', async change => {
    const f = await fixture();
    expect((await runContainedProgramTool(f.runtime, { ...args, ...change })).isError).toBe(true);
    expect(f.execute).not.toHaveBeenCalled();
  });

  it('refuses managed roots and disabled or absent settings', async () => {
    const f = await fixture();
    const start = f.getState();
    f.setState({ ...start, roots: [{ name: 'appdata', path: f.approved }] });
    expect((await runContainedProgramTool(f.runtime, { ...args, workdir: '/appdata/child' })).isError).toBe(true);
    f.setState(null);
    expect((await runContainedProgramTool(f.runtime, args)).isError).toBe(true);
    expect(f.execute).not.toHaveBeenCalled();
  });

  it('answers pending while the approval is open and runs the program once', async () => {
    setDeferredWaitForTests(20);
    const f = await fixture();
    let decide!: (allowed: boolean) => void;
    f.nativeDecision.mockImplementation(() => new Promise<boolean>(resolve => { decide = resolve; }));
    const pending = { text: expect.stringContaining('"status":"pending"') };
    expect((await joinContainedProgramTool(f.runtime, args)).content[0]).toMatchObject(pending);
    expect((await joinContainedProgramTool(f.runtime, args)).content[0]).toMatchObject(pending);
    await vi.waitFor(() => expect(f.nativeDecision).toHaveBeenCalledTimes(1), { timeout: 5_000 });
    setDeferredWaitForTests(5_000);
    const owner = f.getState();
    f.setState({ ...owner, owner: { ...owner.owner, sessionId: 'other-chat' } });
    f.nativeDecision.mockResolvedValueOnce(false);
    expect((await joinContainedProgramTool(f.runtime, args)).content[0]).toMatchObject({ text: expect.stringContaining('denied') });
    f.setState(owner);
    decide(true);
    expect((await joinContainedProgramTool(f.runtime, args)).content[0]).toMatchObject({ text: expect.stringContaining('"stdout":"contained"') });
    expect(f.reachedRunner).toHaveBeenCalledTimes(1);
    expect(f.nativeDecision).toHaveBeenCalledTimes(2);
  });

  it('does not reach dispatch when the human denies', async () => {
    const f = await fixture();
    f.nativeDecision.mockResolvedValue(false);
    expect((await runContainedProgramTool(f.runtime, args)).content[0]).toMatchObject({ text: expect.stringContaining('denied') });
    expect(f.reachedRunner).not.toHaveBeenCalled();
  });

  it.each(['removed root', 'regranted root', 'changed owner'] as const)('rejects approval if the live authority changed: %s', async change => {
    const f = await fixture();
    f.nativeDecision.mockImplementation(async () => {
      const current = f.getState();
      if (change === 'removed root') f.setState({ ...current, roots: [] });
      else if (change === 'regranted root') f.setState({ ...current, generation: {} });
      else f.setState({ ...current, owner: { ...current.owner, sessionId: 'another-owner' } });
      return true;
    });
    expect((await runContainedProgramTool(f.runtime, args)).content[0]).toMatchObject({ text: expect.stringContaining('changed-or-expired') });
    expect(f.reachedRunner).not.toHaveBeenCalled();
  });
});
