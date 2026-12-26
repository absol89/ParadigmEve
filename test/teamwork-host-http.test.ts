import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir, removeTempDir } from './helpers.js';
import { defaultConfig, effectiveCapabilities, getConfig, initConfigPath, saveConfig } from '../src/main/config.js';
import { flushDurable, initDurableStore, resetDurableForTests } from '../src/main/durable.js';
import { restoreNativeDelegations } from '../src/main/native-delegation.js';
import { resetAgentIdentityForTests, restoreAgentIdentity } from '../src/main/agent-identity.js';
import { resetAgentsForTests, onSwarmPersistNow, spawn, getTeamworkState } from '../src/main/agents.js';
import { startTeamwork } from '../src/main/teamwork-service.js';
import { initSessionStore, resetSessionStoreForTests, setSessionTeamworkPreference, unsetSessionRootForTests } from '../src/main/session/store.js';
import { resetRecorderForTests, sessionForConversation } from '../src/main/session/recorder.js';
import { observeRequestCorrelation } from '../src/main/session/correlation.js';
import { installHostExecPresenter, type HostExecPrompt } from '../src/main/codex/host-exec-approval.js';
import { defaultUserShell, deriveExecArgs, prefixPowershellScriptWithUtf8 } from '../src/main/codex/shell.js';
import { forgetExposedSurface, startMcpServer, type McpEndpoint } from '../src/main/mcp/server.js';

vi.mock('../src/main/teamwork-routing.js',async importOriginal => ({
  ...await importOriginal<typeof import('../src/main/teamwork-routing.js')>(),
  inspectTeamworkInventory:async () => ({codex:null,claude:null,neon:null,writableGemini:false,geminiStatus:'not-enabled'})
}));

let base = '';
let endpoint: McpEndpoint | undefined;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

afterEach(async () => {
  await endpoint?.stop();
  endpoint = undefined;
  installHostExecPresenter(null);
  forgetExposedSurface();
  resetAgentsForTests();
  resetAgentIdentityForTests();
  resetRecorderForTests();
  resetSessionStoreForTests();
  unsetSessionRootForTests();
  await flushDurable();
  resetDurableForTests();
  if (base) await removeTempDir(base);
  base = '';
});

