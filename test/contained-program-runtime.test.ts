import { mkdtemp, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createContainedProgramRuntime, type QualifiedSnapshotBackend } from '../src/main/codex/contained-program-runtime.js';
import { runContainedProgramTool, type ContainedProgramAuthority } from '../src/main/mcp/contained-program-tool.js';

const temp: string[] = [];
afterEach(async () => {
  for (const dir of temp.splice(0)) await rm(dir, { recursive: true, force: true });
});

const args = { workdir: '/project/child', script: 'probe.mjs', inputs: ['probe.mjs'], args: ['two words'] };

async function fixture() {
  const base = await mkdtemp(path.join(await realpath(tmpdir()), 'eve-contained-program-runtime-'));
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
  let auto = false;
  const reachedProgram = vi.fn();
  const nativeDecision = vi.fn<Parameters<typeof createContainedProgramRuntime>[0]['decideNative']>();
  nativeDecision.mockResolvedValue('allow_once');
  const afterProbe = vi.fn<() => Promise<void>>().mockResolvedValue();
  const backend = {
    executable: 'C:/Trusted/node.exe', executableIdentity: 'test-node-pin', policyFingerprint: 'test-offline-identity',
    prepare: vi.fn<QualifiedSnapshotBackend['prepare']>(async command => ({
      binding: {},
      preview: {
        program: 'node', argv: [...command.argv], approvedRoot: command.approvedRoot, cwd: command.cwd,
        stagedInputDigests: command.files.map(relativePath => ({ relativePath, sha256: 'a'.repeat(64) })),
        originalWrites: false
      }
    })),
    dispatch: vi.fn<QualifiedSnapshotBackend['dispatch']>(async (_binding, options) => {
      await afterProbe();
      if (!await options.beforeLaunch()) throw new Error('Current grant refused final dispatch');
      reachedProgram();
      return { staging: 'copy', exitCode: 0, stdout: 'contained', stderr: '', originalWrites: false };
    }),
    discard: vi.fn<QualifiedSnapshotBackend['discard']>(async () => {})
  } satisfies QualifiedSnapshotBackend;
  const runtime = createContainedProgramRuntime({ authority: () => state, backend: () => backend, autoApprove: () => auto, decideNative: nativeDecision });
  return { runtime, backend, nativeDecision, afterProbe, reachedProgram, child, setAuto: (value: boolean) => { auto = value; },
    getState: () => state!, setState: (value: ContainedProgramAuthority | null) => { state = value; } };
}

