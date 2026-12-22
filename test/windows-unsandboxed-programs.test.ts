import http from 'node:http';
import { mkdtemp, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { MessageBoxOptions } from 'electron';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defaultConfig, getConfig, initConfigPath, loadConfig, saveConfig } from '../src/main/config.js';
import {
  createCommandApprovalCoordinator,
  type CommandIntent,
  type QualifiedCommand
} from '../src/main/codex/command-approval-coordinator.js';
import {
  createNativeCommandApprovalPresenter,
  nativeCommandDetail,
  type NativeApprovalRequest
} from '../src/main/codex/command-approval-native.js';
import {
  createAppContainedProgramRuntime,
  createAppUnsandboxedProgramRuntime
} from '../src/main/codex/contained-program-app.js';
import {
  createUnsandboxedProgramRuntime,
  type QualifiedSnapshotBackend,
  type UnsandboxedProgramBackend
} from '../src/main/codex/contained-program-runtime.js';
import {
  initializeWindowsProgramExecution,
  windowsSupportsMxcSandbox
} from '../src/main/codex/windows-contained-programs.js';
import { createUnsandboxedNodeBackend, parseWindowsHostGuardReceipt } from '../src/main/codex/windows-unsandboxed-programs.js';
import { runContainedProgramTool, type ContainedProgramAuthority } from '../src/main/mcp/contained-program-tool.js';
import { forgetExposedSurface, startMcpServer, type McpEndpoint } from '../src/main/mcp/server.js';
import type { ToolContext } from '../src/main/mcp/tools.js';
import { DEFAULT_CAPABILITIES, type Root } from '../src/shared/types.js';
import { initDurableStore } from '../src/main/durable.js';
import { restoreNativeDelegations } from '../src/main/native-delegation.js';
import { initSessionStore } from '../src/main/session/store.js';
import { sessionForConversation } from '../src/main/session/recorder.js';
import { observeRequestCorrelation, requestCorrelation } from '../src/main/session/correlation.js';
import { resetAgentIdentityForTests, restoreAgentIdentity } from '../src/main/agent-identity.js';
import { resetBlockedChatsForTests, setChatBlocked } from '../src/main/session/blocked-chats.js';

const tempDirs: string[] = [];

