import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '', getVersion: () => '0.0.0', getAppPath: () => process.cwd(), isPackaged: false },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'basic_text',
    encryptStringAsync: async (value: string) => Buffer.from(value, 'utf8'),
    decryptStringAsync: async (buffer: Buffer) => ({ result: buffer.toString('utf8'), shouldReEncrypt: false })
  },
  clipboard: { readText: () => '', writeText: () => undefined },
  shell: { openExternal: async () => undefined }
}));

const { defaultConfig, initConfigPath, saveConfig } = await import('../src/main/config.js');
const { initDurableStore, resetDurableForTests } = await import('../src/main/durable.js');
const { createSession, initSessionStore, resetSessionStoreForTests, upsertMessageEvent } = await import('../src/main/session/store.js');
const { providerSwitchPreview } = await import('../src/main/session/provider-history.js');
const { businessWorkerRefusal } = await import('../src/main/session/ollama-chat.js');
const { ollamaWorkerCapacityClassForTests } = await import('../src/main/agents.js');
const { makeTempDir, removeTempDir } = await import('./helpers.js');

let dir = '';
beforeAll(async () => {
  dir = await makeTempDir('eve-ollama-remote-');
  initConfigPath(dir);
  initDurableStore(dir);
  initSessionStore(dir);
});
afterAll(async () => {
  resetSessionStoreForTests();
  resetDurableForTests();
  await removeTempDir(dir);
});

async function useEndpoint(endpoint: string, model = 'llama3.2'): Promise<void> {
  const base = defaultConfig();
  await saveConfig({
    ...base,
    multiAgent: { ...base.multiAgent, enabled: true, workerRuntime: 'ollama',
      experimentalApiWorkers: { enabled: true, provider: 'ollama', model } },
    agentRuntime: { ...base.agentRuntime, ollama: { ...base.agentRuntime.ollama, endpoint, model } }
  });
}

describe('self-hosted Ollama on another computer', () => {
  it('gets its own worker capacity class instead of this computer\'s GPU limit', async () => {
    await useEndpoint('http://127.0.0.1:11434');
    expect(ollamaWorkerCapacityClassForTests()).toBe('ollama-local');
    await useEndpoint('http://192.168.1.20:11434');
    expect(ollamaWorkerCapacityClassForTests()).toBe('ollama-remote');
    expect(ollamaWorkerCapacityClassForTests('gpt-oss:120b-cloud')).toBe('ollama-cloud');
  });

  it('stays refused for a work Copilot account, which may start only workers on this computer', async () => {
    await useEndpoint('http://127.0.0.1:11434');
    expect(businessWorkerRefusal()).toBeNull();
    for (const endpoint of ['http://100.80.1.2:11434', 'http://10.8.0.2:11434', 'https://ollama.example.org']) {
      await useEndpoint(endpoint);
      expect(businessWorkerRefusal(), endpoint).toMatch(/^COPILOT_BUSINESS_LOCAL_WORKERS_ONLY/);
    }
  });

  it('labels an unencrypted remote server in the provider-switch consent preview', async () => {
    const session = await createSession({ title: 'VPN Ollama', conversationId: randomUUID() });
    await upsertMessageEvent(session.id, {
      time: 1, source: 'extension', kind: 'user_message', messageId: 'u1',
      message: { text: 'Earlier context.', truncated: false, chars: 16 }
    });
    for (const [endpoint, unencrypted] of [
      ['http://192.168.1.20:11434', true],
      ['https://100.80.1.2', true],
      ['https://ollama.example.org', false],
      ['http://127.0.0.1:11434', false]
    ] as const) {
      await useEndpoint(endpoint);
      const preview = await providerSwitchPreview(session.id, { id: 'ollama', model: 'llama3.2' });
      expect(preview.unencryptedRemote, endpoint).toBe(unencrypted);
      expect(preview.toLabel.endsWith('(unencrypted remote)'), endpoint).toBe(unencrypted);
      expect(preview.toName, endpoint).toBe(endpoint.includes('127.0.0.1') ? 'Ollama on this computer' : 'Self-hosted Ollama (remote)');
      expect(preview.remote, endpoint).toEqual(endpoint.includes('127.0.0.1') ? null : expect.stringContaining(endpoint));
    }
  });
});
