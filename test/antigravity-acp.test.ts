import { APP_VERSION } from '../src/main/version.js';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { discoverAntigravityModels, runAntigravityAcp, supportedAntigravityCliVersion } from '../src/main/antigravity-acp.js';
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
    this.emit('close', 0, null);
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
  it('starts and signs in before the prompt is there, and sends it once it is', async () => {
    const fake = happyServer();
    let give!: (task: string) => void;
    const onPrompt = vi.fn();
    const run = runAntigravityAcp({ launch, task: new Promise<string>(resolve => { give = resolve; }), onPrompt, spawnProcess: fake.spawnProcess });
    await vi.waitFor(() => expect(fake.fromClient.map(m => m.method)).toEqual(['initialize', 'authenticate', 'session/new']));
    expect(onPrompt).not.toHaveBeenCalled();
    give('Plan the next step');
    expect((await run).final).toBe('Observed a result.');
    expect(onPrompt).toHaveBeenCalledOnce();
    expect(fake.fromClient.find(m => m.method === 'session/prompt')?.params.prompt).toEqual([{ type: 'text', text: 'Plan the next step' }]);
  });

  it('ends when the program exits or is stopped while it waits for the prompt, and still refuses a slash command', async () => {
    const never = new Promise<string>(() => undefined);
    const gone = happyServer();
    const exited = runAntigravityAcp({ launch, task: never, spawnProcess: gone.spawnProcess });
    void vi.waitFor(() => expect(gone.fromClient.at(-1)?.method).toBe('session/new')).then(() => setTimeout(() => gone.kill(), 5));
    await expect(exited).rejects.toThrow('ANTIGRAVITY_PROCESS_EXITED');
    const stopped = happyServer();
    const stop = new AbortController();
    const waiting = runAntigravityAcp({ launch, task: never, signal: stop.signal, spawnProcess: stopped.spawnProcess });
    void vi.waitFor(() => expect(stopped.fromClient.at(-1)?.method).toBe('session/new')).then(() => stop.abort());
    await expect(waiting).rejects.toThrow('ANTIGRAVITY_ABORTED');
    await expect(runAntigravityAcp({ launch, task: Promise.resolve('/mcp add x'), spawnProcess: happyServer().spawnProcess }))
      .rejects.toThrow('ANTIGRAVITY_SLASH_COMMAND_WORKER_FORBIDDEN');
  });

  it('authenticates only with the API-key method and returns a verified prompt result', async () => {
    const fake = happyServer();
    const result = await runAntigravityAcp({ launch, task: 'Investigate a feature', spawnProcess: fake.spawnProcess });
    expect(result).toEqual({
      final: 'Observed a result.', sessionId: 'session-1', rejectedPermissions: 0, approvedPermissions: 0, toolCalls: []
    });
    expect(fake.fromClient.map(m => m.method)).toEqual(['initialize', 'authenticate', 'session/new', 'session/prompt', 'session/cancel']);
    expect(fake.fromClient.find(m => m.method === 'authenticate')?.params).toEqual({ methodId: 'gemini-api-key' });
    expect(fake.fromClient.find(m => m.method === 'initialize')?.params.clientInfo).toEqual({
      name: 'paradigmeve', title: 'ParadigmEve', version: APP_VERSION
    });
    expect(fake.fromClient.find(m => m.method === 'initialize')?.params.clientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: false }, terminal: false
    });
    expect(fake.fromClient.find(m => m.method === 'session/new')?.params).toEqual({
      cwd: launch.cwd, mcpServers: []
    });
    expect(fake.killed).toBe(true);
  });

  it('cancels the session after end_turn to stop background work without replaying the prompt', async () => {
    const fake = happyServer();
    await runAntigravityAcp({ launch, task: 'One-shot', spawnProcess: fake.spawnProcess });
    expect(fake.fromClient.filter(m => m.method === 'session/cancel').map(m => m.params))
      .toEqual([{ sessionId: 'session-1' }]);
    expect(fake.fromClient.filter(m => m.method === 'session/prompt')).toHaveLength(1);
  });

  it('does not throw away a working prompt when the old 180-second deadline passes', async () => {
    const fake = happyServer();
    const original = fake.onRequest;
    let promptSent!: () => void;
    const sent = new Promise<void>(resolve => { promptSent = resolve; });
    fake.onRequest = message => {
      if (message.method === 'session/prompt') {
        promptSent();
        return;
      }
      original(message);
    };
    vi.useFakeTimers();
    try {
      const running = runAntigravityAcp({
        launch, task: 'Continue working', spawnProcess: fake.spawnProcess
      });
      await sent;
      fake.update('Progress survived. ');
      await vi.advanceTimersByTimeAsync(180_001);
      expect(fake.fromClient.filter(m => m.method === 'session/prompt')).toHaveLength(1);
      expect(fake.fromClient.filter(m => m.method === 'session/cancel')).toHaveLength(0);
      fake.update('Completed after the old cutoff.');
      fake.reply(4, { stopReason: 'end_turn' });
      await expect(running).resolves.toMatchObject({ final: 'Progress survived. Completed after the old cutoff.' });
      expect(fake.killed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('forces the owned process tree after a bounded graceful shutdown', async () => {
    const fake = Object.assign(happyServer(), { pid: 765432, exitCode: null, signalCode: null });
    const terminateTree = vi.fn(async (pid: number) => {
      expect(pid).toBe(fake.pid);
      fake.kill();
    });
    const result = await runAntigravityAcp({
      launch, task: 'Complete', spawnProcess: fake.spawnProcess, terminateTree
    });
    expect(result.final).toBe('Observed a result.');
    expect(terminateTree).toHaveBeenCalledOnce();
  });

  it('does not terminate a reused PID when the ACP child exits gracefully', async () => {
    const fake = Object.assign(happyServer(), { pid: 765433, exitCode: null as number | null, signalCode: null as string | null });
    fake.stdin.once('finish', () => {
      fake.exitCode = 0;
      fake.emit('exit', 0, null);
      fake.emit('close', 0, null);
    });
    const terminateTree = vi.fn(async () => undefined);
    await runAntigravityAcp({ launch, task: 'Complete', spawnProcess: fake.spawnProcess, terminateTree });
    expect(terminateTree).not.toHaveBeenCalled();
    expect(fake.fromClient.filter(m => m.method === 'session/cancel')).toHaveLength(1);
  });

  it('refuses to report success if even forced shutdown cannot close the owned process', async () => {
    const fake = Object.assign(happyServer(), { pid: 765434, exitCode: null, signalCode: null });
    const terminateTree = vi.fn(async () => undefined);
    await expect(runAntigravityAcp({
      launch, task: 'Complete but not stopped', spawnProcess: fake.spawnProcess, terminateTree
    })).rejects.toThrow('ANTIGRAVITY_PROCESS_SHUTDOWN_UNCONFIRMED');
    expect(terminateTree).toHaveBeenCalledOnce();
    expect(fake.stdin.destroyed).toBe(true);
    expect(fake.stdout.destroyed).toBe(true);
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

  it('advertises only a bounded client file reader when supplied and sends its content without a terminal', async () => {
    const fake = happyServer();
    const original = fake.onRequest;
    const read = vi.fn(async (_file: string, line?: number, limit?: number) => {
      expect(line).toBe(2);
      expect(limit).toBe(1);
      return 'second line';
    });
    fake.onRequest = message => {
      if (message.method === 'session/prompt') {
        fake.request(99, 'fs/read_text_file', { sessionId: 'session-1', path: '/project/README.md', line: 2, limit: 1 });
        return;
      }
      if (message.id === 99) {
        expect(message.result).toEqual({ content: 'second line' });
        fake.update('Read using Eve without a shell.');
        fake.reply(4, { stopReason: 'end_turn' });
        return;
      }
      original(message);
    };
    const result = await runAntigravityAcp({ launch, task: 'Read the project', readTextFile: read, spawnProcess: fake.spawnProcess });
    expect(result.final).toBe('Read using Eve without a shell.');
    expect(read).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith('/project/README.md', 2, 1);
    expect(fake.fromClient.find(m => m.method === 'initialize')?.params.clientCapabilities).toEqual({
      fs: { readTextFile: true, writeTextFile: false }, terminal: false
    });
    expect(fake.fromClient.filter(m => m.method === 'session/prompt')).toHaveLength(1);
  });

  it('rejects a foreign-session file request without invoking the reader', async () => {
    const fake = happyServer();
    const original = fake.onRequest;
    const read = vi.fn(async () => 'private');
    fake.onRequest = message => {
      if (message.method === 'session/prompt') {
        fake.request(99, 'fs/read_text_file', { sessionId: 'another-session', path: '/project/README.md' });
        return;
      }
      if (message.id === 99) {
        expect(message.error.code).toBe(-32602);
        fake.update('No access.');
        fake.reply(4, { stopReason: 'end_turn' });
        return;
      }
      original(message);
    };
    await expect(runAntigravityAcp({ launch, task: 'Read', readTextFile: read, spawnProcess: fake.spawnProcess }))
      .rejects.toThrow('ANTIGRAVITY_UNSUPPORTED_TOOL_REQUEST');
    expect(read).not.toHaveBeenCalled();
  });

  it('does not expose client-side writing or terminal access when the project reader is enabled', async () => {
    const fake = happyServer();
    const original = fake.onRequest;
    const read = vi.fn(async () => 'allowed text');
    fake.onRequest = message => {
      if (message.method === 'session/prompt') {
        fake.request(99, 'fs/write_text_file', { sessionId: 'session-1', path: '/project/file', content: 'unsafe' });
        return;
      }
      if (message.id === 99) {
        expect(message.error.code).toBe(-32601);
        fake.update('Could not write.');
        fake.reply(4, { stopReason: 'end_turn' });
        return;
      }
      original(message);
    };
    await expect(runAntigravityAcp({ launch, task: 'Write', readTextFile: read, spawnProcess: fake.spawnProcess }))
      .rejects.toThrow('ANTIGRAVITY_UNSUPPORTED_TOOL_REQUEST');
    expect(read).not.toHaveBeenCalled();
  });

  it('bounds simultaneous client reads without requesting more model turns', async () => {
    const fake = happyServer();
    const original = fake.onRequest;
    const resolvers: Array<(value: string) => void> = [];
    const read = vi.fn(() => new Promise<string>(resolve => { resolvers.push(resolve); }));
    let responses = 0;
    fake.onRequest = message => {
      if (message.method === 'session/prompt') {
        for (let id = 100; id < 109; id++) {
          fake.request(id, 'fs/read_text_file', { sessionId: 'session-1', path: `/project/file-${id}` });
        }
        return;
      }
      if (message.id >= 100 && message.id < 109) {
        responses++;
        if (message.id === 108) expect(message.error.message).toBe('ACP file read limit reached');
        if (responses === 9) { fake.update('Read limit enforced.'); fake.reply(4, { stopReason: 'end_turn' }); }
        return;
      }
      original(message);
    };
    const run = runAntigravityAcp({ launch, task: 'Read', readTextFile: read, spawnProcess: fake.spawnProcess });
    await vi.waitFor(() => expect(resolvers).toHaveLength(8));
    resolvers.forEach(resolve => resolve('ok'));
    await expect(run).resolves.toMatchObject({ final: 'Read limit enforced.' });
    expect(read).toHaveBeenCalledTimes(8);
    expect(fake.fromClient.filter(m => m.method === 'session/prompt')).toHaveLength(1);
  });

  it('lets an ordinary missing-file denial return to the same turn without a prompt replay', async () => {
    const fake = happyServer();
    const original = fake.onRequest;
    fake.onRequest = message => {
      if (message.method === 'session/prompt') {
        fake.request(99, 'fs/read_text_file', { sessionId: 'session-1', path: '/project/missing.md' });
        return;
      }
      if (message.id === 99) {
        expect(message.error).toEqual({ code: -32002, message: 'File not found in approved project' });
        fake.update('The file is missing; continuing with the other files.');
        fake.reply(4, { stopReason: 'end_turn' });
        return;
      }
      original(message);
    };
    const result = await runAntigravityAcp({ launch, task: 'Check the file', spawnProcess: fake.spawnProcess,
      readTextFile: async () => { throw new Error('ACP_FILE_NOT_FOUND'); } });
    expect(result.final).toContain('continuing with the other files');
    expect(fake.fromClient.filter(m => m.method === 'session/prompt')).toHaveLength(1);
  });

  it('answers an oversized file with its own refusal and other refusals generically', async () => {
    const fake = happyServer();
    const original = fake.onRequest;
    const errors: WireMessage[] = [];
    fake.onRequest = message => {
      if (message.method === 'session/prompt') {
        fake.request(99, 'fs/read_text_file', { sessionId: 'session-1', path: '/project/big.log' });
        fake.request(100, 'fs/read_text_file', { sessionId: 'session-1', path: '/project/.git/config' });
        return;
      }
      if (message.id === 99 || message.id === 100) {
        errors.push(message);
        if (errors.length === 2) { fake.update('Handled.'); fake.reply(4, { stopReason: 'end_turn' }); }
        return;
      }
      original(message);
    };
    await runAntigravityAcp({ launch, task: 'Read', spawnProcess: fake.spawnProcess,
      readTextFile: async file => { throw new Error(file.endsWith('big.log') ? 'ACP_FILE_TOO_LARGE' : 'ACP_PATH_OUTSIDE_PROJECT /secret'); } });
    expect(errors.find(m => m.id === 99)?.error).toEqual({ code: -32003, message: 'File too large for this reader (limit 1 MiB)' });
    expect(errors.find(m => m.id === 100)?.error).toEqual({ code: -32003, message: 'File read refused by Eve' });
  });

  for (const order of [['session/request_permission', 'fs/read_text_file'], ['fs/read_text_file', 'session/request_permission']] as const) {
    it(`refuses a request id reused from ${order[0]} by ${order[1]}`, async () => {
      const fake = happyServer();
      const original = fake.onRequest;
      const read = vi.fn(async () => 'text');
      const decide = vi.fn(async () => ({ outcome: 'cancelled' as const }));
      const replies: WireMessage[] = [];
      const params = (method: string) => method === 'fs/read_text_file'
        ? { sessionId: 'session-1', path: '/project/a.ts' }
        : { sessionId: 'session-1', toolCall: { toolCallId: 't1', kind: 'read' }, options: [] };
      fake.onRequest = message => {
        if (message.method === 'session/prompt') {
          fake.request(77, order[0], params(order[0]));
          return;
        }
        if (message.id === 77) {
          replies.push(message);
          if (replies.length === 1) { fake.request(77, order[1], params(order[1])); return; }
          fake.update('Done.');
          fake.reply(4, { stopReason: 'end_turn' });
          return;
        }
        original(message);
      };
      await expect(runAntigravityAcp({ launch, task: 'Read', readTextFile: read, decidePermission: decide,
        spawnProcess: fake.spawnProcess })).rejects.toThrow(/ANTIGRAVITY_/);
      expect(read.mock.calls.length + decide.mock.calls.length).toBe(1);
      expect(replies).toHaveLength(2);
    });
  }

  it('fails a turn that ends while a client file read is still pending with its own code', async () => {
    const fake = happyServer();
    const original = fake.onRequest;
    fake.onRequest = message => {
      if (message.method === 'session/prompt') {
        fake.request(99, 'fs/read_text_file', { sessionId: 'session-1', path: '/project/slow.md' });
        fake.update('Ended early.');
        setTimeout(() => fake.reply(message.id, { stopReason: 'end_turn' }), 10);
        return;
      }
      original(message);
    };
    await expect(runAntigravityAcp({ launch, task: 'Read', spawnProcess: fake.spawnProcess,
      readTextFile: () => new Promise<string>(() => undefined) })).rejects.toThrow('ANTIGRAVITY_FILE_READ_STILL_PENDING');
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
    for (const version of ['1.4.9', '1.5.0', '1.5.9', 'v1.5.9', 'agy_acp_server_1.5.9', undefined]) {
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
    for (const version of ['1.5.10', 'v1.5.10', 'agy_acp_server_1.5.18', '2.0.0']) {
      expect(supportedAntigravityCliVersion(version)).toBe(true);
    }
    for (const version of ['', null, 'latest', '1.5.9', '1.5.10-rc1', '1.5.17 extra', 'zed']) {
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

function codingServer(modes: unknown = {
  currentModeId: 'plan',
  availableModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }]
}): FakeAcp {
  const fake = happyServer();
  const original = fake.onRequest;
  fake.onRequest = (message) => {
    if (message.method === 'session/new') {
      fake.reply(message.id, { sessionId: 'session-1', modes });
      return;
    }
    if (message.method === 'session/set_mode') {
      fake.reply(message.id, {});
      return;
    }
    original(message);
  };
  return fake;
}

describe('Antigravity ACP native coding bridge', () => {
  const toolCallUpdate = (fake: FakeAcp, update: Record<string, unknown>, sessionId = 'session-1') =>
    fake.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } }) + '\n');

  it('forces the asking mode and refuses a provider without one', async () => {
    const fake = codingServer();
    await runAntigravityAcp({
      launch, task: 'Edit', spawnProcess: fake.spawnProcess, requireMode: 'default',
      decidePermission: async () => ({ outcome: 'cancelled' })
    });
    expect(fake.fromClient.find(m => m.method === 'session/set_mode')?.params).toEqual({ sessionId: 'session-1', modeId: 'default' });

    const noAsk = codingServer({ currentModeId: 'accept-edits', availableModes: [{ id: 'accept-edits' }] });
    await expect(runAntigravityAcp({
      launch, task: 'Edit', spawnProcess: noAsk.spawnProcess, requireMode: 'default',
      decidePermission: async () => ({ outcome: 'cancelled' })
    })).rejects.toThrow('ANTIGRAVITY_REQUIRED_MODE_UNAVAILABLE');
    expect(noAsk.fromClient.map(m => m.method)).not.toContain('session/prompt');
  });

  it('answers each permission with the Eve decision for this exact session only, and tracks native tool calls', async () => {
    const fake = codingServer();
    const original = fake.onRequest;
    const seen: unknown[] = [];
    fake.onRequest = (message) => {
      if (message.method === 'session/prompt') {
        toolCallUpdate(fake, { sessionUpdate: 'tool_call', toolCallId: 'edit-1', kind: 'edit', status: 'pending' });
        fake.request(200, 'session/request_permission', {
          sessionId: 'session-1', toolCall: { toolCallId: 'edit-1', kind: 'edit' },
          options: [{ optionId: 'once', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }]
        });
        return;
      }
      if (message.id === 200) {
        expect(message.result).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
        toolCallUpdate(fake, { sessionUpdate: 'tool_call_update', toolCallId: 'edit-1', status: 'completed' });
        fake.update('Edited.');
        fake.reply(5, { stopReason: 'end_turn' });
        return;
      }
      original(message);
    };
    const result = await runAntigravityAcp({
      launch, task: 'Edit', spawnProcess: fake.spawnProcess, requireMode: 'default',
      decidePermission: async (request) => {
        seen.push(request.toolCall);
        return { outcome: 'selected', optionId: 'once' };
      }
    });
    expect(seen).toEqual([{ toolCallId: 'edit-1', kind: 'edit' }]);
    expect(result).toMatchObject({ final: 'Edited.', approvedPermissions: 1, rejectedPermissions: 0 });
    expect(result.toolCalls).toEqual([{ toolCallId: 'edit-1', kind: 'edit', status: 'completed' }]);
  });

  it('declines a permission request naming another session and fails the run (T-22)', async () => {
    const fake = codingServer();
    const original = fake.onRequest;
    let asked = false;
    fake.onRequest = (message) => {
      if (message.method === 'session/prompt') {
        fake.request(300, 'session/request_permission', {
          sessionId: 'session-other', toolCall: { toolCallId: 'x', kind: 'edit' }, options: [{ optionId: 'once', kind: 'allow_once' }]
        });
        return;
      }
      if (message.id === 300) {
        expect(message.result).toEqual({ outcome: { outcome: 'cancelled' } });
        fake.update('done');
        fake.reply(5, { stopReason: 'end_turn' });
        return;
      }
      original(message);
    };
    await expect(runAntigravityAcp({
      launch, task: 'Edit', spawnProcess: fake.spawnProcess, requireMode: 'default',
      decidePermission: async () => { asked = true; return { outcome: 'selected', optionId: 'once' }; }
    })).rejects.toThrow('ANTIGRAVITY_UNSUPPORTED_TOOL_REQUEST');
    expect(asked).toBe(false);
  });

  it('declines a duplicated permission request id instead of approving it twice (T-06)', async () => {
    const fake = codingServer();
    const original = fake.onRequest;
    let decisions = 0;
    fake.onRequest = (message) => {
      if (message.method === 'session/prompt') {
        const params = { sessionId: 'session-1', toolCall: { toolCallId: 'e', kind: 'edit' }, options: [{ optionId: 'once', kind: 'allow_once' }] };
        fake.request(400, 'session/request_permission', params);
        fake.request(400, 'session/request_permission', params);
        setTimeout(() => { fake.update('x'); fake.reply(5, { stopReason: 'end_turn' }); }, 20);
        return;
      }
      original(message);
    };
    await expect(runAntigravityAcp({
      launch, task: 'Edit', spawnProcess: fake.spawnProcess, requireMode: 'default',
      decidePermission: async () => { decisions++; return { outcome: 'selected', optionId: 'once' }; }
    })).rejects.toThrow('ANTIGRAVITY_UNSUPPORTED_TOOL_REQUEST');
    expect(decisions).toBe(1);
    expect(fake.fromClient.filter(m => m.id === 400).map(m => m.result.outcome.outcome).sort()).toEqual(['cancelled', 'selected']);
  });

  it('never turns a Google API error inside end_turn into a completed task (T-20)', async () => {
    for (const [text, code] of [
      ['Error: {"error":{"code":400,"message":"API key not valid.","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}', 'ANTIGRAVITY_PROVIDER_API_KEY_INVALID'],
      ['429 Too Many Requests: quota exceeded RESOURCE_EXHAUSTED', 'ANTIGRAVITY_PROVIDER_QUOTA_EXHAUSTED']
    ] as const) {
      const fake = happyServer();
      const original = fake.onRequest;
      fake.onRequest = (message) => {
        if (message.method === 'session/prompt') {
          fake.update(text);
          fake.reply(message.id, { stopReason: 'end_turn' });
          return;
        }
        original(message);
      };
      await expect(runAntigravityAcp({ launch, task: 'Answer', spawnProcess: fake.spawnProcess })).rejects.toThrow(code);
    }
  });

  it('accepts a containment wrapper only with the fixed provider argument tail', async () => {
    const wrapped = { ...launch, command: '/usr/bin/bwrap', args: ['--ro-bind', '/', '/', '--', launch.command, ...launch.args], containment: 'bubblewrap:test' };
    await expect(runAntigravityAcp({ launch: wrapped, task: 'x', spawnProcess: happyServer().spawnProcess })).resolves.toMatchObject({ final: 'Observed a result.' });
    await expect(runAntigravityAcp({ launch: { ...wrapped, containment: undefined }, task: 'x', spawnProcess: happyServer().spawnProcess }))
      .rejects.toThrow('ANTIGRAVITY_UNSAFE_LAUNCH');
    await expect(runAntigravityAcp({ launch: { ...wrapped, args: [...wrapped.args, '--dangerously-skip-permissions'] }, task: 'x', spawnProcess: happyServer().spawnProcess }))
      .rejects.toThrow('ANTIGRAVITY_UNSAFE_LAUNCH');
  });

  it('explains an empty end_turn with the update kinds and a redacted stderr tail', async () => {
    const fake = happyServer();
    const original = fake.onRequest;
    fake.onRequest = (message) => {
      if (message.method === 'session/prompt') {
        fake.stderr.write('warn: thinking only; api_key=SECRETVALUE AIzaSyA1234567890123456789012345\n');
        toolCallUpdate(fake, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'private thought' } });
        toolCallUpdate(fake, { sessionUpdate: 'agent_message_chunk', content: [{ type: 'text', text: 'x' }] });
        setTimeout(() => fake.reply(message.id, { stopReason: 'end_turn' }), 10);
        return;
      }
      original(message);
    };
    const failure = await runAntigravityAcp({ launch, task: 'Answer', spawnProcess: fake.spawnProcess, buildFlavor: 'debug' }).catch(error => error);
    expect(failure.message).toBe('ANTIGRAVITY_EMPTY_ANSWER');
    expect(failure.acpDiagnostic).toContain('agent_thought_chunk=1');
    expect(failure.acpDiagnostic).toContain('message-content-array=1');
    expect(failure.acpDiagnostic).not.toMatch(/SECRETVALUE|AIzaSy|private thought/);
  });

  it.each(['shipping', 'dev'])('records no ACP diagnostics at all in %s builds', async (buildFlavor) => {
    const fake = happyServer();
    const original = fake.onRequest;
    fake.onRequest = (message) => {
      if (message.method === 'session/prompt') {
        fake.stderr.write('provider detail\n');
        setTimeout(() => fake.reply(message.id, { stopReason: 'end_turn' }), 10);
        return;
      }
      original(message);
    };
    const failure = await runAntigravityAcp({ launch, task: 'Answer', spawnProcess: fake.spawnProcess, buildFlavor }).catch(error => error);
    expect(failure.message).toBe('ANTIGRAVITY_EMPTY_ANSWER');
    expect(failure.acpDiagnostic).toBeUndefined();
  });

  function catalogServer(options: {
    confirmModel?: string; confirmEffort?: string; groupedHelium?: boolean;
    startModel?: string; modelChoices?: readonly string[];
  } = {}): FakeAcp {
    const fake = new FakeAcp();
    let currentModel = options.startModel ?? 'gemini-3.1-pro';
    let currentEffort = 'low';
    const effortsFor = (id: string) => id === 'gemini-3.1-pro'
      ? [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }]
      : id === 'gemini-4-neon' || id === 'gemini-helium'
        ? [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }, { value: 'xhigh', name: 'Extra' }]
        : [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }];
    const configOptions = () => [
      {
        id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: currentModel,
        options: options.modelChoices?.map(value => ({ value, name: value })) ?? (options.groupedHelium
          ? [{ group: 'gemini', name: 'Gemini', options: [{ value: 'gemini-helium', name: 'Gemini Helium' }] }]
          : [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
          { value: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' }
        ])
      },
      {
        id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select',
        currentValue: currentEffort, options: options.groupedHelium
          ? [{ group: 'levels', name: 'Levels', options: effortsFor(currentModel) }]
          : effortsFor(currentModel)
      }
    ];
    fake.onRequest = (message) => {
      switch (message.method) {
        case 'initialize':
          fake.reply(message.id, {
            protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.5.21' },
            authMethods: [{ id: 'oauth-personal' }, { id: 'gemini-api-key' }]
          });
          break;
        case 'authenticate':
          fake.reply(message.id, {});
          break;
        case 'session/new':
          fake.reply(message.id, {
            sessionId: 'session-cat',
            models: {
              currentModelId: 'gemini-3.1-pro-low',
              availableModels: [
                ...(options.groupedHelium ? ['low', 'medium', 'high', 'xhigh'].map(level =>
                  ({ modelId: `gemini-helium-${level}`, name: `Gemini Helium (${level})` })) : []),
                { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
                { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
                { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
                { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
                { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
                { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
                { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
                { modelId: 'gemini-3.1-pro-low', name: 'Gemini 3.1 Pro (Low)' },
                { modelId: 'gemini-3.1-pro-high', name: 'Gemini 3.1 Pro (High)' }
              ]
            },
            configOptions: configOptions()
          });
          break;
        case 'session/set_config_option':
          if (message.params.configId === 'model') {
            currentModel = options.confirmModel ?? message.params.value;
          } else if (message.params.configId === 'thought_level') {
            currentEffort = options.confirmEffort ?? message.params.value;
          }
          fake.reply(message.id, { configOptions: configOptions() });
          break;
        case 'session/prompt':
          fake.update('Selected answer.', 'session-cat');
          fake.reply(message.id, { stopReason: 'end_turn' });
          break;
      }
    };
    return fake;
  }

  it('discovers advertised Gemini models and per-model effort levels without sending a prompt', async () => {
    const oauthLaunch: AntigravityAcpLaunchDescription = {
      ...launch,
      env: {}
    };
    const fake = catalogServer();
    const catalog = await discoverAntigravityModels({
      launch: oauthLaunch,
      authMethod: 'oauth-personal',
      spawnProcess: fake.spawnProcess,
      hasKey: false,
      oauthSignedIn: true
    });
    expect(fake.fromClient.map(m => m.method)).toEqual(['initialize', 'authenticate', 'session/new', 'session/cancel']);
    expect(fake.fromClient.find(m => m.method === 'authenticate')?.params).toEqual({ methodId: 'oauth-personal' });
    expect(catalog.cliVersion).toBe('1.5.21');
    expect(catalog.defaultModelId).toBe('gemini-3.1-pro');
    expect(catalog.defaultEffort).toBe('low');
    expect(catalog.models).toEqual([
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' },
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
      { id: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro', efforts: ['low', 'high'], defaultEffort: 'low' }
    ]);
    expect(fake.killed).toBe(true);
  });

  it('discovers grouped Helium and sends its exact advertised model and effort values', async () => {
    const discovery = catalogServer({ groupedHelium: true });
    const catalog = await discoverAntigravityModels({ launch, spawnProcess: discovery.spawnProcess });
    expect(catalog.models).toEqual([
      { id: 'gemini-helium', label: 'Gemini Helium', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' }
    ]);
    expect(discovery.fromClient.some(m => m.method === 'session/prompt')).toBe(false);

    const worker = catalogServer({ groupedHelium: true });
    await expect(runAntigravityAcp({
      launch, task: 'Fixture only', model: 'gemini-helium', reasoningEffort: 'xhigh', spawnProcess: worker.spawnProcess
    })).resolves.toMatchObject({ observedModel: 'gemini-helium', observedEffort: 'xhigh' });
    expect(worker.fromClient.filter(m => m.method === 'session/set_config_option').map(m => m.params.value))
      .toEqual(['gemini-helium', 'xhigh']);

    const unavailable = catalogServer({ groupedHelium: true });
    await expect(runAntigravityAcp({
      launch, task: 'Fixture only', model: 'gemini-4-hydrogen', spawnProcess: unavailable.spawnProcess
    })).rejects.toThrow('ANTIGRAVITY_MODEL_UNAVAILABLE');
    expect(unavailable.fromClient.some(m => m.method === 'session/prompt')).toBe(false);
  });

  it('defaults workers to Helium, then Neon, then Hydrogen only when neither is advertised', async () => {
    for (const [startModel, modelChoices, expected] of [
      ['gemini-4-neon', ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-helium'], 'gemini-helium'],
      ['gemini-4-hydrogen', ['gemini-4-hydrogen', 'gemini-4-neon'], 'gemini-4-neon'],
      ['other-model', ['other-model', 'gemini-4-hydrogen'], 'gemini-4-hydrogen']
    ] as const) {
      const fake = catalogServer({ startModel, modelChoices: [...modelChoices] });
      await expect(runAntigravityAcp({
        launch, task: 'Fixture only', workerModelPolicy: true, spawnProcess: fake.spawnProcess
      })).resolves.toMatchObject({ observedModel: expected });
      expect(fake.fromClient.filter(m => m.method === 'session/set_config_option').map(m => m.params.value))
        .toEqual([expected]);
      expect(fake.fromClient.map(m => m.method).indexOf('session/set_config_option'))
        .toBeLessThan(fake.fromClient.map(m => m.method).indexOf('session/prompt'));
    }
    const unavailable = catalogServer({ startModel: 'other-model', modelChoices: ['other-model'] });
    await expect(runAntigravityAcp({
      launch, task: 'Fixture only', workerModelPolicy: true, spawnProcess: unavailable.spawnProcess
    })).rejects.toThrow('ANTIGRAVITY_MODEL_UNAVAILABLE');
    expect(unavailable.fromClient.some(m => m.method === 'session/prompt')).toBe(false);
  });

  it('runs an explicitly requested model that the catalog advertises', async () => {
    const fake = catalogServer({ startModel: 'gemini-4-neon', modelChoices: ['gemini-4-neon', 'other-model'] });
    await expect(runAntigravityAcp({
      launch, task: 'Fixture only', workerModelPolicy: true, model: 'other-model', spawnProcess: fake.spawnProcess
    })).resolves.toMatchObject({ observedModel: 'other-model' });
  });

  it('selects Neon only when worker Helium is unavailable or Neon was explicitly requested', async () => {
    for (const explicit of [false, true]) {
      const fake = catalogServer({
        startModel: 'gemini-4-hydrogen',
        modelChoices: ['gemini-4-hydrogen', 'gemini-4-neon-high', ...(explicit ? ['gemini-helium'] : [])]
      });
      await expect(runAntigravityAcp({
        launch, task: 'Fixture only', workerModelPolicy: true,
        ...(explicit ? { model: 'gemini-4-neon', reasoningEffort: 'high' as const } : {}),
        spawnProcess: fake.spawnProcess
      })).resolves.toMatchObject({ observedModel: 'gemini-4-neon-high' });
      expect(fake.fromClient.filter(m => m.method === 'session/set_config_option').map(m => m.params.value))
        .toEqual(['gemini-4-neon-high']);
    }
  });

  it('maps an exact flat worker request to a selectable grouped route and its matching effort', async () => {
    const fake = catalogServer({ groupedHelium: true });
    await expect(runAntigravityAcp({
      launch, task: 'Fixture only', workerModelPolicy: true, model: 'gemini-helium-high', spawnProcess: fake.spawnProcess
    })).resolves.toMatchObject({ observedModel: 'gemini-helium', observedEffort: 'high' });
    expect(fake.fromClient.filter(m => m.method === 'session/set_config_option').map(m => m.params.value))
      .toEqual(['gemini-helium', 'high']);
  });

  it('never sends a worker prompt for an unadvertised, malformed or unconfirmed model', async () => {
    const base = { launch, task: 'Fixture only', workerModelPolicy: true as const };
    for (const [options, model, reason] of [
      [{ startModel: 'other-model', modelChoices: ['other-model'] }, undefined, 'ANTIGRAVITY_MODEL_UNAVAILABLE'],
      [{ groupedHelium: true }, 'Gemini Helium!', 'ANTIGRAVITY_WORKER_MODEL_NOT_ALLOWED'],
      [{ groupedHelium: true, startModel: 'gemini-helium', confirmModel: 'gemini-4-hydrogen' }, 'gemini-helium', 'ANTIGRAVITY_MODEL_UNCONFIRMED'],
      [{ modelChoices: ['gemini-4-neon'] }, 'gemini-helium', 'ANTIGRAVITY_MODEL_UNAVAILABLE']
    ] as const) {
      const fake = catalogServer(options);
      await expect(runAntigravityAcp({ ...base, model, spawnProcess: fake.spawnProcess })).rejects.toThrow(reason);
      expect(fake.fromClient.some(m => m.method === 'session/prompt')).toBe(false);
    }
  });

  it('sets and confirms model and thinking level via session/set_config_option before prompt', async () => {
    const fake = catalogServer();
    const result = await runAntigravityAcp({
      launch,
      task: 'Explain this file',
      model: 'gemini-4-neon',
      reasoningEffort: 'xhigh',
      spawnProcess: fake.spawnProcess
    });
    expect(result.final).toBe('Selected answer.');
    expect(result.observedModel).toBe('gemini-4-neon');
    expect(result.observedEffort).toBe('xhigh');
    expect(fake.fromClient.map(m => m.method)).toEqual([
      'initialize', 'authenticate', 'session/new', 'session/set_config_option', 'session/set_config_option', 'session/prompt', 'session/cancel'
    ]);
  });

  it('fails closed before session/prompt when model or effort is unavailable or unconfirmed', async () => {
    const unavailableModel = catalogServer();
    await expect(runAntigravityAcp({
      launch, task: 'x', model: 'gemini-99-unknown', reasoningEffort: 'high', spawnProcess: unavailableModel.spawnProcess
    })).rejects.toThrow('ANTIGRAVITY_MODEL_UNAVAILABLE');
    expect(unavailableModel.fromClient.some(m => m.method === 'session/prompt')).toBe(false);

    const unavailableEffort = catalogServer();
    await expect(runAntigravityAcp({
      launch, task: 'x', model: 'gemini-3.1-pro', reasoningEffort: 'xhigh', spawnProcess: unavailableEffort.spawnProcess
    })).rejects.toThrow('ANTIGRAVITY_EFFORT_UNAVAILABLE');
    expect(unavailableEffort.fromClient.some(m => m.method === 'session/prompt')).toBe(false);

    const unconfirmedModel = catalogServer({ confirmModel: 'gemini-3.1-pro' });
    await expect(runAntigravityAcp({
      launch, task: 'x', model: 'gemini-4-neon', reasoningEffort: 'high', spawnProcess: unconfirmedModel.spawnProcess
    })).rejects.toThrow('ANTIGRAVITY_MODEL_UNCONFIRMED');
    expect(unconfirmedModel.fromClient.some(m => m.method === 'session/prompt')).toBe(false);

    const unconfirmedEffort = catalogServer({ confirmEffort: 'low' });
    await expect(runAntigravityAcp({
      launch, task: 'x', model: 'gemini-4-neon', reasoningEffort: 'xhigh', spawnProcess: unconfirmedEffort.spawnProcess
    })).rejects.toThrow('ANTIGRAVITY_EFFORT_UNCONFIRMED');
    expect(unconfirmedEffort.fromClient.some(m => m.method === 'session/prompt')).toBe(false);
  });

  it('refuses oauth-personal launches that carry a GEMINI_API_KEY env var', async () => {
    await expect(runAntigravityAcp({
      launch, authMethod: 'oauth-personal', task: 'x', spawnProcess: happyServer().spawnProcess
    })).rejects.toThrow('ANTIGRAVITY_UNSAFE_LAUNCH');
  });

  it('drains trailing stdout and stderr bytes during retirement so child close fires cleanly', async () => {
    const fake = Object.assign(happyServer(), { pid: 765440, exitCode: null as number | null, signalCode: null as string | null });
    let stdoutEnded = false;
    let stderrEnded = false;
    const maybeClose = () => {
      if (stdoutEnded && stderrEnded) fake.emit('close', 0, null);
    };
    fake.stdout.once('end', () => { stdoutEnded = true; maybeClose(); });
    fake.stderr.once('end', () => { stderrEnded = true; maybeClose(); });
    fake.stdin.once('finish', () => {
      fake.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'session-1', update: {} } }) + '\n');
      fake.stderr.write('trailing diagnostic\n');
      fake.exitCode = 0;
      fake.emit('exit', 0, null);
      fake.stdout.end();
      fake.stderr.end();
    });
    const terminateTree = vi.fn(async () => undefined);
    const result = await runAntigravityAcp({
      launch, task: 'Complete with trailing bytes', spawnProcess: fake.spawnProcess, terminateTree,
      shutdownGraceMs: 250, shutdownForceMs: 250
    });
    expect(result.final).toBe('Observed a result.');
    expect(terminateTree).not.toHaveBeenCalled();
  });

  it('sends session/close after session/cancel when advertised by agentCapabilities', async () => {
    const fake = new FakeAcp();
    fake.onRequest = (message) => {
      switch (message.method) {
        case 'initialize':
          fake.reply(message.id, {
            protocolVersion: 1,
            agentInfo: { name: 'Antigravity ACP Server', version: '1.5.21' },
            authMethods: [{ id: 'gemini-api-key' }],
            agentCapabilities: { sessionCapabilities: { close: {} } }
          });
          break;
        case 'authenticate':
          fake.reply(message.id, {});
          break;
        case 'session/new':
          fake.reply(message.id, { sessionId: 'session-close-1' });
          break;
        case 'session/prompt':
          fake.update('Closed cleanly.', 'session-close-1');
          fake.reply(message.id, { stopReason: 'end_turn' });
          break;
        case 'session/close':
          fake.update('Late chunk ignored.', 'session-close-1');
          fake.reply(message.id, {});
          break;
      }
    };
    const chunks: string[] = [];
    const result = await runAntigravityAcp({
      launch, task: 'Close session cleanly', spawnProcess: fake.spawnProcess, onText: c => chunks.push(c)
    });
    expect(result.final).toBe('Closed cleanly.');
    expect(chunks).toEqual(['Closed cleanly.']);
    expect(fake.fromClient.map(m => m.method)).toEqual([
      'initialize', 'authenticate', 'session/new', 'session/prompt', 'session/cancel', 'session/close'
    ]);
    expect(fake.fromClient.find(m => m.method === 'session/close')?.params).toEqual({ sessionId: 'session-close-1' });
  });

  it('sends session/close during model discovery when advertised and drains trailing stderr', async () => {
    const fake = Object.assign(new FakeAcp(), { pid: 765441, exitCode: null as number | null, signalCode: null as string | null });
    let stdoutEnded = false;
    let stderrEnded = false;
    const maybeClose = () => {
      if (stdoutEnded && stderrEnded) fake.emit('close', 0, null);
    };
    fake.stdout.once('end', () => { stdoutEnded = true; maybeClose(); });
    fake.stderr.once('end', () => { stderrEnded = true; maybeClose(); });
    fake.onRequest = (message) => {
      switch (message.method) {
        case 'initialize':
          fake.stderr.write('startup log\n');
          fake.reply(message.id, {
            protocolVersion: 1,
            agentInfo: { name: 'Antigravity ACP Server', version: '1.5.21' },
            authMethods: [{ id: 'gemini-api-key' }],
            agentCapabilities: { sessionCapabilities: { close: {} } }
          });
          break;
        case 'authenticate':
          fake.reply(message.id, {});
          break;
        case 'session/new':
          fake.reply(message.id, {
            sessionId: 'session-disc-close',
            configOptions: [{ id: 'model', category: 'model', currentValue: 'gemini-3.1-pro', options: [{ value: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' }] }]
          });
          break;
        case 'session/close':
          fake.reply(message.id, {});
          break;
      }
    };
    fake.stdin.once('finish', () => {
      fake.exitCode = 0;
      fake.emit('exit', 0, null);
      fake.stdout.end();
      fake.stderr.end();
    });
    const terminateTree = vi.fn(async () => undefined);
    const catalog = await discoverAntigravityModels({
      launch, authMethod: 'gemini-api-key', spawnProcess: fake.spawnProcess, terminateTree,
      shutdownGraceMs: 250, shutdownForceMs: 250
    });
    expect(catalog.models.map(m => m.id)).toEqual(['gemini-3.1-pro']);
    expect(fake.fromClient.map(m => m.method)).toEqual([
      'initialize', 'authenticate', 'session/new', 'session/cancel', 'session/close'
    ]);
    expect(terminateTree).not.toHaveBeenCalled();
  });

  it('still writes session/cancel on fatal transport errors before retiring the child', async () => {
    const fake = happyServer();
    const original = fake.onRequest;
    fake.onRequest = (message) => {
      if (message.method === 'session/prompt') {
        fake.stderr.write('x'.repeat(1_048_600));
        return;
      }
      original(message);
    };
    await expect(runAntigravityAcp({
      launch, task: 'Trigger fatal stderr limit', spawnProcess: fake.spawnProcess
    })).rejects.toThrow('ANTIGRAVITY_STDERR_LIMIT_EXCEEDED');
    expect(fake.fromClient.filter(m => m.method === 'session/cancel')).toHaveLength(1);
    expect(fake.killed).toBe(true);
  });

  it('preserves an explicit abort error even when forced shutdown cannot confirm process exit', async () => {
    const fake = Object.assign(happyServer(), { pid: 765442, exitCode: null, signalCode: null });
    const stop = new AbortController();
    const original = fake.onRequest;
    fake.onRequest = (message) => {
      if (message.method === 'session/prompt') {
        queueMicrotask(() => stop.abort());
        return;
      }
      original(message);
    };
    const terminateTree = vi.fn(async () => undefined);
    await expect(runAntigravityAcp({
      launch,
      task: 'Await explicit stop',
      spawnProcess: fake.spawnProcess,
      terminateTree,
      signal: stop.signal,
      shutdownGraceMs: 20,
      shutdownForceMs: 20
    })).rejects.toThrow('ANTIGRAVITY_ABORTED');
    expect(terminateTree).toHaveBeenCalledOnce();
    expect(fake.stdin.destroyed).toBe(true);
    expect(fake.stdout.destroyed).toBe(true);
  });
});
