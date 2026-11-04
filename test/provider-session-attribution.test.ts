import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initDurableStore, readDurable, resetDurableForTests, writeDurableNow } from '../src/main/durable.js';
import { providerSessionKey } from '../src/main/mcp/provider-session.js';
import {
  observeProviderSessionRequest, observeRequestCorrelation, requestCorrelation,
  restoreRequestCorrelations, resetCorrelationRegistryForTests
} from '../src/main/session/correlation.js';

const native = (requestId: string, conversationId: string, sessionId = '2026-11-05-native-a') => ({
  requestId, conversationId, sessionId, messageId: `msg-${requestId}`, tool: 'exec_command', observedAt: Date.now()
});
const hash = (letter: string): string => letter.repeat(64);

describe('provider session evidence derives only from native page proof', () => {
  let dir: string;
  beforeEach(async () => {
    resetCorrelationRegistryForTests();
    resetDurableForTests();
    dir = await mkdtemp(path.join(tmpdir(), 'eve-provider-session-'));
    initDurableStore(dir);
  });
  afterEach(async () => {
    resetCorrelationRegistryForTests();
    resetDurableForTests();
    await rm(dir, { recursive: true, force: true });
  });

  it('requires valid, matching host subject/session metadata and scopes by profile and surface', () => {
    const body = { method: 'tools/call', params: { _meta: { 'openai/session': 'sid', 'openai/subject': 'sub' } } };
    const key = providerSessionKey('core', 'setup-a', {}, body);
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(providerSessionKey('core', 'setup-a', { 'x-openai-subject': 'wrong' }, body)).toBeNull();
    expect(providerSessionKey('core', 'setup-a', { 'x-openai-session': ['sid', 'sid'] }, body)).toBeNull();
    expect(providerSessionKey('core', 'setup-a', {}, { params: { _meta: { 'openai/session': 'sid' } } })).toBeNull();
    expect(providerSessionKey('core', 'setup-a', {}, { params: { _meta: { 'openai/session': 'sid', 'openai/subject': 'bad name' } } })).toBeNull();
    expect(providerSessionKey('desktop', 'setup-a', {}, body)).not.toBe(key);
    expect(providerSessionKey('core', 'setup-b', {}, body)).not.toBe(key);
    expect(providerSessionKey('core', 'setup-a', {}, body)).toBe(key);
  });

  it('does not attribute an unknown key, but extends a later browser-proven native request', async () => {
    const key = hash('a');
    expect(await observeProviderSessionRequest('wfr-unknown', key)).toBe('unbound');
    expect(requestCorrelation('wfr-unknown')).toBeNull();
    expect(observeRequestCorrelation(native('wfr-anchor', 'conv-one'))).toBe('stored');
    expect(await observeProviderSessionRequest('wfr-anchor', key)).toBe('known');
    expect(await observeProviderSessionRequest('wfr-next', key)).toBe('known');
    const derived = requestCorrelation('wfr-next');
    expect(derived).toMatchObject({ conversationId: 'conv-one', providerSessionAnchor: 'wfr-anchor' });
    expect(derived?.sessionId).toBe('2026-11-05-native-a');
    expect(derived?.providerSessionKey).toBe(key);
    // The unknown request is now safe to complete only because its own metadata
    // was observed and the same provider key was independently bound later.
    expect(requestCorrelation('wfr-unknown')?.providerSessionAnchor).toBe('wfr-anchor');
  });

  it('refuses an ambiguous key across two native-proven chats without changing direct owners', async () => {
    const key = hash('b');
    observeRequestCorrelation(native('wfr-a', 'conv-a'));
    await observeProviderSessionRequest('wfr-a', key);
    await observeProviderSessionRequest('wfr-derived', key);
    expect(requestCorrelation('wfr-derived')?.conversationId).toBe('conv-a');
    observeRequestCorrelation(native('wfr-b', 'conv-b', '2026-11-05-native-b'));
    await observeProviderSessionRequest('wfr-b', key);
    expect(requestCorrelation('wfr-a')?.conversationId).toBe('conv-a');
    expect(requestCorrelation('wfr-b')?.conversationId).toBe('conv-b');
    expect(requestCorrelation('wfr-derived')).toBeNull();
    expect(await observeProviderSessionRequest('wfr-c', key)).toBe('refused');
    expect(requestCorrelation('wfr-c')).toBeNull();
  });

  it('keeps parallel tool requests in two provider-proven chats separate across turns', async () => {
    const left = hash('e'), right = hash('f');
    observeRequestCorrelation(native('wfr-a-native', 'conv-a', '2026-11-05-session-a'));
    observeRequestCorrelation(native('wfr-b-native', 'conv-b', '2026-11-05-session-b'));
    await Promise.all([
      observeProviderSessionRequest('wfr-a-native', left),
      observeProviderSessionRequest('wfr-b-native', right)
    ]);
    await Promise.all([
      observeProviderSessionRequest('wfr-a-exec-1', left),
      observeProviderSessionRequest('wfr-b-exec-1', right),
      observeProviderSessionRequest('wfr-a-exec-2', left),
      observeProviderSessionRequest('wfr-b-exec-2', right)
    ]);
    for (const request of ['wfr-a-exec-1', 'wfr-a-exec-2']) {
      expect(requestCorrelation(request)).toMatchObject({ conversationId: 'conv-a', sessionId: '2026-11-05-session-a' });
    }
    for (const request of ['wfr-b-exec-1', 'wfr-b-exec-2']) {
      expect(requestCorrelation(request)).toMatchObject({ conversationId: 'conv-b', sessionId: '2026-11-05-session-b' });
    }
  });

  it('promotes a derived request to direct proof without letting metadata override it', async () => {
    const key = hash('c');
    observeRequestCorrelation(native('wfr-anchor', 'conv-a'));
    await observeProviderSessionRequest('wfr-anchor', key);
    await observeProviderSessionRequest('wfr-derived', key);
    expect(requestCorrelation('wfr-derived')?.providerSessionAnchor).toBe('wfr-anchor');
    observeRequestCorrelation(native('wfr-derived', 'conv-b', '2026-11-05-native-b'));
    expect(requestCorrelation('wfr-derived')?.providerSessionAnchor).toBeUndefined();
    expect(requestCorrelation('wfr-derived')?.conversationId).toBe('conv-b');
    // This conflicting native proof permanently disables the provider alias.
    expect(await observeProviderSessionRequest('wfr-derived', key)).toBe('known');
    expect(await observeProviderSessionRequest('wfr-followup', key)).toBe('refused');
  });

  it('restores both native anchor and derived ownership from the durable v7 ledger', async () => {
    const key = hash('d');
    observeRequestCorrelation(native('wfr-anchor', 'conv-a'));
    await observeProviderSessionRequest('wfr-anchor', key);
    await observeProviderSessionRequest('wfr-next', key);
    resetCorrelationRegistryForTests();
    expect(requestCorrelation('wfr-next')).toBeNull();
    await restoreRequestCorrelations();
    expect(requestCorrelation('wfr-next')).toMatchObject({
      conversationId: 'conv-a', providerSessionAnchor: 'wfr-anchor', providerSessionKey: key
    });
    expect(await observeProviderSessionRequest('wfr-after-restart', key)).toBe('known');
    expect(requestCorrelation('wfr-after-restart')?.conversationId).toBe('conv-a');
  });

  it('never restores an orphaned derivation as independent native ownership', async () => {
    const key = hash('1');
    observeRequestCorrelation(native('wfr-anchor', 'conv-a'));
    await observeProviderSessionRequest('wfr-anchor', key);
    await observeProviderSessionRequest('wfr-derived', key);
    const saved = await readDurable<{ version: number; complete: boolean; entries: Array<Record<string, unknown>> }>('request-correlations');
    expect(saved).not.toBeNull();
    saved!.entries.find(row => row.requestId === 'wfr-derived')!.providerSessionAnchor = 'missing-anchor';
    await writeDurableNow('request-correlations', saved);
    resetCorrelationRegistryForTests();
    await restoreRequestCorrelations();
    expect(requestCorrelation('wfr-derived')).toBeNull();
    expect(requestCorrelation('wfr-anchor')?.conversationId).toBe('conv-a');
  });

  it('does not persist raw provider session or subject metadata', async () => {
    const key = providerSessionKey('core', 'my-setup', {}, {
      params: { _meta: { 'openai/session': 'confidential-session', 'openai/subject': 'confidential-subject' } }
    })!;
    observeRequestCorrelation(native('wfr-anchor', 'conv-a'));
    await observeProviderSessionRequest('wfr-anchor', key);
    await observeProviderSessionRequest('wfr-derived', key);
    const saved = await readDurable('request-correlations');
    expect(JSON.stringify(saved)).not.toMatch(/confidential-session|confidential-subject|my-setup/);
  });
});
