import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { beginTest, cancelTeamworkState, newTeamwork, registerPacket } from '../src/shared/teamwork.js';
import { makeTempDir, removeTempDir } from './helpers.js';

vi.mock('electron', () => ({
  app: { getPath: () => '', getVersion: () => '0.0.0', getAppPath: () => process.cwd(), isPackaged: false },
  clipboard: { readText: () => '', writeText: () => undefined },
  shell: { openExternal: async () => undefined }
}));

const { defaultConfig, initConfigPath, saveConfig } = await import('../src/main/config.js');
const { bindConversation, finishAgent, getTeamworkState, onSwarmPersistNow, pauseSwarmForDisable,
  releaseQuiescentRun, resetAgentsForTests, restoreSwarm, settleTeamworkState, snapshotSwarm, spawn,
  statusForCaller, swarmState } = await import('../src/main/agents.js');
type Snapshot = ReturnType<typeof snapshotSwarm>;
let dir: string;
beforeAll(async () => {
  dir = await makeTempDir('eve-teamwork-broker-');
  initConfigPath(dir);
  const cfg = defaultConfig();
  await saveConfig({ ...cfg, multiAgent: { ...cfg.multiAgent, enabled: true, maxWorkers: 3 } });
});
beforeEach(() => {
  resetAgentsForTests();
  onSwarmPersistNow(async () => {});
});
afterAll(async () => { resetAgentsForTests(); await removeTempDir(dir); });
function family(conversationId = 'prime-a') {
  return spawn({ workers: [{ task: 'ordinary existing worker' }], caller: { conversationId } }).runId;
}

