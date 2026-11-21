import { describe, expect, it, vi } from 'vitest';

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

const { isReadOnlyToolAction } = await import('../src/main/mcp/kernel.js');

describe('worker receipt admission scope', () => {
  it('treats a manager wait like status, so repeated identical waits in one turn never meet the effect receipt fence', () => {
    expect(isReadOnlyToolAction('agents', { action: 'wait', seconds: 20 })).toBe(true);
    expect(isReadOnlyToolAction('agents', { action: 'wait', seconds: 20 })).toBe(true);
    expect(isReadOnlyToolAction('agents', { action: 'status' })).toBe(true);
    expect(isReadOnlyToolAction('pins', { action: 'list' })).toBe(true);
  });

  it('keeps every agents action that changes the broker behind the receipt fence', () => {
    for (const action of ['spawn', 'message', 'finish']) expect(isReadOnlyToolAction('agents', { action })).toBe(false);
    expect(isReadOnlyToolAction('apply_patch', { input: '*** Begin Patch' })).toBe(false);
    expect(isReadOnlyToolAction('agents', null)).toBe(false);
  });
});
