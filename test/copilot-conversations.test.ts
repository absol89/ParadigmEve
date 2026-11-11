import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initDurableStore, resetDurableForTests } from '../src/main/durable.js';
import {
  bindCopilotConversation, copilotConversationForTests, resolveCopilotConversation, stageCopilotSend, unstageCopilotSend
} from '../src/main/copilot-conversations.js';

const accountA = 'a'.repeat(64);
const accountB = 'b'.repeat(64);
const microsoftA = 'dddddddd-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const microsoftB = 'eeeeeeee-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** What one turn does before dispatch: resolve the thread, then stage the send. */
async function beginCopilotConversation(sessionId: string, eveConversationId: string, account: string, allowNew = true): Promise<string | null> {
  const { upstreamId } = await resolveCopilotConversation(sessionId, eveConversationId, account, [eveConversationId], allowNew);
  await stageCopilotSend(sessionId, eveConversationId, account, 'input-1');
  return upstreamId;
}

describe('durable, account-bound Microsoft Copilot identity', () => {
  let dir: string;
  beforeEach(async () => {
    resetDurableForTests();
    dir = await mkdtemp(path.join(tmpdir(), 'eve-copilot-identity-'));
    initDurableStore(dir);
  });
  afterEach(async () => {
    resetDurableForTests();
    await rm(dir, { recursive: true, force: true });
  });

  it('stages first use, commits returned identity before reuse, and survives a durable-store restart', async () => {
    expect(await beginCopilotConversation('session-a', 'copilot-eve-a', accountA)).toBeNull();
    await bindCopilotConversation('session-a', 'copilot-eve-a', accountA, null, microsoftA);
    expect(await beginCopilotConversation('session-a', 'copilot-eve-a', accountA)).toBe(microsoftA);
    resetDurableForTests();
    initDurableStore(dir);
    expect(await beginCopilotConversation('session-a', 'copilot-eve-a', accountA)).toBe(microsoftA);
    await bindCopilotConversation('session-a', 'copilot-eve-a', accountA, microsoftA, microsoftA);
    expect((await copilotConversationForTests('session-a'))?.upstreamConversationId).toBe(microsoftA);
  });

  it('never replays an unresolved first send or an old C11 legacy chat', async () => {
    await expect(beginCopilotConversation('legacy', 'copilot-legacy', accountA, false))
      .rejects.toThrow('COPILOT_LEGACY_THREAD_ID_LOST');
    expect(await copilotConversationForTests('legacy')).toBeNull();
    expect(await beginCopilotConversation('fresh', 'copilot-fresh', accountA)).toBeNull();
    await expect(beginCopilotConversation('fresh', 'copilot-fresh', accountA))
      .rejects.toThrow('COPILOT_UPSTREAM_UNCERTAIN');
  });

  it('rejects wrong accounts, wrong Eve conversation ids, and silently changing Microsoft ids', async () => {
    await beginCopilotConversation('session-a', 'copilot-eve-a', accountA);
    await bindCopilotConversation('session-a', 'copilot-eve-a', accountA, null, microsoftA);
    await expect(beginCopilotConversation('session-a', 'copilot-eve-a', accountB))
      .rejects.toThrow('COPILOT_ACCOUNT_OR_SESSION_CHANGED');
    await expect(beginCopilotConversation('session-a', 'copilot-eve-b', accountA))
      .rejects.toThrow('COPILOT_ACCOUNT_OR_SESSION_CHANGED');
    await expect(bindCopilotConversation('session-a', 'copilot-eve-a', accountA, microsoftA, microsoftB))
      .rejects.toThrow('COPILOT_UPSTREAM_ID_CHANGED');
    expect(await beginCopilotConversation('session-a', 'copilot-eve-a', accountA)).toBe(microsoftA);
  });

  it('preserves the original Microsoft thread and failed input boundary while the wrong account is signed in', async () => {
    await beginCopilotConversation('session-a', 'copilot-eve-a', accountA);
    await bindCopilotConversation('session-a', 'copilot-eve-a', accountA, null, microsoftA);
    const before = await copilotConversationForTests('session-a');
    await expect(resolveCopilotConversation('session-a', 'copilot-eve-a', accountB, ['copilot-eve-a']))
      .rejects.toThrow('Sign back into that account');
    expect(await copilotConversationForTests('session-a')).toEqual(before);
    expect((await resolveCopilotConversation('session-a', 'copilot-eve-a', accountA, ['copilot-eve-a']))
      .upstreamId).toBe(microsoftA);
  });

  it('resumes an existing Microsoft thread with a gateway-proven legacy same-person alias, without rewriting its owner', async () => {
    await beginCopilotConversation('session-a', 'copilot-eve-a', accountA);
    await bindCopilotConversation('session-a', 'copilot-eve-a', accountA, null, microsoftA);
    const before = await copilotConversationForTests('session-a');
    const resolved = await resolveCopilotConversation('session-a', 'copilot-eve-a', accountB,
      ['copilot-eve-a'], true, [accountA]);
    expect(resolved).toMatchObject({ upstreamId: microsoftA, accountFingerprint: accountA, sentThroughInputId: 'input-1' });
    expect(await copilotConversationForTests('session-a')).toEqual(before);
    const second = await stageCopilotSend('session-a', 'copilot-eve-a', resolved.accountFingerprint, 'input-2');
    await bindCopilotConversation('session-a', 'copilot-eve-a', resolved.accountFingerprint, microsoftA, microsoftA);
    await unstageCopilotSend('session-a', 'copilot-eve-a', resolved.accountFingerprint, second);
    expect(await copilotConversationForTests('session-a')).toEqual(before);
    await expect(resolveCopilotConversation('session-a', 'copilot-eve-a', accountB,
      ['copilot-eve-a'], true, [])).rejects.toThrow('COPILOT_ACCOUNT_OR_SESSION_CHANGED');
    await expect(resolveCopilotConversation('session-a', 'copilot-eve-a', accountB,
      ['copilot-eve-a'], true, [accountB])).rejects.toThrow('COPILOT_ACCOUNT_OR_SESSION_CHANGED');
    expect(() => resolveCopilotConversation('session-a', 'copilot-eve-a', accountB,
      ['copilot-eve-a'], true, ['unverified'])).toThrow('COPILOT_IDENTITY_UNVERIFIED');
  });

  it('keeps two independent Eve sessions distinct and rejects cross-session Microsoft ID collision', async () => {
    expect(await beginCopilotConversation('session-a', 'copilot-a', accountA)).toBeNull();
    expect(await beginCopilotConversation('session-b', 'copilot-b', accountA)).toBeNull();
    await bindCopilotConversation('session-a', 'copilot-a', accountA, null, microsoftA);
    await expect(bindCopilotConversation('session-b', 'copilot-b', accountA, null, microsoftA))
      .rejects.toThrow('COPILOT_UPSTREAM_OWNER_CONFLICT');
    await bindCopilotConversation('session-b', 'copilot-b', accountA, null, microsoftB);
    expect(await beginCopilotConversation('session-b', 'copilot-b', accountA)).toBe(microsoftB);
  });

  it('follows a rebind inside the session\'s own lineage, for the same account only', async () => {
    await beginCopilotConversation('session-a', 'copilot-eve-a', accountA);
    await bindCopilotConversation('session-a', 'copilot-eve-a', accountA, null, microsoftA);
    const lineage = ['copilot-eve-a', 'chatgpt-b'];
    await expect(resolveCopilotConversation('session-a', 'chatgpt-b', accountB, lineage))
      .rejects.toThrow('COPILOT_ACCOUNT_OR_SESSION_CHANGED');
    await expect(resolveCopilotConversation('session-a', 'chatgpt-b', accountA, ['chatgpt-b']))
      .rejects.toThrow('COPILOT_ACCOUNT_OR_SESSION_CHANGED');
    await expect(resolveCopilotConversation('session-a', 'chatgpt-unrelated', accountA, lineage))
      .rejects.toThrow('COPILOT_ACCOUNT_OR_SESSION_CHANGED');
    expect((await copilotConversationForTests('session-a'))?.eveConversationId).toBe('copilot-eve-a');
    expect((await resolveCopilotConversation('session-a', 'chatgpt-b', accountA, lineage)).upstreamId).toBe(microsoftA);
    expect((await copilotConversationForTests('session-a'))?.eveConversationId).toBe('chatgpt-b');
    await bindCopilotConversation('session-a', 'chatgpt-b', accountA, microsoftA, microsoftA);
  });

  it('resolving alone stages nothing, and a proven non-dispatch leaves no barrier behind', async () => {
    expect((await resolveCopilotConversation('fresh', 'copilot-fresh', accountA, ['copilot-fresh'])).upstreamId).toBeNull();
    expect(await copilotConversationForTests('fresh')).toBeNull();
    const first = await stageCopilotSend('fresh', 'copilot-fresh', accountA, 'input-1');
    await unstageCopilotSend('fresh', 'copilot-fresh', accountA, first);
    expect(await copilotConversationForTests('fresh')).toBeNull();
    expect((await resolveCopilotConversation('fresh', 'copilot-fresh', accountA, ['copilot-fresh'])).upstreamId).toBeNull();
  });

  it('keeps the dispatch boundary durable, and restores it only for a proven non-dispatch', async () => {
    await beginCopilotConversation('session-a', 'copilot-eve-a', accountA);
    await bindCopilotConversation('session-a', 'copilot-eve-a', accountA, null, microsoftA);
    const resolved = () => resolveCopilotConversation('session-a', 'copilot-eve-a', accountA, ['copilot-eve-a']);
    expect((await resolved()).sentThroughInputId).toBe('input-1');
    const second = await stageCopilotSend('session-a', 'copilot-eve-a', accountA, 'input-2');
    resetDurableForTests();
    initDurableStore(dir);
    expect((await resolved()).sentThroughInputId).toBe('input-2');
    await unstageCopilotSend('session-a', 'copilot-eve-a', accountA, second);
    expect((await resolved()).sentThroughInputId).toBe('input-1');
    expect((await resolved()).upstreamId).toBe(microsoftA);
  });

  it('does not roll back a newer input when a stale pre-dispatch failure arrives late', async () => {
    await beginCopilotConversation('session-a', 'copilot-eve-a', accountA);
    await bindCopilotConversation('session-a', 'copilot-eve-a', accountA, null, microsoftA);
    const older = await stageCopilotSend('session-a', 'copilot-eve-a', accountA, 'input-2');
    const newer = await stageCopilotSend('session-a', 'copilot-eve-a', accountA, 'input-3');
    await expect(unstageCopilotSend('session-a', 'copilot-eve-a', accountA, older))
      .rejects.toThrow('COPILOT_DISPATCH_BOUNDARY_CHANGED');
    expect((await copilotConversationForTests('session-a'))?.sentThroughInputId).toBe('input-3');
    await unstageCopilotSend('session-a', 'copilot-eve-a', accountA, newer);
    expect((await copilotConversationForTests('session-a'))?.sentThroughInputId).toBe('input-2');
  });
});
