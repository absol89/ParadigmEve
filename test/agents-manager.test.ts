import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Caller } from '../src/main/agents.js';

vi.mock('electron', () => ({
  app: { getPath: () => '', getVersion: () => '0.0.0', getAppPath: () => process.cwd(), isPackaged: false },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (value: string) => Buffer.from(value, 'utf8'),
    decryptStringAsync: async (buffer: Buffer) => ({ result: buffer.toString('utf8'), shouldReEncrypt: false })
  },
  clipboard: { readText: () => '', writeText: () => undefined },
  shell: { openExternal: async () => undefined }
}));

const { defaultConfig, initConfigPath, saveConfig } = await import('../src/main/config.js');
const {
  PRIME_ID,
  agentInInboxWait,
  beginInboxWait,
  failWorkerRevival,
  releaseQuiescentRun,
  statusForCaller,
  bindConversation,
  finishAgent,
  finishWorkerConversation,
  freeWorkerSlots,
  managersAwaitingReports,
  onSwarmPersistNow,
  resetAgentsForTests,
  restoreSwarm,
  sendMessage,
  snapshotSwarm,
  spawn,
  stageMessages,
  stageQueuedWorkerRevivals,
  swarmStateForCaller
} = await import('../src/main/agents.js');
const { initDurableStore } = await import('../src/main/durable.js');
const { initSessionStore, resetSessionStoreForTests } = await import('../src/main/session/store.js');
const { restoreNativeDelegations } = await import('../src/main/native-delegation.js');
const { resetWorkspaces } = await import('../src/main/workspace.js');
const { resetAgentIdentityForTests } = await import('../src/main/agent-identity.js');
const { makeTempDir, removeTempDir } = await import('./helpers.js');

let dir: string;
const prime: Caller = { conversationId: 'c-prime' };
const managerChat: Caller = { conversationId: 'c-manager' };
const childA: Caller = { conversationId: 'c-child-a' };
const childB: Caller = { conversationId: 'c-child-b' };

async function configure(maxWorkers: number): Promise<void> {
  const base = defaultConfig();
  await saveConfig({ ...base, multiAgent: { ...base.multiAgent, enabled: true, maxWorkers, heartbeatMode: 'auditable-chat' } });
}

function info(id: string) {
  return swarmStateForCaller(prime).agents.find((agent) => agent.id === id)!;
}

function queueOf(id: string) {
  const snapshot = snapshotSwarm();
  const agents = [
    ...(snapshot?.activeRuns ?? []).flatMap((run) => run.agents),
    ...(snapshot?.dormantRuns ?? []).flatMap((run) => run.agents)
  ];
  return agents.find((agent) => agent.info.id === id)?.queue ?? [];
}

function startTask(): { runId: string; manager: string; a: string; b: string } {
  const started = spawn({ caller: prime, workers: [{ label: 'Manager', task: 'Coordinate the disposable file edits.', kind: 'manager' }] });
  const manager = started.created[0]!.id;
  expect(bindConversation(manager, managerChat.conversationId!)).toBe(true);
  const children = spawn({
    caller: managerChat,
    workers: [{ label: 'A', task: 'Edit file A.' }, { label: 'B', task: 'Edit file B.' }]
  });
  const [a, b] = children.created.map((agent) => agent.id) as [string, string];
  expect(bindConversation(a, childA.conversationId!)).toBe(true);
  expect(bindConversation(b, childB.conversationId!)).toBe(true);
  return { runId: started.runId, manager, a, b };
}

beforeAll(async () => {
  dir = await makeTempDir('clf-agents-manager-');
  initConfigPath(dir);
  initSessionStore(dir);
  initDurableStore(dir);
  await restoreNativeDelegations();
});

afterAll(async () => {
  resetAgentsForTests();
  resetSessionStoreForTests();
  await removeTempDir(dir);
});

beforeEach(async () => {
  resetAgentsForTests();
  resetAgentIdentityForTests();
  resetWorkspaces();
  onSwarmPersistNow(async () => undefined);
  await configure(3);
});

