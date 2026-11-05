import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initDurableStore, resetDurableForTests } from '../src/main/durable.js';
import {
  beginCopilotConversation, bindCopilotConversation, copilotConversationForTests
} from '../src/main/copilot-conversations.js';

const accountA = 'a'.repeat(64);
const accountB = 'b'.repeat(64);
const microsoftA = 'dddddddd-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const microsoftB = 'eeeeeeee-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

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

  it('keeps two independent Eve sessions distinct and rejects cross-session Microsoft ID collision', async () => {
    expect(await beginCopilotConversation('session-a', 'copilot-a', accountA)).toBeNull();
    expect(await beginCopilotConversation('session-b', 'copilot-b', accountA)).toBeNull();
    await bindCopilotConversation('session-a', 'copilot-a', accountA, null, microsoftA);
    await expect(bindCopilotConversation('session-b', 'copilot-b', accountA, null, microsoftA))
      .rejects.toThrow('COPILOT_UPSTREAM_OWNER_CONFLICT');
    await bindCopilotConversation('session-b', 'copilot-b', accountA, null, microsoftB);
    expect(await beginCopilotConversation('session-b', 'copilot-b', accountA)).toBe(microsoftB);
  });
});
