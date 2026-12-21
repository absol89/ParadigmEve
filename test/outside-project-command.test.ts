import { mkdir, mkdtemp, realpath, rename, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { nativeCommandDetail } from '../src/main/codex/command-approval-native.js';
import { createUnsandboxedProgramRuntime, type UnsandboxedProgramBackend } from '../src/main/codex/contained-program-runtime.js';
import { runProjectCommand, type ContainedProgramAuthority } from '../src/main/mcp/contained-program-tool.js';

async function fixture(fn: (f: {
  base: string; selected: string; approved: string; managed: string;
  prepare: ReturnType<typeof vi.fn<UnsandboxedProgramBackend['prepare']>>;
  dispatch: ReturnType<typeof vi.fn<UnsandboxedProgramBackend['dispatch']>>;
  decide: ReturnType<typeof vi.fn<Parameters<typeof createUnsandboxedProgramRuntime>[0]['decideNative']>>;
  state: ContainedProgramAuthority; run: (override?: object) => ReturnType<typeof runProjectCommand>;
}) => Promise<void>) {
  const base = await mkdtemp(path.join(await realpath(tmpdir()), 'eve-outside-scope-'));
  const [selected, approved, managed] = ['external', 'approved', 'managed'].map(name => path.join(base, name)) as [string, string, string];
  try {
    await Promise.all([mkdir(selected), mkdir(approved), mkdir(managed)]);
    const state: ContainedProgramAuthority = {
      generation: {}, roots: [{ name: 'project', path: approved }], managedRoots: [{ name: 'appdata', path: managed }],
      owner: { sessionId: 'live-prime', runId: null, workerId: null }
    };
    const prepare = vi.fn<UnsandboxedProgramBackend['prepare']>(async command => ({
      binding: {},
      preview: { program: command.project!, argv: command.argv, approvedRoot: command.approvedRoot,
        cwd: command.cwd, inputDigests: [], originalWrites: true, shellSha: 'a'.repeat(64) }
    }));
    const dispatch = vi.fn<UnsandboxedProgramBackend['dispatch']>(async (_, { beforeLaunch }) => {
      if (!await beforeLaunch()) throw new Error('test launch fence refused');
      return { staging: 'direct', originalWrites: true, exitCode: 0, stdout: 'EXTERNAL_OK', stderr: '' };
    });
    const backend: UnsandboxedProgramBackend = {
      mode: 'unsandboxed', executable: 'test-node', executableIdentity: 'test-pin', policyFingerprint: 'test-mode',
      prepare, dispatch, discard: async () => {}
    };
    const decide = vi.fn<Parameters<typeof createUnsandboxedProgramRuntime>[0]['decideNative']>().mockResolvedValue('allow_once');
    const runtime = createUnsandboxedProgramRuntime({
      authority: () => state, backend: () => backend, autoApprove: () => true, decideNative: decide
    });
    const run = (override: object = {}) => runProjectCommand(runtime, {
      outsideWorkdir: selected, program: 'bash', args: ['printf EXTERNAL_OK'], ...override
    });
    await fn({ base, selected, approved, managed, prepare, dispatch, decide, state, run });
  } finally {
    for (const dir of [selected, selected + '-old', approved, managed]) {
      await rmdir(dir).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    }
    await rmdir(base);
  }
}

it('presents the exact native target and requires a fresh click on every outside run despite auto-approval', async () => {
  await fixture(async f => {
    f.decide.mockResolvedValueOnce('deny');
    expect((await f.run()).isError).toBe(true);
    expect(f.dispatch).not.toHaveBeenCalled();
    const prompt = nativeCommandDetail(f.decide.mock.calls[0]![0]);
    expect(prompt).toContain(JSON.stringify(f.selected));
    expect(prompt).toContain('Outside approved folders. Run once does not add a folder grant.');
    expect(prompt).toContain('Unsandboxed');
    for (let i = 0; i < 2; i++) {
      const result = await f.run();
      expect(result.isError).not.toBe(true);
      expect(result.content[0]).toMatchObject({ text: expect.stringContaining('"approval":"native-allow-once"') });
      expect(result.content[0]).toMatchObject({ text: expect.stringContaining('"scope":"temporary-outside-approved-folders"') });
    }
    expect(f.decide).toHaveBeenCalledTimes(3);
    expect(f.dispatch).toHaveBeenCalledTimes(2);
    expect(f.state.roots).toEqual([{ name: 'project', path: f.approved }]);
  });
});

it('refuses outside mode for protected or ambiguous targets and for non-shell requests', async () => {
  await fixture(async f => {
    for (const override of [{ workdir: '/project' }, { outsideWorkdir: f.approved },
        { outsideWorkdir: f.managed }, { outsideWorkdir: f.base },
        { outsideWorkdir: f.selected + path.sep + '..' }, { outsideWorkdir: 'relative/path' },
        { program: 'git', args: ['status'] }]) {
      expect((await f.run(override)).isError).toBe(true);
    }
    f.state.owner = { sessionId: 'worker', runId: 'run', workerId: 'worker' };
    expect((await f.run()).isError).toBe(true);
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.decide).not.toHaveBeenCalled();
  });
});

it('does not consume an outside-folder click after the caller authority changes', async () => {
  await fixture(async f => {
    f.decide.mockImplementationOnce(async () => {
      f.state.generation = {};
      return 'allow_once';
    });
    expect((await f.run()).isError).toBe(true);
    expect(f.decide).toHaveBeenCalledOnce();
    expect(f.dispatch).not.toHaveBeenCalled();
  });
});

it('withholds dispatch when the directory identity changes during the prompt', async () => {
  await fixture(async f => {
    f.decide.mockImplementationOnce(async () => {
      await rename(f.selected, f.selected + '-old');
      await mkdir(f.selected);
      return 'allow_once';
    });
    expect((await f.run()).isError).toBe(true);
    expect(f.decide).toHaveBeenCalledOnce();
    expect(f.dispatch).not.toHaveBeenCalled();
  });
});
