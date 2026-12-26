import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { faultGate, makeTempDir, removeTempDir } from './helpers.js';

vi.mock('electron', () => ({
  app: { getPath: () => '', getVersion: () => '0.0.0', getAppPath: () => process.cwd(), isPackaged: false },
  clipboard: { readText: () => '', writeText: () => undefined }, shell: { openExternal: async () => undefined }
}));
const { initConfigPath, defaultConfig, getConfig, saveConfig } = await import('../src/main/config.js');
const { resetAgentsForTests, onSwarmPersistNow, spawn, getTeamworkState } = await import('../src/main/agents.js');
const { startTeamwork, registerTeamworkPacket } = await import('../src/main/teamwork-service.js');
const { createContainedProgramRuntime } = await import('../src/main/codex/contained-program-runtime.js');
const { joinContainedProgramTool } = await import('../src/main/mcp/contained-program-tool.js');
const { setDeferredWaitForTests } = await import('../src/main/mcp/deferred-call.js');
const { runInCallContext, emptyEvidence } = await import('../src/main/mcp/call-context.js');
const { createWindowsSnapshotNode } = await import('../src/main/codex/windows-program-snapshot.mjs');
import type { QualifiedSnapshotBackend } from '../src/main/codex/contained-program-runtime.js';

const {initSessionStore,resetSessionStoreForTests,createSession,setSessionTeamworkPreference} = await import('../src/main/session/store.js');
const {restoreAgentIdentity} = await import('../src/main/agent-identity.js');
let base: string, root: string, child: string;
beforeEach(async () => {
  base = await makeTempDir('eve-teamwork-prime-'); root = path.join(base, 'approved'); child = path.join(root, 'demo');
  await mkdir(child, { recursive: true }); await mkdir(path.join(base, 'stage'));
  initSessionStore(base); initConfigPath(base); const cfg = defaultConfig();
  await saveConfig({ ...cfg, roots: [{ name: 'project', path: root }], containedProgramsEnabled: true,
    capabilities: { ...cfg.capabilities, read: true }, multiAgent: { ...cfg.multiAgent, enabled: true } });
  resetAgentsForTests(); onSwarmPersistNow(async () => {});
  await writeFile(path.join(child, 'proof.mjs'), 'console.log("TEAMWORK_FIXTURE_OK")');
});
afterEach(async () => { setDeferredWaitForTests(null); resetAgentsForTests(); resetSessionStoreForTests(); restoreAgentIdentity(null,null); await removeTempDir(base); });
async function setup(real = false) {
  const who = 'prime-review-1', session = (await createSession({conversationId:who})).id;
  restoreAgentIdentity({version:1,conversationId:who},null);
  const consent=await setSessionTeamworkPreference(session,who,true,{globalGeneration:getConfig().multiAgent.teamworkGeneration ?? null,chatGeneration:null},()=>true);
  const run = spawn({ workers: [{ task: 'ordinary independent worker' }], caller: { conversationId: who } }).runId;
  const start = await startTeamwork(run,consent,{turnId:'fixture-contained-user-turn',brief:'Run the scoped contained test'});
  const input = { workdir: '/project/demo', script: 'proof.mjs', inputs: ['proof.mjs'], args: [] };
  const expected = await registerTeamworkPacket(run, start.id, start.revision,
    { workdir: input.workdir, script: input.script, inputs: input.inputs }, () => true);
  const request = { ...input, teamwork: { id: expected.id, revision: expected.revision } };
  const approval = vi.fn<() => Promise<'allow_once' | 'deny'>>().mockResolvedValue('allow_once');
  const native = real ? await createWindowsSnapshotNode({
    stageBase: path.join(base, 'stage'), trustedToolDirectory: process.env.EVE_VERIFY_MXC_FIXTURE!
  }) : null;
  let launches = 0;
  const backend: QualifiedSnapshotBackend = {
    executable: 'C:/Program Files/nodejs/node.exe', executableIdentity: 'test-node', policyFingerprint: 'test-offline',
    async prepare(cmd) {
      if (native) return native.prepare(cmd);
      const stagedInputDigests = await Promise.all(cmd.files.map(async relativePath => ({
        relativePath, sha256: createHash('sha256').update(await readFile(path.join(cmd.cwd,relativePath))).digest('hex')
      })));
      return { binding: {}, preview: { program: 'node', argv:cmd.argv, approvedRoot:cmd.approvedRoot,
        cwd:cmd.cwd, originalWrites:false, stagedInputDigests } };
    },
    async dispatch(binding, options) {
      if (native) return native.dispatch(binding, { ...options, beforeLaunch:async()=>{
        const ok = await options.beforeLaunch(); if(ok) launches++; return ok;
      } });
      if (!await options.beforeLaunch()) throw new Error('test grant no longer current');
      launches++;
      return { staging:'copy', originalWrites:false, exitCode:0, stdout:'TEAMWORK_FIXTURE_OK', stderr:'' };
    },
    async discard(binding) { if(native) await native.discard(binding); }
  };
  const runtime = createContainedProgramRuntime({ backend: () => backend, decideNative: approval,
    authority: () => ({ generation:getConfig(), roots:getConfig().roots, owner:{sessionId:session,runId:null,workerId:null} }) });
  let calls = 0;
  const call = () => runInCallContext({
    startedAt:Date.now(), transportKey:null, agent:'prime', outcome:null, evidence:emptyEvidence(),
    caller:{ requestId:'fixture-'+(++calls), transportKey:null, conversationId:who, sessionId:session }
  },()=>joinContainedProgramTool(runtime,request));
  return { run, session, who, call, approval, launches:()=>launches };
}
describe('Teamwork verified Prime test through the program entry point', () => {
  it('settles a delayed native approval exactly once even after polling and duplicate delivery', async () => {
    const f = await setup(), wait = faultGate();
    f.approval.mockImplementation(async () => { await wait.hold(); return 'allow_once'; });
    setDeferredWaitForTests(10);
    expect((await f.call()).content[0]).toMatchObject({text:expect.stringContaining('"pending"')});
    await wait.entered;
    expect(getTeamworkState(f.run)?.pending).toBe(true);
    expect((await f.call()).content[0]).toMatchObject({text:expect.stringContaining('"pending"')});
    wait.release(); setDeferredWaitForTests(5_000);
    expect((await f.call()).isError).not.toBe(true);
    expect(getTeamworkState(f.run)).toMatchObject({phase:'integration', pending:false,
      integration:null, final:null, test:{exitCode:0,approval:'run-once'}});
    expect((await f.call()).isError).toBe(true); expect(f.launches()).toBe(1); expect(f.approval).toHaveBeenCalledOnce();
  });
  it('refuses a previously approved packet after Workers were disabled and re-enabled while the native prompt was pending', async () => {
    const f = await setup(), wait = faultGate();
    f.approval.mockImplementation(async () => { await wait.hold(); return 'allow_once'; });
    setDeferredWaitForTests(10);
    expect((await f.call()).content[0]).toMatchObject({text:expect.stringContaining('"pending"')});
    await wait.entered;
    try {
      for (const enabled of [false,true]) {
        const cfg=getConfig();
        await saveConfig({...cfg,multiAgent:{...cfg.multiAgent,enabled}});
      }
    } finally { wait.release(); }
    setDeferredWaitForTests(5000);
    expect((await f.call()).isError).toBe(true);
    expect(f.launches()).toBe(0);
    expect(getTeamworkState(f.run)?.test).toBeNull();
  });
  it.each(['denied','changed-bytes'] as const)('does not execute or record success after %s', async which => {
    const f = await setup();
    if (which === 'denied') f.approval.mockResolvedValue('deny');
    else await writeFile(path.join(child,'proof.mjs'),'console.log("different")');
    expect((await f.call()).isError).toBe(true); expect(f.launches()).toBe(0);
    expect(getTeamworkState(f.run)).toMatchObject({phase:'blocked',pending:false,test:null,
      blocker:which==='denied'?'denied':'unknown'});
    expect((await f.call()).isError).toBe(true); expect(f.launches()).toBe(0);
  });
  it.runIf(process.platform === 'win32' && Boolean(process.env.EVE_VERIFY_MXC_FIXTURE))(
    'records an actual Windows sandbox process result for the registered packet', async () => {
      const f=await setup(true); setDeferredWaitForTests(60_000);
      const result=await f.call();
      expect(result.isError,JSON.stringify(result.content)).not.toBe(true);
      expect(result.content[0]).toMatchObject({text:expect.stringContaining('TEAMWORK_FIXTURE_OK')});
      expect(f.launches()).toBe(1); expect(getTeamworkState(f.run)?.test?.exitCode).toBe(0);
    },65_000);
});