describe('Teamwork host route through the Core HTTP connector', () => {
  it.each(['manual', 'automatic', 'deny'] as const)('uses the %s host decision and publishes only a real exit receipt', async decision => {
    base = await makeTempDir('eve-teamwork-host-http-');
    const root = path.join(base, 'approved'), cwd = decision === 'automatic' ? root : path.join(root, 'demo');
    await mkdir(cwd, { recursive: true });
    const source = "import { appendFileSync } from 'node:fs'; appendFileSync('calls.txt', 'x'); console.log('TEAMWORK_HOST_HTTP_OK');";
    await writeFile(path.join(cwd, 'proof.mjs'), source);
    initConfigPath(base);
    initSessionStore(base);
    initDurableStore(base);
    await restoreNativeDelegations();
    const defaults = defaultConfig();
    await saveConfig({ ...defaults, readOnly: false, roots: [{ name: 'project', path: root }],
      unsandboxedProgramsEnabled: true, unsandboxedProgramsAutoApprove: decision === 'automatic',
      capabilities: { ...defaults.capabilities, read: true },
      multiAgent: { ...defaults.multiAgent, enabled: true } });
    resetAgentsForTests();
    onSwarmPersistNow(async () => {});
    const chat = 'prime-teamwork-' + randomUUID();
    const sessionId = (await sessionForConversation(chat))!;
    restoreAgentIdentity({ version: 1, conversationId: chat });
    const consent = await setSessionTeamworkPreference(sessionId, chat, true, {
      globalGeneration: getConfig().multiAgent.teamworkGeneration ?? null, chatGeneration: null
    }, () => true);
    const show = vi.fn(async (_prompt: HostExecPrompt) => decision !== 'deny');
    installHostExecPresenter(show);
    endpoint = await startMcpServer(() => ({ roots: getConfig().roots, caps: effectiveCapabilities(getConfig()),
      readOnly: false, sessionTools: false, agentTools: true }));

    async function call(name: string, args: object) {
      const requestId = 'wfr_' + randomUUID().replaceAll('-', '');
      observeRequestCorrelation({ requestId, sessionId, conversationId: chat, messageId: 'message-' + requestId,
        tool: name, observedAt: Date.now() });
      const response = await fetch(endpoint!.urls.core, { method: 'POST', headers: {
        'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-request-id': requestId + '/hop'
      }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      expect(response.status).toBe(200);
      const body = await response.text();
      const payload = body.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n');
      const result = JSON.parse(payload || body).result;
      return { isError: result.isError === true, data:result.structuredContent, text: result.content.map((c: { text?: string }) => c.text ?? '').join('\n') };
    }

    const status = async () => {
      const result = await call('agents', { action:'status' });
      expect(result.isError, result.text).toBe(false);
      return result.data.native_teamwork;
    };
    if (decision === 'manual') {
      expect(await status()).toMatchObject({worker_run:'none', workflow:null, next_action:'submit_user_task_in_prime_app'});
      const other = spawn({ workers:[{task:'unrelated family'}], caller:{conversationId:'unrelated-chat'} }).runId;
      const otherWorkflow = await import('../src/shared/teamwork.js').then(({newTeamwork}) => newTeamwork(other, randomUUID()));
      const {settleTeamworkState} = await import('../src/main/agents.js');
      await settleTeamworkState(other, null, otherWorkflow);
      const response = await call('agents', {action:'status'});
      expect(response.isError, response.text).toBe(false);
      expect(response.data).toMatchObject({run_id:null, agents:[], native_teamwork:{worker_run:'none', workflow:null, next_action:'submit_user_task_in_prime_app'}});
      expect(JSON.stringify(response)).not.toContain(otherWorkflow.id);
      resetAgentsForTests();
      onSwarmPersistNow(async () => {});
    }
    const run = spawn({ workers: [{ task: 'ordinary fixture worker' }], caller: { conversationId: chat } }).runId;
    if (decision === 'manual') {
      expect(await status()).toMatchObject({worker_run:'live', workflow:null, next_action:'start_in_agents_panel'});
    }
    const workflow = await startTeamwork(run, consent,{turnId:'fixture-http-user-turn',brief:'Run the scoped host test'});
    if (decision === 'manual') {
      expect(await status()).toMatchObject({workflow:{id:workflow.id, revision:workflow.revision, phase:'builder',
        role_routes:{builder:{provider:'unavailable',model:null}}}, next_action:'use_explicit_external_handoff_then_register_test_packet'});
      const blocked = await call('agents',{action:'teamwork',teamwork:{id:workflow.id,revision:workflow.revision},text:'Review the test.'});
      expect(blocked.isError,blocked.text).toBe(true);
      expect(blocked.text).toContain('TEAMWORK_PROVIDER_UNAVAILABLE');
      expect(getTeamworkState(run)).toEqual(workflow);
    }
    const shell = defaultUserShell();
    const cmd = shell.shellType === 'powershell' ? `& '${process.execPath}' proof.mjs`
      : shell.shellType === 'cmd' ? `"${process.execPath}" proof.mjs` : `'${process.execPath}' proof.mjs`;
    const workdir = decision === 'automatic' ? '/project' : '/project/demo', packet = { workdir, cmd, inputs: ['proof.mjs'] };
    const argv = deriveExecArgs(shell, cmd, false);
    const launchDigest = hash(JSON.stringify(shell.shellType === 'powershell' ? prefixPowershellScriptWithUtf8(argv) : argv));
    const registered = await call('agents', { action: 'teamwork', teamwork: { id: workflow.id, revision: workflow.revision, packet } });
    expect(registered.isError, registered.text).toBe(false);
    const { id, revision, candidate, next } = JSON.parse(registered.text);
    expect(id).toBe(workflow.id);
    expect(next).toContain('exec_command');
    const commandDigest = hash(JSON.stringify(['host-command-v1', cmd]));
    expect(candidate).toBe(hash(JSON.stringify(['host-observed-v1', commandDigest, [['proof.mjs', hash(source)]]])));
    const args = { workdir, cmd, teamwork: { id, revision }, yield_time_ms: 10_000 };
    const mismatch = await call('exec_command', { ...args, cmd: cmd + ' extra' });
    expect(mismatch.isError, mismatch.text).toBe(true);
    expect(show).not.toHaveBeenCalled();
    const result = await call('exec_command', args);
    expect(show).toHaveBeenCalledTimes(decision === 'automatic' ? 0 : 1);
    if (decision !== 'automatic') expect(show.mock.calls[0]![0].detail).toContain(cmd);
    if (decision === 'deny') {
      expect(result.isError).toBe(true);
      expect(result.text).toContain('EXEC_APPROVAL_DENIED');
      await expect(access(path.join(cwd, 'calls.txt'))).rejects.toThrow();
      expect(getTeamworkState(run)).toMatchObject({ phase: 'blocked', blocker: 'denied', test: null, pending: false });
      return;
    }
    expect(result.isError, result.text).toBe(false);
    expect(result.text).toContain('TEAMWORK_HOST_HTTP_OK');
    expect(getTeamworkState(run)).toMatchObject({ id, runId: run, pending: false, test: {
      mode: 'unsandboxed', approval: decision === 'automatic' ? 'auto-approved' : 'run-once', exitCode: 0,
      digest: candidate, commandDigest, launchDigest
    } });
    const replay = await call('exec_command', args);
    expect(replay.isError).toBe(true);
    expect(show).toHaveBeenCalledTimes(decision === 'automatic' ? 0 : 1);
    expect(await readFile(path.join(cwd, 'calls.txt'), 'utf8')).toBe('x');
    if(decision==='manual') {
      const current=getTeamworkState(run)!;
      const finding='REPAIR: prove duplicate requests cannot race the durable write.';
      const {importTeamworkReview}=await import('../src/main/teamwork-service.js');
      await importTeamworkReview(run,current.id,current.revision,{role:'integration',candidateDigest:candidate,
        verdict:'repair',review:finding},consent);
      const response=await call('agents',{action:'status'});
      expect(response.isError,response.text).toBe(false);
      expect(response.data.native_teamwork.workflow.repair_context).toMatchObject({attempt:1,
        untrusted_review_findings:finding,review_digest:hash(finding)});
      expect(response.data.teamwork.repairs[0]).not.toHaveProperty('findings');
      expect(response.data.teamwork).toMatchObject({phase:'builder',attempt:2,packet:null,test:null});
    }
  });
});
