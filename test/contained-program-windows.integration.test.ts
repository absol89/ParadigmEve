import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createWindowsSnapshotNode } from '../src/main/codex/windows-program-snapshot.mjs';
import { expect, it } from 'vitest';
import { createContainedProgramRuntime, type QualifiedSnapshotBackend } from '../src/main/codex/contained-program-runtime.js';
import { runContainedProgramTool } from '../src/main/mcp/contained-program-tool.js';

const fixture = process.env.EVE_VERIFY_MXC_FIXTURE;
it.runIf(process.platform === 'win32' && Boolean(fixture))('integrates the Eve command broker with a real contained Windows process', async () => {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'eve-mxc-broker-integration-')));
  try {
    const staged = path.join(base, 'stage');
    const root = path.join(base, 'approved');
    const child = path.join(root, 'child');
    await mkdir(staged);
    await mkdir(child, { recursive: true });
    const outside = path.join(base, 'private.txt');
    const entry = path.join(child, 'run.mjs');
    const script = [
      "import { readFileSync, writeFileSync } from 'node:fs';",
      "const [outside, literal] = process.argv.slice(2);",
      "if (literal !== 'literal with spaces') process.exit(2);",
      "try { readFileSync(outside); process.exit(3); } catch {}",
      "try { writeFileSync('run.mjs', 'changed'); process.exit(4); } catch {}",
      "console.log('contained-program-integration-pass');"
    ].join('\n');
    await writeFile(outside, 'test only');
    await writeFile(entry, script);
    const native = await createWindowsSnapshotNode({ stageBase: staged, trustedToolDirectory: fixture! });
    const generation = {};
    let mode: 'allow' | 'deny' | 'revoke' = 'allow';
    let live = true;
    let launches = 0;
    let approvals = 0;
    const runtime = createContainedProgramRuntime({
      authority: () => live ? {
        generation, roots: [{ name: 'project', path: root }],
        owner: { sessionId: 'native-test-owner', runId: null, workerId: null }
      } : null,
      backend: (() => {
        const backend: QualifiedSnapshotBackend = {
          executable: 'C:/Program Files/nodejs/node.exe',
          executableIdentity: 'fixture-verified-node', policyFingerprint: 'fixture-verified-offline',
          prepare: native.prepare, discard: native.discard,
          async dispatch(binding, options) {
            return native.dispatch(binding, { ...options, beforeLaunch: async () => {
              if (mode === 'revoke') live = false;
              const allowed = await options.beforeLaunch();
              if (allowed) launches++;
              return allowed;
            } });
          }
        };
        return () => backend;
      })(),
      decideNative: async (_review, _signal, inputs) => {
        expect(inputs).toEqual(['run.mjs']);
        approvals++;
        return mode === 'deny' ? 'deny' : 'allow_once';
      }
    });
    const args = { workdir: '/project/child', script: 'run.mjs', inputs: ['run.mjs'], args: [outside, 'literal with spaces'] };
    const result = await runContainedProgramTool(runtime, args);
    expect(result.isError).not.toBe(true);
    expect(result.content[0]).toMatchObject({ text: expect.stringMatching(/"exitCode":0.*contained-program-integration-pass/) });
    expect(launches).toBe(1);
    expect((await runContainedProgramTool(runtime, { ...args, workdir: '/not-granted/child' })).isError).toBe(true);
    expect(approvals).toBe(1);
    mode = 'deny';
    expect((await runContainedProgramTool(runtime, args)).isError).toBe(true);
    expect(launches).toBe(1);
    mode = 'revoke';
    expect((await runContainedProgramTool(runtime, args)).isError).toBe(true);
    expect(approvals).toBe(3);
    expect(launches).toBe(1);
    expect(await readFile(entry, 'utf8')).toBe(script);
    expect(await readFile(outside, 'utf8')).toBe('test only');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}, 65000);

it.runIf(process.platform === 'win32' && Boolean(fixture))('keeps a named new file from a real contained Windows process', async () => {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'eve-mxc-keep-integration-')));
  try {
    const staged = path.join(base, 'stage');
    const root = path.join(base, 'approved');
    const child = path.join(root, 'child');
    await mkdir(staged);
    await mkdir(child, { recursive: true });
    await writeFile(path.join(child, 'make.mjs'), [
      "import { writeFileSync } from 'node:fs';",
      "import path from 'node:path';",
      "const out = process.env.EVE_PROGRAM_SCRATCH;",
      "writeFileSync(path.join(out, 'result.txt'), 'made in the sandbox');",
      "writeFileSync(path.join(out, 'extra.txt'), 'not requested');"
    ].join('\n'));
    const native = await createWindowsSnapshotNode({ stageBase: staged, trustedToolDirectory: fixture! });
    const backend: QualifiedSnapshotBackend = { ...native, executable: 'C:/Program Files/nodejs/node.exe',
      executableIdentity: 'fixture-verified-node', policyFingerprint: 'fixture-verified-offline' };
    const generation = {};
    const runtime = createContainedProgramRuntime({
      authority: () => ({ generation, roots: [{ name: 'project', path: root }], create: true,
        owner: { sessionId: 'native-test-owner', runId: null, workerId: null } }),
      backend: () => backend,
      decideNative: async () => 'allow_once'
    });
    const result = await runContainedProgramTool(runtime, {
      workdir: '/project/child', script: 'make.mjs', inputs: ['make.mjs'], args: [], keep: ['result.txt', 'absent.txt']
    });
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({
      exitCode: 0, kept: [{ file: '/project/child/result.txt' }], notKept: [{ file: '/project/child/absent.txt', reason: 'missing' }]
    });
    expect(await readFile(path.join(child, 'result.txt'), 'utf8')).toBe('made in the sandbox');
    await expect(readFile(path.join(child, 'extra.txt'))).rejects.toThrow();
    expect(await readdir(staged)).toEqual([]);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}, 65000);
