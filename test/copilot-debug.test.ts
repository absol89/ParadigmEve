import { describe, expect, it } from 'vitest';
import { copilotDebug, copilotTraceContent, copilotTraceId, copilotTraceSecret } from '../src/main/copilot-debug.js';
import { onLog } from '../src/main/logger.js';

describe('Copilot debug privacy and null semantics', () => {
  it('prints literal null for a null id, preserving absent and empty as distinct states', () => {
    expect(copilotTraceId(null)).toBeNull();
    expect(copilotTraceId(undefined)).toBe('[undefined]');
    expect(copilotTraceId('')).toBe('[empty]');
    expect(copilotTraceId('123e4567-e89b-12d3-a456-426614174000')).toMatch(/^sha256:[a-f0-9]{16}$/);
    expect(copilotTraceId('123e4567-e89b-12d3-a456-426614174000')).not.toContain('123e4567');
  });

  it('logs null secret state but never the secret value', () => {
    expect(copilotTraceSecret(null)).toBeNull();
    expect(copilotTraceSecret(undefined)).toBe('[undefined]');
    expect(copilotTraceSecret('')).toBe('[empty]');
    expect(copilotTraceSecret('TOP_SECRET_TOKEN')).toBe('[present: redacted]');
    expect(JSON.stringify(copilotTraceContent('synthetic only'))).not.toContain('synthetic only');
  });

  it('emits debug JSON with literal null and no raw secret', () => {
    const lines: string[] = [];
    const unsubscribe = onLog(entry => { if (entry.message.startsWith('COPILOT DEBUG')) lines.push(entry.message); });
    try {
      copilotDebug('synthetic_probe', {
        conversation_id: copilotTraceId(null), access_token: copilotTraceSecret(null),
        gateway_secret: copilotTraceSecret('TOP_SECRET_TOKEN')
      });
    } finally { unsubscribe(); }
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"conversation_id":null');
    expect(lines[0]).toContain('"access_token":null');
    expect(lines[0]).not.toContain('TOP_SECRET_TOKEN');
  });
});
