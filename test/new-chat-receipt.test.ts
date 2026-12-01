import { describe, expect, it } from 'vitest';
import { matchesNewChatReceipt } from '../src/shared/input.js';

describe('New Chat navigation receipt', () => {
  const receipt = { state: 'sent', deliveredSessionId: 'session-1', conversationId: 'chat-1',
    deliveredAt: 1000, messageId: 'native-message', requiresAuthorization: true, sendAuthorizedAt: 500, model: '5.6' };
  const session = { id: 'session-1', conversationId: 'chat-1', selectedModel: { model: 'gpt-5-6-thinking', reasoningEffort: 'high' } };
  it('binds by native delivery identity, independently of picker aliases or later observations', () => {
    expect(matchesNewChatReceipt(receipt, session)).toBe(true);
    expect(matchesNewChatReceipt(receipt, { id: session.id, conversationId: session.conversationId })).toBe(true);
  });
  it('rejects missing authorization, message identity, cancellation, or an unrelated session', () => {
    expect(matchesNewChatReceipt({ ...receipt, sendAuthorizedAt: undefined }, session)).toBe(false);
    expect(matchesNewChatReceipt({ ...receipt, messageId: undefined }, session)).toBe(false);
    expect(matchesNewChatReceipt({ ...receipt, state: 'cancelled' }, session)).toBe(false);
    expect(matchesNewChatReceipt(receipt, { ...session, id: 'session-2' })).toBe(false);
    expect(matchesNewChatReceipt(receipt, { ...session, conversationId: 'chat-2' })).toBe(false);
  });
});
