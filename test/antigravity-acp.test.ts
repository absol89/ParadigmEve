import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { runAntigravityAcp, supportedAntigravityCliVersion } from '../src/main/antigravity-acp.js';
import type { AntigravityAcpLaunchDescription } from '../src/main/antigravity-acp-policy.js';
import type { spawn } from 'node:child_process';

type WireMessage = Record<string, any>;

const launch: AntigravityAcpLaunchDescription = {
  command: 'C:\\Program Files\\Antigravity\\agy.exe',
  args: ['acp', '--sandbox', '--disable-telemetry'],
  cwd: 'C:\\Disposable\\Sample',
  env: { GEMINI_API_KEY: 'test-only-not-real' },
  shell: false
};

class FakeAcp extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stdin = new PassThrough();
  readonly stderr = new PassThrough();
  killed = false;
  private pendingInput = '';
  readonly fromClient: WireMessage[] = [];
  onRequest: (message: WireMessage) => void = () => undefined;

  constructor() {
    super();
    this.stdin.on('data', (chunk: Buffer) => {
      this.pendingInput += chunk.toString('utf8');
      let index: number;
      while ((index = this.pendingInput.indexOf('\n')) >= 0) {
        const line = this.pendingInput.slice(0, index);
        this.pendingInput = this.pendingInput.slice(index + 1);
        const message = JSON.parse(line) as WireMessage;
        this.fromClient.push(message);
        this.onRequest(message);
      }
    });
  }
  reply(id: number | string, result: unknown): void {
    this.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  }
  request(id: number, method: string, params: unknown = {}): void {
    this.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  }
  update(text: string, sessionId = 'session-1'): void {
    this.stdout.write(JSON.stringify({
      jsonrpc: '2.0', method: 'session/update', params: {
        sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
      }
    }) + '\n');
  }
  kill(): boolean {
    this.killed = true;
    this.emit('exit', 0, null);
    return true;
  }
  spawnProcess = (() => this as unknown as ReturnType<typeof spawn>) as typeof spawn;
}

function happyServer(): FakeAcp {
  const fake = new FakeAcp();
  fake.onRequest = (message) => {
    switch (message.method) {
      case 'initialize':
        fake.reply(message.id, {
          protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.17' },
          authMethods: [{ id: 'gemini-api-key' }, { id: 'oauth-personal' }]
        });
        break;
      case 'authenticate':
        fake.reply(message.id, {});
        break;
      case 'session/new':
        fake.reply(message.id, { sessionId: 'session-1' });
        break;
      case 'session/prompt':
        fake.update('Observed ');
        fake.update('a result.');
        fake.reply(message.id, { stopReason: 'end_turn' });
        break;
    }
  };
  return fake;
}