describe('Eve approval-to-runner broker', () => {
  it.each([false, true])('pins Teamwork to the exact staged bytes before approval (matching=%s)', async matches => {
    const f = await fixture();
    const digest = createHash('sha256').update(JSON.stringify([['probe.mjs', 'a'.repeat(64)]])).digest('hex');
    const result = await f.runtime.execute({
      approvedRoot: path.dirname(f.child), cwd: f.child, cwdIdentity: 'child', rootIdentity: 'root',
      virtualWorkdir: args.workdir, grantName: 'project', files: args.inputs,
      argv: [args.script], owner: f.getState().owner, expectedPacketDigest: matches ? digest : 'b'.repeat(64)
    }, async () => true);
    if (matches) {
      expect(result).toMatchObject({ status: 'finished', approval: 'native-allow-once', staging: 'copy',
        verifiedPacket: { id: expect.stringMatching(/^[0-9a-f-]{36}$/), digest }, exitCode: 0 });
      expect(f.nativeDecision).toHaveBeenCalledOnce();
      expect(f.reachedProgram).toHaveBeenCalledOnce();
    } else {
      expect(result).toEqual({ status: 'changed-or-expired' });
      expect(f.nativeDecision).not.toHaveBeenCalled();
      expect(f.reachedProgram).not.toHaveBeenCalled();
    }
    expect(f.backend.discard).toHaveBeenCalledOnce();
  });

  it('uses the exact reviewed script and file list once after a trusted positive decision', async () => {
    const f = await fixture();
    expect((await runContainedProgramTool(f.runtime, args)).isError).not.toBe(true);
    expect(f.nativeDecision).toHaveBeenCalledWith(
      expect.objectContaining({ network: 'denied', binding: expect.objectContaining({ argv: ['C:/Trusted/node.exe','probe.mjs','two words'] }) }),
      expect.any(AbortSignal), ['probe.mjs']
    );
    expect(f.reachedProgram).toHaveBeenCalledOnce();
    expect(f.backend.discard).toHaveBeenCalledOnce();
  });

  it.each(['owner', 'policy'] as const)('withholds output when %s changes after launch', async change => {
    const f = await fixture();
    f.backend.discard.mockImplementationOnce(async () => {
      if (change === 'owner') f.setState(null);
      else f.setAuto(true);
    });
    const result = await runContainedProgramTool(f.runtime, args);
    expect(f.reachedProgram).toHaveBeenCalledOnce();
    expect(f.backend.discard).toHaveBeenCalledOnce();
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('CONTAINED_PROGRAM_RESULT_WITHHELD') });
    expect(JSON.stringify(result)).not.toContain('contained');
  });

  it('discards the snapshot without dispatching when native approval denies it', async () => {
    const f = await fixture();
    f.nativeDecision.mockResolvedValue('deny');
    expect((await runContainedProgramTool(f.runtime, args)).isError).toBe(true);
    expect(f.backend.dispatch).not.toHaveBeenCalled();
    expect(f.backend.discard).toHaveBeenCalledOnce();
  });

  it('refuses launch if the setting is revoked after approval while the native policy probe is running', async () => {
    const f = await fixture();
    f.afterProbe.mockImplementation(async () => { f.setState(null); });
    expect((await runContainedProgramTool(f.runtime, args)).isError).toBe(true);
    expect(f.backend.dispatch).toHaveBeenCalledOnce();
    expect(f.reachedProgram).not.toHaveBeenCalled();
  });

  it('refuses if an identically named child directory replaces the approved working directory during approval', async () => {
    const f = await fixture();
    f.nativeDecision.mockImplementation(async () => {
      await rename(f.child, f.child + '-original');
      await mkdir(f.child);
      return 'allow_once';
    });
    expect((await runContainedProgramTool(f.runtime, args)).isError).toBe(true);
    expect(f.backend.dispatch).not.toHaveBeenCalled();
    expect(f.backend.discard).toHaveBeenCalledOnce();
  });

  it('auto-approves the isolated approved child only after explicit opt-in', async () => {
    const f = await fixture();
    f.setAuto(true);
    expect((await runContainedProgramTool(f.runtime, args)).isError).not.toBe(true);
    expect(f.reachedProgram).toHaveBeenCalledOnce();
    expect(f.nativeDecision).not.toHaveBeenCalled();
    expect((await runContainedProgramTool(f.runtime, { ...args, workdir: '/not-granted/child' })).isError).toBe(true);
    expect(f.reachedProgram).toHaveBeenCalledOnce();
  });

  it('does not launch if auto-approval is turned off at the native probe', async () => {
    const f = await fixture();
    f.setAuto(true);
    f.afterProbe.mockImplementation(async () => { f.setAuto(false); });
    expect((await runContainedProgramTool(f.runtime, args)).isError).toBe(true);
    expect(f.reachedProgram).not.toHaveBeenCalled();
    expect(f.nativeDecision).not.toHaveBeenCalled();
  });

  it('requires a one-shot native decision for every app program despite auto-approval', async () => {
    const f = await fixture();
    f.setAuto(true);
    const appTurn = {
      signal: new AbortController().signal,
      outputRecipient: 'OpenRouter (test/model)',
      revalidate: async () => true
    };
    f.setState({ ...f.getState(), appTurn });
    expect((await runContainedProgramTool(f.runtime, args)).isError).not.toBe(true);
    expect(f.nativeDecision).toHaveBeenCalledWith(
      expect.objectContaining({ outputRecipient: appTurn.outputRecipient, network: 'denied' }),
      expect.any(AbortSignal), ['probe.mjs']
    );
    f.nativeDecision.mockResolvedValue('deny');
    expect((await runContainedProgramTool(f.runtime, args)).isError).toBe(true);
    expect(f.nativeDecision).toHaveBeenCalledTimes(2);
    expect(f.reachedProgram).toHaveBeenCalledOnce();
  });

  it.each(['abort', 'revoke', 'replace'] as const)('refuses app authority changes during approval: %s', async change => {
    const f = await fixture();
    const controller = new AbortController();
    let valid = true;
    const appTurn = {
      signal: controller.signal, outputRecipient: 'Microsoft Copilot (copilot)',
      revalidate: async () => valid
    };
    f.setState({ ...f.getState(), appTurn });
    f.nativeDecision.mockImplementation(async (_request, signal) => {
      if (change === 'abort') {
        controller.abort();
        expect(signal.aborted).toBe(true);
      } else if (change === 'revoke') {
        valid = false;
      } else {
        f.setState({ ...f.getState(), appTurn: { ...appTurn } });
      }
      return 'allow_once';
    });
    expect((await runContainedProgramTool(f.runtime, args)).isError).toBe(true);
    expect(f.nativeDecision).toHaveBeenCalledOnce();
    expect(f.backend.dispatch).not.toHaveBeenCalled();
    expect(f.reachedProgram).not.toHaveBeenCalled();
    expect(f.backend.discard).toHaveBeenCalledOnce();
  });

  it('does not present a native approval if the backend prepared a different script or input', async () => {
    const f = await fixture();
    f.backend.prepare.mockImplementationOnce(async command => ({
      binding: {}, preview: {
        program: 'node', argv: ['different.mjs'], cwd: command.cwd, approvedRoot: command.approvedRoot,
        stagedInputDigests: [], originalWrites: false
      }
    }));
    expect((await runContainedProgramTool(f.runtime, args)).isError).toBe(true);
    expect(f.nativeDecision).not.toHaveBeenCalled();
    expect(f.backend.dispatch).not.toHaveBeenCalled();
    expect(f.backend.discard).toHaveBeenCalledOnce();
  });
});