describe('assisted Teamwork swarm custody', () => {
  it('is absent by default; a staged change belongs only to the critical write until that write settles', async () => {
    const run = family(), s = newTeamwork(run, randomUUID());
    expect(swarmState(run)).not.toHaveProperty('teamwork');
    let offered!: (snapshot: Snapshot) => void, release!: () => void;
    const seen = new Promise<Snapshot>(resolve => { offered = resolve; });
    const waiting = new Promise<void>(resolve => { release = resolve; });
    onSwarmPersistNow(async snapshot => { offered(snapshot); await waiting; });
    const writing = settleTeamworkState(run, null, s);
    const critical = await seen;
    expect(critical?.activeRuns?.[0]?.teamwork).toEqual(s);
    expect(snapshotSwarm()?.activeRuns?.[0]).not.toHaveProperty('teamwork');
    expect(getTeamworkState(run)).toBeNull();
    release(); await writing;
    expect(statusForCaller({ conversationId: 'prime-a' }).state.teamwork).toEqual(s);
    const visible = getTeamworkState(run)!;
    visible.attempt = 3;
    expect(getTeamworkState(run)?.attempt).toBe(1);
    expect(critical?.activeRuns?.[0]?.teamwork?.attempt).toBe(1);
  });

  it('refuses failed durability and two callers using the same previous revision', async () => {
    const run = family(), s = newTeamwork(run, randomUUID());
    onSwarmPersistNow(async () => { throw new Error('test disk full'); });
    await expect(settleTeamworkState(run, null, s)).rejects.toThrow('disk full');
    expect(getTeamworkState(run)).toBeNull();
    expect(snapshotSwarm()?.activeRuns?.[0]).not.toHaveProperty('teamwork');
    onSwarmPersistNow(async () => {});
    const first = settleTeamworkState(run, null, s);
    const dup = settleTeamworkState(run, null, newTeamwork(run, randomUUID()));
    await expect(dup).rejects.toThrow('TEAMWORK_STALE_REVISION');
    await first;
    expect(getTeamworkState(run)).toEqual(s);
  });

  it('does not disclose the roster to workers or a different Prime and cannot credit a different run', async () => {
    const run = family(), other = family('prime-b'), s = newTeamwork(run, randomUUID());
    await settleTeamworkState(run, null, s);
    expect(bindConversation('worker-1', 'chat-a1', run)).toBe(true);
    expect(statusForCaller({ conversationId: 'chat-a1' }).state).not.toHaveProperty('teamwork');
    expect(statusForCaller({ conversationId: 'prime-b' }).state).not.toHaveProperty('teamwork');
    expect(statusForCaller({ conversationId: 'prime-a', attributionSource: 'installation_prime' }).state).not.toHaveProperty('teamwork');
    expect(swarmState(other)).not.toHaveProperty('teamwork');
    await expect(settleTeamworkState(other, null, s)).rejects.toThrow();
  });

  it('never publishes a stale successful write after its owner was disabled during persistence', async () => {
    const run = family(), s = newTeamwork(run, randomUUID());
    let offered!: () => void, release!: () => void;
    const seen = new Promise<void>(resolve => { offered = resolve; });
    const waiting = new Promise<void>(resolve => { release = resolve; });
    onSwarmPersistNow(async () => { offered(); await waiting; });
    const writing = settleTeamworkState(run, null, s);
    await seen; expect(pauseSwarmForDisable()).toBe(true); release();
    await expect(writing).rejects.toThrow('TEAMWORK_OWNER_CHANGED');
    expect(snapshotSwarm()?.dormantRuns?.[0]).not.toHaveProperty('teamwork');
  });

  it('projects parked history and workflow together only for the explicit presentation owner', async () => {
    const run = family(), s = newTeamwork(run, randomUUID());
    await settleTeamworkState(run, null, s);
    await settleTeamworkState(run, s, cancelTeamworkState(s));
    expect(bindConversation('worker-1', 'chat-a1', run)).toBe(true);
    finishAgent({ conversationId:'chat-a1' }, 'ordinary report');
    expect(releaseQuiescentRun({}, run)).toBe(true);
    expect(swarmState()).toMatchObject({currentAgentConversationId:'prime-a', currentAgentRunParked:true, teamwork:{id:s.id}});
    const freshPrime = swarmState(undefined, 'prime-b');
    expect(freshPrime).toMatchObject({currentAgentConversationId:'prime-b', retainedHistory:true});
    expect(freshPrime).not.toHaveProperty('currentAgentRunParked');
    expect(freshPrime).not.toHaveProperty('teamwork');
    expect(swarmState(undefined, null)).not.toHaveProperty('teamwork');
    const other = family('prime-b');
    const own = newTeamwork(other, randomUUID());
    await settleTeamworkState(other, null, own);
    expect(swarmState()).toMatchObject({currentAgentConversationId:'prime-b', teamwork:{id:own.id}});
    expect(swarmState(undefined, 'prime-a')).toMatchObject({currentAgentConversationId:'prime-a', currentAgentRunParked:true, teamwork:{id:s.id}});
    expect(swarmState(undefined, 'prime-b')).not.toHaveProperty('currentAgentRunParked');
  });

  it('recovers an in-flight test as unknown; malformed state does not create a workflow', async () => {
    const run = family(), s = newTeamwork(run, randomUUID());
    await settleTeamworkState(run, null, s);
    const packet = registerPacket(s, { workdir: '/projects/demo', inputs: ['check.cjs'], script: 'check.cjs',
      scope: 'a'.repeat(64), digest: 'b'.repeat(64) });
    await settleTeamworkState(run, s, packet);
    await settleTeamworkState(run, packet, beginTest(packet));
    const disk = JSON.parse(JSON.stringify(snapshotSwarm()));
    resetAgentsForTests(); restoreSwarm(disk);
    expect(getTeamworkState(run)).toMatchObject({ phase: 'blocked', blocker: 'unknown', pending: false, packet: packet.packet });
    disk.activeRuns[0].teamwork = { phase: 'reviewed' };
    restoreSwarm(disk);
    expect(getTeamworkState(run)).toBeNull();
  });

  it('keeps a zero-slot handoff until cancellation, yet never transfers authority across disable or revival', async () => {
    const run = family(), s = newTeamwork(run, randomUUID());
    await settleTeamworkState(run, null, s);
    expect(bindConversation('worker-1', 'chat-a1', run)).toBe(true);
    finishAgent({ conversationId: 'chat-a1' }, 'done');
    expect(releaseQuiescentRun({}, run)).toBe(false);
    expect(pauseSwarmForDisable()).toBe(true);
    const disk = JSON.parse(JSON.stringify(snapshotSwarm()));
    resetAgentsForTests(); restoreSwarm(disk);
    expect(statusForCaller({ conversationId: 'prime-a' }).state.teamwork?.id).toBe(s.id);
    expect(getTeamworkState(run)).toBeNull();
    const nextRun = family();
    expect(nextRun).not.toBe(run);
    expect(getTeamworkState(nextRun)).toMatchObject({ id: s.id, runId: run, phase: 'blocked', blocker: 'generation-changed' });
    await expect(settleTeamworkState(run, s, cancelTeamworkState(s))).rejects.toThrow('TEAMWORK_OWNER_CHANGED');
  });
});
