import { describe, expect, it } from 'vitest';
import {
  sameHostSessionOwner,
  type HostSessionOwner
} from '../src/main/codex/host-session-owner.js';

const owner: HostSessionOwner = {
  sessionId: 'session-a',
  conversationId: 'conversation-a',
  runId: 'run-a',
  workerId: 'worker-a',
  workerEpoch: 'epoch-a',
  grantRevision: 'grant-a'
};

describe('host session ownership', () => {
  it('accepts the same complete owner', () => {
    expect(sameHostSessionOwner(owner, { ...owner })).toBe(true);
  });

  it('rejects missing authority', () => {
    expect(sameHostSessionOwner(owner, null)).toBe(false);
  });

  it.each([
    'sessionId',
    'conversationId',
    'runId',
    'workerId',
    'workerEpoch',
    'grantRevision'
  ] as const)('rejects changed %s', key => {
    expect(sameHostSessionOwner(owner, {
      ...owner,
      [key]: 'different'
    })).toBe(false);
  });

  it('rejects incomplete worker lineage even when equal', () => {
    const incomplete = { ...owner, workerEpoch: null };
    expect(sameHostSessionOwner(incomplete, incomplete)).toBe(false);
  });

  it('accepts a complete Prime identity', () => {
    const prime = {
      ...owner,
      runId: null,
      workerId: null,
      workerEpoch: null
    };
    expect(sameHostSessionOwner(prime, prime)).toBe(true);
  });

  it('rejects a worker-to-Prime substitution', () => {
    expect(sameHostSessionOwner(owner, {
      ...owner,
      runId: null,
      workerId: null,
      workerEpoch: null
    })).toBe(false);
  });
});
