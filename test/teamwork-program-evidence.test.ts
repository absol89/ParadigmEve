import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const stubs = vi.hoisted(() => ({
  call: vi.fn(), prime: vi.fn(), run: vi.fn(), get: vi.fn(), admit: vi.fn(), settle: vi.fn(), block: vi.fn()
}));
vi.mock('../src/main/agents.js', () => ({ currentRunId: stubs.run, primeForOwnedConversation: stubs.prime }));
vi.mock('../src/main/mcp/call-context.js', () => ({ currentCall: stubs.call }));
vi.mock('../src/main/teamwork-service.js', () => ({
  captureTeamworkConsent: async () => () => true, getTeamworkState: stubs.get, admitTeamworkTest: stubs.admit,
  recordTeamworkTest: stubs.settle, blockTeamworkTest: stubs.block
}));
import { openTeamworkProgramGate } from '../src/main/mcp/teamwork-program.js';

const selection = { id: '625e08d3-f6c4-476d-8a81-454da68b336b', revision: 3 };
const actual = { workdir: '/project/pkg', grantName: 'project', rootIdentity: 'drive:100', cwdIdentity: 'drive:101',
  sessionId: 'live-prime', script: 'verify.mjs', inputs: ['verify.mjs', 'feature.mjs'] };
const packet = { ...actual, digest: '5'.repeat(64),
  scope: createHash('sha256').update(JSON.stringify([actual.grantName, actual.rootIdentity, actual.cwdIdentity])).digest('hex') };
const state = { ...selection, packet, phase: 'integration' };
const admitted = { ...state, revision: 4 };
const caller = { conversationId: 'chat', sessionId: actual.sessionId, requestId: 'native-request' };
const receipt = 'b7d01c6e-2662-400f-b3a5-bcdf38e5db7a';

describe('Teamwork exact Prime test handoff', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    stubs.call.mockReturnValue({ caller }); stubs.prime.mockReturnValue('chat'); stubs.run.mockReturnValue('run-1');
    stubs.get.mockReturnValue(state);
    stubs.admit.mockImplementation(async () => { stubs.get.mockReturnValue(admitted); return admitted; });
  });

  it.each(['native-allow-once', 'auto-approved'] as const)('records only the host approval %s for the admitted revision', async approval => {
    const gate = await openTeamworkProgramGate(selection, actual);
    expect(gate?.current()).toBe(true);
    await gate!.record(receipt, 0, approval);
    expect(stubs.settle).toHaveBeenCalledWith('run-1', admitted, {
      id: receipt, digest: packet.digest, mode: 'contained', exitCode: 0, scope: packet.scope,
      approval: approval === 'native-allow-once' ? 'run-once' : 'auto-approved', at: expect.any(Number)
    }, expect.any(Function));
  });
  it.each(['missing-request', 'worker', 'derived', 'different-root', 'different-cwd', 'extra-file', 'script', 'revision', 'phase', 'session'] as const)(
    'refuses a mismatched %s before the durable admission', async which => {
      const current = { ...actual, inputs: [...actual.inputs] };
      if (which === 'missing-request') stubs.call.mockReturnValue({ caller: { ...caller, requestId: null } });
      if (which === 'worker') stubs.prime.mockReturnValue('other-chat');
      if (which === 'derived') stubs.call.mockReturnValue({ caller: { ...caller, providerSessionAnchor: 'other' } });
      if (which === 'different-root') current.rootIdentity += '-different';
      if (which === 'different-cwd') current.cwdIdentity += '-changed';
      if (which === 'extra-file') current.inputs.push('another.cjs');
      if (which === 'script') current.script = 'different.mjs';
      if (which === 'revision') stubs.get.mockReturnValue({ ...state, revision: state.revision + 1 });
      if (which === 'phase') stubs.get.mockReturnValue({ ...state, phase: 'builder' });
      if (which === 'session') current.sessionId += '-other';
      expect(await openTeamworkProgramGate(selection, current)).toBeNull();
      expect(stubs.admit).not.toHaveBeenCalled();
    });
  it('ignores a late result after the packet revision changes', async () => {
    const gate = await openTeamworkProgramGate(selection, actual);
    stubs.get.mockReturnValue({ ...admitted, revision: admitted.revision + 1 });
    expect(gate?.current()).toBe(false);
    await expect(gate!.record(receipt, 0, 'auto-approved')).rejects.toThrow('TEAMWORK_TEST_STALE');
    expect(stubs.settle).not.toHaveBeenCalled();
  });
  it('never promotes a denied run to successful evidence', async () => {
    const gate = await openTeamworkProgramGate(selection, actual);
    await gate!.block('denied');
    expect(stubs.block).toHaveBeenCalledWith('run-1', admitted, 'denied', expect.any(Function));
    expect(stubs.settle).not.toHaveBeenCalled();
  });
});