describe('task-scoped managers', () => {
  it('binds managed workers to their manager and task', () => {
    const { manager, a, b } = startTask();
    const boss = info(manager);
    expect(boss).toMatchObject({ kind: 'manager', taskState: 'open' });
    expect(boss.taskId).toMatch(/^task-/);
    for (const id of [a, b]) expect(info(id)).toMatchObject({ reportsTo: manager, taskId: boss.taskId });
    expect(boss.task).toContain('task manager');
    expect(info(a).task).toContain(`task manager ${manager}`);
  });

  it('enforces the routing table before anything is queued', () => {
    const { manager, a, b } = startTask();
    expect(() => sendMessage(childA, PRIME_ID, 'skip the manager')).toThrow(/reports to task manager/);
    expect(() => sendMessage(childA, b, 'peer chat')).toThrow(/reports to task manager/);
    expect(() => sendMessage(prime, a, 'direct order')).toThrow(/works for task manager/);
    expect(sendMessage(childA, manager, 'blocked on X').to).toBe(manager);
    expect(sendMessage(managerChat, a, 'try Y').to).toBe(a);
    expect(sendMessage(managerChat, PRIME_ID, 'milestone').to).toBe(PRIME_ID);
  });

  it('refuses nested managers and spawns from managed workers', () => {
    startTask();
    expect(() => spawn({ caller: managerChat, workers: [{ task: 'Sub-manage', kind: 'manager' }] })).toThrow(/MANAGER_DEPTH_LIMIT/);
    expect(() => spawn({ caller: childA, workers: [{ task: 'Grandchild' }] })).toThrow(/must not create workers/);
  });

  it("delivers a managed worker's report to its manager, never to Prime", () => {
    const { manager, a } = startTask();
    const primeBefore = queueOf(PRIME_ID).length;
    const finished = finishAgent(childA, 'RESULT: file A edited');
    expect(finished.report?.to).toBe(manager);
    expect(queueOf(manager).some((message) => message.text.includes('file A edited'))).toBe(true);
    expect(queueOf(PRIME_ID)).toHaveLength(primeBefore);
    expect(info(a).state).toBe('sleeping');
  });

  it("keeps a manager's turn end quiet and its slot reserved", () => {
    const { runId, manager } = startTask();
    const primeBefore = queueOf(PRIME_ID).length;
    const quiet = finishWorkerConversation(managerChat.conversationId!, 'Waiting for A and B.');
    expect(quiet?.report).toBeNull();
    expect(info(manager)).toMatchObject({ state: 'sleeping', taskState: 'open', result: 'Waiting for A and B.' });
    expect(queueOf(PRIME_ID)).toHaveLength(primeBefore);
    expect(freeWorkerSlots(runId, 'gpt')).toBe(0);
    expect(freeWorkerSlots(runId, 'gpt', manager)).toBe(1);
  });

  it('lets a worker wake its sleeping manager even when every other slot is busy', () => {
    const { runId, manager } = startTask();
    finishWorkerConversation(managerChat.conversationId!, 'Waiting.');
    const staged = stageMessages(childA, [{ to: manager, text: 'Blocked: need a decision on Y' }]);
    staged.commit();
    expect(staged.waking).toEqual([manager]);
    expect(info(manager).state).toBe('waking');
    expect(managersAwaitingReports(runId)).toEqual([]);
  });

  it('wakes a sleeping manager for a queued worker report through the worker revival path', () => {
    const { runId, manager } = startTask();
    finishWorkerConversation(managerChat.conversationId!, 'Waiting.');
    finishAgent(childA, 'RESULT: A done');
    expect(managersAwaitingReports(runId)).toEqual([manager]);
    const wake = stageQueuedWorkerRevivals(managersAwaitingReports(runId), runId);
    wake.commit();
    expect(wake.waking).toEqual([manager]);
  });

  it('refuses an explicit manager finish while its workers hold slots, then closes the task once', () => {
    const { manager } = startTask();
    expect(() => finishAgent(managerChat, 'RESULT: done')).toThrow(/MANAGER_WORKERS_RUNNING/);
    expect(info(manager).taskState).toBe('open');
    finishAgent(childA, 'RESULT: A done');
    finishAgent(childB, 'RESULT: B done');
    const primeBefore = queueOf(PRIME_ID).length;
    const closed = finishAgent(managerChat, 'RESULT: A and B edited and verified');
    expect(closed.report?.to).toBe(PRIME_ID);
    expect(info(manager).taskState).toBe('closed');
    const added = queueOf(PRIME_ID).slice(primeBefore);
    expect(added).toHaveLength(1);
    expect(added[0]!.text).toMatch(/closed by manager/);
    expect(finishAgent(managerChat, 'RESULT: again').repeat).toBe(true);
    expect(queueOf(PRIME_ID).slice(primeBefore)).toHaveLength(1);
  });

  it('reopens a closed task when Prime messages its manager', () => {
    const { manager } = startTask();
    finishAgent(childA, 'A done');
    finishAgent(childB, 'B done');
    finishAgent(managerChat, 'DECISION NEEDED: keep or drop file B?');
    const staged = stageMessages(prime, [{ to: manager, text: 'Keep B.' }]);
    expect(info(manager).taskState).toBe('open');
    staged.rollback();
    expect(info(manager).taskState).toBe('closed');
    sendMessage(prime, manager, 'Keep B.');
    expect(info(manager)).toMatchObject({ taskState: 'open', state: 'waking' });
  });

  it('leaves unmanaged workers reporting to Prime', () => {
    const plain = spawn({ caller: prime, workers: [{ task: 'Plain job' }] }).created[0]!.id;
    expect(bindConversation(plain, 'c-plain')).toBe(true);
    expect(finishAgent({ conversationId: 'c-plain' }, 'RESULT: plain').report?.to).toBe(PRIME_ID);
  });

  it('escalates a failed manager wake to Prime once and keeps the reports unread', () => {
    const { runId, manager } = startTask();
    finishWorkerConversation(managerChat.conversationId!, 'Waiting.');
    finishAgent(childA, 'RESULT: A done');
    const wake = stageQueuedWorkerRevivals([manager], runId);
    wake.commit();
    expect(wake.waking).toEqual([manager]);
    const primeBefore = queueOf(PRIME_ID).length;
    const report = failWorkerRevival(manager, 'the chat this app opened did not report back in time', runId);
    expect(report?.to).toBe(PRIME_ID);
    const added = queueOf(PRIME_ID).slice(primeBefore);
    expect(added).toHaveLength(1);
    expect(added[0]!.text).toMatch(/task manager worker-\d+ could not be woken/);
    expect(info(manager)).toMatchObject({ state: 'sleeping', taskState: 'open', revivable: true });
    expect(queueOf(manager).filter((message) => message.ackedAt === null && message.text.includes('A done'))).toHaveLength(1);
  });

  it('shares six slots fairly between three managers instead of refusing or overcommitting', async () => {
    await configure(6);
    const managers = spawn({
      caller: prime,
      workers: [1, 2, 3].map((n) => ({ label: `Manager ${n}`, task: `Coordinate project ${n}.`, kind: 'manager' as const }))
    }).created.map((agent) => agent.id);
    managers.forEach((id, index) => expect(bindConversation(id, `c-manager-${index}`)).toBe(true));
    for (const [index] of managers.entries()) {
      const caller = { conversationId: `c-manager-${index}` };
      expect(() => spawn({ caller, workers: [{ task: `P${index} part 1` }, { task: `P${index} part 2` }] })).toThrow(/MANAGER_CHILD_LIMIT/);
      const child = spawn({ caller, workers: [{ task: `P${index} part 1` }] }).created[0]!.id;
      expect(bindConversation(child, `c-p${index}-child-1`)).toBe(true);
    }
    const live = swarmStateForCaller(prime).agents.filter((agent) => agent.role === 'worker' && ['invited', 'active', 'detached', 'waking'].includes(agent.state));
    expect(live).toHaveLength(6);
    expect(() => spawn({ caller: { conversationId: 'c-manager-0' }, workers: [{ task: 'P0 part 2' }] })).toThrow(/MANAGER_CHILD_LIMIT/);
    finishAgent({ conversationId: 'c-p0-child-1' }, 'RESULT: P0 part 1 done');
    expect(spawn({ caller: { conversationId: 'c-manager-0' }, workers: [{ task: 'P0 part 2' }] }).created).toHaveLength(1);
  });

  it('runs three managers with two workers each at nine slots', async () => {
    await configure(9);
    const managers = spawn({
      caller: prime,
      workers: [1, 2, 3].map((n) => ({ label: `Manager ${n}`, task: `Coordinate project ${n}.`, kind: 'manager' as const }))
    }).created.map((agent) => agent.id);
    managers.forEach((id, index) => expect(bindConversation(id, `c-nine-manager-${index}`)).toBe(true));
    for (const [index] of managers.entries()) {
      const created = spawn({ caller: { conversationId: `c-nine-manager-${index}` }, workers: [{ task: `N${index} a` }, { task: `N${index} b` }] }).created;
      expect(created).toHaveLength(2);
    }
    expect(swarmStateForCaller(prime).agents.filter((agent) => agent.role === 'worker')).toHaveLength(9);
    expect(() => spawn({ caller: { conversationId: 'c-nine-manager-0' }, workers: [{ task: 'N0 c' }] })).toThrow(/MANAGER_CHILD_LIMIT/);
  });

  it('lets only a manager wait on its inbox and returns when a report arrives', () => {
    const { manager, a } = startTask();
    expect(() => beginInboxWait(childA)).toThrow(/for task managers/);
    const wait = beginInboxWait(managerChat);
    expect(agentInInboxWait(manager)).toBe(true);
    expect(wait.unread()).toBe(0);
    expect(wait.runningWorkers()).toBe(2);
    finishAgent(childA, 'RESULT: A done');
    expect(wait.unread()).toBe(1);
    expect(wait.runningWorkers()).toBe(1);
    expect(info(a).state).toBe('sleeping');
    wait.release();
    expect(agentInInboxWait(manager)).toBe(false);
  });

  it("counts a parked family's open manager against its free slots", () => {
    const { runId } = startTask();
    finishWorkerConversation(managerChat.conversationId!, 'Waiting.');
    finishAgent(childA, 'A done');
    finishAgent(childB, 'B done');
    releaseQuiescentRun({}, runId);
    const status = statusForCaller(prime);
    expect(status.runId).toBeNull();
    expect(status.freeWorkerSlots).toBe(2);
  });

  it('fails a restored worker closed when its manager relationship is broken', () => {
    const { a } = startTask();
    const snapshot = snapshotSwarm()!;
    for (const run of snapshot.activeRuns ?? []) {
      for (const agent of run.agents) if (agent.info.id === a) agent.info.reportsTo = 'worker-99';
    }
    restoreSwarm(snapshot);
    expect(info(a)).toMatchObject({ state: 'failed', revivable: false });
  });
});