describe('keeping new files from the sandbox', () => {
  const bytes = new TextEncoder().encode('made in the sandbox');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const keepArgs = { ...args, keep: ['result.txt', 'other.md'] };

  it('names kept files in the approval and copies only new files into the folder', async () => {
    const f = await fixture();
    f.setState({ ...f.getState(), create: true });
    f.backend.dispatch.mockImplementationOnce(async () => ({ staging: 'copy', exitCode: 0, stdout: 'ok', stderr: '', originalWrites: false,
      kept: [{ name: 'result.txt', bytes, sha256 }], notKept: [{ name: 'other.md', reason: 'missing' }] }));
    const result = await runContainedProgramTool(f.runtime, keepArgs);
    expect(result.isError).not.toBe(true);
    expect(f.backend.prepare).toHaveBeenCalledWith(expect.objectContaining({ keep: ['result.txt', 'other.md'] }));
    expect(f.nativeDecision.mock.calls[0]![0].binding.policy.backend).toContain('keeps new files: result.txt, other.md');
    expect(await readFile(path.join(f.child, 'result.txt'), 'utf8')).toBe('made in the sandbox');
    expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({
      originalWrites: true,
      kept: [{ file: '/project/child/result.txt', bytes: bytes.byteLength, sha256 }],
      notKept: [{ file: '/project/child/other.md', reason: 'missing' }]
    });
  });

  it('refuses before launch without Create, for an existing file or for an input name', async () => {
    const f = await fixture();
    expect((await runContainedProgramTool(f.runtime, keepArgs)).content[0]).toMatchObject({ text: expect.stringContaining('KEEP_UNAVAILABLE') });
    f.setState({ ...f.getState(), create: true });
    await writeFile(path.join(f.child, 'result.txt'), 'mine');
    expect((await runContainedProgramTool(f.runtime, keepArgs)).content[0]).toMatchObject({ text: expect.stringContaining('KEEP_TARGET_EXISTS') });
    expect((await runContainedProgramTool(f.runtime, { ...args, keep: ['probe.mjs'] })).content[0]).toMatchObject({ text: expect.stringContaining('INVALID_KEEP') });
    for (const bad of ['../x.txt', 'dir/x.txt', 'NUL.txt', 'tool.exe', 'secrets.json']) {
      expect((await runContainedProgramTool(f.runtime, { ...args, keep: [bad] })).isError).toBe(true);
    }
    expect(f.backend.dispatch).not.toHaveBeenCalled();
    expect(await readFile(path.join(f.child, 'result.txt'), 'utf8')).toBe('mine');
  });

  it('withholds the result when the backend returns a file it was not asked to keep or a wrong digest', async () => {
    for (const kept of [[{ name: 'surprise.txt', bytes, sha256 }], [{ name: 'result.txt', bytes, sha256: 'f'.repeat(64) }]]) {
      const f = await fixture();
      f.setState({ ...f.getState(), create: true });
      f.backend.dispatch.mockImplementationOnce(async () => ({ staging: 'copy', exitCode: 0, stdout: '', stderr: '', originalWrites: false, kept, notKept: [] }));
      const result = await runContainedProgramTool(f.runtime, { ...args, keep: ['result.txt'] });
      expect(result.content[0]).toMatchObject({ text: expect.stringContaining('CONTAINED_PROGRAM_RESULT_WITHHELD') });
      await expect(readFile(path.join(f.child, 'result.txt'))).rejects.toThrow();
    }
  });
});