describe('one-shot Antigravity ACP v1 client', () => {
  it('authenticates only with the API-key method and returns a verified prompt result', async () => {
    const fake = happyServer();
    const result = await runAntigravityAcp({ launch, task: 'Investigate a feature', spawnProcess: fake.spawnProcess });
    expect(result).toEqual({ final: 'Observed a result.', sessionId: 'session-1', rejectedPermissions: 0 });
    expect(fake.fromClient.map(m => m.method)).toEqual(['initialize', 'authenticate', 'session/new', 'session/prompt']);
    expect(fake.fromClient.find(m => m.method === 'authenticate')?.params).toEqual({ methodId: 'gemini-api-key' });
    expect(fake.fromClient.find(m => m.method === 'initialize')?.params.clientInfo).toEqual({
      name: 'paradigmeve', title: 'ParadigmEve', version: '2.4.8'
    });
    expect(fake.fromClient.find(m => m.method === 'initialize')?.params.clientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: false }, terminal: false
    });
    expect(fake.fromClient.find(m => m.method === 'session/new')?.params).toEqual({
      cwd: launch.cwd, mcpServers: []
    });
    expect(fake.killed).toBe(true);
  });

  it('declines permission requests instead of pretending they were approved', async () => {
    const fake = happyServer();
    const original = fake.onRequest;
    fake.onRequest = (message) => {
      if (message.method === 'session/prompt') {
        fake.request(100, 'session/request_permission', {
          sessionId: 'session-1', toolCall: { title: 'Edit files' }, options: [{ optionId: 'yes', kind: 'allow_once' }]
        });
        return;
      }
      if (message.id === 100) {
        expect(message.result).toEqual({ outcome: { outcome: 'cancelled' } });
        fake.reply(4, { stopReason: 'end_turn' });
        return;
      }
      original(message);
    };
    await expect(runAntigravityAcp({ launch, task: 'Edit', spawnProcess: fake.spawnProcess }))
      .rejects.toThrow('ANTIGRAVITY_PERMISSION_REQUIRES_HUMAN');
    expect(fake.fromClient.find(m => m.id === 100)?.result).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(fake.killed).toBe(true);
  });

  it('refuses an unsolicited filesystem request', async () => {
    const fake = happyServer();
    const original = fake.onRequest;
    fake.onRequest = (message) => {
      if (message.method === 'session/prompt') {
        fake.request(99, 'fs/read_text_file', { path: 'C:\\secret' });
        return;
      }
      if (message.id === 99) {
        expect(message.error.code).toBe(-32601);
        fake.reply(4, { stopReason: 'end_turn' });
        return;
      }
      original(message);
    };
    await expect(runAntigravityAcp({ launch, task: 'read', spawnProcess: fake.spawnProcess }))
      .rejects.toThrow('ANTIGRAVITY_UNSUPPORTED_TOOL_REQUEST');
  });

  it('fails on an authentication mode that exposes only consumer OAuth', async () => {
    const fake = new FakeAcp();
    fake.onRequest = m => {
      if (m.method === 'initialize') fake.reply(m.id, {
        protocolVersion: 1, agentInfo: { version: '1.5.17' },
        authMethods: [{ id: 'oauth-personal' }]
      });
    };
    await expect(runAntigravityAcp({ launch, task: 'Hello', spawnProcess: fake.spawnProcess }))
      .rejects.toThrow('ANTIGRAVITY_API_KEY_AUTH_NOT_ADVERTISED');
    expect(fake.fromClient).toHaveLength(1);
  });

  it('fails instead of retrying when initialization times out', async () => {
    const fake = new FakeAcp();
    await expect(runAntigravityAcp({
      launch, task: 'Hello', spawnProcess: fake.spawnProcess, initTimeoutMs: 25
    })).rejects.toThrow('ANTIGRAVITY_RPC_TIMEOUT');
    expect(fake.fromClient).toHaveLength(1);
    expect(fake.killed).toBe(true);
  });

  it('sends one cancel notification on abort and never replays the prompt', async () => {
    const fake = happyServer();
    const controller = new AbortController();
    const original = fake.onRequest;
    fake.onRequest = (m) => {
      if (m.method === 'session/prompt') {
        queueMicrotask(() => controller.abort());
        return;
      }
      original(m);
    };
    await expect(runAntigravityAcp({
      launch, task: 'Long running', spawnProcess: fake.spawnProcess, signal: controller.signal
    })).rejects.toThrow('ANTIGRAVITY_ABORTED');
    expect(fake.fromClient.filter(m => m.method === 'session/prompt')).toHaveLength(1);
    expect(fake.fromClient.filter(m => m.method === 'session/cancel')).toHaveLength(1);
    expect(fake.killed).toBe(true);
  });

  it('fails closed on a mismatched ACP version', async () => {
    const fake = new FakeAcp();
    fake.onRequest = m => {
      if (m.method === 'initialize') fake.reply(m.id, { protocolVersion: 2 });
    };
    await expect(runAntigravityAcp({ launch, task: 'Hello', spawnProcess: fake.spawnProcess }))
      .rejects.toThrow('ANTIGRAVITY_UNSUPPORTED_ACP_VERSION');
  });

  it('rejects unknown and allowlist-restricted CLI versions before any authentication or session', async () => {
    for (const version of ['1.4.9', '1.5.0', 'v1.5.0', 'agy_acp_server_1.5.0', undefined]) {
      const fake = new FakeAcp();
      fake.onRequest = m => {
        if (m.method === 'initialize') fake.reply(m.id, {
          protocolVersion: 1, agentInfo: { version },
          authMethods: [{ id: 'gemini-api-key' }]
        });
      };
      await expect(runAntigravityAcp({ launch, task: 'Hello', spawnProcess: fake.spawnProcess }))
        .rejects.toThrow('ANTIGRAVITY_CLI_VERSION_UNSUPPORTED_OR_UNKNOWN');
      expect(fake.fromClient.map(m => m.method)).toEqual(['initialize']);
    }
  });

  it('accepts documented runtime version prefixes but not prereleases or ambiguous strings', () => {
    for (const version of ['1.5.1', 'v1.5.1', 'agy_acp_server_1.5.18', '2.0.0']) {
      expect(supportedAntigravityCliVersion(version)).toBe(true);
    }
    for (const version of ['', null, 'latest', '1.5.0', '1.5.1-rc1', '1.5.17 extra', 'zed']) {
      expect(supportedAntigravityCliVersion(version)).toBe(false);
    }
  });

  it('does not pass slash commands through an autonomous worker prompt', async () => {
    const fake = new FakeAcp();
    await expect(runAntigravityAcp({
      launch, task: '/swarm launch agents', spawnProcess: fake.spawnProcess
    })).rejects.toThrow('ANTIGRAVITY_SLASH_COMMAND_WORKER_FORBIDDEN');
    expect(fake.fromClient).toHaveLength(0);
  });

  it('refuses unsafe permission-skipping arguments before process launch', async () => {
    const fake = new FakeAcp();
    await expect(runAntigravityAcp({
      launch: { ...launch, args: ['acp', '--dangerously-skip-permissions'] },
      task: 'Hello', spawnProcess: fake.spawnProcess
    })).rejects.toThrow('ANTIGRAVITY_UNSAFE_LAUNCH');
    expect(fake.fromClient).toHaveLength(0);
    expect(fake.killed).toBe(false);
  });

  it('handles broken stdin without an uncaught parent-process error or a replay', async () => {
    const fake = new FakeAcp();
    fake.onRequest = (message) => {
      if (message.method === 'initialize') {
        queueMicrotask(() => fake.stdin.emit('error', new Error('EPIPE: opaque key-shaped text')));
      }
    };
    await expect(runAntigravityAcp({
      launch, task: 'Do not retry', spawnProcess: fake.spawnProcess
    })).rejects.toThrow('ANTIGRAVITY_STDIN_FAILED');
    expect(fake.fromClient.map(message => message.method)).toEqual(['initialize']);
    expect(fake.killed).toBe(true);
  });

  it('does not retain process diagnostics and fails closed on excessive stderr', async () => {
    const fake = new FakeAcp();
    fake.onRequest = (message) => {
      if (message.method === 'initialize') {
        queueMicrotask(() => fake.stderr.write(Buffer.alloc(1_048_577, 97)));
      }
    };
    await expect(runAntigravityAcp({
      launch, task: 'Do not leak diagnostics', spawnProcess: fake.spawnProcess
    })).rejects.toThrow('ANTIGRAVITY_STDERR_LIMIT_EXCEEDED');
    expect(fake.fromClient.map(message => message.method)).toEqual(['initialize']);
  });
});