async function makeWorkspace(): Promise<{ base: string; approved: string; child: string }> {
  const base = await mkdtemp(path.join(await realpath(tmpdir()), 'eve-win10-unsandboxed-'));
  tempDirs.push(base);
  const approved = path.join(base, 'approved');
  const child = path.join(approved, 'child');
  await mkdir(child, { recursive: true });
  await writeFile(
    path.join(child, 'fixture.mjs'),
    'process.stdout.write("FIXTURE_OK:" + JSON.stringify(process.argv.slice(2)));',
    'utf8'
  );
  return { base, approved, child };
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('Windows host guard trust boundary', () => {
  it('refuses to take a new executable digest in place of the configured pin', async () => {
    await expect(createUnsandboxedNodeBackend({ executable: process.execPath, executableSha256: '0'.repeat(64) }))
      .rejects.toThrow('Pinned executable mismatch');
  });

  it('accepts only a final matching receipt and takes the child exit status from it', () => {
    const nonce = 'a'.repeat(32);
    const completed = `program stderr\nEVE_HOST_JOB_DONE:${nonce}:253\n`;
    expect(parseWindowsHostGuardReceipt(0, completed, nonce)).toEqual({ exitCode: 253, stderr: 'program stderr' });
    for (const [status, stderr] of [[0, 'partial output'], [2, completed], [0, completed + '\n'], [0, completed.replace(nonce, 'b'.repeat(32))]] as const) {
      expect(() => parseWindowsHostGuardReceipt(status, stderr, nonce)).toThrow('did not confirm completion');
    }
  });
});

describe('Windows sandbox detection vs failed integrity', () => {
  it('distinguishes Windows 10 and Windows 11 builds', () => {
    expect(windowsSupportsMxcSandbox('10.0.19045')).toBe(false);
    expect(windowsSupportsMxcSandbox('10.0.17763')).toBe(false);
    expect(windowsSupportsMxcSandbox('10.0.22000')).toBe(true);
    expect(windowsSupportsMxcSandbox('10.0.22631')).toBe(true);
    expect(windowsSupportsMxcSandbox('11.0.0')).toBe(true);
  });

  it('offers opt-in unsandboxed mode on Windows 10 when sandbox assets are intact or absent', async () => {
    const { base } = await makeWorkspace();
    const resources = path.join(base, 'resources');
    const userData = path.join(base, 'userData');
    await mkdir(resources, { recursive: true });
    await mkdir(userData, { recursive: true });

    const absent = await initializeWindowsProgramExecution(resources, userData, {
      platform: 'win32',
      arch: 'x64',
      release: '10.0.19045',
      version: 'Windows 10 Pro',
      packaged: true,
      createUnsandboxed: () => createUnsandboxedNodeBackend({ executable: process.execPath })
    });
    expect(absent.mode).toBe('unsandboxed-available');
    if (absent.mode === 'unsandboxed-available') expect(absent.reason).toBe('sandbox-absent');

    const unsupported = await initializeWindowsProgramExecution(resources, userData, {
      platform: 'win32',
      arch: 'x64',
      release: '10.0.19045',
      version: 'Windows 10 Pro',
      packaged: true,
      verifyShippedBundle: async () => 'ok',
      createUnsandboxed: () => createUnsandboxedNodeBackend({ executable: process.execPath })
    });
    expect(unsupported.mode).toBe('unsandboxed-available');
    if (unsupported.mode === 'unsandboxed-available') expect(unsupported.reason).toBe('sandbox-unsupported');

    const win11Arm64 = await initializeWindowsProgramExecution(resources, userData, {
      platform: 'win32',
      arch: 'arm64',
      release: '10.0.22631',
      packaged: true,
      verifyShippedBundle: async () => 'ok',
      createUnsandboxed: () => createUnsandboxedNodeBackend({ executable: process.execPath })
    });
    expect(win11Arm64).toEqual({ mode: 'unavailable', reason: 'runtime-unavailable' });

    const fallback = vi.fn(async () => { throw new Error('must not initialize'); });
    for (const [release, version] of [['10.0.19045', 'Windows Server'], ['10.0.22631', 'Windows 11 Pro'], ['10.0.0', 'Windows 10 Pro']]) {
      expect(await initializeWindowsProgramExecution(resources, userData, {
        platform: 'win32', arch: 'x64', release, version, packaged: false, createUnsandboxed: fallback
      })).toEqual({ mode: 'unavailable', reason: 'runtime-unavailable' });
    }
    expect(fallback).not.toHaveBeenCalled();
  });

  it('never treats failed sandbox integrity as a missing backend on Windows 10 or Windows 11', async () => {
    const { base } = await makeWorkspace();
    const resources = path.join(base, 'resources');
    const bundle = path.join(resources, 'contained-programs');
    const userData = path.join(base, 'userData');
    await mkdir(bundle, { recursive: true });
    await mkdir(userData, { recursive: true });
    await writeFile(path.join(bundle, 'guard-provenance.json'), '{"tampered":true}', 'utf8');
    await writeFile(path.join(bundle, 'LICENSE.mxc.md'), 'tampered', 'utf8');
    await writeFile(path.join(bundle, 'wxc-exec.exe'), 'tampered', 'utf8');
    await writeFile(path.join(bundle, 'pin-handles.exe'), 'tampered', 'utf8');

    for (const release of ['10.0.19045', '10.0.22631'] as const) {
      const tampered = await initializeWindowsProgramExecution(resources, userData, {
        platform: 'win32',
        arch: 'x64',
        release,
        packaged: true,
        createUnsandboxed: () => createUnsandboxedNodeBackend({ executable: process.execPath })
      });
      expect(tampered).toEqual({ mode: 'unavailable', reason: 'integrity-failed' });
    }

    const tamperedNode = await initializeWindowsProgramExecution(resources, userData, {
      platform: 'win32',
      arch: 'x64',
      release: '10.0.22631',
      packaged: true,
      verifyShippedBundle: async () => 'ok',
      verifyPinnedNode: async () => 'integrity-failed',
      createUnsandboxed: () => createUnsandboxedNodeBackend({ executable: process.execPath })
    });
    expect(tamperedNode).toEqual({ mode: 'unavailable', reason: 'integrity-failed' });

    const probeIntegrityFailure = await initializeWindowsProgramExecution(resources, userData, {
      platform: 'win32',
      arch: 'x64',
      release: '10.0.22631',
      packaged: true,
      verifyShippedBundle: async () => 'ok',
      verifyPinnedNode: async () => 'ok',
      createSnapshot: async () => { throw new Error('Pinned executable mismatch'); },
      createUnsandboxed: () => createUnsandboxedNodeBackend({ executable: process.execPath })
    });
    expect(probeIntegrityFailure).toEqual({ mode: 'unavailable', reason: 'integrity-failed' });
  });

  it('preserves Windows 11 contained mode and fails closed on unsupported probes', async () => {
    const { base } = await makeWorkspace();
    const resources = path.join(base, 'resources');
    const userData = path.join(base, 'userData');
    await mkdir(resources, { recursive: true });
    await mkdir(userData, { recursive: true });

    const initialize = (missing: boolean) => initializeWindowsProgramExecution(resources, userData, {
      createUnsandboxed: async () => {
        if (missing) throw new Error('Missing host guard');
        return createUnsandboxedNodeBackend({ executable: process.execPath });
      },
      platform: 'win32',
      arch: 'x64',
      release: '10.0.22631',
      packaged: true,
      verifyShippedBundle: async () => 'ok',
      verifyPinnedNode: async () => 'ok',
      createSnapshot: async () => ({
        prepare: async command => ({
          binding: {},
          preview: {
            program: 'node',
            argv: [...command.argv],
            approvedRoot: command.approvedRoot,
            cwd: command.cwd,
            stagedInputDigests: command.files.map(relativePath => ({ relativePath, sha256: 'a'.repeat(64) })),
            originalWrites: false
          }
        }),
        dispatch: async () => ({
          staging: 'copy',
          exitCode: 0,
          stdout: 'paradigmeve-contained-ready',
          stderr: '',
          originalWrites: false
        }),
        discard: async () => {}
      })
    });
    expect(await initialize(false)).toMatchObject({ mode: 'contained', host: { mode: 'unsandboxed' } });
    expect(await initialize(true)).toMatchObject({ mode: 'contained', host: null });

    const win11ProbeUnsupported = await initializeWindowsProgramExecution(resources, userData, {
      platform: 'win32',
      arch: 'x64',
      release: '10.0.22631',
      packaged: true,
      verifyShippedBundle: async () => 'ok',
      verifyPinnedNode: async () => 'ok',
      createSnapshot: async () => ({
        prepare: async command => ({
          binding: {},
          preview: {
            program: 'node',
            argv: [...command.argv],
            approvedRoot: command.approvedRoot,
            cwd: command.cwd,
            stagedInputDigests: command.files.map(relativePath => ({ relativePath, sha256: 'a'.repeat(64) })),
            originalWrites: false
          }
        }),
        dispatch: async () => { throw new Error('Policy-aware MXC capabilities do not match'); },
        discard: async () => {}
      }),
      createUnsandboxed: () => createUnsandboxedNodeBackend({ executable: process.execPath })
    });
    expect(win11ProbeUnsupported).toEqual({ mode: 'unavailable', reason: 'runtime-unavailable' });

    const nonWindows = await initializeWindowsProgramExecution(resources, userData, {
      platform: 'linux',
      arch: 'x64',
      release: '6.8.0',
      packaged: true
    });
    expect(nonWindows).toEqual({ mode: 'unavailable', reason: 'unsupported-platform' });
  });
});

describe('unsandboxed approval coordinator, native presenter and runtime', () => {
  it('keeps verified-project-only offline-only while allowing explicit unsandboxed opt-in scope', async () => {
    const intent: CommandIntent = { argv: ['node', 'fixture.mjs'], cwd: '/project/child', initialInput: null };
    const makeCommand = (
      network: 'denied' | 'allowed',
      autoApproveScope: QualifiedCommand['autoApproveScope']
    ): QualifiedCommand => ({
      executableIdentity: 'node-sha',
      network,
      autoApproveScope,
      binding: {
        owner: { sessionId: 'owner-1', runId: null, workerId: null },
        argv: [process.execPath, 'fixture.mjs'],
        initialInput: null,
        cwd: '/project/child',
        cwdIdentity: 'cwd-1',
        root: { grantId: 'project', canonicalPath: '/project', identity: 'root-1', revision: 'rev-1' },
        policy: { backend: 'Windows unsandboxed · runs as Windows user', fingerprint: 'fp-1' }
      }
    });

    const showNativeDecision = vi.fn(async () => 'deny' as const);
    const dispatchPinned = vi.fn(() => 'ran');

    let current = makeCommand('allowed', 'verified-project-only');
    const coordinator = createCommandApprovalCoordinator({
      resolveLive: async () => current,
      showNativeDecision,
      dispatchPinned
    });
    expect(await coordinator.submit(intent)).toEqual({ ok: false, reason: 'denied' });
    expect(showNativeDecision).toHaveBeenCalledTimes(1);
    expect(dispatchPinned).not.toHaveBeenCalled();

    current = makeCommand('allowed', 'explicit-unsandboxed-user-opt-in');
    expect(await coordinator.submit(intent)).toEqual({ ok: true, approval: 'auto-approved', dispatched: 'ran' });
    expect(showNativeDecision).toHaveBeenCalledTimes(1);
    expect(dispatchPinned).toHaveBeenCalledTimes(1);

    current = makeCommand('denied', 'explicit-unsandboxed-user-opt-in');
    expect(await coordinator.submit(intent)).toEqual({ ok: false, reason: 'denied' });
    expect(showNativeDecision).toHaveBeenCalledTimes(2);
    expect(dispatchPinned).toHaveBeenCalledTimes(1);
  });

  it('labels native unsandboxed popups distinctly with warning, exact argv and outside-folder disclosure', async () => {
    const unsandboxedRequest: NativeApprovalRequest = {
      id: 'req-unsandboxed',
      expiresAt: 5_000,
      network: 'allowed',
      unsandboxed: true,
      binding: {
        owner: { sessionId: 'owner-1', runId: null, workerId: null },
        argv: ['C:\\Program Files\\nodejs\\node.exe', 'fixture.mjs', 'two words'],
        initialInput: null,
        cwd: 'C:\\Approved\\child',
        cwdIdentity: 'cwd-1',
        root: { grantId: 'project', canonicalPath: 'C:\\Approved', identity: 'root-1', revision: '1' },
        policy: { backend: 'Windows unsandboxed · runs as Windows user', fingerprint: 'fp-1' }
      }
    };
    const detail = nativeCommandDetail(unsandboxedRequest);
    expect(detail).toContain('Network: Allowed for this run');
    expect(detail).toContain('Unsandboxed: runs as your Windows user and can read or change files outside approved folders.');
    expect(detail).not.toContain('Original files stay unchanged');
    expect(nativeCommandDetail({ ...unsandboxedRequest, network: 'denied' })).toBeNull();
    expect(nativeCommandDetail(unsandboxedRequest, ['fixture.mjs'])).toBeNull();

    const showMessageBox = vi.fn(async (_window: object, _options: MessageBoxOptions) => ({ response: 1 }));
    const window = {};
    const present = createNativeCommandApprovalPresenter({
      resolveWindow: () => window,
      isWindowLive: () => true,
      showMessageBox,
      now: () => 0
    });
    expect(await present(unsandboxedRequest, new AbortController().signal)).toBe('allow_once');
    const options = showMessageBox.mock.calls[0]![1];
    expect(options).toMatchObject({
      title: 'ParadigmEve unsandboxed command approval',
      message: 'Allow this exact unsandboxed command once?',
      type: 'warning',
      buttons: ['Deny', 'Run once'],
      defaultId: 0,
      cancelId: 0
    });
  });

  it('enforces off, manual one-time popup, auto-approve and live revocation on harmless fixture scripts', async () => {
    const { approved, child } = await makeWorkspace();
    const backend = await createUnsandboxedNodeBackend({ executable: process.execPath });
    let state: ContainedProgramAuthority | null = null;
    let autoApprove = false;
    const decideNative = vi.fn<Parameters<typeof createUnsandboxedProgramRuntime>[0]['decideNative']>();
    const runtime = createUnsandboxedProgramRuntime({
      authority: () => state,
      backend: () => backend,
      autoApprove: () => autoApprove,
      decideNative
    });
    const callArgs = { workdir: '/project/child', script: 'fixture.mjs', inputs: ['fixture.mjs'], args: ['hello', 'win10'] };

    const deniedOff = await runContainedProgramTool(runtime, callArgs);
    expect(deniedOff.isError).toBe(true);
    expect(deniedOff.content[0]).toMatchObject({ text: expect.stringContaining('UNSANDBOXED_PROGRAMS_UNAVAILABLE') });
    expect(decideNative).not.toHaveBeenCalled();

    state = {
      generation: {},
      roots: [{ name: 'project', path: approved }],
      owner: { sessionId: 'prime-session', runId: null, workerId: null }
    };
    decideNative.mockResolvedValueOnce('deny');
    const deniedPopup = await runContainedProgramTool(runtime, callArgs);
    expect(deniedPopup.isError).toBe(true);
    expect(deniedPopup.content[0]).toMatchObject({ text: expect.stringContaining('denied') });
    expect(decideNative).toHaveBeenCalledTimes(1);
    expect(decideNative.mock.calls[0]![0]).toMatchObject({
      network: 'allowed',
      unsandboxed: true,
      binding: { argv: [backend.executable, path.join(child, 'fixture.mjs'), 'hello', 'win10'] }
    });

    decideNative.mockResolvedValue('allow_once');
    const manualRun = await runContainedProgramTool(runtime, callArgs);
    expect(manualRun.isError).not.toBe(true);
    const manualJson = JSON.parse((manualRun.content[0] as { text: string }).text);
    expect(manualJson).toMatchObject({
      mode: 'unsandboxed',
      staging: 'direct',
      originalWrites: true,
      exitCode: 0,
      stdout: 'FIXTURE_OK:["hello","win10"]'
    });
    expect(decideNative).toHaveBeenCalledTimes(2);

    const secondManualRun = await runContainedProgramTool(runtime, callArgs);
    expect(secondManualRun.isError).not.toBe(true);
    expect(decideNative).toHaveBeenCalledTimes(3);

    autoApprove = true;
    const autoRun = await runContainedProgramTool(runtime, callArgs);
    expect(autoRun.isError).not.toBe(true);
    expect(JSON.parse((autoRun.content[0] as { text: string }).text)).toMatchObject({
      mode: 'unsandboxed',
      staging: 'direct',
      originalWrites: true,
      exitCode: 0,
      stdout: 'FIXTURE_OK:["hello","win10"]'
    });
    expect(decideNative).toHaveBeenCalledTimes(3);

    autoApprove = false;
    decideNative.mockImplementationOnce(async () => {
      await writeFile(path.join(child, 'fixture.mjs'), 'process.stdout.write("TAMPERED");', 'utf8');
      return 'allow_once';
    });
    const tamperedDuringPopup = await runContainedProgramTool(runtime, callArgs);
    expect(tamperedDuringPopup.isError).toBe(true);

    await writeFile(
      path.join(child, 'fixture.mjs'),
      'process.stdout.write("FIXTURE_OK:" + JSON.stringify(process.argv.slice(2)));',
      'utf8'
    );
    decideNative.mockImplementationOnce(async () => {
      await rename(child, child + '-moved');
      await mkdir(child);
      return 'allow_once';
    });
    const replacedDirDuringPopup = await runContainedProgramTool(runtime, callArgs);
    expect(replacedDirDuringPopup.isError).toBe(true);
  });
});

describe('unsandboxed config isolation and real HTTP MCP entrypoint', () => {
  let dir: string;
  let approved: string;
  let child: string;
  let endpoint: McpEndpoint | null = null;
  let nextId = 1;

  function rawPost(urlStr: string, body: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
    const url = new URL(urlStr);
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'content-length': Buffer.byteLength(body),
            ...headers
          }
        },
        res => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
        }
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  beforeAll(async () => {
    dir = await mkdtemp(path.join(await realpath(tmpdir()), 'eve-win10-mcp-'));
    initSessionStore(dir);
    initDurableStore(dir);
    await restoreNativeDelegations();
    initConfigPath(path.join(dir, 'config'));
    approved = path.join(dir, 'workspace');
    child = path.join(approved, 'app');
    await mkdir(child, { recursive: true });
    await writeFile(path.join(child, 'probe.mjs'), 'process.stdout.write("WIN10_HTTP_OK");', 'utf8');
  });

  afterAll(async () => {
    if (endpoint) await endpoint.stop();
    resetBlockedChatsForTests();
    resetAgentIdentityForTests();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('defaults unsandboxed config off and never inherits sandbox-only settings', async () => {
    expect(defaultConfig()).toMatchObject({
      containedProgramsEnabled: false,
      containedProgramsAutoApprove: false,
      unsandboxedProgramsEnabled: false,
      unsandboxedProgramsAutoApprove: false
    });

    const sandboxEnabled = {
      ...defaultConfig(),
      containedProgramsEnabled: true,
      containedProgramsAutoApprove: true
    };
    await saveConfig(sandboxEnabled);
    const loaded = await loadConfig();
    expect(loaded.containedProgramsEnabled).toBe(true);
    expect(loaded.containedProgramsAutoApprove).toBe(true);
    expect(loaded.unsandboxedProgramsEnabled).toBe(false);
    expect(loaded.unsandboxedProgramsAutoApprove).toBe(false);

    await saveConfig({
      ...defaultConfig(),
      unsandboxedProgramsEnabled: false,
      unsandboxedProgramsAutoApprove: true
    });
    expect((await loadConfig()).unsandboxedProgramsAutoApprove).toBe(false);
  });

  it('enforces exact Prime identity, off/manual/auto, revocation and Win11 isolation over real HTTP MCP', async () => {
    const previous = getConfig();
    const conversationId = 'conv-win10-prime';
    const sessionId = await sessionForConversation(conversationId);
    expect(sessionId).toBeTruthy();

    const backend = await createUnsandboxedNodeBackend({ executable: process.execPath });
    const decideNative = vi.fn<Parameters<typeof createUnsandboxedProgramRuntime>[0]['decideNative']>()
      .mockResolvedValue('allow_once');
    const projectDispatch = vi.fn<UnsandboxedProgramBackend['dispatch']>(async () => ({
      staging: 'direct', originalWrites: true, exitCode: 0, stdout: 'GIT_FIXTURE_OK', stderr: ''
    }));
    const projectBackend: UnsandboxedProgramBackend = {
      ...backend,
      prepare: async command => ({
        binding: {},
        preview: { program: 'git', argv: command.argv, approvedRoot: command.approvedRoot, cwd: command.cwd,
          inputDigests: [{ relativePath: '.git/config', sha256: 'a'.repeat(64) }], originalWrites: true }
      }),
      dispatch: projectDispatch
    };
    const projectDecision = vi.fn<Parameters<typeof createUnsandboxedProgramRuntime>[0]['decideNative']>()
      .mockResolvedValueOnce('deny').mockResolvedValue('allow_once');
    const ctx: ToolContext = {
      roots: [{ name: 'workspace', path: approved }] as Root[],
      caps: { ...DEFAULT_CAPABILITIES, read: true },
      readOnly: false,
      sessionTools: false,
      agentTools: false,
      projectCommandRuntime: createAppUnsandboxedProgramRuntime(() => projectBackend, projectDecision),
      containedProgramRuntime: createAppUnsandboxedProgramRuntime(() => backend, decideNative)
    };

    const meta = { 'openai/session': 'win10-session', 'openai/subject': 'win10-subject' };
    const invoke = (requestId: string | null, toolName: string) => rawPost(
      endpoint!.urls.core,
      JSON.stringify({
        jsonrpc: '2.0',
        id: nextId++,
        method: 'tools/call',
        params: {
          name: toolName,
          arguments: toolName === 'read'
            ? { paths: ['/workspace/app/probe.mjs'] }
            : toolName === 'run_project_command' ? { workdir: '/workspace/app', program: 'git', args: ['status'] }
            : { workdir: '/workspace/app', script: 'probe.mjs', inputs: ['probe.mjs'], args: [] },
          _meta: meta
        }
      }),
      requestId
        ? { 'x-request-id': `${requestId}/hop`, 'x-openai-session': meta['openai/session'], 'x-openai-subject': meta['openai/subject'] }
        : {}
    );
    const observe = (requestId: string, tool: string, ownerConversation = conversationId, ownerSession = sessionId!) =>
      observeRequestCorrelation({
        requestId,
        conversationId: ownerConversation,
        sessionId: ownerSession,
        messageId: 'msg-' + requestId,
        tool,
        observedAt: Date.now()
      });

    try {
      restoreAgentIdentity({ version: 1, conversationId });
      await saveConfig({
        ...previous,
        readOnly: false,
        roots: ctx.roots,
        containedProgramsEnabled: true,
        containedProgramsAutoApprove: true,
        unsandboxedProgramsEnabled: false,
        unsandboxedProgramsAutoApprove: false
      });
      forgetExposedSurface();
      endpoint = await startMcpServer(() => ctx);

      const listReply = await rawPost(
        endpoint.urls.core,
        JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/list', params: {} })
      );
      expect(listReply.text).toContain('Windows unsandboxed mode');
      expect(listReply.text).toContain('outside approved folders');

      const projectCall = async (id: string) => {
        observe(id, 'run_project_command');
        return (await invoke(id, 'run_project_command')).text;
      };
      expect(await projectCall('wfr_git_off')).toContain('UNSANDBOXED_PROGRAMS_UNAVAILABLE');
      observe('wfr_win10_off', 'run_program');
      const offReply = await invoke('wfr_win10_off', 'run_program');
      expect(offReply.text).toContain('UNSANDBOXED_PROGRAMS_UNAVAILABLE');
      expect(decideNative).not.toHaveBeenCalled();

      await saveConfig({
        ...getConfig(),
        unsandboxedProgramsEnabled: true,
        unsandboxedProgramsAutoApprove: false
      });

      expect(listReply.text).toContain('run_project_command');
      expect((await invoke(null, 'run_project_command')).text).toContain('UNSANDBOXED_PROGRAMS_UNAVAILABLE');
      expect(projectDecision).not.toHaveBeenCalled();
      expect(await projectCall('wfr_git_deny')).toContain('denied');
      expect(projectDispatch).not.toHaveBeenCalled();
      expect(await projectCall('wfr_git_allow')).toContain('GIT_FIXTURE_OK');
      expect(projectDecision).toHaveBeenCalledTimes(2);
      expect(projectDecision.mock.calls[1]![0]).toMatchObject({
        unsandboxed: true, binding: { owner: { sessionId }, cwd: path.join(approved, 'app'),
          root: { canonicalPath: approved }, argv: expect.arrayContaining(['status']) }
      });
      const noHeaderReply = await invoke(null, 'run_program');
      expect(noHeaderReply.text).toContain('UNSANDBOXED_PROGRAMS_UNAVAILABLE');
      expect(decideNative).not.toHaveBeenCalled();

      observe('wfr_win10_anchor', 'read');
      expect((await invoke('wfr_win10_anchor', 'read')).status).toBe(200);
      const providerOnlyReply = await invoke('wfr_win10_provider_only', 'run_program');
      expect(providerOnlyReply.text).toContain('CONTAINED_PROGRAMS_UNAVAILABLE');
      expect(requestCorrelation('wfr_win10_provider_only')?.providerSessionAnchor).toBe('wfr_win10_anchor');
      expect(decideNative).not.toHaveBeenCalled();

      observe('wfr_win10_foreign', 'run_program', 'conv-not-prime', 'session-not-prime');
      const foreignReply = await invoke('wfr_win10_foreign', 'run_program');
      expect(foreignReply.text).toContain('UNSANDBOXED_PROGRAMS_UNAVAILABLE');
      expect(decideNative).not.toHaveBeenCalled();

      decideNative.mockResolvedValueOnce('deny');
      observe('wfr_win10_manual_deny', 'run_program');
      const manualDenyReply = await invoke('wfr_win10_manual_deny', 'run_program');
      expect(manualDenyReply.text).toContain('denied');
      expect(decideNative).toHaveBeenCalledTimes(1);

      decideNative.mockResolvedValueOnce('allow_once');
      observe('wfr_win10_manual_allow', 'run_program');
      const manualAllowReply = await invoke('wfr_win10_manual_allow', 'run_program');
      expect(manualAllowReply.text).toContain('WIN10_HTTP_OK');
      expect(manualAllowReply.text).toContain('unsandboxed');
      expect(manualAllowReply.text).toContain('native-allow-once');
      expect(decideNative).toHaveBeenCalledTimes(2);

      decideNative.mockImplementationOnce(async () => {
        setChatBlocked(conversationId, true);
        return 'allow_once';
      });
      observe('wfr_win10_blocked_during_approval', 'run_program');
      const revokedReply = await invoke('wfr_win10_blocked_during_approval', 'run_program');
      expect(revokedReply.text).not.toContain('WIN10_HTTP_OK');
      expect(revokedReply.text).toContain('changed-or-expired');
      expect(decideNative).toHaveBeenCalledTimes(3);
      setChatBlocked(conversationId, false);

      await saveConfig({
        ...getConfig(),
        unsandboxedProgramsEnabled: true,
        unsandboxedProgramsAutoApprove: true
      });
      expect(await projectCall('wfr_git_auto')).toContain('GIT_FIXTURE_OK');
      expect(projectDecision).toHaveBeenCalledTimes(2);
      expect(projectDispatch).toHaveBeenCalledTimes(2);
      observe('wfr_win10_auto_allow', 'run_program');
      const autoAllowReply = await invoke('wfr_win10_auto_allow', 'run_program');
      expect(autoAllowReply.text).toContain('WIN10_HTTP_OK');
      expect(autoAllowReply.text).toContain('auto-approved');
      expect(decideNative).toHaveBeenCalledTimes(3);

      setChatBlocked(conversationId, true);
      observe('wfr_win10_blocked', 'run_program');
      const blockedReply = await invoke('wfr_win10_blocked', 'run_program');
      expect(blockedReply.text).toContain('CHAT_BLOCKED');
      setChatBlocked(conversationId, false);

      const snapshotDispatch = vi.fn<QualifiedSnapshotBackend['dispatch']>(async () => ({
        staging: 'copy',
        exitCode: 0,
        stdout: 'WIN11_STILL_CONTAINED',
        stderr: '',
        originalWrites: false
      }));
      const win11Backend: QualifiedSnapshotBackend = {
        executable: 'C:/Trusted/node.exe',
        executableIdentity: 'test-node-pin',
        policyFingerprint: 'test-offline-identity',
        prepare: async req => ({
          binding: {},
          preview: {
            program: 'node',
            argv: [...req.argv],
            approvedRoot: req.approvedRoot,
            cwd: req.cwd,
            stagedInputDigests: req.files.map(relativePath => ({ relativePath, sha256: 'a'.repeat(64) })),
            originalWrites: false
          }
        }),
        dispatch: snapshotDispatch,
        discard: async () => {}
      };
      ctx.containedProgramRuntime = createAppContainedProgramRuntime(() => win11Backend);
      await endpoint.stop();
      forgetExposedSurface();
      endpoint = await startMcpServer(() => ctx);
      observe('wfr_win11_host_selected', 'run_program');
      expect((await invoke('wfr_win11_host_selected', 'run_program')).text).toContain('CONTAINED_PROGRAMS_UNAVAILABLE');
      expect(snapshotDispatch).not.toHaveBeenCalled();
      await saveConfig({ ...getConfig(), unsandboxedProgramsEnabled: false, unsandboxedProgramsAutoApprove: false });
      observe('wfr_win11_contained', 'run_program');
      const win11Reply = await invoke('wfr_win11_contained', 'run_program');
      expect(win11Reply.text).toContain('WIN11_STILL_CONTAINED');
      expect(win11Reply.text).toContain('originalWrites');
      expect(win11Reply.text).not.toContain('unsandboxed');
      expect(snapshotDispatch).toHaveBeenCalledTimes(1);
    } finally {
      resetBlockedChatsForTests();
      resetAgentIdentityForTests();
      await saveConfig(previous);
    }
  });
});
