/**
 * End-to-end test of the real MCP endpoint over real HTTP.
 *
 * Nothing here is mocked: it starts the same server the app starts, and speaks the
 * same wire protocol ChatGPT speaks. It covers both protocol eras the SDK serves —
 * the 2025-era requests ChatGPT sends today, and the 2026-07-28 envelope form — so
 * that a change in which era the client uses cannot silently break the connector.
 *
 * The other thing it exists to prove is the model-facing surface shape. New ChatGPT setup
 * publishes one ParadigmEve app whose primary endpoint combines local work with any enabled
 * Computer-use tools. The old Desktop endpoint remains independently callable only as a
 * compatibility surface for existing two-app installations.
 */

import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectiveCapabilities, defaultConfig, getConfig, initConfigPath, saveConfig } from '../src/main/config.js';
import { forgetExposedSurface, lastRequestAt, onMcpRequestSeen, selfTestHeaders, startMcpServer, tunnelProbeHeaders, type McpEndpoint } from '../src/main/mcp/server.js';
import { lastToolCallAt, onMcpToolCallSeen, type ToolContext } from '../src/main/mcp/tools.js';
import { friendlyError, supersededRefusal } from '../src/main/mcp/kernel.js';
import { createAppContainedProgramRuntime, createAppUnsandboxedProgramRuntime } from '../src/main/codex/contained-program-app.js';
import type { QualifiedSnapshotBackend, UnsandboxedProgramBackend } from '../src/main/codex/contained-program-runtime.js';
import { sessionForConversation } from '../src/main/session/recorder.js';
import { SURFACE_LIST, surfaceDefinition, type SurfaceId } from '../src/main/mcp/surfaces.js';
import {
  appendEvent,
  writeAsset,
  createSession,
  initSessionStore,
  rebindSession,
  readSessionPlan,
  upsertMessageEvent,
  writeOverflowText
} from '../src/main/session/store.js';
import { resetWorkspaces, setWorkspaceFor } from '../src/main/workspace.js';
import { bindConversation, dispatchHeartbeatReviewWorker, onSwarmPersistNow, resetAgentsForTests } from '../src/main/agents.js';
import { initDurableStore, writeDurableNow } from '../src/main/durable.js';
import { closeNativeDelegation, prepareNativeDelegation, restoreNativeDelegations } from '../src/main/native-delegation.js';
import { DEFAULT_CAPABILITIES, DESKTOP_CAPABILITIES, type Capabilities, type Root } from '../src/shared/types.js';
import type { ToolOutcome } from '../src/shared/session.js';
import { currentCall, emptyEvidence, noteExec, noteExecStart, noteOutcome, runInCallContext, type CallContext } from '../src/main/mcp/call-context.js';
import { observeRequestCorrelation, requestCorrelation } from '../src/main/session/correlation.js';
import { WINDOWS_COMPUTER_METHODS, WINDOWS_COMPUTER_READ_METHODS } from '../src/shared/windows-computer.js';
import { resetBlockedChatsForTests, setChatBlocked } from '../src/main/session/blocked-chats.js';
import { resetAgentIdentityForTests, restoreAgentIdentity } from '../src/main/agent-identity.js';
import { configureSelfMaintenanceRuntime, resetSelfMaintenanceRuntimeForTests } from '../src/main/self-maintenance.js';
import {
  abortContinuation,
  attachSummary,
  dispatchContinuationSourceSendNow,
  beginContinuationSourceSendNow,
  openContinuationNow,
  claimContinuationNow,
  commitContinuation,
  beginContinuationDestinationSendNow,
  dispatchContinuationDestinationSendNow,
  resetContinuationsForTests
} from '../src/main/session/continuation.js';
import {
  backdateExecAttendanceForTests,
  backgroundExecObligations,
  execOwner,
  MAX_UNREAD_EXEC_RESULTS_PER_CONVERSATION,
  noteExecOwner,
  resetExecOwnershipForTests,
  UNATTENDED_EXEC_NOTICE_MS
} from '../src/main/codex/ownership.js';
import { unifiedExecManager } from '../src/main/codex/manager.js';
import { locateRipgrep } from '../src/main/ripgrep.js';
import { IS_WINDOWS, makeTempDir, removeTempDir, writeTree } from './helpers.js';

// ---------------------------------------------------------------- transport

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}

function rawPost(
  urlStr: string,
  body: string,
  headers: Record<string, string> = {}
): Promise<RawResponse> {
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
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8')
          })
        );
      }
    );
    req.on('error', reject);
    req.end(body);
  });
}

function rawGet(urlStr: string): Promise<RawResponse> {
  const url = new URL(urlStr);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: url.hostname, port: url.port, path: url.pathname + url.search, method: 'GET' },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8')
          })
        );
      }
    );
    req.on('error', reject);
    req.end();
  });
}

/** Streamable HTTP may answer as JSON or as a one-shot SSE stream. Accept both. */
function decode(res: RawResponse): any {
  const text = res.text.trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  const datas = [...text.matchAll(/^data:\s*(.*)$/gm)].map((m) => m[1] ?? '');
  const last = datas.at(-1);
  if (last !== undefined) {
    try {
      return JSON.parse(last);
    } catch {
      return text;
    }
  }
  return text;
}

let nextId = 1;

/**
 * A 2025-era request to one surface: a plain JSON-RPC body with no _meta envelope.
 *
 * Every request names its surface, because "which server answered" is the property most
 * of this file is about. There is no default-surface helper on purpose.
 */
async function call(surface: SurfaceId, method: string, params: unknown = {}): Promise<any> {
  const res = await rawPost(
    endpoint.urls[surface],
    JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params })
  );
  return { status: res.status, body: decode(res) };
}

const core = (method: string, params: unknown = {}): Promise<any> => call('core', method, params);
const desktop = (method: string, params: unknown = {}): Promise<any> => call('desktop', method, params);

const { REASONING_EFFORTS } = await import('../src/shared/session.js');
const PROTOCOL_2026 = '2026-07-28';
const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';

/**
 * A 2026-07-28 request: the per-request _meta envelope plus the SEP-2243 standard
 * headers the spec requires the client to mirror the body with.
 */
async function modern(
  method: string,
  params: Record<string, unknown> = {},
  extraHeaders: Record<string, string> = {}
): Promise<any> {
  const body = {
    jsonrpc: '2.0',
    id: nextId++,
    method,
    params: {
      ...params,
      _meta: {
        [META_VERSION]: PROTOCOL_2026,
        [META_CAPABILITIES]: {}
      }
    }
  };
  const headers: Record<string, string> = {
    'MCP-Protocol-Version': PROTOCOL_2026,
    'Mcp-Method': method,
    ...extraHeaders
  };
  if (method === 'tools/call' && typeof params['name'] === 'string' && !('Mcp-Name' in headers)) {
    headers['Mcp-Name'] = params['name'];
  }
  const res = await rawPost(endpoint.urls.core, JSON.stringify(body), headers);
  return { status: res.status, headers: res.headers, body: decode(res) };
}

const toolNames = (reply: any): string[] =>
  ((reply.body?.result?.tools ?? []) as Array<{ name: string }>).map((t) => t.name).sort();

const toolList = (reply: any): Array<Record<string, any>> => (reply.body?.result?.tools ?? []) as Array<Record<string, any>>;

function publishedToolNames(surface: SurfaceId): string[] {
  let names: string[] = [];
  endpoint.publication?.(surface, (_connectorName, _version, _instructions, tools) => {
    names = tools.map(tool => tool.name).sort();
  });
  return names;
}

const textOf = (reply: any): string =>
  ((reply.body?.result?.content ?? []) as Array<{ text?: string }>)
    .map((c) => c.text ?? '')
    .join('\n');

const failed = (reply: any): boolean => reply.body?.error !== undefined || reply.body?.result?.isError === true;

/** A patch that only adds one file, which is the cheapest way to prove apply_patch ran. */
const addPatch = (virtualPath: string, lines: string[]): string =>
  ['*** Begin Patch', `*** Add File: ${virtualPath}`, ...lines.map((line) => `+${line}`), '*** End Patch'].join('\n');

// ------------------------------------------------------------------ fixture

let base: string;
let approved: string;
let outside: string;
let endpoint: McpEndpoint;
let ctx: ToolContext;

function withCaps(overrides: Partial<Capabilities>): Capabilities {
  return { ...DEFAULT_CAPABILITIES, ...overrides };
}

/** Everything the user could possibly switch on, which is the worst case for discovery. */
function allCaps(): Capabilities {
  const caps = { ...DEFAULT_CAPABILITIES };
  for (const key of Object.keys(caps) as Array<keyof Capabilities>) caps[key] = true;
  return caps;
}

beforeAll(async () => {
  base = await makeTempDir('clf-mcp-');
  // This suite calls real tools, and calling a tool records it. Recording is on by
  // default now, so without a directory of its own the recorder wrote session folders
  // into the process's working directory — which for a test run is the repository.
  initSessionStore(base);
  // The direct MCP server fixture bypasses index.ts, whose startup normally
  // restores this fail-closed admission ledger before any effectful call.
  initDurableStore(base);
  await restoreNativeDelegations();
  initConfigPath(path.join(base, 'config'));
  approved = path.join(base, 'workspace');
  outside = path.join(base, 'private');
  await writeTree(approved, {
    'notes.txt': Array.from({ length: 50 }, (_, i) => `note line ${i + 1}`).join('\n') + '\n',
    'src/app.ts': 'export const name = "app";\n',
    'src/lib/util.ts': 'export const helper = 1;\n',
    'node_modules/pkg/noise.js': 'generated dependency noise\n'
  });
  await writeTree(outside, { 'passwords.txt': 'hunter2' });
  await fs.writeFile(
    path.join(approved, 'pixel.png'),
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  );

  ctx = {
    roots: [{ name: 'workspace', path: approved }] as Root[],
    caps: withCaps({}),
    readOnly: true,
    // Stated rather than inherited from the saved config. These two are whole features
    // with their own defaults — recording now starts on — and a capability-gating test
    // that silently changes meaning when a product default moves is not testing gating.
    // The tools they add are covered by their own suites.
    sessionTools: false,
    agentTools: false
  };
});

afterAll(async () => {
  if (endpoint) await endpoint.stop();
  // Every live exec test uses UnifiedExecProcessManager. The old teardown still stopped the
  // retired connector-native process manager, which meant it looked like this suite protected
  // the fixture from leaked shells while production sessions were completely untouched.
  await unifiedExecManager.terminateAllProcesses();
  await removeTempDir(base);
});

beforeEach(async () => {
  if (endpoint) await endpoint.stop();
  // Production preserves the dispatch compatibility high-water mark across ordinary endpoint
  // reconnects. Tests are independent snapshots, so reset it explicitly at the test boundary.
  forgetExposedSurface();
  resetWorkspaces();
  ctx.caps = withCaps({});
  ctx.readOnly = true;
  ctx.roots = [{ name: 'workspace', path: approved }];
  ctx.sessionTools = false;
  ctx.agentTools = false;
  // A fresh endpoint gives every test a fresh ChatGPT tool-surface snapshot. Tests
  // that change permissions mid-flight still exercise the real live-config path.
  endpoint = await startMcpServer(() => ctx);
});

// ------------------------------------------------------------------- tests

describe('endpoint hardening', () => {
  it('extends a browser-proven request over real HTTP using host provider session metadata', async () => {
    const first = 'wfr_provider_http_anchor';
    const next = 'wfr_provider_http_second';
    const meta = { 'openai/session': 'provider-http-session', 'openai/subject': 'provider-http-subject' };
    const makeCall = (requestId: string) => rawPost(endpoint.urls.core, JSON.stringify({
      jsonrpc: '2.0', id: nextId++, method: 'tools/call',
      params: { name: 'read', arguments: { paths: ['/workspace/src/app.ts'] }, _meta: meta }
    }), { 'x-request-id': `${requestId}/hop`, 'x-openai-session': meta['openai/session'],
      'x-openai-subject': meta['openai/subject'] });
    observeRequestCorrelation({ requestId: first, conversationId: 'conv-provider-http',
      sessionId: '2026-11-05-http-session', messageId: 'msg-provider-http', tool: 'read', observedAt: Date.now() });
    expect((await makeCall(first)).status).toBe(200);
    expect((await makeCall(next)).status).toBe(200);
    expect(requestCorrelation(next)).toMatchObject({ conversationId: 'conv-provider-http',
      sessionId: '2026-11-05-http-session', providerSessionAnchor: first });
  });


  it.each([
    ['delivers and records', 'conv-provider-upgrade', false],
    ['withholds', 'conv-provider-displaced', true]
  ])('%s a command result when direct browser proof lands mid-run (%s)', async (_label, provenConversation, displaced) => {
    const conversationId = 'conv-provider-upgrade';
    const anchor = `wfr_upgrade_anchor_${provenConversation}`;
    const requestId = `wfr_upgrade_direct_${provenConversation}`;
    const sessionId = await sessionForConversation(conversationId);
    const provenSession = await sessionForConversation(provenConversation);
    const meta = { 'openai/session': `session-${provenConversation}`, 'openai/subject': 'subject-upgrade' };
    const call = (id: string, name: string, args: object) => rawPost(endpoint.urls.core, JSON.stringify({
      jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args, _meta: meta }
    }), { 'x-request-id': `${id}/hop`, 'x-openai-session': meta['openai/session'], 'x-openai-subject': meta['openai/subject'] });
    ctx.caps = withCaps({ read: true, command: true });
    ctx.readOnly = false;
    observeRequestCorrelation({ requestId: anchor, conversationId, sessionId: sessionId!, tool: 'read',
      messageId: `message-${anchor}`, observedAt: Date.now() });
    expect((await call(anchor, 'read', { paths: ['/workspace/src/app.ts'] })).status).toBe(200);
    const pending = call(requestId, 'exec_command', {
      cmd: 'node -e "setTimeout(() => console.log(6 * 7 + 1000), 1500)"', workdir: '/workspace', yield_time_ms: 10000
    });
    await vi.waitFor(() => expect(requestCorrelation(requestId)?.providerSessionAnchor).toBe(anchor));
    observeRequestCorrelation({ requestId, conversationId: provenConversation, sessionId: provenSession!,
      tool: 'exec_command', messageId: `message-${requestId}`, observedAt: Date.now() });
    const reply = await pending;
    if (displaced) {
      expect(reply.text).toContain('CALLER_IDENTITY_CHANGED');
      expect(reply.text).not.toContain('1042');
    } else {
      expect(reply.text).toContain('1042');
      expect(reply.text).not.toContain('CALLER_IDENTITY_CHANGED');
    }
  }, 20_000);

  it('only dispatches a contained program after the browser proves that exact request', async () => {
    const anchor = 'wfr_program_http_anchor';
    const withoutProof = 'wfr_program_http_provider_only';
    const withProof = 'wfr_program_http_direct';
    const conversationId = 'conv-program-http';
    const sessionId = await sessionForConversation(conversationId);
    expect(sessionId).toBeTruthy();
    const previous = getConfig();
    const binding = {};
    const prepare = vi.fn<QualifiedSnapshotBackend['prepare']>(async request => ({
      binding,
      preview: {
        program: 'node' as const, argv: request.argv, approvedRoot: request.approvedRoot, cwd: request.cwd,
        stagedInputDigests: request.files.map(relativePath => ({ relativePath, sha256: 'a'.repeat(64) })),
        originalWrites: false as const
      }
    }));
    const dispatch = vi.fn<QualifiedSnapshotBackend['dispatch']>(async (lease, { beforeLaunch }) => {
      expect(lease).toBe(binding);
      expect(await beforeLaunch()).toBe(true);
      expect(currentCall()?.caller).toMatchObject({ requestId: withProof, conversationId, sessionId });
      return { staging: 'copy', exitCode: 0, stdout: 'C11_OK', stderr: '', originalWrites: false };
    });
    const backend: QualifiedSnapshotBackend = {
      executable: 'C:/Trusted/node.exe', executableIdentity: 'test-node-pin',
      policyFingerprint: 'test-offline-identity', prepare, dispatch, discard: async () => {}
    };
    ctx.containedProgramRuntime = createAppContainedProgramRuntime(() => backend);
    const meta = { 'openai/session': 'provider-program-session', 'openai/subject': 'provider-program-subject' };
    const makeCall = (requestId: string, name: string) => rawPost(endpoint.urls.core, JSON.stringify({
      jsonrpc: '2.0', id: nextId++, method: 'tools/call',
      params: { name, arguments: name === 'read' ? { paths: ['/workspace/src/app.ts'] } :
        { workdir: '/workspace/src', script: 'smoke.cjs', inputs: ['smoke.cjs'], args: [] }, _meta: meta }
    }), { 'x-request-id': `${requestId}/hop`, 'x-openai-session': meta['openai/session'],
      'x-openai-subject': meta['openai/subject'] });
    const observe = (requestId: string, tool: string) => observeRequestCorrelation({
      requestId, conversationId, sessionId: sessionId!, messageId: 'message-' + requestId, tool, observedAt: Date.now()
    });
    try {
      restoreAgentIdentity({ version: 1, conversationId });
      await saveConfig({ ...previous, readOnly: false, roots: ctx.roots,
        containedProgramsEnabled: true, containedProgramsAutoApprove: true });
      await endpoint.stop();
      forgetExposedSurface();
      endpoint = await startMcpServer(() => ctx);
      observe(anchor, 'read');
      expect((await makeCall(anchor, 'read')).status).toBe(200);

      const denied = await makeCall(withoutProof, 'run_program');
      expect(denied.text).toContain('CONTAINED_PROGRAMS_UNAVAILABLE');
      expect(requestCorrelation(withoutProof)?.providerSessionAnchor).toBe(anchor);
      expect(dispatch).not.toHaveBeenCalled();

      const pending = makeCall(withProof, 'run_program');
      await vi.waitFor(() => expect(requestCorrelation(withProof)?.providerSessionAnchor).toBe(anchor));
      expect(dispatch).not.toHaveBeenCalled();
      observe('wfr_program_http_unrelated', 'run_program');
      expect(requestCorrelation(withProof)?.providerSessionAnchor).toBe(anchor);
      observe(withProof, 'run_program');
      const completed = await pending;
      expect(completed.text).toContain('C11_OK');
      expect(dispatch).toHaveBeenCalledTimes(1);

      const wrongSession = 'wfr_program_http_wrong_session';
      observeRequestCorrelation({ requestId: wrongSession, conversationId, sessionId: 'wrong-session',
        messageId: 'wrong-epoch', tool: 'run_program', observedAt: Date.now() });
      expect((await makeCall(wrongSession, 'run_program')).text).toContain('CONTAINED_PROGRAMS_UNAVAILABLE');
      expect(dispatch).toHaveBeenCalledTimes(1);

      const blocked = 'wfr_program_http_blocked';
      setChatBlocked(conversationId, true);
      observe(blocked, 'run_program');
      expect((await makeCall(blocked, 'run_program')).text).toContain('CHAT_BLOCKED');
      expect(dispatch).toHaveBeenCalledTimes(1);
    } finally {
      delete ctx.containedProgramRuntime;
      resetBlockedChatsForTests();
      resetAgentIdentityForTests();
      await saveConfig(previous);
    }
  }, 10_000);

  it('holds a proven Windows program call for native choice and refuses an unapproved workdir before notifying', async () => {
    const conversationId = 'conv-windows-approval-c2';
    const sessionId = await sessionForConversation(conversationId);
    const previous = getConfig();
    const dispatch = vi.fn<UnsandboxedProgramBackend['dispatch']>(async (_lease, { beforeLaunch }) => {
      expect(await beforeLaunch()).toBe(true);
      return { staging: 'direct', originalWrites: true, exitCode: 0, stdout: 'APPROVAL_SMOKE_OK', stderr: '' };
    });
    const prepare = vi.fn<UnsandboxedProgramBackend['prepare']>(async request => ({
      binding: {},
      preview: {
        program: 'node', argv: request.argv, approvedRoot: request.approvedRoot, cwd: request.cwd,
        inputDigests: request.files.map(relativePath => ({ relativePath, sha256: 'a'.repeat(64) })), originalWrites: true
      }
    }));
    const backend: UnsandboxedProgramBackend = {
      executable: 'C:/Trusted/node.exe', executableIdentity: 'test-node-pin',
      mode: 'unsandboxed', policyFingerprint: 'test-windows-direct', prepare, dispatch, discard: async () => {}
    };
    const choices: Array<(choice: 'allow_once' | 'deny') => void> = [];
    const decide = vi.fn<NonNullable<Parameters<typeof createAppUnsandboxedProgramRuntime>[1]>>(
      async () => new Promise<'allow_once' | 'deny'>(resolve => choices.push(resolve))
    );
    ctx.containedProgramRuntime = createAppUnsandboxedProgramRuntime(() => backend, decide);
    const call = (step: string, workdir: string) => {
      const requestId = 'wfr_windows_approval_c2_' + step;
      observeRequestCorrelation({ requestId, conversationId, sessionId: sessionId!,
        messageId: 'message-' + step, tool: 'run_program', observedAt: Date.now() });
      return rawPost(endpoint.urls.core, JSON.stringify({
        jsonrpc: '2.0', id: nextId++, method: 'tools/call',
        params: { name: 'run_program', arguments: { workdir, script: 'smoke.cjs', inputs: ['smoke.cjs'], args: [] } }
      }), { 'x-request-id': requestId + '/hop' });
    };
    try {
      restoreAgentIdentity({ version: 1, conversationId });
      await saveConfig({ ...previous, readOnly: false, roots: ctx.roots,
        unsandboxedProgramsEnabled: true, unsandboxedProgramsAutoApprove: false });
      await endpoint.stop();
      forgetExposedSurface();
      endpoint = await startMcpServer(() => ctx);
      expect((await call('outside', '/unapproved/src')).text).toContain('UNAPPROVED_PROGRAM_DIRECTORY');
      expect(prepare).not.toHaveBeenCalled();
      expect(decide).not.toHaveBeenCalled();
      const refused = call('deny', '/workspace/src');
      await vi.waitFor(() => expect(choices).toHaveLength(1));
      expect(dispatch).not.toHaveBeenCalled();
      choices[0]!('deny');
      expect((await refused).text).toContain('CONTAINED_PROGRAM_NOT_RUN: denied');
      expect(dispatch).not.toHaveBeenCalled();
      const finished = vi.fn();
      const allowed = call('allow', '/workspace/src').then(value => { finished(); return value; });
      await vi.waitFor(() => expect(choices).toHaveLength(2));
      expect(finished).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      choices[1]!('allow_once');
      expect((await allowed).text).toContain('APPROVAL_SMOKE_OK');
      expect(dispatch).toHaveBeenCalledOnce();
    } finally {
      for (const choose of choices) choose('deny');
      delete ctx.containedProgramRuntime;
      resetAgentIdentityForTests();
      await saveConfig(previous);
    }
  });

  it('waits for late exact Companion proof in work_context even when account-wide unattributed calls are allowed', async () => {
    const previous = getConfig();
    const requestId = 'wfr_work_context_late_exact';
    const conversationId = 'conv-work-context-late-exact';
    try {
      await saveConfig({
        ...previous,
        multiAgent: { ...previous.multiAgent, allowUnattributedCalls: true }
      });
      setTimeout(() => {
        observeRequestCorrelation({
          requestId,
          conversationId,
          sessionId: 'session-work-context-late-exact',
          messageId: 'message-work-context-late-exact',
          tool: 'work_context',
          observedAt: Date.now()
        });
      }, 40).unref?.();

      const reply = await modern(
        'tools/call',
        { name: 'work_context', arguments: {} },
        { 'x-request-id': `${requestId}/att1` }
      );
      expect(failed(reply), textOf(reply)).toBe(false);
      expect(reply.body.result?.structuredContent).toMatchObject({
        callerIdentity: 'proven',
        conversationId,
        sessionId: 'session-work-context-late-exact',
        callerProof: {
          kind: 'exact_companion',
          requestId,
          conversationId,
          sessionId: 'session-work-context-late-exact'
        }
      });
    } finally {
      await saveConfig(previous);
    }
  });

  it('reports a linked chat as unproven status, not as a refusal, when the direct proof never arrives', async () => {
    const anchor = 'wfr_status_linked_anchor';
    const requestId = 'wfr_status_linked_later';
    const conversationId = 'conv-status-linked';
    const sessionId = 'session-status-linked';
    const meta = { 'openai/session': 'provider-linked-session', 'openai/subject': 'provider-linked-subject' };
    const call = async (id: string, name: string, args: object) => decode(await rawPost(endpoint.urls.core, JSON.stringify({
      jsonrpc: '2.0', id: nextId++, method: 'tools/call',
      params: { name, arguments: args, _meta: meta }
    }), { 'x-request-id': `${id}/hop`, 'x-openai-session': meta['openai/session'],
      'x-openai-subject': meta['openai/subject'] }));
    observeRequestCorrelation({ requestId: anchor, conversationId, sessionId, tool: 'read',
      messageId: 'message-' + anchor, observedAt: Date.now() });
    await call(anchor, 'read', { paths: ['/workspace/src/app.ts'] });

    const status = await call(requestId, 'work_context', {});
    expect(requestCorrelation(requestId)?.providerSessionAnchor).toBe(anchor);
    expect(status.result?.isError).not.toBe(true);
    const value = status.result?.structuredContent as Record<string, unknown>;
    expect(value).toMatchObject({ callerIdentity: 'linked',
      callerProof: { kind: 'linked_session', requestId, conversationId: null, sessionId: null } });
    expect(value).not.toHaveProperty('conversationId');
    expect(value).not.toHaveProperty('sessionId');
    expect(JSON.stringify(value.nextSteps)).toContain('not a loss of Computer Use');

    const move = await call(requestId, 'move_eve_here', { user_request: 'move eve here' });
    expect(move.result?.isError).toBe(true);
    expect(JSON.stringify(move.result)).toContain('CALLER_IDENTITY_REQUIRED');
  }, 60_000);

  it('waits for the direct Companion proof before using a provisional provider owner in work_context', async () => {
    const anchor = 'wfr_status_provisional_anchor';
    const requestId = 'wfr_status_provisional_direct';
    const conversationId = 'conv-status-provisional';
    const sessionId = 'session-status-provisional';
    const meta = { 'openai/session': 'provider-status-session', 'openai/subject': 'provider-status-subject' };
    const call = (id: string, name: string, args: object) => rawPost(endpoint.urls.core, JSON.stringify({
      jsonrpc: '2.0', id: nextId++, method: 'tools/call',
      params: { name, arguments: args, _meta: meta }
    }), { 'x-request-id': `${id}/hop`, 'x-openai-session': meta['openai/session'],
      'x-openai-subject': meta['openai/subject'] });
    const observe = (id: string, tool: string) => observeRequestCorrelation({
      requestId: id, conversationId, sessionId, tool,
      messageId: 'message-' + id, observedAt: Date.now()
    });

    observe(anchor, 'read');
    expect((await call(anchor, 'read', { paths: ['/workspace/src/app.ts'] })).status).toBe(200);
    let completed = false;
    const pending = call(requestId, 'work_context', {}).then(reply => {
      completed = true;
      return reply;
    });
    await vi.waitFor(() => expect(requestCorrelation(requestId)?.providerSessionAnchor).toBe(anchor));
    expect(completed).toBe(false);
    observe('wfr_status_provisional_unrelated', 'work_context');
    expect(requestCorrelation(requestId)?.providerSessionAnchor).toBe(anchor);
    observe(requestId, 'work_context');
    const reply = await pending;
    const response = decode(reply);
    expect(response.result?.isError, reply.text).not.toBe(true);
    expect(response.result?.structuredContent).toMatchObject({
      callerIdentity: 'proven', conversationId, sessionId,
      callerProof: { kind: 'exact_companion', requestId }
    });
  });

  it('does not expose native paths from uncommon filesystem errors', () => {
    const error = Object.assign(new Error(`ELOOP: too many symbolic links, realpath '${approved}\\loop\\file.txt'`), {
      code: 'ELOOP',
      path: path.join(approved, 'loop', 'file.txt'),
      syscall: 'realpath'
    });
    const text = friendlyError(error);
    expect(text).toBe('Filesystem error (ELOOP)');
    expect(text).not.toContain(approved);
  });

  it('binds to loopback only, and gives every surface its own path', () => {
    for (const surface of SURFACE_LIST) {
      const url = endpoint.urls[surface.id];
      expect(url.startsWith('http://127.0.0.1:'), surface.id).toBe(true);
      expect(new URL(url).pathname.startsWith(`/mcp/${surface.id}/`), surface.id).toBe(true);
    }
    expect(endpoint.url).toBe(endpoint.urls.core);
    expect(endpoint.urls.core).not.toBe(endpoint.urls.desktop);
  });

  it('gives each surface its own token, so handing out one does not hand out the other', async () => {
    const coreUrl = new URL(endpoint.urls.core);
    const desktopUrl = new URL(endpoint.urls.desktop);
    const coreToken = coreUrl.pathname.split('/').pop() ?? '';
    const desktopToken = desktopUrl.pathname.split('/').pop() ?? '';
    expect(coreToken).not.toBe(desktopToken);

    // Knowing Core's token must not be enough to reach Desktop. This is the property that
    // makes "share the Desktop connector" and "share everything" different acts.
    const swapped = new URL(endpoint.urls.desktop);
    swapped.pathname = `/mcp/desktop/${coreToken}`;
    const res = await rawPost(swapped.toString(), '{}');
    expect(res.status).toBe(404);
  });

  it('serves nothing at a path without the secret token', async () => {
    const wrong = new URL(endpoint.urls.core);
    for (const p of ['/', '/mcp', '/mcp/', '/mcp/core', '/mcp/core/', '/mcp/core/wrong-token', '/mcp/desktop/wrong']) {
      wrong.pathname = p;
      const res = await rawPost(wrong.toString(), '{}');
      expect(res.status, p).toBe(404);
    }
  });

  it('rejects a token of the right length but the wrong value', async () => {
    const url = new URL(endpoint.urls.core);
    const token = url.pathname.split('/').pop() ?? '';
    // Same length, so the comparison itself has to reject it.
    url.pathname = `/mcp/core/${'A'.repeat(token.length)}`;
    const res = await rawPost(url.toString(), '{}');
    expect(res.status).toBe(404);
  });

  it('rejects a non-loopback Host header on every surface', async () => {
    for (const surface of SURFACE_LIST) {
      const res = await rawPost(
        endpoint.urls[surface.id],
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        { host: 'files.example.com' }
      );
      expect(res.status, surface.id).toBeGreaterThanOrEqual(400);
      expect(res.status, surface.id).toBeLessThan(500);
    }
  });

  it('rejects a cross-site Origin header on every surface', async () => {
    for (const surface of SURFACE_LIST) {
      const res = await rawPost(
        endpoint.urls[surface.id],
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        { origin: 'https://evil.example.com' }
      );
      expect(res.status, surface.id).toBeGreaterThanOrEqual(400);
      expect(res.status, surface.id).toBeLessThan(500);
    }
  });

  it('never answers with a non-JSON body, whatever is asked for', async () => {
    // tunnel-client's OAuth discovery decodes these bodies as JSON regardless of the
    // status code. A plain-text "Not found" here is what broke discovery outright.
    const url = new URL(endpoint.urls.core);
    for (const p of ['/', '/mcp', '/mcp/core', '/favicon.ico', '/.well-known/oauth-protected-resource']) {
      url.pathname = p;
      const res = await rawGet(url.toString());
      expect(res.status, p).toBe(404);
      expect(res.headers['content-type'], p).toContain('application/json');
      expect(() => JSON.parse(res.text), p).not.toThrow();
    }
  });

  it('separates "ChatGPT arrived" from "ChatGPT was allowed to run a tool"', async () => {
    // The whole point of keeping two clocks: a connect that handshakes and lists
    // tools but never calls one is what Developer mode being off looks like here,
    // and it is indistinguishable from success on every other signal.
    expect(lastRequestAt()).toBeNull();
    expect(lastToolCallAt()).toBeNull();

    await core('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' }
    });
    await core('tools/list');
    expect(lastRequestAt()).not.toBeNull();
    expect(lastToolCallAt()).toBeNull();

    await core('tools/call', { name: 'read', arguments: { paths: ['/workspace/src/app.ts'] } });
    expect(lastToolCallAt()).not.toBeNull();
  });

  it('counts a request to either surface as ChatGPT reaching this PC', async () => {
    expect(lastRequestAt()).toBeNull();
    await desktop('tools/list');
    expect(lastRequestAt()).not.toBeNull();
  });

  // With an optional second connector, one global clock cannot answer the question the
  // setup screen actually asks: did the user create THIS connector in ChatGPT? Core
  // traffic says nothing about Desktop, so each surface keeps its own pair.
  it('keeps a separate arrival and tool-call clock per surface', async () => {
    expect(lastRequestAt('core')).toBeNull();
    expect(lastRequestAt('desktop')).toBeNull();

    await core('tools/list');
    expect(lastRequestAt('core')).not.toBeNull();
    expect(lastRequestAt('desktop')).toBeNull();
    expect(lastToolCallAt('core')).toBeNull();

    await core('tools/call', { name: 'read', arguments: { paths: ['/workspace/src/app.ts'] } });
    expect(lastToolCallAt('core')).not.toBeNull();
    expect(lastToolCallAt('desktop')).toBeNull();

    ctx.caps = withCaps({ screen: true });
    await desktop('tools/list');
    expect(lastRequestAt('desktop')).not.toBeNull();
    expect(lastToolCallAt('desktop')).toBeNull();
  });

  it('counts a refused tool call, because the question is whether we were called', async () => {
    // A disabled tool still proves ChatGPT is allowed to reach the tool layer, which
    // is the only thing this clock is asked about.
    await core('tools/list');
    ctx.caps = withCaps({ read: false, browse: false, metadata: false });
    const res = await core('tools/call', { name: 'read', arguments: { paths: ['/workspace/notes.txt'] } });
    expect(JSON.stringify(res.body)).toContain('TOOL_DISABLED');
    expect(lastToolCallAt()).not.toBeNull();
  });

  it('publishes one first-tool transition per surface, not on discovery or repeat calls', async () => {
    const seen = vi.fn((surface: SurfaceId) => ({
      surface,
      overall: lastToolCallAt(),
      surfaceAt: lastToolCallAt(surface)
    }));
    const off = onMcpToolCallSeen(seen);
    try {
      await core('tools/list');
      expect(seen).not.toHaveBeenCalled();

      await core('tools/call', { name: 'read', arguments: { paths: ['/workspace/src/app.ts'] } });
      expect(seen).toHaveBeenCalledTimes(1);
      expect(seen).toHaveBeenLastCalledWith('core');
      expect(seen.mock.results[0]?.value).toMatchObject({
        surface: 'core',
        overall: expect.any(Number),
        surfaceAt: expect.any(Number)
      });

      await core('tools/call', { name: 'read', arguments: { paths: ['/workspace/notes.txt'] } });
      expect(seen).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });

  it('does not let the app’s own self-test count as ChatGPT reaching this PC', async () => {
    expect(lastRequestAt()).toBeNull();
    expect(lastToolCallAt()).toBeNull();
    await rawPost(endpoint.urls.core, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }), {
      ...selfTestHeaders()
    });
    expect(lastRequestAt()).toBeNull();
    expect(lastToolCallAt()).toBeNull();

    // Anyone else claiming the header without the per-session value is just a caller.
    await rawPost(endpoint.urls.core, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }), {
      'x-local-self-test': 'guessed'
    });
    expect(lastRequestAt()).not.toBeNull();
  });

  it('publishes the real-request edge immediately but ignores self-test and tunnel probes', async () => {
    const seen = vi.fn();
    const off = onMcpRequestSeen(seen);
    try {
      await rawPost(endpoint.urls.core, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }), selfTestHeaders());
      await rawPost(endpoint.urls.core, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }), tunnelProbeHeaders());
      expect(seen).not.toHaveBeenCalled();
      await core('tools/list');
      expect(seen).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });

  it('does not count tunnel-client discovery/startup probes as ChatGPT traffic', async () => {
    expect(lastRequestAt()).toBeNull();
    expect(lastToolCallAt()).toBeNull();
    await rawPost(
      endpoint.urls.core,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'probe', version: '1' } }
      }),
      tunnelProbeHeaders()
    );
    expect(lastRequestAt()).toBeNull();
    expect(lastToolCallAt()).toBeNull();
  });

  it.each([
    ['self-test', selfTestHeaders],
    ['tunnel probe', tunnelProbeHeaders]
  ] as const)('does not let a recognized tools/call from the %s mint tool evidence', async (_name, headers) => {
    const seen = vi.fn();
    const off = onMcpToolCallSeen(seen);
    try {
      expect(lastRequestAt()).toBeNull();
      expect(lastToolCallAt()).toBeNull();
      expect(lastToolCallAt('core')).toBeNull();

      const reply = await rawPost(
        endpoint.urls.core,
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'read', arguments: { paths: ['/workspace/src/app.ts'] } }
        }),
        headers()
      );
      expect(reply.status).toBe(200);
      expect(lastRequestAt()).toBeNull();
      expect(lastToolCallAt()).toBeNull();
      expect(lastToolCallAt('core')).toBeNull();
      expect(seen).not.toHaveBeenCalled();
    } finally {
      off();
    }
  });

  it('serves protected resource metadata per surface, naming that surface', async () => {
    for (const surface of SURFACE_LIST) {
      const url = new URL(endpoint.urls[surface.id]);
      url.pathname = `/.well-known/oauth-protected-resource${url.pathname}`;
      const res = await rawGet(url.toString());

      expect(res.status, surface.id).toBe(200);
      expect(res.headers['content-type'], surface.id).toContain('application/json');

      const metadata = JSON.parse(res.text);
      // RFC 9728 requires `resource`; it must name this exact endpoint.
      expect(metadata.resource, surface.id).toBe(endpoint.urls[surface.id]);
      expect(metadata.resource_name, surface.id).toBe(surface.connectorName);
      // No authorization server means "not OAuth protected", which is the truth here
      // and stops a client from starting a flow it can never complete.
      expect(metadata.authorization_servers, surface.id).toEqual([]);
    }
  });

  it('does not leak either secret token at the unauthenticated well-known root', async () => {
    const url = new URL(endpoint.urls.core);
    const tokens = SURFACE_LIST.map((surface) => new URL(endpoint.urls[surface.id]).pathname.split('/').pop() ?? '');
    url.pathname = '/.well-known/oauth-protected-resource';
    const res = await rawGet(url.toString());
    expect(res.status).toBe(404);
    for (const token of tokens) expect(res.text).not.toContain(token);
  });

  it('rejects a body that declares an oversized content-length', async () => {
    const url = new URL(endpoint.urls.core);
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname,
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': String(64 * 1024 * 1024)
          }
        },
        (res) => {
          resolve(res.statusCode ?? 0);
          res.resume();
          req.destroy();
        }
      );
      req.on('error', reject);
      // Deliberately never finished: the guard must answer on the headers alone.
      req.write('{"jsonrpc":"2.0"');
    });
    expect(status).toBe(413);
  });

  it('enforces the same body cap on chunked requests with no content-length', async () => {
    const url = new URL(endpoint.urls.core);
    const status = await new Promise<number>((resolve, reject) => {
      let answered = false;
      const req = http.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname,
          method: 'POST',
          headers: { 'content-type': 'application/json' }
        },
        (res) => {
          answered = true;
          resolve(res.statusCode ?? 0);
          res.resume();
        }
      );
      req.on('error', (error) => {
        if (!answered) reject(error);
      });
      req.write('{"jsonrpc":"2.0","id":1,"method":"tools/list","padding":"');
      const chunk = Buffer.alloc(64 * 1024, 0x78);
      for (let index = 0; index < 129; index++) req.write(chunk);
      req.end('"}');
    });
    expect(status).toBe(413);
    expect(toolNames(await core('tools/list'))).toContain('read');
  });

  it('survives a malformed body and keeps serving', async () => {
    const res = await rawPost(endpoint.urls.core, '{ this is not json');
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(toolNames(await core('tools/list'))).toContain('read');
  });

  it('survives a JSON body that is not a JSON-RPC message', async () => {
    const res = await rawPost(endpoint.urls.core, JSON.stringify({ hello: 'world' }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(toolNames(await core('tools/list'))).toContain('read');
  });
});

// ---------------------------------------------------------------------------
// The design this whole redesign exists for.
// ---------------------------------------------------------------------------

describe('model-facing surfaces', () => {
  /** Turns everything on, so each surface advertises the most it ever can. */
  const everything = (): void => {
    ctx.caps = allCaps();
    ctx.readOnly = false;
    ctx.sessionTools = true;
    ctx.agentTools = true;
  };

  it('uses the configured agent name in the agents tool description instead of teaching Prime as a persona', async () => {
    const previous = getConfig();
    await saveConfig({ ...previous, mcp: { ...previous.mcp, connectorName: 'Eva Å' } });
    try {
      everything();
      const agentsTool = toolList(await core('tools/list')).find((tool) => tool.name === 'agents')!;
      expect(agentsTool.description).toContain('ChatGPT worker coordination for Eva Å');
      expect(agentsTool.description).toContain('message routes Eva Å↔worker');
      expect(agentsTool.description).not.toMatch(/\bPrime\b/);
    } finally {
      await saveConfig(previous);
    }
  });

  it('gives ChatGPT the bounded file_action slice in structuredContent, read-only and without file_edit', async () => {
    const { zipSync, strToU8 } = await import('fflate');
    await fs.writeFile(path.join(approved, 'brief.docx'), zipSync({ 'word/document.xml': strToU8('<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>Quarterly brief</w:t></w:r></w:p></w:body></w:document>') }));
    try {
      const listed = toolList(await core('tools/list')).find((tool) => tool.name === 'file_action');
      expect(listed?.annotations).toMatchObject({ readOnlyHint: true });
      expect(toolNames(await core('tools/list'))).not.toContain('file_edit');
      const reply = await core('tools/call', { name: 'file_action', arguments: { op: 'read', path: '/workspace/brief.docx' } });
      expect(failed(reply)).toBe(false);
      expect(reply.body.result.structuredContent).toMatchObject({ format: 'docx', text: expect.stringContaining('Quarterly brief') });
      expect(textOf(reply)).toContain('Quarterly brief');
    } finally {
      await fs.rm(path.join(approved, 'brief.docx'), { force: true });
    }
  });

  it('advertises local and Computer-use tools together on ParadigmEve', async () => {
    everything();
    const names = toolNames(await core('tools/list'));
    for (const name of ['agents', 'apply_patch', 'chat_review_plan', 'chat_review_complete', 'download_artifact', 'exec', 'exec_command', 'file_action', 'read', 'session', 'update_plan', 'view_image', 'write_stdin']) {
      expect(names, name).toContain(name);
    }
    // find is absent because exec_command is present — they are mutually exclusive.
    expect(names).not.toContain('find');
    // Computer use joins Core only where desktop control ships (Windows and macOS).
    if (!IS_WINDOWS && process.platform !== 'darwin') return;
    const legacyDesktopNames = toolNames(await desktop('tools/list')).filter(name => name !== 'exec');
    for (const name of legacyDesktopNames) expect(names, name).toContain(name);
  });

  /**
   * The multi-agent field that no longer exists, everywhere it used to appear.
   *
   * Every tool once carried an optional `agent_key`, because a worker had to say who it was
   * on every call it made. A worker is now the chat it is in, so there is nothing for a model
   * to carry and nothing for one to invent — which is what this checks, since the prime
   * inventing a key for itself was a schema-reading failure, not a runtime one. The schema is
   * also the only thing ChatGPT caches per connector session, so a field absent here is a
   * field that cannot come back without a reconnect.
   */
  const keyFields = async (surface: 'core' | 'desktop'): Promise<string[]> => {
    return toolList(await call(surface, 'tools/list'))
      .filter((tool) => {
        const properties = Object.keys(tool.inputSchema?.properties ?? {});
        return properties.some((name) => name === 'agent_key' || name.endsWith('_key')) && tool.name !== 'agents';
      })
      .map((tool) => tool.name as string);
  };

  it('offers no credential key field on any tool, with multi-agent fully on', async () => {
    everything();
    expect(await keyFields('core')).toEqual([]);
    expect(await keyFields('desktop')).toEqual([]);

    // `agents.review_key` is an opaque heartbeat-continuity proof, not a credential or
    // alternate agent identity. Keep every other key/secret/token-shaped argument out.
    const agentsTool = toolList(await core('tools/list')).find((tool) => tool.name === 'agents')!;
    for (const field of Object.keys(agentsTool.inputSchema.properties)) {
      if (field === 'review_key') continue;
      expect(field, field).not.toMatch(/key|secret|token/i);
    }
    expect(agentsTool.inputSchema.properties.review_key.description).toMatch(/heartbeat|continuity/i);

    // And an ordinary read from a worker's chat carries nothing at all.
    const call1 = await core('tools/call', { name: 'read', arguments: { paths: ['/workspace/src/app.ts'] } });
    expect(failed(call1)).toBe(false);
  });

  /**
   * The prime has to be able to say which model each worker gets — issue #67.
   *
   * The broker has accepted per-worker `model` and `reasoning_effort` for a while, validates
   * both before creating anything, and has tests for the rejection path. What it did not have
   * was any way for a caller to send them: the `workers` object is `.strict()`, so a spawn
   * naming a model was rejected outright rather than honoured. This asserts the surface, since
   * that gate is the one seam the broker's own tests cannot see.
   */
  it('lets a spawn choose a model and reasoning level per worker', async () => {
    everything();
    const agentsTool = toolList(await core('tools/list')).find((tool) => tool.name === 'agents')!;
    const worker = agentsTool.inputSchema.properties.workers.items;

    expect(Object.keys(worker.properties).sort()).toEqual(['kind', 'label', 'model', 'reasoning_effort', 'scope', 'task']);
    // Only `task` is required: omitting both keeps exactly the previous behaviour, which is
    // the account default, or whatever the user chose in settings.
    expect(worker.required).toEqual(['task']);
    expect(worker.additionalProperties).toBe(false);

    // Declared as an enum so the caller can discover the vocabulary instead of guessing at it
    // and having the spawn fail. `pro` belongs here: a worker is a real ChatGPT browser chat.
    expect(worker.properties.reasoning_effort.enum).toEqual([...REASONING_EFFORTS]);
    expect(worker.properties.model.type).toBe('string');

    // The task description used to tell the model the opposite — that model and reasoning were
    // fixed in app settings. A caller that believes that will never pass either field.
    expect(worker.properties.task.description).not.toMatch(/predefined by the user/i);
    for (const field of ['model', 'reasoning_effort']) {
      expect(worker.properties[field].description, field).toMatch(/app settings/i);
    }
  });

  it('publishes agents as removed while stale chats keep a guarded handler across reconnect', async () => {
    everything();
    expect(toolNames(await core('tools/list'))).toContain('agents');

    // Desired connector publication shrinks immediately, without deleting dispatch support for
    // an already-open conversation that still has the old tools/list snapshot.
    ctx.agentTools = false;
    expect(publishedToolNames('core')).not.toContain('agents');
    expect(toolNames(await core('tools/list'))).not.toContain('agents');
    const stale = await core('tools/call', { name: 'agents', arguments: { action: 'status' } });
    expect(stale.body.error).toBeUndefined();
    expect(stale.body.result?.isError).toBe(true);
    expect(textOf(stale)).toMatch(/disabled/i);

    // An ordinary local endpoint reconnect can happen while the provider is still inside its
    // schema-refresh debounce. Keep the stale handler high-water mark through that reconnect so
    // the old chat still receives a clean refusal rather than protocol -32602.
    await endpoint.stop();
    endpoint = await startMcpServer(() => ctx);

    expect(publishedToolNames('core')).not.toContain('agents');
    expect(toolNames(await core('tools/list'))).not.toContain('agents');
    const afterReconnect = await core('tools/call', { name: 'agents', arguments: { action: 'status' } });
    expect(afterReconnect.body.error).toBeUndefined();
    expect(afterReconnect.body.result?.isError).toBe(true);
    expect(textOf(afterReconnect)).toMatch(/disabled/i);
  });

  it('publishes session as removed without turning a stale session call into an unknown tool', async () => {
    ctx.sessionTools = true;
    expect(toolNames(await core('tools/list'))).toContain('session');

    ctx.sessionTools = false;
    expect(publishedToolNames('core')).not.toContain('session');
    const stale = await core('tools/call', { name: 'session', arguments: { action: 'search' } });
    expect(stale.body.error).toBeUndefined();
    expect(stale.body.result?.isError).toBe(true);
    expect(textOf(stale)).toMatch(/disabled/i);
  });

  it('keeps the legacy Desktop endpoint Computer-use-only', async () => {
    everything();
    const names = toolNames(await desktop('tools/list'));
    expect(names).toEqual(IS_WINDOWS ? [...WINDOWS_COMPUTER_METHODS, 'read_clipboard', 'write_clipboard', 'exec'].sort() : ['computer', 'exec', 'observe']);
    for (const name of ['read', 'view_image', 'find', 'apply_patch', 'exec_command', 'write_stdin', 'download_artifact', 'session', 'update_plan', 'chat_review_plan', 'chat_review_complete', 'agents', 'session_finish']) {
      expect(names, name).not.toContain(name);
    }
  });

  it('does not let Desktop discovery freeze Core’s mutually-exclusive tool shape', async () => {
    // Core has not been queried yet. A Desktop request must not count as a cached Core
    // snapshot, because ChatGPT caches these two connectors independently.
    ctx.readOnly = false;
    ctx.caps = withCaps({ search: true, screen: true });
    expect(toolNames(await desktop('tools/list'))).toEqual(IS_WINDOWS ? [...WINDOWS_COMPUTER_READ_METHODS, 'exec'].sort() : ['exec', 'observe']);

    // Before Core's first discovery the user enables command execution. Core should make
    // its one-time find-vs-exec choice from *this* state, not the state Desktop happened to
    // observe earlier.
    ctx.caps = withCaps({ search: true, command: true, screen: true });
    const names = toolNames(await core('tools/list'));
    expect(names).toContain('exec_command');
    expect(names).toContain('write_stdin');
    expect(names).not.toContain('find');
  });

  it('never advertises a tool its surface does not declare', async () => {
    everything();
    for (const surface of SURFACE_LIST) {
      const declared = new Set(surface.tools);
      for (const name of toolNames(await call(surface.id, 'tools/list'))) {
        expect(declared.has(name), `${surface.id} advertised ${name}`).toBe(true);
      }
    }
  });

  it('keeps local-work schemas out of the legacy Desktop discovery', async () => {
    everything();
    const coreBody = JSON.stringify((await core('tools/list')).body);
    const desktopBody = JSON.stringify((await desktop('tools/list')).body);

    // The primary endpoint deliberately carries Computer use now.
    if (IS_WINDOWS || process.platform === 'darwin') expect(coreBody).toMatch(/Computer use|computer|window|clipboard/i);
    for (const marker of ['apply_patch', 'exec_command', 'write_stdin', 'save_handoff', 'Begin Patch']) {
      expect(desktopBody, marker).not.toContain(marker);
    }
  });

  it('keeps local-work calls off the legacy Desktop endpoint', async () => {
    everything();
    const onDesktop = await desktop('tools/call', { name: 'read', arguments: { paths: ['/workspace/src/app.ts'] } });
    expect(failed(onDesktop)).toBe(true);
    expect(textOf(onDesktop)).not.toContain('export const name');
    expect(JSON.stringify(onDesktop.body)).not.toContain('export const name');
  });

  it('has retired every tool name the old surface published', async () => {
    everything();
    const retired = [
      'list_roots',
      'read_file',
      'read_files',
      'list_directory',
      'search_files',
      'file_info',
      'create_file',
      'write_file',
      'write_binary_file',
      'edit_file',
      'edit_files',
      'move_path',
      'delete_file',
      'delete_directory',
      'run_command',
      'run_powershell',
      ...(!IS_WINDOWS ? ['launch_app', 'list_windows', 'read_clipboard', 'write_clipboard'] : ['observe', 'computer']),
      'open_url',
      'process',
      'screenshot',
      'wait_for_window',
      'find_ui',
      'resume_session',
      'session_history',
      'session_status',
      'save_handoff',
      'spawn_agents',
      'join_agent',
      'agent_message',
      'agent_status',
      'agent_inbox',
      'finish_agent'
    ];
    const advertised = new Set([...toolNames(await core('tools/list')), ...toolNames(await desktop('tools/list'))]);
    for (const name of retired) expect(advertised.has(name), name).toBe(false);

    // No aliases either. A retired name must be unknown to both servers, not silently
    // accepted by the one that used to own it.
    for (const name of ['read_file', 'edit_file', 'screenshot', 'join_agent']) {
      expect(failed(await core('tools/call', { name, arguments: {} })), name).toBe(true);
      expect(failed(await desktop('tools/call', { name, arguments: {} })), name).toBe(true);
    }
  });

  it('keeps the worst-case no-query discovery of each surface small', async () => {
    everything();
    const coreTools = toolList(await core('tools/list'));
    const desktopTools = toolList(await desktop('tools/list'));

    // ParadigmEve carries local + enabled Computer-use tools; the legacy Desktop endpoint
    // still contains only its old Computer-use declaration. Both include one code-mode tool.
    // `schedule` preserves authorized conversation context and owns verified completion. `chat_review_plan`,
    // `chat_review_housekeeping`, and `chat_review_complete` are narrow lifecycle tools:
    // heartbeat Plan acknowledgement and debt completion require exact semantic review, and scheduled
    // work closes only from exact durable task-verification lineage rather than final prose/browser state.
    // Expenses is intentionally split: `expenses_read` is statically read-only for safe #expenses
    // queries, while `expenses` contains mutations only. Skills add one lazy view/manage tool;
    // their full bodies never live in tools/list. The provider-neutral file broker adds bounded
    // file_action/file_edit schemas while keeping provider-specific tool sets off Core.
    // The c18 native_delegation declaration is one bounded Prime-owned research
    // ledger, not a new worker executor or an API-backed hosted-child tool.
    // Debug builds also
    // expose one narrow authenticated `lan` peer-messaging primitive that is deliberately separate from agents.
    expect(coreTools).toHaveLength(IS_WINDOWS ? 43 : process.platform === 'darwin' ? 30 : 28);
    expect(desktopTools).toHaveLength(IS_WINDOWS ? 16 : 3);
    expect(coreTools.map(tool => tool.name)).toContain('pins');
    expect(coreTools.map(tool => tool.name)).toContain('schedule');
    expect(coreTools.map(tool => tool.name)).toContain('video');
    expect(coreTools.map(tool => tool.name)).toContain('chat_review_housekeeping');
    expect(coreTools.find(tool => tool.name === 'expenses_read')?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false
    });
    expect(coreTools.find(tool => tool.name === 'expenses')?.annotations).toMatchObject({
      readOnlyHint: false
    });

    // And the size, which is what a discovery pull actually costs the model on every
    // conversation that touches the connector. The ceilings sit just above what the
    // surface measures today (Windows Core ~39.5 KB after the Expenses read/mutation split plus
    // the 2.2.3 Pins/Thread, plan-continuity and heartbeat lifecycle additions, ~40.45 KB after the
    // 2.2.8 Pins prompt/Heart actions, ~41.16 KB after publishing the Expenses facts field contract,
    // without which record callers cannot form a valid facts object, ~41.64 KB after `move_eve_here`, ~41.93 KB after exec results gained the
    // `supplemental_context` field that carries app notes to the model, ~42.7 KB after the bounded
    // progressive-disclosure Skills tool; Desktop 10,116
    // bytes on 2026-09-10) rather than at a
    // round number well above it: a budget with room to spare is a budget that never
    // catches the regression it exists to catch.
    const coreBytes = Buffer.byteLength(JSON.stringify(coreTools), 'utf8');
    const desktopBytes = Buffer.byteLength(JSON.stringify(desktopTools), 'utf8');
    // Post-2.4 adds the provider-neutral file broker: read-only file_action (inspect/read plus
    // bounded per-format selectors) and its changing half file_edit (one flat object for
    // install_provider/provider_tools/edit). That is deliberate discovery cost in exchange for
    // keeping all thirteen ArtCraft apps' own tool sets off Core. Exact heartbeat
    // housekeeping adds one bounded direct-call lifecycle schema to the Core budget.
    expect(coreBytes, `core tools/list is ${coreBytes} bytes`).toBeLessThan(IS_WINDOWS ? 54_800 : 55_300);
    expect(desktopBytes, `desktop tools/list is ${desktopBytes} bytes`).toBeLessThan(IS_WINDOWS ? 10_500 : 11_000);

    // Per tool as well as per surface, so one schema cannot quietly eat the whole budget
    // while the total stays under it. `computer` is the largest by design: sixteen
    // discriminated action variants, each spelling out its own arguments, is what keeps
    // its validation errors small and its action set explicit. `exec_command` earns a narrow
    // exception for the `cmds` contract that removes whole connector round trips, including
    // the one-shell and per-command-exit semantics. `agents` is the other exception: its description is where the prime learns to write
    // shared context once instead of per worker, to batch messages into one call, and to
    // hand back RESULT/CHANGES/VALIDATION/BLOCKERS — bytes spent once at discovery to save
    // a great many in every run that follows.
    for (const tool of [...coreTools, ...desktopTools]) {
      const bytes = Buffer.byteLength(JSON.stringify(tool), 'utf8');
      const budget =
        IS_WINDOWS && desktopTools.includes(tool)
          // Largest Window2 method is click at 882 bytes; composition is 1458 bytes.
          ? (tool.name === 'exec' ? 1_500 : 950)
          : tool.name === 'computer'
          // Retain the existing legacy schema allowance on macOS.
          ? 7_400
          : tool.name === 'file_action'
            ? 3_500
          : tool.name === 'apply_patch'
            ? 5_000
            : tool.name === 'agents'
              ? 3_400
              : tool.name === 'pins'
                // 2.2.3 exposes the complete strict Pins/Thread/Concept/Quilt mutation contract in
                // one tool instead of splitting related durable operations across extra schemas.
                // 2.2.8 adds the Thread prompt and Pin Heart mutations the app already owned
                // (4,848 bytes), so Eve can maintain %Instructions without editing pins.json.
                ? 4_900
              : tool.name === 'exec_command'
                // Windows carries `WINDOWS_SHELL_GUIDANCE` in the same description, and that text
                // is quoted verbatim from Codex's own shell spec — it is not ours to trim to fit a
                // budget. The non-Windows number is the one that says whether *our* additions have
                // grown, so both are asserted rather than one loose bound covering both. 2.3.8 adds
                // the optional `supplemental_context` output field (~90 bytes) that carries app notes
                // to a model which only sees structured results.
                ? (process.platform === 'win32' ? 3_900 : 3_600)
                : 3_000;
      expect(bytes, `${tool.name} schema is ${bytes} bytes`).toBeLessThan(budget);
    }
  });

  it('describes both surfaces well enough for a user to set them up and a model to find them', () => {
    expect(SURFACE_LIST.map((surface) => surface.serverName)).toEqual([
      'paradigmeve-core',
      'paradigmeve-desktop',
      'paradigmeve-plugins'
    ]);
    for (const surface of SURFACE_LIST) {
      expect(surface.serverName, surface.id).toMatch(/^paradigmeve-/);
      if (surface.id === 'core') expect(surface.connectorName).toBe('Eve');
      else expect(surface.connectorName, surface.id).toContain('ParadigmEve');
      expect(surface.cardSummary.length, surface.id).toBeGreaterThan(20);
      // The description is the only thing the model has before discovery, so it has to
      // carry real vocabulary rather than a label.
      expect(surface.description.length, surface.id).toBeGreaterThan(120);
      // External plugins declare their bounded schemas dynamically after installation.
      if (surface.id === 'plugins') expect(surface.tools).toEqual(['exec']);
      else expect(surface.tools.length, surface.id).toBeGreaterThan(0);
    }
    expect(surfaceDefinition('core').required).toBe(true);
    expect(surfaceDefinition('desktop').required).toBe(false);
    const coreDescription = surfaceDefinition('core').description;
    expect(coreDescription).toMatch(/typing, dictating or talking naturally/i);
    expect(coreDescription).toMatch(/while it is on/i);
    expect(coreDescription).toMatch(/documents|notes|data/i);
    expect(coreDescription).toContain('built-in file-format broker');
    expect(coreDescription).toContain('file_action before searching for or installing other office software');
    expect(coreDescription).toMatch(/longer jobs/i);
    expect(coreDescription).toMatch(/copy and paste between apps/i);
    expect(coreDescription).toMatch(/voice-first/i);
    expect(coreDescription).toMatch(/helper chats in parallel/i);
    expect(coreDescription).not.toMatch(/\b(?:git|npm|linters?|patches)\b/i);
    expect(surfaceDefinition('core').cardSummary).toMatch(/fewer copy-pastes/i);
    // Distinct names, because the connector name is also the retrieval handle.
    expect(surfaceDefinition('core').connectorName).not.toBe(surfaceDefinition('desktop').connectorName);
  });

  it('gives each surface its own server identity and instructions', async () => {
    everything();
    for (const surface of SURFACE_LIST) {
      const reply = await call(surface.id, 'initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' }
      });
      expect(reply.body.result.serverInfo.name, surface.id).toBe(surface.serverName);
      expect(reply.body.result.instructions, surface.id).toBeTruthy();
    }
  });
});

describe('self-maintenance settings authority', () => {
  const ownerConversation = 'conv-self-owner';
  const authorizedConfig = () => {
    const config = defaultConfig();
    return {
      ...config,
      eveAuthority: {
        allowOtherChats: config.eveAuthority?.allowOtherChats ?? true,
        changeSettings: true,
        archiveCompletedWork: config.eveAuthority?.archiveCompletedWork ?? false,
        controlParadigmEve: config.eveAuthority?.controlParadigmEve ?? false
      }
    };
  };
  const managedAppData = () => path.join(base, 'managed-appdata');
  const managedInstall = () => path.join(base, 'managed-install');
  const prove = (requestId: string, conversationId: string, tool = 'self_settings') =>
    observeRequestCorrelation({
      requestId,
      conversationId,
      sessionId: `session-${conversationId}`,
      messageId: `msg-${requestId}`,
      tool,
      observedAt: Date.now()
    });
  const asSelfChat = (requestId: string | null, args: Record<string, unknown>) =>
    modern(
      'tools/call',
      { name: 'self_settings', arguments: args },
      requestId ? { 'x-request-id': `${requestId}/att1` } : {}
    );

  beforeEach(async () => {
    resetAgentIdentityForTests();
    resetSelfMaintenanceRuntimeForTests();
    await fs.mkdir(managedAppData(), { recursive: true });
    await fs.mkdir(managedInstall(), { recursive: true });
    await fs.writeFile(path.join(managedAppData(), 'owned.txt'), 'managed self data\n', 'utf8');
    await fs.mkdir(path.join(managedAppData(), 'docs', 'vault'), { recursive: true });
    await fs.writeFile(path.join(managedAppData(), 'docs', 'vault', 'README.md'), '# Mirrored AppData manual\n', 'utf8');
    configureSelfMaintenanceRuntime({
      setLoginStartup: vi.fn(),
      appDataPath: managedAppData(),
      installationPath: managedInstall()
    });
  });
  afterEach(async () => {
    resetAgentIdentityForTests();
    resetSelfMaintenanceRuntimeForTests();
    await saveConfig(defaultConfig());
  });

  it('lets only the exact Eve/Eva owner read and change supported live settings when authority is enabled', async () => {
    await saveConfig(authorizedConfig());
    restoreAgentIdentity({ version: 1, conversationId: ownerConversation });
    expect(prove('wfr_self_owner_read', ownerConversation)).toBe('stored');
    expect(prove('wfr_self_owner_write', ownerConversation)).toBe('stored');

    const read = await asSelfChat('wfr_self_owner_read', {});
    expect(failed(read)).toBe(false);
    expect(read.body.result?.structuredContent?.settings.autoConnect).toBe(false);

    const changed = await asSelfChat('wfr_self_owner_write', { setting: 'auto_connect', enabled: true });
    expect(failed(changed)).toBe(false);
    expect(changed.body.result?.structuredContent?.settings.autoConnect).toBe(true);
    expect(getConfig().ui.autoConnect).toBe(true);
  });

  it('refuses the owner when settings authority is off', async () => {
    await saveConfig(defaultConfig());
    restoreAgentIdentity({ version: 1, conversationId: ownerConversation });
    expect(prove('wfr_self_disabled', ownerConversation)).toBe('stored');

    const blocked = await asSelfChat('wfr_self_disabled', {});
    expect(failed(blocked)).toBe(true);
    expect(textOf(blocked)).toContain('SELF_SETTINGS_DISABLED');
  });

  it('lets another authenticated chat use settings authority while calls without a request id still fail', async () => {
    await saveConfig(authorizedConfig());
    restoreAgentIdentity({ version: 1, conversationId: ownerConversation });
    expect(prove('wfr_self_worker', 'conv-worker-1234')).toBe('stored');

    const other = await asSelfChat('wfr_self_worker', {});
    expect(failed(other)).toBe(false);

    const unattributed = await asSelfChat(null, {});
    expect(failed(unattributed)).toBe(true);
    expect(textOf(unattributed)).toContain('SELF_SETTINGS_IDENTITY_REQUIRED');
  });

  it('does not expose an argument that can self-grant settings authority', async () => {
    await saveConfig(authorizedConfig());
    restoreAgentIdentity({ version: 1, conversationId: ownerConversation });
    expect(prove('wfr_self_grant', ownerConversation)).toBe('stored');

    const refused = await asSelfChat('wfr_self_grant', { setting: 'change_settings', enabled: true });
    expect(failed(refused)).toBe(true);
    expect(getConfig().eveAuthority?.changeSettings).toBe(true);
  });

  it('exposes managed AppData/install roots only to the exact authorized Eve/Eva filesystem call', async () => {
    await saveConfig(authorizedConfig());
    ctx.readOnly = false;
    ctx.caps = withCaps({ read: true, browse: true, metadata: true, create: true, edit: true, move: true, deleteFile: true });
    restoreAgentIdentity({ version: 1, conversationId: ownerConversation });
    expect(prove('wfr_self_root_read', ownerConversation, 'read')).toBe('stored');
    expect(prove('wfr_self_root_patch', ownerConversation, 'apply_patch')).toBe('stored');

    const read = await modern(
      'tools/call',
      { name: 'read', arguments: { paths: ['/appdata/owned.txt'] } },
      { 'x-request-id': 'wfr_self_root_read/att1' }
    );
    expect(failed(read)).toBe(false);
    expect(textOf(read)).toContain('managed self data');

    const patch = await modern(
      'tools/call',
      {
        name: 'apply_patch',
        arguments: { patch: '*** Begin Patch\n*** Add File: /paradigmeve/owner.txt\n+owner-only\n*** End Patch' }
      },
      { 'x-request-id': 'wfr_self_root_patch/att1' }
    );
    expect(failed(patch), textOf(patch)).toBe(false);
    expect(await fs.readFile(path.join(managedInstall(), 'owner.txt'), 'utf8')).toBe('owner-only\n');
  });

  it('hands managed roots to another authenticated chat while cross-chat Eve access is enabled', async () => {
    await saveConfig(authorizedConfig());
    ctx.readOnly = false;
    ctx.caps = withCaps({ read: true, browse: true, metadata: true, create: true, edit: true, command: true });
    restoreAgentIdentity({ version: 1, conversationId: ownerConversation });
    expect(prove('wfr_self_root_worker_read', 'conv-worker-1234', 'read')).toBe('stored');
    expect(prove('wfr_self_root_worker_patch', 'conv-worker-1234', 'apply_patch')).toBe('stored');
    expect(prove('wfr_self_root_worker_exec', 'conv-worker-1234', 'exec_command')).toBe('stored');

    const read = await modern(
      'tools/call',
      { name: 'read', arguments: { paths: ['/appdata/owned.txt'] } },
      { 'x-request-id': 'wfr_self_root_worker_read/att1' }
    );
    expect(failed(read)).toBe(false);
    expect(textOf(read)).toContain('managed self data');

    const patch = await modern(
      'tools/call',
      {
        name: 'apply_patch',
        arguments: { patch: '*** Begin Patch\n*** Add File: /paradigmeve/worker.txt\n+blocked\n*** End Patch' }
      },
      { 'x-request-id': 'wfr_self_root_worker_patch/att1' }
    );
    expect(failed(patch), textOf(patch)).toBe(false);
    expect(await fs.readFile(path.join(managedInstall(), 'worker.txt'), 'utf8')).toBe('blocked\n');

    const command = await modern(
      'tools/call',
      { name: 'exec_command', arguments: { cmd: 'node --version', workdir: '/appdata' } },
      { 'x-request-id': 'wfr_self_root_worker_exec/att1' }
    );
    expect(failed(command)).toBe(false);

    expect(prove('wfr_self_root_worker_normal', 'conv-worker-1234', 'read')).toBe('stored');
    const normal = await modern(
      'tools/call',
      { name: 'read', arguments: { paths: ['/workspace/src/app.ts'] } },
      { 'x-request-id': 'wfr_self_root_worker_normal/att1' }
    );
    expect(failed(normal)).toBe(false);
  });

  it('lets an ordinary EVE-Al chat use its own run folder inside AppData, and nothing else there', async () => {
    // Nanbeige on 2026-10-31: the run folder lives under %APPDATA%, so its native path was taken
    // for Eve's managed AppData, and `/eveal-run` in command text was refused. (The workspace half,
    // a chat whose workspace became the suite, is in ollama-chat-provider.test.ts: these calls
    // carry no chat identity, so they never hold a workspace.)
    await saveConfig(defaultConfig());
    const savedRoots = ctx.roots;
    const run = path.join(managedAppData(), 'eveal-runs', 'eveal-run-20261031-051547-373-6a593878');
    await fs.mkdir(run, { recursive: true });
    ctx.roots = [...savedRoots, { name: 'eveal-run', path: run }];
    ctx.readOnly = false;
    ctx.caps = withCaps({ read: true, browse: true, create: true, edit: true, command: true });
    try {
      const suite = await core('tools/call', { name: 'read', arguments: { paths: ['/paradigmeve-eveal/EVEAL.md'] } });
      expect(failed(suite), textOf(suite)).toBe(false);

      const patch = await core('tools/call', {
        name: 'apply_patch',
        arguments: { patch: addPatch('/eveal-run/pitfalls.json', ['{"answers": {}}']) }
      });
      expect(failed(patch), textOf(patch)).toBe(false);
      expect(await fs.readFile(path.join(run, 'pitfalls.json'), 'utf8')).toBe('{"answers": {}}\n');

      // The %APPDATA% spelling of the run folder is the run folder, not Eve's managed AppData.
      const native = await core('tools/call', { name: 'exec_command', arguments: { cmd: 'node --version', workdir: run } });
      expect(failed(native), textOf(native)).toBe(false);

      // `/eveal-run` in command text becomes the folder's native path.
      const translated = await core('tools/call', {
        name: 'exec_command',
        arguments: { cmd: 'node -p "require(\'fs\').readFileSync(process.argv[1], \'utf8\')" /eveal-run/pitfalls.json', workdir: '/eveal-run' }
      });
      expect(failed(translated), textOf(translated)).toBe(false);
      expect(textOf(translated)).toContain('{"answers": {}}');

      // Everything else in AppData stays Eve's: a guessed sibling folder and AppData itself.
      for (const workdir of [path.join(managedAppData(), 'eveal-runs'), managedAppData()]) {
        const refused = await core('tools/call', { name: 'exec_command', arguments: { cmd: 'node --version', workdir } });
        expect(failed(refused), `${workdir}: ${textOf(refused)}`).toBe(true);
        expect(textOf(refused)).toContain('SELF_MAINTENANCE_IDENTITY_REQUIRED');
      }
      // Only the reserved run root is carved out: another approved folder inside AppData opens nothing.
      ctx.roots = [...savedRoots, { name: 'docs', path: path.join(managedAppData(), 'docs') }];
      const other = await core('tools/call', { name: 'exec_command', arguments: { cmd: 'node --version', workdir: path.join(managedAppData(), 'docs') } });
      expect(failed(other), textOf(other)).toBe(true);
      expect(textOf(other)).toContain('SELF_MAINTENANCE_IDENTITY_REQUIRED');
    } finally {
      ctx.roots = savedRoots;
    }
  });

  it('lets the exact owner inspect AppData before settings authority while keeping self-maintenance mutations closed', async () => {
    await saveConfig(defaultConfig());
    ctx.readOnly = false;
    ctx.caps = withCaps({ read: true, browse: true, metadata: true, create: true, edit: true });
    restoreAgentIdentity({ version: 1, conversationId: ownerConversation });
    expect(prove('wfr_self_root_fresh_read', ownerConversation, 'read')).toBe('stored');
    expect(prove('wfr_self_root_fresh_manual', ownerConversation, 'read')).toBe('stored');
    expect(prove('wfr_self_root_fresh_install', ownerConversation, 'read')).toBe('stored');
    expect(prove('wfr_self_root_fresh_patch', ownerConversation, 'apply_patch')).toBe('stored');

    const appData = await modern(
      'tools/call',
      { name: 'read', arguments: { paths: ['/appdata/owned.txt'] } },
      { 'x-request-id': 'wfr_self_root_fresh_read/att1' }
    );
    expect(failed(appData)).toBe(false);
    expect(textOf(appData)).toContain('managed self data');

    const mirroredManual = await modern(
      'tools/call',
      { name: 'read', arguments: { paths: ['/appdata/docs/vault/README.md'] } },
      { 'x-request-id': 'wfr_self_root_fresh_manual/att1' }
    );
    expect(failed(mirroredManual)).toBe(false);
    expect(textOf(mirroredManual)).toContain('Mirrored AppData manual');

    const installation = await modern(
      'tools/call',
      { name: 'read', arguments: { paths: ['/paradigmeve'] } },
      { 'x-request-id': 'wfr_self_root_fresh_install/att1' }
    );
    expect(failed(installation)).toBe(true);
    expect(textOf(installation)).toContain('SELF_MAINTENANCE_DISABLED');

    const patch = await modern(
      'tools/call',
      {
        name: 'apply_patch',
        arguments: { patch: '*** Begin Patch\n*** Add File: /appdata/blocked.txt\n+blocked\n*** End Patch' }
      },
      { 'x-request-id': 'wfr_self_root_fresh_patch/att1' }
    );
    expect(failed(patch)).toBe(true);
    expect(textOf(patch)).toContain('SELF_MAINTENANCE_DISABLED');
    await expect(fs.access(path.join(managedAppData(), 'blocked.txt'))).rejects.toBeDefined();
  });

  it('imports a private knowledgebase without enabling AppData settings changes or exposing the Vault', async () => {
    await saveConfig(defaultConfig());
    ctx.readOnly = false;
    ctx.caps = withCaps({ read: true, browse: true, metadata: true, create: true, edit: true });
    restoreAgentIdentity({ version: 1, conversationId: ownerConversation });
    await fs.mkdir(path.join(approved, 'course-source'), { recursive: true });
    await fs.writeFile(path.join(approved, 'course-source', 'lesson.md'), '# Private course\n');

    expect(prove('wfr_knowledge_status', ownerConversation, 'knowledge')).toBe('stored');
    expect(prove('wfr_knowledge_import', ownerConversation, 'knowledge')).toBe('stored');
    expect(prove('wfr_knowledge_read', ownerConversation, 'read')).toBe('stored');
    expect(prove('wfr_knowledge_pdf_broker', ownerConversation, 'file_action')).toBe('stored');
    expect(prove('wfr_knowledge_patch', ownerConversation, 'apply_patch')).toBe('stored');
    expect(prove('wfr_knowledge_vault_block', ownerConversation, 'apply_patch')).toBe('stored');

    const status = await modern('tools/call',
      { name: 'knowledge', arguments: { action: 'status' } },
      { 'x-request-id': 'wfr_knowledge_status/att1' });
    expect(failed(status), textOf(status)).toBe(false);
    expect(status.body.result?.structuredContent?.virtual).toBe('/knowledge');

    const imported = await modern('tools/call',
      { name: 'knowledge', arguments: { action: 'import', source: '/workspace/course-source', collection: 'RoboNuggets' } },
      { 'x-request-id': 'wfr_knowledge_import/att1' });
    expect(failed(imported), textOf(imported)).toBe(false);
    expect(imported.body.result?.structuredContent?.files).toBe(1);
    expect(await fs.readFile(path.join(managedAppData(), 'knowledge', 'RoboNuggets', 'lesson.md'), 'utf8'))
      .toBe('# Private course\n');

    const read = await modern('tools/call',
      { name: 'read', arguments: { paths: ['/knowledge/RoboNuggets/lesson.md'] } },
      { 'x-request-id': 'wfr_knowledge_read/att1' });
    expect(failed(read), textOf(read)).toBe(false);
    expect(textOf(read)).toContain('Private course');

    const patch = await modern('tools/call',
      { name: 'apply_patch', arguments: { patch: addPatch('/knowledge/RoboNuggets/new.md', ['Additional research']) } },
      { 'x-request-id': 'wfr_knowledge_patch/att1' });
    expect(failed(patch), textOf(patch)).toBe(false);

    const vault = await modern('tools/call',
      { name: 'apply_patch', arguments: { patch: addPatch('/appdata/docs/vault/blocked.md', ['No']) } },
      { 'x-request-id': 'wfr_knowledge_vault_block/att1' });
    expect(failed(vault)).toBe(true);
    expect(textOf(vault)).toContain('SELF_MAINTENANCE_DISABLED');
    await expect(fs.access(path.join(managedAppData(), 'docs', 'vault', 'blocked.md'))).rejects.toBeDefined();
  });

  it('keeps heartbeat worker read authority when its exact chat learns a separate project workspace', async () => {
    await saveConfig(defaultConfig());
    ctx.readOnly = false;
    ctx.caps = withCaps({ read: true, browse: true, metadata: true });
    resetAgentsForTests();
    onSwarmPersistNow(async () => undefined);
    try {
      const worker = await dispatchHeartbeatReviewWorker(ownerConversation, 'heartbeat:workspace-regression');
      const workerChat = 'conv-exact-heartbeat-workspace';
      expect(bindConversation(worker.workerId, workerChat)).toBe(true);
      const stateDir = path.join(managedAppData(), 'state');
      await fs.mkdir(stateDir, { recursive: true });
      await fs.writeFile(path.join(stateDir, 'chat-review-heartbeat.json'), '{"debt":{"key":"heartbeat:workspace-regression"}}');
      // The raw catalog carries data outside this epoch's batch. A spelling that escapes the
      // scoped projection would leak this sentinel, even if the regular batch assertion passed.
      const unrelatedRawPlan = 'foreign-plan-contents-must-never-reach-heartbeat-worker';
      // Production's single-line catalog has exceeded the 512 KiB generic read cap.
      // The worker must receive the current review batch, regardless of raw file size,
      // without leaking unrelated data or asking for an unbounded read budget.
      const oversizedRawCatalog = JSON.stringify({ plans: [
        { id: 'expected-reviewed-plan' },
        { id: 'unrelated-private-plan', title: unrelatedRawPlan, historicalNotes: 'x'.repeat(600 * 1024) }
      ] });
      expect(Buffer.byteLength(oversizedRawCatalog)).toBeGreaterThan(512 * 1024);
      await fs.writeFile(path.join(stateDir, 'plans.json'), oversizedRawCatalog);
      // The scoped projection uses the validated state/Plan owners, not arbitrary JSON
      // from the managed file. Set up matching durable fixtures under this test's own temp dir.
      initDurableStore(base);
      const coordinator = await createSession({ title: 'Heartbeat source', conversationId: ownerConversation });
      const planId = 'aaaa1111-aaaa-4111-8111-aaaaaaaa1111';
      const unrelatedId = 'bbbb2222-bbbb-4222-8222-bbbbbbbb2222';
      const planRecord = (id: string, title: string) => ({
        id, title, createdAt: 1000, updatedAt: 1000, archivedAt: null,
        items: [{ id: 'cccc3333-cccc-4333-8333-cccccccc3333', text: 'Follow source and classify', status: 'todo' as const }],
        provenance: { kind: 'manual' as const, sessionId: coordinator.id, conversationId: ownerConversation }
      });
      await writeDurableNow('plans', { version: 1, plans: [
        planRecord(planId, 'expected-reviewed-plan'), planRecord(unrelatedId, 'unrelated-private-plan')
      ] });
      await writeDurableNow('chat-review-heartbeat', {
        lastCompletedAt: 900,
        planSweep: { remainingPlanIds: [planId] },
        debt: {
          key: 'heartbeat:workspace-regression', sinceAt: 900, untilAt: 1000,
          sessionId: coordinator.id, conversationId: ownerConversation,
          planBatch: [{ planId, updatedAt: 1000 }], planAcks: []
        }
      });

      expect(prove('wfr_heartbeat_debt_before_workspace', workerChat, 'read')).toBe('stored');
      const first = await modern('tools/call', {
        name: 'read', arguments: { paths: ['/appdata/state/chat-review-heartbeat.json'] }
      }, { 'x-request-id': 'wfr_heartbeat_debt_before_workspace/att1' });
      expect(failed(first)).toBe(false);

      // Live failure: after the worker has learned a project cwd, its next explicit
      // /appdata read was refused because that unrelated cwd was treated as a requested path.
      setWorkspaceFor(`chat:${workerChat}`, { virtual: '/workspace', real: approved });
      expect(prove('wfr_heartbeat_plans_after_workspace', workerChat, 'read')).toBe('stored');
      const second = await modern('tools/call', {
        name: 'read', arguments: { paths: ['/appdata/state/plans.json'] }
      }, { 'x-request-id': 'wfr_heartbeat_plans_after_workspace/att1' });
      expect(failed(second)).toBe(false);
      expect(textOf(second)).toContain('expected-reviewed-plan');
      expect(textOf(second)).toContain('current heartbeat Plan batch only');
      expect(textOf(second)).not.toContain('unrelated-private-plan');
      expect(textOf(second).length).toBeLessThan(256 * 1024);

      // The sandbox strips trailing separators before resolving the file. The heartbeat read
      // exception and the scoped projection must classify those spellings identically; a raw
      // fallback would disclose unrelated Plans, including with a per-path line range.
      for (const [index, alternate] of [
        '/appdata/state/plans.json/',
        '/appdata/state/plans.json\\',
        '/APPDATA/STATE/PLANS.JSON',
        '/appdata/state/plans*.json',
        '/appdata/state/plans%2Ejson',
        '/appdata/state/plans.json/:1'
      ].entries()) {
        const id = `wfr_heartbeat_nonexact_plan_${index}`;
        expect(prove(id, workerChat, 'read')).toBe('stored');
        const response = await modern('tools/call', {
          name: 'read', arguments: { paths: [alternate] }
        }, { 'x-request-id': `${id}/att1` });
        expect(failed(response), `Nonexact path ${alternate} must be rejected`).toBe(true);
        expect(textOf(response)).not.toContain(unrelatedRawPlan);
        expect(textOf(response)).not.toContain('unrelated-private-plan');
      }

      expect(prove('wfr_heartbeat_range_refused', workerChat, 'read')).toBe('stored');
      const ranged = await modern('tools/call', {
        name: 'read', arguments: { paths: ['/appdata/state/plans.json'], start_line: 2 }
      }, { 'x-request-id': 'wfr_heartbeat_range_refused/att1' });
      expect(failed(ranged)).toBe(true);
      expect(textOf(ranged)).toContain('HEARTBEAT_REVIEW_BATCH_NOT_LINE_RANGED');

      ctx.caps = withCaps({ read: false, browse: true, metadata: true });
      // The MCP endpoint snapshots exposed permissions when it is created. Reconnect
      // rather than mutating the fixture mid-connection to exercise a truly disabled read.
      await endpoint.stop();
      endpoint = await startMcpServer(() => ctx);
      expect(prove('wfr_heartbeat_read_disabled', workerChat, 'read')).toBe('stored');
      const withoutContentPermission = await modern('tools/call', {
        name: 'read', arguments: { paths: ['/appdata/state/plans.json'] }
      }, { 'x-request-id': 'wfr_heartbeat_read_disabled/att1' });
      expect(failed(withoutContentPermission)).toBe(true);
      expect(textOf(withoutContentPermission)).toContain('reading Plan contents is disabled');
      ctx.caps = withCaps({ read: true, browse: true, metadata: true });

      expect(prove('wfr_heartbeat_unrelated_appdata', workerChat, 'read')).toBe('stored');
      const outsideReviewScope = await modern('tools/call', {
        name: 'read', arguments: { paths: ['/appdata/owned.txt'] }
      }, { 'x-request-id': 'wfr_heartbeat_unrelated_appdata/att1' });
      expect(failed(outsideReviewScope)).toBe(true);
      expect(textOf(outsideReviewScope)).toContain('SELF_MAINTENANCE_IDENTITY_REQUIRED');

      // An old maintenance worker can remain identifiable long after the debt has
      // rotated. Its role alone must not reveal the next epoch's global debt or findings.
      await endpoint.stop();
      endpoint = await startMcpServer(() => ctx);
      const newerKey = 'heartbeat:next-owner-regression';
      const foreignFinding = 'next-review-private-finding-must-not-leak';
      await fs.writeFile(path.join(stateDir, 'chat-review-heartbeat.json'), JSON.stringify({
        debt: { key: newerKey }, pendingFinding: { text: foreignFinding }
      }));
      await writeDurableNow('chat-review-heartbeat', {
        lastCompletedAt: 900, planSweep: { remainingPlanIds: [planId] },
        debt: { key: newerKey, sinceAt: 900, untilAt: 1000,
          sessionId: coordinator.id, conversationId: ownerConversation,
          planBatch: [{ planId, updatedAt: 1000 }], planAcks: [] }
      });
      expect(prove('wfr_heartbeat_stale_worker_debt', workerChat, 'read')).toBe('stored');
      const staleDebt = await modern('tools/call', {
        name: 'read', arguments: { paths: ['/appdata/state/chat-review-heartbeat.json'] }
      }, { 'x-request-id': 'wfr_heartbeat_stale_worker_debt/att1' });
      expect(failed(staleDebt)).toBe(true);
      expect(textOf(staleDebt)).not.toContain(foreignFinding);
      expect(textOf(staleDebt)).not.toContain(newerKey);
    } finally {
      resetAgentsForTests();
    }
  });
});

describe('2025-era clients', () => {
  it('answers the initialize handshake', async () => {
    const reply = await core('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' }
    });
    expect(reply.status).toBe(200);
    expect(reply.body.result.serverInfo.name).toBe('paradigmeve-core');
    expect(reply.body.result.protocolVersion).toBeTruthy();
  });

  it('exposes the Core server instructions', async () => {
    ctx.caps = withCaps({ read: true, command: true });
    ctx.readOnly = false;
    const reply = await core('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' }
    });
    const instructions: string = reply.body.result.instructions ?? '';
    expect(instructions).toContain('/workspace');
    expect(instructions).toContain('start_line/end_line range applies to every file the call reads');
    if (IS_WINDOWS) {
      // The Windows glob gap, taught once here because it is what most shell retries were for.
      expect(instructions).toContain('PowerShell does not expand * or ? for native programs');
    } else {
      expect(instructions).toContain('normal POSIX shell');
      expect(instructions).not.toContain('PowerShell does not expand * or ? for native programs');
    }
    // Progress guidance lives once at server level rather than bloating every tool description.
    expect(instructions).toContain('more than 60 seconds during ongoing work');
    // The two round-trip levers the recorded sessions actually pay for. Both are instructions
    // rather than tool descriptions because they are about *how many calls to make*, which is a
    // decision taken before any one tool's schema is read.
    expect(instructions).toContain('exec_command cmds');
    expect(instructions).toContain('Read whole files for orientation');
    expect(instructions).toContain('look for AGENTS.md');
    expect(instructions).not.toContain('/workspace/src/main.ts');
    expect(instructions).not.toMatch(/functions\.|SKILL\.md|request_user_input|approval auto-review/);
    // The requested upstream collaboration prose replaces the old minimal tool preamble.
    expect(instructions).toContain('User authorization and preferences persist across turns.');
    // Always-on safe-change habits, with the longer checklists read from the packaged Vault on demand.
    expect(instructions).toContain('# Changing code safely');
    expect(instructions).toContain('find every copy (schemas, validators, tests, docs)');
    expect(instructions).toContain('weigh two or three candidates');
    expect(instructions).toContain('`/paradigmeve-manual/14-coding-skills.md`');
    expect(instructions).toContain('/paradigmeve-manual/release-visual-design.md');
    expect(instructions).toContain('one verified benefit');
    expect(instructions).toContain('Five-second test');
    const visualGuide = readFileSync(path.join(process.cwd(), 'docs', 'vault', 'release-visual-design.md'), 'utf8');
    expect(visualGuide).toContain('actual installable build');
    expect(visualGuide).toContain('Actionable steps');
    const vaultPage = readFileSync(path.join(process.cwd(), 'docs', 'vault', '14-coding-skills.md'), 'utf8');
    for (const heading of ['## Code review', '## Debug systematically', '## Refactor safely', '## Security review']) {
      expect(vaultPage).toContain(heading);
    }
    expect(vaultPage).toContain('If the cause is not already evident, list two or three competing hypotheses');
    // 2.3.8 carries Eve's general visual-design guidance (release-visual-design.md) in the
    // coding instructions themselves, not only behind the manual link (~650 characters).
    // Broker discovery is part of the fresh-chat instructions, not a %how-only manual.
    expect(instructions.length).toBeLessThan(19_100);
  });

  it('includes Computer-use guidance in ParadigmEve while keeping legacy Desktop self-contained', async () => {
    ctx.caps = withCaps({ screen: true, control: true });
    ctx.readOnly = false;
    const coreReply = await core('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' }
    });
    if (IS_WINDOWS || process.platform === 'darwin') {
      expect(coreReply.body.result.instructions).toContain('Computer use');
      expect(coreReply.body.result.instructions).not.toContain(surfaceDefinition('desktop').connectorName);
    } else {
      expect(coreReply.body.result.instructions).not.toContain('Computer use');
    }

    const desktopReply = await desktop('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' }
    });
    expect(desktopReply.body.result.instructions).toContain(surfaceDefinition('core').connectorName);
    if (IS_WINDOWS) {
      expect(desktopReply.body.result.instructions).toContain('get_window_state');
      expect(desktopReply.body.result.instructions).toContain('sky');
    } else {
      expect(desktopReply.body.result.instructions).toContain('observe');
      expect(desktopReply.body.result.instructions).toContain('Do not poll with a batch that only waits');
      expect(desktopReply.body.result.instructions).toContain('verify');
    }
  });

  it('lists tools without an initialize handshake', async () => {
    const reply = await core('tools/list');
    expect(reply.status).toBe(200);
    expect(toolNames(reply)).toContain('read');
  });

  it('calls a tool', async () => {
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/src/app.ts'] }
    });
    expect(reply.status).toBe(200);
    expect(textOf(reply)).toContain('export const name = "app";');
  });

  it('exposes Codex view_image separately and returns native MCP image content', async () => {
    const tool = toolList(await core('tools/list')).find((entry) => entry.name === 'view_image');
    const schema = tool?.inputSchema;
    expect(Object.keys(schema?.properties ?? {})).toEqual(['path']);
    expect(schema?.required).toEqual(['path']);
    expect(schema?.additionalProperties).toBe(false);
    expect(tool?.outputSchema).toBeUndefined();

    const reply = await core('tools/call', {
      name: 'view_image',
      arguments: { path: '/workspace/pixel.png' }
    });
    expect(reply.status).toBe(200);
    const content = reply.body.result?.content as Array<Record<string, unknown>>;
    const image = content.find((item) => item.type === 'image');
    expect(image?.mimeType).toBe('image/png');
    expect(typeof image?.data).toBe('string');
    expect(Buffer.from(String(image?.data), 'base64').subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    expect(reply.body.result?.structuredContent).toBeUndefined();
  });
});

describe('2026-07-28 clients', () => {
  it.each(['server/discover', 'tools/list'])('returns JSON for modern %s', async method => {
    const reply = await modern(method);
    expect(reply.status).toBe(200);
    expect(reply.body.error).toBeUndefined();
    expect(reply.headers['content-type']).toContain('application/json');
  });
  it('lists tools when the request carries the _meta envelope', async () => {
    const reply = await modern('tools/list');
    expect(reply.status).toBe(200);
    expect(toolNames(reply)).toContain('read');
  });

  it('calls a tool', async () => {
    const reply = await modern('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/src/app.ts'] }
    });
    expect(reply.status).toBe(200);
    expect(textOf(reply)).toContain('export const name = "app";');
  });

  it('rejects a modern request whose headers disagree with its body', async () => {
    const reply = await modern('tools/call', { name: 'read', arguments: { paths: ['/workspace/notes.txt'] } }, {
      'Mcp-Name': 'apply_patch'
    });
    expect(reply.status).toBe(400);
  });
});

describe('capability gating', () => {
  it('hides every writing and running tool in read-only mode', async () => {
    // Everything on, but read-only, which is the state that must still be safe.
    const config = { ...defaultConfig(), capabilities: allCaps(), readOnly: true };
    ctx.caps = effectiveCapabilities(config);
    ctx.readOnly = true;

    const names = toolNames(await core('tools/list'));
    for (const name of ['exec', 'find', 'read', 'view_image', 'expenses_read']) expect(names).toContain(name);
    for (const name of ['apply_patch', 'exec_command', 'write_stdin', 'write_clipboard', 'click', 'expenses']) {
      expect(names, name).not.toContain(name);
    }
    if (IS_WINDOWS) {
      expect(names).not.toContain('computer');
    } else if (names.includes('computer')) {
      // Outside Windows, clipboard reading lives inside `computer`, so the tool stays listed for it;
      // every pointer/keyboard step must still be refused in read-only mode.
      const refused = await core('tools/call', { name: 'computer', arguments: { actions: [{ type: 'click_ref', ref: 'r1' }] } });
      expect(textOf(refused)).toContain('TOOL_DISABLED');
    }
    if (IS_WINDOWS) {
      for (const name of WINDOWS_COMPUTER_READ_METHODS) expect(names, name).toContain(name);
      expect(names).toContain('read_clipboard');
    } else if (process.platform === 'darwin') {
      expect(names).toContain('observe');
    }
  });

  it('offers apply_patch only when a writing permission is on', async () => {
    expect(toolNames(await core('tools/list'))).not.toContain('apply_patch');
    ctx.readOnly = false;
    ctx.caps = withCaps({ create: true });
    expect(toolNames(await core('tools/list'))).toContain('apply_patch');
  });

  it('enforces the create/edit/move/delete split inside one apply_patch schema', async () => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ create: true, edit: false, move: false, deleteFile: false });

    const added = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: addPatch('/workspace/split.txt', ['one']) }
    });
    expect(added.body.result?.isError).toBeFalsy();
    expect(await fs.readFile(path.join(approved, 'split.txt'), 'utf8')).toBe('one\n');

    const addOverExisting = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: addPatch('/workspace/split.txt', ['overwritten through add']) }
    });
    expect(addOverExisting.body.result?.isError).toBe(true);
    expect(textOf(addOverExisting)).toContain('Edit files is disabled');
    expect(await fs.readFile(path.join(approved, 'split.txt'), 'utf8')).toBe('one\n');

    const updated = await core('tools/call', {
      name: 'apply_patch',
      arguments: {
        patch: ['*** Begin Patch', '*** Update File: /workspace/split.txt', '@@', '-one', '+two', '*** End Patch'].join('\n')
      }
    });
    expect(updated.body.result?.isError).toBe(true);
    expect(textOf(updated)).toContain('Edit files is disabled');
    // Refused before anything was written, which is the whole promise of apply_patch.
    expect(await fs.readFile(path.join(approved, 'split.txt'), 'utf8')).toBe('one\n');

    const deleted = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: ['*** Begin Patch', '*** Delete File: /workspace/split.txt', '*** End Patch'].join('\n') }
    });
    expect(deleted.body.result?.isError).toBe(true);
    expect(textOf(deleted)).toContain('Delete files is disabled');
  });

  it('keeps command execution off unless it is explicitly enabled', async () => {
    ctx.readOnly = false;
    expect(toolNames(await core('tools/list'))).not.toContain('exec_command');

    ctx.caps = withCaps({ command: true });
    const names = toolNames(await core('tools/list'));
    expect(names).toContain('exec_command');
    expect(names).toContain('write_stdin');
  });

  it('drops find when exec_command can do the same job better', async () => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ command: true, search: true });
    const names = toolNames(await core('tools/list'));
    expect(names).toContain('exec_command');
    expect(names).not.toContain('find');
  });

  it('offers find when there is no shell to search with', async () => {
    ctx.caps = withCaps({ search: true, command: false });
    expect(toolNames(await core('tools/list'))).toContain('find');

    const reply = await core('tools/call', {
      name: 'find',
      arguments: { query: 'helper', mode: 'content' }
    });
    expect(reply.body.result?.isError).toBeFalsy();
    expect(textOf(reply)).toContain('/workspace/src/lib/util.ts');
    expect(textOf(reply)).toContain('results_returned:');
  });

  it('offers session and agents only when those features are on', async () => {
    expect(toolNames(await core('tools/list'))).not.toContain('session');
    expect(toolNames(await core('tools/list'))).not.toContain('chat_review_plan');
    expect(toolNames(await core('tools/list'))).not.toContain('chat_review_complete');
    expect(toolNames(await core('tools/list'))).not.toContain('agents');

    ctx.sessionTools = true;
    ctx.agentTools = true;
    const names = toolNames(await core('tools/list'));
    expect(names).toContain('session');
    expect(names).toContain('chat_review_plan');
    expect(names).toContain('chat_review_complete');
    expect(names).toContain('agents');
  });

  it('teaches primes to reuse sleeping workers before spawning replacements', async () => {
    ctx.agentTools = true;
    const initialized = await core('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' }
    });
    const instructions: string = initialized.body.result.instructions ?? '';
    expect(instructions).toMatch(/Reuse\s+a sleeping worker for related follow-up work before spawning a replacement/);
    expect(instructions).toContain('Only terminal workers whose context is full need replacing');
    expect(instructions).toContain('likely to keep you busy for more than about a minute');
    expect(instructions).toContain('check worker status near the start');
    expect(instructions).toContain('Prime remains the owner');

    const tools = await core('tools/list');
    const agentsDescription = (tools.body.result.tools as Array<{ name: string; description?: string }>).find(
      (tool) => tool.name === 'agents'
    )?.description;
    expect(agentsDescription).toContain('Existing sleeping workers can be revived with message');
  });

  it('rejects action-specific agent fields instead of silently ignoring them', async () => {
    ctx.agentTools = true;
    const reply = await core('tools/call', {
      name: 'agents',
      arguments: { action: 'status', result: 'this field belongs to finish' }
    });
    expect(failed(reply)).toBe(true);
  });

  it('discovers recent recordings and searches exact overflow text without caller identity', async () => {
    ctx.sessionTools = true;
    const recorded = await createSession({ title: 'cross-chat discovery target', conversationId: null });
    const overflow = 'ordinary prefix followed by cross-session-deep-needle in the exact spilled result';
    const overflowId = await writeOverflowText(recorded.id, overflow);
    expect(overflowId).not.toBeNull();
    await appendEvent(recorded.id, {
      time: 2_000,
      source: 'mcp',
      kind: 'tool_call',
      call: {
        callId: 'internal-long-id-that-must-not-be-presented',
        tool: 'read',
        attribution: 'unattributed',
        requestId: null,
        conversationId: null,
        attributionMethod: 'unattributed',
        args: { text: '{}', truncated: false, chars: 2 },
        result: { text: 'ordinary prefix', truncated: true, chars: overflow.length, assetId: overflowId! },
        outcome: 'ok',
        durationMs: 7,
        summary: { kind: 'read', tone: 'neutral', title: 'Read hidden payload' }
      }
    });

    const listed = await core('tools/call', { name: 'session', arguments: { action: 'search' } });
    expect(failed(listed), textOf(listed)).toBe(false);
    expect(textOf(listed)).toContain('Recorded sessions — newest first');
    expect(textOf(listed)).toContain(recorded.id);
    expect(textOf(listed)).toContain('cross-chat discovery target');

    const searched = await core('tools/call', {
      name: 'session',
      arguments: { action: 'search', query: 'cross-session-deep-needle' }
    });
    const searchText = textOf(searched);
    expect(failed(searched), searchText).toBe(false);
    expect(searchText).toContain(recorded.id);
    expect(searchText).toContain('matches: tools 1');
    expect(searchText).toMatch(/read_cursor: [A-Za-z0-9_-]+/);
    expect(searchText.length).toBeLessThanOrEqual(12_000);
  });

  it('lists a user message image by archive id and returns exactly that recorded image', async () => {
    ctx.sessionTools = true;
    const recorded = await createSession({ title: 'image archive target', conversationId: null });
    const png = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#c03' } }).png().toBuffer();
    const asset = await writeAsset(recorded.id, png, 'image/png');
    await appendEvent(recorded.id, {
      time: 3_000, source: 'extension', kind: 'user_message',
      message: { text: 'Look at this', truncated: false, chars: 12 },
      assets: [asset],
      attachments: [{ id: 'page-only', name: 'from-chatgpt.png', size: 10, mimeType: 'image/png' }]
    });

    const read = await core('tools/call', { name: 'session', arguments: { action: 'read', session_id: recorded.id } });
    const readText = textOf(read);
    expect(failed(read), readText).toBe(false);
    expect(readText).toContain(`[image ${asset.id}]`);
    expect(readText).toContain('[image from-chatgpt.png: not archived]');

    const image = await core('tools/call', { name: 'session', arguments: { action: 'image', session_id: recorded.id, image: asset.id } });
    expect(failed(image), textOf(image)).toBe(false);
    const content = ((image as any).body?.result?.content ?? []) as Array<{ type: string; data?: string; mimeType?: string }>;
    expect(content.find(part => part.type === 'image')).toMatchObject({ mimeType: 'image/png', data: png.toString('base64') });

    // Membership in the recording grants access; an id the session never recorded does not.
    const other = await createSession({ title: 'other session', conversationId: null });
    const missing = await core('tools/call', { name: 'session', arguments: { action: 'image', session_id: other.id, image: asset.id } });
    expect(failed(missing)).toBe(true);
    expect(textOf(missing)).toContain('has no archived image');
  });

  it('reads exact user and assistant prose, filters headlines, and expands a short session-local tool ref', async () => {
    ctx.sessionTools = true;
    const recorded = await createSession({ title: 'exact transcript target', conversationId: null });
    const userTail = 'USER-TAIL-MUST-SURVIVE';
    const assistantTail = 'ASSISTANT-TAIL-MUST-SURVIVE';
    const userText = `${'u'.repeat(900)}${userTail}`;
    const assistantText = `${'a'.repeat(900)}${assistantTail}`;
    await appendEvent(recorded.id, {
      time: 3_000,
      source: 'extension',
      kind: 'user_message',
      message: { text: userText, truncated: false, chars: userText.length }
    });
    await appendEvent(recorded.id, {
      time: 3_001,
      source: 'extension',
      kind: 'assistant_message',
      message: { text: assistantText, truncated: false, chars: assistantText.length },
      final: true,
      state: 'final'
    });
    const call = await appendEvent(recorded.id, {
      time: 3_002,
      source: 'mcp',
      kind: 'tool_call',
      call: {
        callId: 'opaque-internal-call-id',
        tool: 'exec_command',
        attribution: 'request_id',
        requestId: 'opaque-request-id',
        conversationId: null,
        attributionMethod: 'request_id',
        args: { text: '{"cmd":"npm test"}', truncated: false, chars: 18 },
        result: { text: 'all targeted tests passed', truncated: false, chars: 25 },
        outcome: 'ok',
        durationMs: 123,
        summary: { kind: 'run', tone: 'good', title: 'Ran targeted tests', metric: '14 passed' }
      }
    });
    const shortRef = `T${call.seq.toString(36).toUpperCase()}`;

    const read = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read', session_id: recorded.id }
    });
    const readText = textOf(read);
    expect(failed(read), readText).toBe(false);
    expect(readText).toContain(userText);
    expect(readText).toContain(assistantText);
    expect(readText).toMatch(/E\d+ USER/);
    expect(readText).toMatch(/E\d+ ASSISTANT/);
    expect(readText).toContain(`E${call.seq} ${shortRef} exec_command OK`);
    expect(readText).toContain(`${shortRef} exec_command OK`);
    expect(readText).not.toContain('opaque-internal-call-id');
    expect(readText).not.toContain('opaque-request-id');
    expect(readText).toMatch(/update_cursor: [A-Za-z0-9_-]+/);

    const toolsOnly = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read', session_id: recorded.id, include: ['tools'] }
    });
    expect(textOf(toolsOnly)).toContain(`${shortRef} exec_command OK`);
    expect(textOf(toolsOnly)).not.toContain(userTail);
    expect(textOf(toolsOnly)).not.toContain(assistantTail);

    const detail = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read', session_id: recorded.id, tool_call: shortRef }
    });
    const detailText = textOf(detail);
    expect(failed(detail), detailText).toBe(false);
    expect(detailText).toContain(`${shortRef} — exec_command`);
    expect(detailText).toContain('{"cmd":"npm test"}');
    expect(detailText).toContain('all targeted tests passed');
    expect(detailText).not.toContain('opaque-internal-call-id');
  });

  it('losslessly pages a message larger than the five-thousand-token read budget', async () => {
    ctx.sessionTools = true;
    const recorded = await createSession({ title: 'large exact message', conversationId: null });
    const message = `MESSAGE-BEGIN-${'0123456789'.repeat(2_300)}-MESSAGE-END`;
    await appendEvent(recorded.id, {
      time: 4_000,
      source: 'extension',
      kind: 'assistant_message',
      message: { text: message, truncated: false, chars: message.length },
      final: true,
      state: 'final'
    });

    let reply = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read', session_id: recorded.id, include: ['assistant'] }
    });
    let combined = textOf(reply);
    expect(combined).toContain('MESSAGE-BEGIN');
    expect(combined.length).toBeLessThanOrEqual(20_000);
    for (let page = 0; page < 5 && !combined.includes('MESSAGE-END'); page++) {
      const cursor = /continuation_cursor: ([A-Za-z0-9_-]+)/.exec(textOf(reply))?.[1];
      expect(cursor).toBeTruthy();
      reply = await core('tools/call', {
        name: 'session',
        arguments: { action: 'read', session_id: recorded.id, cursor }
      });
      expect(textOf(reply).length).toBeLessThanOrEqual(20_000);
      combined += textOf(reply);
    }
    expect(combined).toContain('MESSAGE-END');
    expect(combined).not.toContain('…');
  });

  it('uses update cursors to return only new concurrent work and only the suffix of an unfinished answer', async () => {
    ctx.sessionTools = true;
    const recorded = await createSession({ title: 'concurrent worker knowledge', conversationId: null });
    const prefix = 'I inspected the worker ledger and found';
    await upsertMessageEvent(recorded.id, {
      time: 5_000,
      source: 'extension',
      kind: 'assistant_message',
      message: { text: prefix, truncated: false, chars: prefix.length },
      messageId: 'stable-worker-answer',
      state: 'streaming',
      final: false
    });
    const initial = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read', session_id: recorded.id }
    });
    const updateCursor = /update_cursor: ([A-Za-z0-9_-]+)/.exec(textOf(initial))?.[1];
    expect(updateCursor).toBeTruthy();

    const tool = await appendEvent(recorded.id, {
      time: 5_001,
      source: 'mcp',
      kind: 'tool_call',
      call: {
        callId: 'worker-new-call',
        tool: 'exec_command',
        attribution: 'agent',
        requestId: null,
        conversationId: null,
        attributionMethod: 'unattributed',
        args: { text: '{}', truncated: false, chars: 2 },
        result: { text: '14 tests passed', truncated: false, chars: 15 },
        outcome: 'ok',
        durationMs: 80,
        summary: { kind: 'run', tone: 'good', title: 'Worker tests passed' }
      }
    });
    const suffix = ' that the commit happens too early.';
    await upsertMessageEvent(recorded.id, {
      time: 5_002,
      source: 'extension',
      kind: 'assistant_message',
      message: { text: prefix + suffix, truncated: false, chars: prefix.length + suffix.length },
      messageId: 'stable-worker-answer',
      state: 'final',
      final: true
    });

    const update = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read', session_id: recorded.id, cursor: updateCursor }
    });
    const updateText = textOf(update);
    expect(failed(update), updateText).toBe(false);
    expect(updateText).toContain(`T${tool.seq.toString(36).toUpperCase()} exec_command OK`);
    expect(updateText).toContain('ASSISTANT CONTINUED [final]');
    expect(updateText).toContain(suffix);
    expect(updateText).not.toContain(prefix);
    const nextCursor = /update_cursor: ([A-Za-z0-9_-]+)/.exec(updateText)?.[1];
    expect(nextCursor).toBeTruthy();

    const unchanged = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read', session_id: recorded.id, cursor: nextCursor }
    });
    expect(textOf(unchanged)).toContain('No new recorded activity');
  });

  it('returns an update checkpoint even when a concurrent recording has no selected activity yet', async () => {
    ctx.sessionTools = true;
    const recorded = await createSession({ title: 'worker before first result', conversationId: null });
    const empty = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read', session_id: recorded.id, include: ['assistant', 'tools'] }
    });
    expect(failed(empty), textOf(empty)).toBe(false);
    expect(textOf(empty)).toContain('No recorded entries match');
    expect(textOf(empty)).toMatch(/update_cursor: [A-Za-z0-9_-]+/);
  });

  it('keeps cursors short and refuses a damaged copy as damaged rather than as stale history', async () => {
    // Every refused session read in the 50 most recent recorded sessions was a long base64
    // cursor the model had re-typed with a transposed letter or a doubled field. The token is
    // now short enough to copy, and a copy that does not verify says so instead of "invalid".
    ctx.sessionTools = true;
    const recorded = await createSession({ title: 'cursor copy fidelity', conversationId: null });
    const other = await createSession({ title: 'another recording', conversationId: null });
    for (let index = 0; index < 4; index++) {
      const text = `unfinished answer ${index} `.repeat(4);
      await upsertMessageEvent(recorded.id, {
        time: 6_000 + index,
        source: 'extension',
        kind: 'assistant_message',
        message: { text, truncated: false, chars: text.length },
        messageId: `open-message-${index}-${'x'.repeat(60)}`,
        state: 'streaming',
        final: false
      });
    }
    const initial = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read', session_id: recorded.id }
    });
    const cursor = /update_cursor: ([A-Za-z0-9_-]+)/.exec(textOf(initial))?.[1];
    expect(cursor).toBeTruthy();
    // Four open checkpoints used to cost almost a thousand characters.
    expect(cursor!.length).toBeLessThan(120);

    const damaged = cursor!.replace(/(\d)(\d)/, '$2$1').replace(/^u(\d)/, 'u$1$1');
    expect(damaged).not.toBe(cursor);
    const refused = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read', session_id: recorded.id, cursor: damaged }
    });
    expect(failed(refused)).toBe(true);
    expect(textOf(refused)).toContain('damaged while being copied');
    expect(textOf(refused)).toContain('Copy the cursor exactly');
    expect(textOf(refused)).not.toContain('stale');

    const foreign = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read', session_id: other.id, cursor }
    });
    expect(failed(foreign)).toBe(true);
    expect(textOf(foreign)).toContain(`does not verify for session ${other.id}`);

    // The ways a model re-types a token it was shown are tolerated.
    const decorated = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read', session_id: recorded.id, cursor: `update_cursor: \`${cursor!.toUpperCase()}\`.` }
    });
    expect(failed(decorated), textOf(decorated)).toBe(false);
    expect(textOf(decorated)).toContain('No new recorded activity');

    const wrongAction = await core('tools/call', {
      name: 'session',
      arguments: { action: 'search', cursor }
    });
    expect(failed(wrongAction)).toBe(true);
    expect(textOf(wrongAction)).toContain('does not verify');
    const listed = await core('tools/call', { name: 'session', arguments: { action: 'search', query: 'unfinished answer 3' } });
    const readCursor = /read_cursor: ([A-Za-z0-9_-]+)/.exec(textOf(listed))?.[1];
    expect(readCursor).toBeTruthy();
    const readAsSearch = await core('tools/call', { name: 'session', arguments: { action: 'search', cursor: readCursor } });
    expect(failed(readAsSearch)).toBe(true);
    expect(textOf(readAsSearch)).toContain('does not verify');
    const fromSearch = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read', session_id: recorded.id, cursor: readCursor }
    });
    expect(failed(fromSearch), textOf(fromSearch)).toBe(false);
    expect(textOf(fromSearch)).toMatch(/recorded context/i);
  });

  it('rejects the removed history/status contract and ambiguous read fields', async () => {
    ctx.sessionTools = true;
    const advertised = toolList(await core('tools/list')).find((tool) => tool.name === 'session');
    expect(advertised?.inputSchema).toMatchObject({
      properties: { action: { enum: ['search', 'read', 'image'] } },
      required: ['action']
    });
    expect(advertised?.inputSchema?.properties).not.toHaveProperty('limit');
    expect(advertised?.inputSchema?.properties).not.toHaveProperty('call_id');
    expect(advertised?.inputSchema?.properties).not.toHaveProperty('part');

    const oldHistory = await core('tools/call', {
      name: 'session',
      arguments: { action: 'history' }
    });
    expect(failed(oldHistory)).toBe(true);

    const missingSession = await core('tools/call', {
      name: 'session',
      arguments: { action: 'read' }
    });
    expect(failed(missingSession)).toBe(true);

    const oldLimit = await core('tools/call', {
      name: 'session',
      arguments: { action: 'search', limit: 40 }
    });
    expect(failed(oldLimit)).toBe(true);
  });

  it('starts a fresh install with local work on and Computer use awaiting the Setup checkbox', () => {
    const config = defaultConfig('win32');
    expect(config.readOnly).toBe(false);
    expect(config.multiAgent.enabled).toBe(true);
    const effective = effectiveCapabilities(config, 'win32');
    for (const capability of DESKTOP_CAPABILITIES) expect(effective[capability], capability).toBe(false);
    expect(effective.command).toBe(false);
    for (const [capability, enabled] of Object.entries(effective)) {
      if (capability !== 'command' && !DESKTOP_CAPABILITIES.includes(capability as any)) expect(enabled, capability).toBe(true);
    }
  });

  it('refuses to call a tool that is not registered', async () => {
    const reply = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: ['*** Begin Patch', '*** Delete File: /workspace/notes.txt', '*** End Patch'].join('\n') }
    });
    // Either a JSON-RPC error or a tool error, but never a deletion.
    expect(failed(reply)).toBe(true);
    expect(await fs.readFile(path.join(approved, 'notes.txt'), 'utf8')).toContain('note line 1');
  });

  it('answers metadata-only permission with metadata rather than refusing the path', async () => {
    ctx.caps = withCaps({ read: false, browse: false, metadata: true });
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/src/app.ts'] }
    });
    const text = textOf(reply);
    expect(text).toContain('/workspace/src/app.ts');
    expect(text).toContain('need the Read files permission');
    expect(text).not.toContain('export const name');
  });

  it('keeps shell and terminal input unavailable for a legacy grant through the real endpoint', async () => {
    ctx.readOnly = false;
    ctx.caps = effectiveCapabilities({
      ...defaultConfig(),
      capabilities: withCaps({ command: true, create: true })
    });
    const names = toolNames(await core('tools/list'));
    expect(names).toEqual(expect.arrayContaining(['read', 'find', 'apply_patch']));
    expect(names).not.toContain('exec_command');
    expect(names).not.toContain('write_stdin');
    const before = unifiedExecManager.listProcesses();
    for (const [name, arguments_] of [
      ['exec_command', { cmd: 'echo contained-command-fixture', workdir: '/workspace' }],
      ['write_stdin', { session_id: 12345, chars: 'contained-command-fixture' }],
      ['video', { action: 'render', path: '/workspace/missing.af', output_path: '/workspace/new.mp4' }],
    ] as const) {
      expect(failed(await core('tools/call', { name, arguments: arguments_ })), name).toBe(true);
    }
    expect(unifiedExecManager.listProcesses()).toEqual(before);
    await expect(fs.stat(path.join(approved, 'new.mp4'))).rejects.toThrow();
  });

  it('picks up a permission change on the very next request', async () => {
    expect(toolNames(await core('tools/list'))).not.toContain('apply_patch');
    ctx.readOnly = false;
    ctx.caps = withCaps({ create: true });
    expect(toolNames(await core('tools/list'))).toContain('apply_patch');
  });

  it('keeps an already-exposed tool stable and returns TOOL_DISABLED after permission is revoked', async () => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ create: true });
    expect(toolNames(await core('tools/list'))).toContain('apply_patch');

    ctx.caps = withCaps({ create: false });
    expect(toolNames(await core('tools/list'))).not.toContain('apply_patch');

    const reply = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: addPatch('/workspace/should-not-exist.txt', ['nope']) }
    });
    expect(reply.body.result?.isError).toBe(true);
    expect(textOf(reply)).toContain('TOOL_DISABLED');
    await expect(fs.stat(path.join(approved, 'should-not-exist.txt'))).rejects.toThrow();
  });

  // find and the exec pair are mutually exclusive in fresh discovery, but a conversation can
  // retain its older find schema after command execution is switched on. Keep that stale name
  // dispatchable even though new tools/list responses correctly prefer exec_command.
  it('removes find from fresh discovery after command execution is switched on while stale calls remain valid', async () => {
    ctx.caps = withCaps({ search: true, read: true, browse: true });
    expect(toolNames(await core('tools/list'))).toContain('find');

    ctx.readOnly = false;
    ctx.caps = withCaps({ search: true, read: true, browse: true, command: true });
    const names = toolNames(await core('tools/list'));
    expect(names).not.toContain('find');
    expect(names).toContain('exec_command');
    const staleFind = await core('tools/call', { name: 'find', arguments: { query: 'helper', path: '/workspace' } });
    expect(staleFind.body.error).toBeUndefined();
  });

  it('adds find to fresh discovery when command execution is switched off', async () => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ search: true, read: true, command: true });
    expect(toolNames(await core('tools/list'))).not.toContain('find');

    ctx.caps = withCaps({ search: true, read: true, command: false });
    expect(toolNames(await core('tools/list'))).toContain('find');
  });

  it('always offers read, because that is what the app is for', async () => {
    ctx.caps = withCaps({ browse: false, search: false, read: false, metadata: false });
    // Capability-gated file access disappears. The connector's identity/context helpers remain,
    // and local debug builds retain their explicitly gated LAN peer primitive.
    const names = toolNames(await core('tools/list'));
    expect(names).not.toContain('read');
    expect(names).toEqual(expect.arrayContaining(['exec', 'work_context', 'lan']));
  });
});

describe('desktop capabilities', () => {
  it('advertises nothing until a desktop permission is turned on', async () => {
    ctx.readOnly = false;
    expect(toolNames(await desktop('tools/list'))).toEqual([]);
  });

  it('offers looking at the screen without offering control of it', async () => {
    ctx.caps = withCaps({ screen: true });
    const names = toolNames(await desktop('tools/list'));
    expect(names).toEqual(IS_WINDOWS ? [...WINDOWS_COMPUTER_READ_METHODS, 'exec'].sort() : ['exec', 'observe']);
  });

  it.skipIf(!IS_WINDOWS)('keeps list_windows and get_window_state coherent while a stale schema drains', async () => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ screen: true });
    const initial = toolNames(await core('tools/list'));
    expect(initial).toContain('list_windows');
    expect(initial).toContain('get_window_state');

    // This is the live Eve repro boundary: ChatGPT may still advertise both names while a
    // settings change is waiting for provider refresh. Desired publication drops both together,
    // but runtime compatibility must keep both handlers until the process boundary.
    ctx.caps = withCaps({ screen: false });
    const desired = publishedToolNames('core');
    expect(desired).not.toContain('list_windows');
    expect(desired).not.toContain('get_window_state');
    const refreshed = toolNames(await core('tools/list'));
    expect(refreshed).not.toContain('list_windows');
    expect(refreshed).not.toContain('get_window_state');

    for (const [name, arguments_] of [
      ['list_windows', {}],
      ['get_window_state', { window: { app: 'fixture.exe', id: 1 } }],
    ] as const) {
      const stale = await core('tools/call', { name, arguments: arguments_ });
      expect(stale.body.error, name).toBeUndefined();
      expect(stale.body.result?.isError, name).toBe(true);
      expect(textOf(stale), name).toContain('TOOL_DISABLED');
    }

    await endpoint.stop();
    endpoint = await startMcpServer(() => ctx);
    expect(publishedToolNames('core')).not.toContain('get_window_state');
    const afterReconnect = await core('tools/call', {
      name: 'get_window_state',
      arguments: { window: { app: 'fixture.exe', id: 1 } },
    });
    expect(afterReconnect.body.error).toBeUndefined();
    expect(textOf(afterReconnect)).toContain('TOOL_DISABLED');
  });

  // Seeing the screen changes nothing, so it survives read-only mode; driving the
  // mouse and keyboard can do anything the user can, so it must not.
  it('keeps seeing but not touching in read-only mode', async () => {
    // Exercise the read-only capability split on a platform with a native Desktop backend rather
    // than making the result depend on the CI host.
    const config = { ...defaultConfig('win32'), capabilities: withCaps({ screen: true, control: true }) };

    ctx.readOnly = true;
    ctx.caps = effectiveCapabilities({ ...config, readOnly: true }, 'win32');
    expect(ctx.caps.screen).toBe(true);
    expect(ctx.caps.control).toBe(false);
    expect(toolNames(await desktop('tools/list'))).toEqual(IS_WINDOWS ? [...WINDOWS_COMPUTER_READ_METHODS, 'exec'].sort() : ['exec', 'observe']);

    ctx.readOnly = false;
    ctx.caps = effectiveCapabilities({ ...config, readOnly: false }, 'win32');
    expect(toolNames(await desktop('tools/list'))).toContain(IS_WINDOWS ? 'click' : 'computer');
  });

  it('offers clipboard access alone and refuses operations whose permission is revoked', async () => {
    ctx.readOnly = false;
    // Publish the schema once, then exercise live revocation on the same endpoint.
    ctx.caps = withCaps({ screen: true, control: true, clipboardRead: true, clipboardWrite: true });
    await desktop('tools/list');
    ctx.caps = withCaps({ control: false, clipboardRead: true, clipboardWrite: false });

    const clicked = await desktop('tools/call', {
      name: IS_WINDOWS ? 'click' : 'computer',
      arguments: IS_WINDOWS ? { window: { app: 'fixture.exe', id: 1 }, x: 5, y: 5 } : { actions: [{ type: 'click', x: 5, y: 5 }] }
    });
    expect(clicked.body.result?.isError).toBe(true);
    expect(textOf(clicked)).toContain(IS_WINDOWS ? 'TOOL_DISABLED' : 'mouse and keyboard control is disabled');

    const written = await desktop('tools/call', {
      name: IS_WINDOWS ? 'write_clipboard' : 'computer',
      arguments: IS_WINDOWS ? { text: 'nope' } : { actions: [{ type: 'write_clipboard', text: 'nope' }] }
    });
    expect(written.body.result?.isError).toBe(true);
    expect(textOf(written)).toContain(IS_WINDOWS ? 'TOOL_DISABLED' : 'Replace clipboard text permission');
  });

  it('publishes only the clipboard read tool and composition with clipboard-read permission alone', async () => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ clipboardRead: true });
    expect(toolNames(await desktop('tools/list'))).toEqual(IS_WINDOWS ? ['exec', 'read_clipboard'] : ['computer', 'exec']);
  });

  it('marks observing read-only and control destructive', async () => {
    ctx.caps = withCaps({ screen: true, control: true });
    ctx.readOnly = false;
    const tools = toolList(await desktop('tools/list'));
    const observe = tools.find((t) => t.name === (IS_WINDOWS ? 'get_window_state' : 'observe'));
    const computer = tools.find((t) => t.name === (IS_WINDOWS ? 'click' : 'computer'));
    expect(observe?.annotations?.readOnlyHint).toBe(true);
    expect(computer?.annotations?.readOnlyHint).toBe(false);
    expect(computer?.annotations?.destructiveHint).toBe(true);
  });

  it.skipIf(!IS_WINDOWS)('publishes Window2 schemas with exact window ownership and bounded wheel deltas', async () => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ screen: true, control: true });
    const tools = toolList(await desktop('tools/list'));
    const click = tools.find(t => t.name === 'click')!.inputSchema;
    expect(click.properties.window.required).toEqual(['app', 'id']);
    expect(click.properties.element_index.type).toBe('integer');
    expect(click.properties.screenshotId.type).toBe('string');
    expect(click.properties.mouse_button.enum).toEqual(['left', 'right', 'middle', 'l', 'r', 'm']);
    const scroll = tools.find(t => t.name === 'scroll')!.inputSchema;
    expect(scroll.properties.scrollY.minimum).toBe(-1_200_000);
    expect(scroll.properties.scrollY.maximum).toBe(1_200_000);
    for (const method of WINDOWS_COMPUTER_METHODS) {
      expect(toolNames(await core('tools/list')), method).toContain(method);
    }
    expect(failed(await core('tools/call', { name: 'click', arguments: {} }))).toBe(true);
    for (const name of ['observe', 'computer']) {
      expect(failed(await desktop('tools/call', { name, arguments: {} })), name).toBe(true);
    }
  });

  it.skipIf(!IS_WINDOWS)('rejects invalid Window2 input over HTTP before native observation or input', async () => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ screen: true, control: true });
    const window = { app: 'fixture.exe', id: 1 };
    for (const [name, args] of [
      ['click', { window: { id: 1 }, x: 1, y: 1 }],
      ['click', { window, element_index: -1 }],
      ['click', { window, mouse_button: 'invalid', x: 1, y: 1 }],
      ['scroll', { window, x: 1, y: 1, scrollX: 0, scrollY: 1_200_001 }],
      ['get_window_state', { window, include_screenshot: false, include_text: false }]
    ] as const) {
      const reply = await desktop('tools/call', { name, arguments: args });
      expect(failed(reply), `${name}: ${textOf(reply)}`).toBe(true);
      expect(textOf(reply)).not.toContain('WINDOW_NOT_FOUND');
    }
    const paste = await desktop('tools/call', { name: 'type_text', arguments: { window, text: 'first\nsecond' } });
    expect(failed(paste)).toBe(true);
    expect(textOf(paste)).toContain('Replace clipboard text permission');
    ctx.caps = withCaps({ control: true });
    const revoked = await desktop('tools/call', { name: 'get_window_state', arguments: { window } });
    expect(failed(revoked)).toBe(true);
    expect(textOf(revoked)).toContain('TOOL_DISABLED');
  });

  it.skipIf(process.platform !== 'darwin')('carries the clipboard actions in the computer schema rather than as tools of their own', async () => {
    ctx.caps = withCaps({ screen: true, control: true, clipboardRead: true, clipboardWrite: true });
    ctx.readOnly = false;
    const schema = JSON.stringify(toolList(await desktop('tools/list')).find((t) => t.name === 'computer'));
    expect(schema).toContain('read_clipboard');
    expect(schema).toContain('write_clipboard');
    expect(schema).toContain('command+v on macOS');
    expect(schema).toContain('ctrl+v on Windows/Linux');
  });

  it.skipIf(process.platform !== 'darwin')('rejects a malformed action before it reaches the desktop', async () => {
    ctx.caps = withCaps({ screen: true, control: true });
    ctx.readOnly = false;
    // No coordinates, so there is nothing to click; this must fail as a tool error
    // rather than being passed on to the helper.
    const reply = await desktop('tools/call', {
      name: 'computer',
      arguments: { actions: [{ type: 'click' }] }
    });
    expect(failed(reply)).toBe(true);
  });

  it.skipIf(process.platform !== 'darwin')('rejects unknown fields inside a desktop action instead of silently dropping them', async () => {
    ctx.caps = withCaps({ control: true });
    ctx.readOnly = false;
    const reply = await desktop('tools/call', {
      name: 'computer',
      arguments: { actions: [{ type: 'wait', ms: 0, typo_that_must_not_be_ignored: true }] }
    });
    expect(failed(reply)).toBe(true);
  });

  it.skipIf(process.platform !== 'darwin')('rejects capture options that would otherwise be silently ignored', async () => {
    ctx.caps = withCaps({ control: true, screen: true });
    ctx.readOnly = false;
    const withoutCapture = await desktop('tools/call', {
      name: 'computer',
      arguments: { actions: [{ type: 'wait', ms: 0 }], captureWindow: 123 }
    });
    expect(failed(withoutCapture)).toBe(true);

    const conflictingTargets = await desktop('tools/call', {
      name: 'computer',
      arguments: {
        actions: [{ type: 'wait', ms: 0 }],
        captureAfter: true,
        captureWindow: 123,
        captureFull: true
      }
    });
    expect(failed(conflictingTargets)).toBe(true);
  });

  it.skipIf(process.platform !== 'darwin')('validates compact computer postconditions and keeps screen permission live', async () => {
    ctx.caps = withCaps({ control: true, screen: true });
    ctx.readOnly = false;
    const malformed = await desktop('tools/call', {
      name: 'computer',
      arguments: { actions: [{ type: 'wait', ms: 0 }], verify: { until: 'foreground' } }
    });
    expect(failed(malformed)).toBe(true);

    ctx.caps = withCaps({ control: true, screen: false });
    const disabled = await desktop('tools/call', {
      name: 'computer',
      arguments: {
        actions: [{ type: 'wait', ms: 0 }],
        verify: { until: 'foreground', window: 123, timeout_ms: 0 }
      }
    });
    expect(failed(disabled)).toBe(true);
    expect(textOf(disabled)).toContain('See the screen');
  });

  it.skipIf(process.platform !== 'darwin')('rejects observe options whose selected view would silently ignore them', async () => {
    ctx.caps = withCaps({ screen: true });
    const strayTimeout = await desktop('tools/call', {
      name: 'observe',
      arguments: { timeout_ms: 100 }
    });
    expect(failed(strayTimeout)).toBe(true);

    const unusedMatch = await desktop('tools/call', {
      name: 'observe',
      arguments: { what: 'active', match: 'Notepad' }
    });
    expect(failed(unusedMatch)).toBe(true);

    const impossibleShot = await desktop('tools/call', {
      name: 'observe',
      arguments: { what: 'ui', screenshot: true }
    });
    expect(failed(impossibleShot)).toBe(true);
  });
});

describe('tool annotations', () => {
  it('keeps connector annotations off copied Codex ToolSpecs', async () => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ read: true, create: true, edit: true, move: true, deleteFile: true, command: true });
    const tools = toolList(await core('tools/list'));
    for (const name of ['view_image', 'apply_patch', 'exec_command', 'write_stdin']) {
      expect(tools.find((tool) => tool.name === name)?.annotations, name).toBeUndefined();
    }
  });

  it('retains annotations on connector-native tools', async () => {
    ctx.sessionTools = true;
    ctx.readOnly = false;
    ctx.caps = withCaps({ read: true, create: true, edit: true });
    const listed = toolList(await core('tools/list'));
    const read = listed.find((tool) => tool.name === 'read');
    const expensesRead = listed.find((tool) => tool.name === 'expenses_read');
    const expenses = listed.find((tool) => tool.name === 'expenses');
    const session = listed.find((tool) => tool.name === 'session');
    const chatReviewComplete = listed.find((tool) => tool.name === 'chat_review_complete');
    expect(read?.annotations?.readOnlyHint).toBe(true);
    expect(read?.annotations?.destructiveHint).toBe(false);
    expect(expensesRead?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    });
    expect(expenses?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    });
    // Both session actions are inspection only. Marking this as a write tool makes clients
    // apply confirmation/write semantics to searching and reading local recordings.
    expect(session?.annotations?.readOnlyHint).toBe(true);
    expect(session?.annotations?.destructiveHint).toBe(false);
    expect(chatReviewComplete?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    });
  });
});

describe('sandbox enforcement through the tool layer', () => {
  const escapes = [
    '/workspace/../private/passwords.txt',
    '/workspace/../../private/passwords.txt',
    '\\workspace\\..\\private\\passwords.txt',
    'C:\\Windows\\System32\\drivers\\etc\\hosts',
    '/private/passwords.txt',
    '/workspace/notes.txt:stream'
  ];

  it('refuses every escape attempt on read', async () => {
    for (const attempt of escapes) {
      const reply = await core('tools/call', { name: 'read', arguments: { paths: [attempt] } });
      const text = textOf(reply);
      // One bad path is a per-path failure rather than a failed call, so the assertion is
      // that the content never arrives — not that the call errored.
      expect(text, attempt).toContain('ERROR');
      expect(text, attempt).not.toContain('hunter2');
    }
  });

  it('uses Workspace roots from the live context on the next browser-style request', async () => {
    const later = path.join(base, 'shared-later');
    await writeTree(later, { 'after-connect.txt': 'visible after approval\n' });
    ctx.roots = [];

    const before = await core('tools/call', {
      name: 'read',
      arguments: { paths: [path.join(later, 'after-connect.txt')] }
    });
    expect(textOf(before)).toContain('ERROR');
    expect(textOf(before)).not.toContain('visible after approval');

    ctx.roots = [{ name: 'later', path: later }];
    const added = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/later/after-connect.txt'] }
    });
    expect(failed(added), textOf(added)).toBe(false);
    expect(textOf(added)).toContain('visible after approval');

    ctx.roots = [];
    const removed = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/later/after-connect.txt'] }
    });
    expect(textOf(removed)).toContain('ERROR');
    expect(textOf(removed)).not.toContain('visible after approval');
  });

  it('keeps the packaged manual readable without approved roots while its namespace stays read-only', async () => {
    ctx.roots = [];
    ctx.readOnly = false;
    ctx.caps = withCaps({ read: true, create: true });

    const listed = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/paradigmeve-manual'] }
    });
    expect(failed(listed), textOf(listed)).toBe(false);
    expect(textOf(listed)).toContain('README.md');
    expect(textOf(listed)).not.toMatch(/\.obsidian|workspace\.json/i);

    const readme = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/paradigmeve-manual/README.md'] }
    });
    expect(failed(readme), textOf(readme)).toBe(false);
    expect(textOf(readme)).toContain('Current development source/manual line');

    const glob = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/paradigmeve-manual/README*.md'], start_line: 1, end_line: 2 }
    });
    expect(failed(glob), textOf(glob)).toBe(false);
    expect(textOf(glob)).toContain('/paradigmeve-manual/README.md');

    for (const bad of [
      '/paradigmeve-manual/../package.json',
      '/paradigmeve-manual/.obsidian/workspace.json',
      '/paradigmeve-manual/**/*.md'
    ]) {
      const reply = await core('tools/call', { name: 'read', arguments: { paths: [bad] } });
      expect(failed(reply) || textOf(reply).includes('ERROR'), `${bad}: ${textOf(reply)}`).toBe(true);
    }

    const write = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: addPatch('/paradigmeve-manual/SHOULD-NOT-EXIST.md', ['no']) }
    });
    expect(failed(write), textOf(write)).toBe(true);
  });

  it('reads the shipped EVE-Al suite at /paradigmeve-eveal and never writes there', async () => {
    ctx.roots = [];
    ctx.readOnly = false;
    ctx.caps = withCaps({ read: true, browse: true, create: true, edit: true });

    const quick = await core('tools/call', { name: 'read', arguments: { paths: ['/paradigmeve-eveal/EVEAL.md'] } });
    expect(failed(quick), textOf(quick)).toBe(false);
    expect(textOf(quick)).toContain('EVE-Al Quick reveal');

    const nested = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/paradigmeve-eveal/fixtures/probe-kit', '/paradigmeve-eveal/corpus/larkspur/*.md'] }
    });
    expect(failed(nested), textOf(nested)).toBe(false);
    expect(textOf(nested)).toContain('TASK.md');
    expect(textOf(nested)).toContain('/paradigmeve-eveal/corpus/larkspur/README.md');

    for (const bad of ['/paradigmeve-eveal/../package.json', '/paradigmeve-eveal/reviewer/keys']) {
      const reply = await core('tools/call', { name: 'read', arguments: { paths: [bad] } });
      expect(failed(reply) || textOf(reply).includes('ERROR'), `${bad}: ${textOf(reply)}`).toBe(true);
    }

    const write = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: addPatch('/paradigmeve-eveal/SHOULD-NOT-EXIST.md', ['no']) }
    });
    expect(failed(write), textOf(write)).toBe(true);
  });

  it('accepts a native filesystem path when it is inside an approved root', async () => {
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: [path.join(approved, 'notes.txt')] }
    });
    expect(reply.body.result?.isError).not.toBe(true);
    expect(textOf(reply)).toContain('note line 1');
    expect(textOf(reply)).toContain('/workspace/notes.txt');
    expect(textOf(reply)).not.toContain(approved);
  });

  it('accepts native filesystem globs through read', async () => {
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: [path.join(approved, 'src', '**', '*.ts')] }
    });
    expect(reply.body.result?.isError, textOf(reply)).not.toBe(true);
    expect(textOf(reply)).toContain('/workspace/src/app.ts');
    expect(textOf(reply)).toContain('/workspace/src/lib/util.ts');
    expect(textOf(reply)).not.toContain(approved);
  });

  it('accepts a native filesystem search scope through find', async () => {
    ctx.caps = withCaps({ search: true });
    const reply = await core('tools/call', {
      name: 'find',
      arguments: { query: 'helper', mode: 'content', path: path.join(approved, 'src') }
    });
    expect(reply.body.result?.isError, textOf(reply)).not.toBe(true);
    expect(textOf(reply)).toContain('/workspace/src/lib/util.ts');
    expect(textOf(reply)).not.toContain(approved);
  });

  it('accepts a native filesystem image path through view_image', async () => {
    ctx.caps = withCaps({ read: true });
    const reply = await core('tools/call', {
      name: 'view_image',
      arguments: { path: path.join(approved, 'pixel.png') }
    });
    expect(reply.body.result?.isError).not.toBe(true);
    const content = reply.body.result?.content as Array<Record<string, unknown>>;
    expect(content.find((item) => item.type === 'image')?.mimeType).toBe('image/png');
  });

  it('refuses escape attempts on find', async () => {
    ctx.caps = withCaps({ search: true });
    const reply = await core('tools/call', {
      name: 'find',
      arguments: { query: 'hunter2', mode: 'content', path: '/workspace/../private' }
    });
    expect(reply.body.result?.isError).toBe(true);
    expect(textOf(reply)).not.toContain('hunter2\n');
  });

  it('refuses to write outside a root even with writes enabled', async () => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ create: true });
    const reply = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: addPatch('/workspace/../private/planted.txt', ['x']) }
    });
    expect(reply.body.result?.isError).toBe(true);
    await expect(fs.stat(path.join(outside, 'planted.txt'))).rejects.toThrow();
  });

  it('refuses a relative patch path that climbs out of its base', async () => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ create: true });
    // apply_patch used to join the base onto the path and `posix.normalize` the result
    // before the sandbox ever saw it, which erased the `..` that checkSegment exists to
    // refuse: `/workspace/../private/planted.txt` became a clean `/private/planted.txt`
    // and arrived looking like a path that had always been absolute. Patch paths now get
    // the same treatment as a path handed to read or exec.
    const reply = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: addPatch('../private/planted.txt', ['x']) }
    });
    expect(reply.body.result?.isError).toBe(true);
    await expect(fs.stat(path.join(outside, 'planted.txt'))).rejects.toThrow();
  });

  it('does not advertise the retired apply_patch cwd argument', async () => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ create: true });
    const tool = toolList(await core('tools/list')).find((entry) => entry.name === 'apply_patch')!;
    expect(Object.keys(tool.inputSchema.properties)).toEqual(['patch']);
    expect(tool.inputSchema.required).toEqual(['patch']);
    expect(tool.inputSchema.additionalProperties).toBe(false);
  });

  it('does not let a retired cwd field silently rebase relative patch paths', async () => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ create: true });
    await fs.mkdir(path.join(approved, 'nested'), { recursive: true });
    const reply = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: addPatch('../escaped.txt', ['x']), cwd: '/workspace/nested' }
    });
    expect(reply.body.result?.isError).toBe(true);
    await expect(fs.stat(path.join(approved, 'escaped.txt'))).rejects.toThrow();
  });

  it('still applies an ordinary relative patch path against its base', async () => {
    // The refusals above must not have been bought by breaking shorthand itself.
    ctx.readOnly = false;
    ctx.caps = withCaps({ create: true });
    const reply = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: addPatch('relative-landed.txt', ['x']) }
    });
    expect(reply.body.result?.isError).toBeFalsy();
    expect(await fs.readFile(path.join(approved, 'relative-landed.txt'), 'utf8')).toContain('x');
  });

  it('never reveals a real Windows path', async () => {
    const reply = await core('tools/call', { name: 'read', arguments: { paths: ['/workspace'] } });
    const text = textOf(reply);
    expect(text).toContain('/workspace');
    expect(text).not.toContain(approved);
  });

  it('tells the model the approved roots and the current mode without spending a tool call', async () => {
    // list_roots is gone: the roots are one line of server instructions now, because a
    // round trip every conversation paid before it could do anything was pure overhead.
    const reply = await core('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' }
    });
    const instructions: string = reply.body.result.instructions ?? '';
    expect(instructions).toContain('/workspace');
    expect(instructions).toContain('local tools are read-only');
  });

  /**
   * Every worked example the model is shown must name a root that exists, and no error may send
   * it after a tool that does not. Both cost a refused call and a retry, and neither is visible
   * from inside the app.
   */
  it('names only live roots and live tools in what the model is shown', async () => {
    const read = toolList(await core('tools/list')).find((tool) => tool.name === 'read')!;
    const paths = String(read.inputSchema.properties.paths.description);
    expect(paths).toContain('/workspace');
    // `/project` is nobody's root; it was a hardcoded example the model could not act on.
    expect(paths).not.toContain('/project');

    // Nor may anything be invented *after* the root. `/workspace/src/main.ts` named a live
    // root and was still a worked example the model could not act on, and a worse one than
    // `/project`: a project-shaped suffix reads as a promise that the root is the project.
    // An approved root is routinely a parent holding several, and reading it the other way
    // is what produced `/<root>/AGENTS.md` for a file one folder deeper — the most repeated
    // read failure in the recorded corpus. What replaces it is the relationship, not another
    // path, so there is nothing left here that can go stale.
    expect(paths).not.toMatch(/\/workspace\/\S+\.\w+/);
    expect(paths).toContain('parent of the project');
    expect(paths).toContain('workdir');

    // list_roots is retired, so no refusal may tell the model to call it. A native path outside
    // every root is the refusal that used to, and it must still name the roots that do exist.
    const refusal = textOf(
      await core('tools/call', { name: 'read', arguments: { paths: [path.join(os.tmpdir(), 'nope.txt')] } })
    );
    expect(refusal).toContain('Approved roots');
    expect(refusal).not.toContain('list_roots');
  });
});

describe('bounded output', () => {
  it('expands a leading relative glob inside the proven chat workspace', async () => {
    const requestId = 'wfr_relative_glob';
    const conversationId = 'conv-relative-glob';
    expect(
      observeRequestCorrelation({
        requestId,
        conversationId,
        sessionId: 'session-relative-glob',
        messageId: 'message-relative-glob',
        tool: 'read',
        observedAt: Date.now()
      })
    ).toBe('stored');
    setWorkspaceFor(`chat:${conversationId}`, {
      virtual: '/workspace/src',
      real: path.join(approved, 'src')
    });

    const reply = await modern(
      'tools/call',
      { name: 'read', arguments: { paths: ['**/*.ts'], start_line: 1, end_line: 1 } },
      { 'x-request-id': `${requestId}/att1` }
    );
    expect(failed(reply)).toBe(false);
    expect(textOf(reply)).toContain('/workspace/src/app.ts');
    expect(textOf(reply)).toContain('/workspace/src/lib/util.ts');
  });

  it('returns only the requested line range', async () => {
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/notes.txt'], start_line: 3, end_line: 5 }
    });
    const text = textOf(reply);
    expect(text).toContain('note line 3');
    expect(text).toContain('note line 5');
    expect(text).not.toContain('note line 6');
    expect(text).toContain('lines 3-5');
    // The total is unknown after a ranged read, so the model gets a resume point
    // instead of a misleading "of ?".
    expect(text).not.toContain('of ?');
    expect(text).toContain('continue from line 6');
  });

  it('honours a line range across every file it read, and says that it did', async () => {
    // The advertised contract has to match the runtime one, or the model learns the rule
    // from a failed call instead of from the tool list.
    const readTool = toolList(await core('tools/list')).find((tool) => tool.name === 'read')!;
    expect(String(readTool.description)).toMatch(/apply to every file the call resolves to/i);
    expect(String(readTool.description)).toContain('path:12-40');
    expect(String(readTool.inputSchema.properties.start_line.description)).toMatch(/every file/i);
    expect(String(readTool.inputSchema.properties.end_line.description)).toMatch(/every file/i);

    // Refusing this was the single largest source of rejected calls in the recorded
    // sessions, and every one of them was a caller that had already said what it wanted.
    // The original objection was to dropping the range *silently* — so it is applied and
    // announced. What must never come back is a reply that looks like a whole-file read.
    const many = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/notes.txt', '/workspace/src/app.ts'], start_line: 10, end_line: 12 }
    });
    expect(failed(many)).toBe(false);
    const text = textOf(many);
    expect(text).toContain('note line 10');
    expect(text).toContain('note line 12');
    expect(text).not.toContain('note line 9');
    expect(text).not.toContain('note line 13');
    // Announced in the body, and restated by the header of every section.
    expect(text).toMatch(/applied to each of the 2 files/i);
    expect(text).toMatch(/\/workspace\/notes\.txt — lines 10-12/);
    // The property the original refusal existed to protect: a file with nothing in that
    // range says so outright, so a short file can never read as a complete one.
    expect(text).toMatch(/\/workspace\/src\/app\.ts — no lines in that range/);

    // A glob is the usual way one path turns into several, so it must behave identically.
    const glob = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/src/**/*.ts'], start_line: 1, end_line: 1 }
    });
    expect(failed(glob)).toBe(false);
    expect(textOf(glob)).toMatch(/lines 1-1/);

    // One path is still one path: nothing is announced when there was nothing to spread.
    const single = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/notes.txt'], start_line: 10, end_line: 12 }
    });
    expect(textOf(single)).not.toMatch(/applied to each/i);
    expect(textOf(single)).toContain('note line 10');
  });

  it('reports the total when the whole file was read', async () => {
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/src/app.ts'] }
    });
    const text = textOf(reply);
    expect(text).toContain('lines 1-1 of 1');
    expect(text).not.toContain('continue from line');
  });

  it('returns a whole small file when it fits inside the default read budget', async () => {
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/notes.txt'] }
    });
    const text = textOf(reply);
    expect(text).toContain('lines 1-50 of 50');
    expect(text).toContain('note line 1');
    expect(text).toContain('note line 50');
    expect(text).not.toContain('truncated');
    expect(text).not.toContain('continue from line');
  });

  it('reads a typical 1,500-line source file whole by default and tells the model not to pre-paginate', async () => {
    const lines = Array.from({ length: 1_500 }, (_, index) =>
      `${String(index + 1).padStart(4, '0')} export const measuredDefaultReadLine = '${'x'.repeat(64)}';`
    );
    await fs.writeFile(path.join(approved, 'long-default-read.ts'), `${lines.join('\n')}\n`, 'utf8');

    const readTool = toolList(await core('tools/list')).find((tool) => tool.name === 'read')!;
    expect(String(readTool.description)).toMatch(/1,500-line source file/i);
    expect(String(readTool.description)).toMatch(/do not pre-paginate/i);

    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/long-default-read.ts'] }
    });
    const text = textOf(reply);
    expect(failed(reply), text).toBe(false);
    expect(text).toContain('lines 1-1500 of 1500');
    expect(text).toContain('1500 export const measuredDefaultReadLine');
    expect(text).not.toContain('continue from line');
  });

  /*
   * The line count is the header's answer to "how long is this file", and a range is exactly when
   * that matters: 3 lines with no denominator cannot be told apart from a whole file. The read
   * counts on past the range to fill it in.
   */
  it('states the file total on a ranged read, so a slice cannot read as the whole file', async () => {
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/notes.txt'], start_line: 3, end_line: 5 }
    });
    const text = textOf(reply);
    expect(text).toContain('lines 3-5 of 50');
    expect(text).toContain('more lines follow — continue from line 6');
  });

  it('lists a folder one level deep, marking what each entry is', async () => {
    // A folder read is one level and nothing more. Dependency folders are shown here —
    // hiding a directory the user can see in Explorer would be a lie — but nothing
    // descends into them, which is where the cost would actually have been.
    const reply = await core('tools/call', { name: 'read', arguments: { paths: ['/workspace'] } });
    const text = textOf(reply);
    expect(text).toContain('one level');
    expect(text).toContain('d src');
    expect(text).toContain('f notes.txt');
    expect(text).not.toContain('noise.js');
    expect(text).not.toContain('app.ts');
  });

  it('validates tool arguments instead of trusting them', async () => {
    const reply = await core('tools/call', { name: 'read', arguments: { paths: [12345] } });
    expect(failed(reply)).toBe(true);
  });

  it('honours max_bytes instead of rejecting or silently ignoring the advertised read budget', async () => {
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/notes.txt'], max_bytes: 60 }
    });
    expect(failed(reply)).toBe(false);
    expect(textOf(reply)).toContain('continue from line');
    expect(textOf(reply)).not.toContain('note line 50');
  });

  it('rejects a whitespace-only find query instead of walking the workspace for everything', async () => {
    ctx.caps = withCaps({ search: true });
    const reply = await core('tools/call', {
      name: 'find',
      arguments: { query: '   ', mode: 'content' }
    });
    expect(failed(reply)).toBe(true);
  });

  it('fails an exact oversized content search instead of recording an unsearched file as a successful no-match', async () => {
    ctx.caps = withCaps({ search: true });
    const oversized = path.join(approved, 'oversized-search.log');
    const handle = await fs.open(oversized, 'w');
    try {
      await handle.truncate(2 * 1024 * 1024 + 1);
    } finally {
      await handle.close();
    }
    try {
      const reply = await core('tools/call', {
        name: 'find',
        arguments: { query: 'needle', mode: 'content', path: '/workspace/oversized-search.log' }
      });
      expect(failed(reply)).toBe(true);
      expect(textOf(reply)).toContain('File was not searched');
      expect(textOf(reply)).not.toContain('No matches');
    } finally {
      await fs.rm(oversized, { force: true });
    }
  });

  it('rejects find options that the selected mode would silently ignore', async () => {
    ctx.caps = withCaps({ search: true });
    const reply = await core('tools/call', {
      name: 'find',
      arguments: { query: 'notes', mode: 'name', regex: true }
    });
    expect(failed(reply)).toBe(true);
  });

  it('reports a missing file plainly without losing the reads that worked', async () => {
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/src/app.ts', '/workspace/nope.txt', '/workspace/src/lib/util.ts'] }
    });
    const text = textOf(reply);
    expect(text).toContain('export const name = "app";');
    expect(text).toContain('/workspace/nope.txt — ERROR');
    expect(text).toMatch(/Not found/i);
    expect(text).toContain('export const helper = 1;');
  });

  it('lists the nearest folder that does exist under a missing path', async () => {
    // A file guessed one folder too high was the most repeated read failure in the recorded
    // sessions, and every one of them was followed by a listing call. The listing now rides
    // along with the refusal, from the deepest ancestor that resolved.
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/src/lib/nested/util.ts'] }
    });
    const text = textOf(reply);
    expect(failed(reply)).toBe(true);
    expect(text).toMatch(/Not found/i);
    expect(text).toContain('The nearest existing folder is /workspace/src/lib; it contains: f util.ts');
    const top = await core('tools/call', { name: 'read', arguments: { paths: ['/workspace/lib/util.ts'] } });
    expect(textOf(top)).toMatch(/The nearest existing folder is \/workspace; it contains: .*d src, .*f notes\.txt/);
  });

  it('reads a per-path line range spelled as path:start-end', async () => {
    // Four reads in the recorded sessions asked for several ranges of one file this way and
    // were refused for the colon; the spelling is now the range it was meant to be, and a
    // path without one keeps the call-wide start_line/end_line.
    const reply = await core('tools/call', {
      name: 'read',
      arguments: {
        paths: ['/workspace/notes.txt:3-4', '/workspace/notes.txt:48', '/workspace/src/app.ts'],
        start_line: 1,
        end_line: 1
      }
    });
    const text = textOf(reply);
    expect(failed(reply), text).toBe(false);
    expect(text).toContain('lines 3-4');
    expect(text).toContain('note line 3');
    expect(text).toContain('note line 4');
    expect(text).not.toMatch(/^5	note line 5$/m);
    expect(text).toContain('note line 48');
    expect(text).toContain('note line 50');
    expect(text).not.toContain('note line 47');
    expect(text).toContain('export const name = "app";');
    expect(text).not.toContain('applied to each of');
    const backwards = await core('tools/call', { name: 'read', arguments: { paths: ['/workspace/notes.txt:9-3'] } });
    expect(failed(backwards)).toBe(true);
  });

  it('fails when every explicit read target failed, while keeping partial multi-read useful', async () => {
    const allMissing = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/nope-a.txt', '/workspace/nope-b.txt'] }
    });
    expect(failed(allMissing)).toBe(true);
    expect(textOf(allMissing)).toContain('/workspace/nope-a.txt — ERROR');
    expect(textOf(allMissing)).toContain('/workspace/nope-b.txt — ERROR');

    const partial = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/src/app.ts', '/workspace/nope.txt'] }
    });
    expect(failed(partial)).toBe(false);
    expect(textOf(partial)).toContain('export const name = "app";');
    expect(textOf(partial)).toContain('/workspace/nope.txt — ERROR');
  });

  it('reads several files in one call', async () => {
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/src/app.ts', '/workspace/src/lib/util.ts'] }
    });
    expect(reply.body.result?.isError).toBeFalsy();
    expect(textOf(reply)).toContain('export const name = "app";');
    expect(textOf(reply)).toContain('export const helper = 1;');
  });

  it('bounds line-number expansion inside the advertised read payload budget', async () => {
    const target = path.join(approved, 'many-empty-lines.txt');
    await fs.writeFile(target, '\n'.repeat(90_000));
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/many-empty-lines.txt'], max_bytes: 64 * 1024 }
    });
    const text = textOf(reply);
    expect(failed(reply)).toBe(false);
    // Raw bytes are cheap here; decimal line-number prefixes are not. The old path enforced
    // max_bytes before numbering and could turn a 64 KiB slice into hundreds of KiB on the wire.
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThan(72 * 1024);
    expect(text).toContain('output cap reached');
  });

  it('renders an empty logical line instead of mistaking it for no line in the range', async () => {
    await fs.writeFile(path.join(approved, 'leading-empty-line.txt'), '\nsecond\n');
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/leading-empty-line.txt'], start_line: 1, end_line: 1 }
    });
    const text = textOf(reply);
    expect(failed(reply)).toBe(false);
    expect(text).toMatch(/\n1\t(?:\n|$)/);
    expect(text).toContain('lines 1-1 of 2');
  });

  it('reports an exhausted glob scan instead of claiming there were no matches', async () => {
    const broad = path.join(approved, 'glob-scan-cap');
    await fs.mkdir(broad, { recursive: true });
    try {
      // `walkFiles` is capped at 5,000 examined entries. Put the only matching file after that
      // boundary lexically so the old adapter dropped walk.truncated and lied with "no matches".
      for (let start = 0; start < 5_000; start += 200) {
        await Promise.all(
          Array.from({ length: Math.min(200, 5_000 - start) }, (_, offset) =>
            fs.writeFile(path.join(broad, `${String(start + offset).padStart(5, '0')}.txt`), '')
          )
        );
      }
      await fs.writeFile(path.join(broad, 'zzzzz.needle.ts'), 'export const needle = true;\n');

      const reply = await core('tools/call', {
        name: 'read',
        arguments: { paths: ['/workspace/glob-scan-cap/**/*.needle.ts'] }
      });
      const text = textOf(reply);
      expect(failed(reply)).toBe(false);
      expect(text).toContain('glob scan stopped after 5000 entries');
      expect(text).not.toContain(': no matches');
    } finally {
      await fs.rm(broad, { recursive: true, force: true });
    }
  }, 70_000);

  it('does not call an exactly-full glob result truncated until a 21st match actually exists', async () => {
    const folder = path.join(approved, 'exact-glob-cap');
    await fs.mkdir(folder, { recursive: true });
    for (let index = 0; index < 20; index++) {
      await fs.writeFile(path.join(folder, `match-${String(index).padStart(2, '0')}.ts`), `export const n = ${index};\n`);
    }

    const exact = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/exact-glob-cap/*.ts'] }
    });
    expect(failed(exact)).toBe(false);
    expect(textOf(exact)).not.toContain('more than 20 matches');

    await fs.writeFile(path.join(folder, 'match-20.ts'), 'export const n = 20;\n');
    const overflow = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/exact-glob-cap/*.ts'] }
    });
    expect(failed(overflow)).toBe(false);
    expect(textOf(overflow)).toContain('more than 20 matches');
  });

  it('expands a glob rather than making the model list the files itself', async () => {
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/src/**/*.ts'] }
    });
    const text = textOf(reply);
    expect(text).toContain('export const name = "app";');
    expect(text).toContain('export const helper = 1;');
  });

  it('says so when a glob matches nothing instead of failing the call', async () => {
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/**/*.nothing'] }
    });
    expect(reply.body.result?.isError).toBeFalsy();
    expect(textOf(reply)).toContain('no matches');
  });
});

describe('apply_patch', () => {
  beforeEach(() => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ create: true, edit: true, move: true, deleteFile: true });
  });

  it('resolves later hunks against files created earlier in the same patch', async () => {
    const reply = await core('tools/call', {
      name: 'apply_patch',
      arguments: {
        patch: [
          '*** Begin Patch',
          '*** Add File: /workspace/fresh-sequential.ts',
          '+const fresh = 1;',
          '*** Update File: /workspace/fresh-sequential.ts',
          '@@',
          '-const fresh = 1;',
          '+const fresh = 2;',
          '*** End Patch'
        ].join('\n')
      }
    });
    expect(reply.body.result?.isError, textOf(reply)).toBeFalsy();
    expect(await fs.readFile(path.join(approved, 'fresh-sequential.ts'), 'utf8')).toBe('const fresh = 2;\n');
  });

  it('adds, updates, moves and deletes through one tool', async () => {
    const added = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: addPatch('/workspace/scratch.txt', ['first', 'second']) }
    });
    expect(added.body.result?.isError).toBeFalsy();
    expect(textOf(added)).toContain('A /workspace/scratch.txt');

    const edited = await core('tools/call', {
      name: 'apply_patch',
      arguments: {
        patch: ['*** Begin Patch', '*** Update File: /workspace/scratch.txt', '@@', '-second', '+SECOND', '*** End Patch'].join('\n')
      }
    });
    expect(edited.body.result?.isError).toBeFalsy();
    expect(await fs.readFile(path.join(approved, 'scratch.txt'), 'utf8')).toContain('SECOND');

    const moved = await core('tools/call', {
      name: 'apply_patch',
      arguments: {
        patch: [
          '*** Begin Patch',
          '*** Update File: /workspace/scratch.txt',
          '*** Move to: /workspace/moved.txt',
          '@@',
          ' SECOND',
          '*** End Patch'
        ].join('\n')
      }
    });
    expect(moved.body.result?.isError).toBeFalsy();
    await expect(fs.stat(path.join(approved, 'scratch.txt'))).rejects.toThrow();

    const deleted = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: ['*** Begin Patch', '*** Delete File: /workspace/moved.txt', '*** End Patch'].join('\n') }
    });
    expect(deleted.body.result?.isError).toBeFalsy();
    await expect(fs.stat(path.join(approved, 'moved.txt'))).rejects.toThrow();
  });

  // Current Codex rejects an entirely empty Update hunk, so a pure rename carries one
  // context-only line. That line changes no content and must not quietly require Edit.
  it('renames without Edit, and still refuses to rewrite content', async () => {
    const source = path.join(approved, 'rename-me.txt');
    const occupied = path.join(approved, 'rename-occupied.txt');
    // A move-only permission must preserve bytes. The default Codex update mode normalizes
    // CRLF to LF, so this catches an implementation that performs a text rewrite just to rename.
    await fs.writeFile(source, 'keep this\r\n', 'utf8');
    await fs.writeFile(occupied, `do not replace${String.fromCharCode(10)}`, 'utf8');
    ctx.caps = withCaps({ move: true, edit: false });

    const overwrite = await core('tools/call', {
      name: 'apply_patch',
      arguments: {
        patch: [
          '*** Begin Patch',
          '*** Update File: /workspace/rename-me.txt',
          '*** Move to: /workspace/rename-occupied.txt',
          '@@',
          ' keep this',
          '*** End Patch'
        ].join(String.fromCharCode(10))
      }
    });
    expect(overwrite.body.result?.isError).toBe(true);
    expect(textOf(overwrite)).toContain('Edit files is disabled');
    expect(await fs.readFile(source, 'utf8')).toContain('keep this');
    expect(await fs.readFile(occupied, 'utf8')).toContain('do not replace');

    const moved = await core('tools/call', {
      name: 'apply_patch',
      arguments: {
        patch: [
          '*** Begin Patch',
          '*** Update File: /workspace/rename-me.txt',
          '*** Move to: /workspace/renamed.txt',
          '@@',
          ' keep this',
          '*** End Patch'
        ].join(String.fromCharCode(10))
      }
    });
    expect(moved.body.result?.isError, textOf(moved)).toBeFalsy();
    expect(await fs.readFile(path.join(approved, 'renamed.txt'), 'utf8')).toBe('keep this\r\n');

    const rewritten = await core('tools/call', {
      name: 'apply_patch',
      arguments: {
        patch: [
          '*** Begin Patch',
          '*** Update File: /workspace/renamed.txt',
          '*** Move to: /workspace/renamed-again.txt',
          '@@',
          '-keep this',
          '+changed',
          '*** End Patch'
        ].join(String.fromCharCode(10))
      }
    });
    expect(rewritten.body.result?.isError).toBe(true);
    expect(textOf(rewritten)).toContain('TOOL_DISABLED');
    expect(await fs.readFile(path.join(approved, 'renamed.txt'), 'utf8')).toBe('keep this\r\n');
  });

  it('rejects an empty move-only Update hunk, matching current Codex', async () => {
    const source = path.join(approved, 'empty-move-source.txt');
    const target = path.join(approved, 'empty-move-target.txt');
    await fs.writeFile(source, 'keep this\n', 'utf8');

    const reply = await core('tools/call', {
      name: 'apply_patch',
      arguments: {
        patch: [
          '*** Begin Patch',
          '*** Update File: /workspace/empty-move-source.txt',
          '*** Move to: /workspace/empty-move-target.txt',
          '*** End Patch'
        ].join('\n')
      }
    });

    expect(reply.body.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("Update file hunk for path '/workspace/empty-move-source.txt' is empty");
    expect(await fs.readFile(source, 'utf8')).toBe('keep this\n');
    await expect(fs.stat(target)).rejects.toThrow();
  });

  it('changes several files in one atomic patch', async () => {
    const a = path.join(approved, 'batch-a.txt');
    const b = path.join(approved, 'batch-b.txt');
    await fs.writeFile(a, 'alpha\n', 'utf8');
    await fs.writeFile(b, 'beta\n', 'utf8');

    const reply = await core('tools/call', {
      name: 'apply_patch',
      arguments: {
        patch: [
          '*** Begin Patch',
          '*** Update File: /workspace/batch-a.txt',
          '@@',
          '-alpha',
          '+ALPHA',
          '*** Update File: /workspace/batch-b.txt',
          '@@',
          '-beta',
          '+BETA',
          '*** End Patch'
        ].join('\n')
      }
    });
    expect(reply.body.result?.isError).toBeFalsy();
    expect(textOf(reply)).toContain('Success. Updated the following files:');
    expect(textOf(reply)).toContain('M /workspace/batch-a.txt');
    expect(textOf(reply)).toContain('M /workspace/batch-b.txt');
    expect(await fs.readFile(a, 'utf8')).toBe('ALPHA\n');
    expect(await fs.readFile(b, 'utf8')).toBe('BETA\n');
  });

  it.runIf(IS_WINDOWS)('rolls back earlier files when a later commit fails after verification', async () => {
    const a = path.join(approved, 'batch-runtime-fail-a.txt');
    const b = path.join(approved, 'batch-runtime-fail-b.txt');
    await fs.writeFile(a, 'alpha\n', 'utf8');
    await fs.writeFile(b, 'beta\n', 'utf8');
    // Read-only is ideal here: verification and patch matching can still read B, so the failure
    // occurs only at the second runtime write, after A has already committed in raw Codex.
    await fs.chmod(b, 0o444);
    try {
      const reply = await core('tools/call', {
        name: 'apply_patch',
        arguments: {
          patch: [
            '*** Begin Patch',
            '*** Update File: /workspace/batch-runtime-fail-a.txt',
            '@@',
            '-alpha',
            '+ALPHA',
            '*** Update File: /workspace/batch-runtime-fail-b.txt',
            '@@',
            '-beta',
            '+BETA',
            '*** End Patch'
          ].join('\n')
        }
      });
      expect(reply.body.result?.isError).toBe(true);
      expect(textOf(reply)).toContain('rolled back');
      expect(await fs.readFile(a, 'utf8')).toBe('alpha\n');
      expect(await fs.readFile(b, 'utf8')).toBe('beta\n');
    } finally {
      await fs.chmod(b, 0o666).catch(() => undefined);
    }
  });

  it('leaves every target untouched when one hunk in the patch does not apply', async () => {
    const a = path.join(approved, 'batch-fail-a.txt');
    const b = path.join(approved, 'batch-fail-b.txt');
    await fs.writeFile(a, 'alpha\n', 'utf8');
    await fs.writeFile(b, 'beta\n', 'utf8');

    const reply = await core('tools/call', {
      name: 'apply_patch',
      arguments: {
        patch: [
          '*** Begin Patch',
          '*** Update File: /workspace/batch-fail-a.txt',
          '@@',
          '-alpha',
          '+ALPHA',
          '*** Update File: /workspace/batch-fail-b.txt',
          '@@',
          '-missing',
          '+BETA',
          '*** End Patch'
        ].join('\n')
      }
    });
    expect(reply.body.result?.isError).toBe(true);
    expect(await fs.readFile(a, 'utf8')).toBe('alpha\n');
    expect(await fs.readFile(b, 'utf8')).toBe('beta\n');
  });

  it('matches Codex Add File semantics and overwrites an existing file', async () => {
    const reply = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: addPatch('/workspace/notes.txt', ['clobbered']) }
    });
    expect(reply.body.result?.isError, textOf(reply)).toBeFalsy();
    expect(await fs.readFile(path.join(approved, 'notes.txt'), 'utf8')).toBe('clobbered\n');
  });

  it('names the problem when the patch itself is malformed', async () => {
    const reply = await core('tools/call', {
      name: 'apply_patch',
      arguments: { patch: 'just some text' }
    });
    expect(reply.body.result?.isError).toBe(true);
    expect(textOf(reply)).toContain("invalid patch: The first line of the patch must be '*** Begin Patch'");
  });

  it('rejects hidden environment selection in this single-environment adapter like Codex', async () => {
    const patch = [
      '*** Begin Patch',
      '*** Environment ID: other',
      '*** Add File: env-selected.txt',
      '+should-not-land',
      '*** End Patch'
    ].join('\n');
    const reply = await core('tools/call', { name: 'apply_patch', arguments: { patch } });
    expect(reply.body.result?.isError).toBe(true);
    expect(textOf(reply)).toBe('apply_patch environment selection is unavailable for this turn');
    await expect(fs.stat(path.join(approved, 'env-selected.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps Codex apply_patch output shape for a huge rewrite', async () => {
    const before = Array.from({ length: 1600 }, (_, index) => `old-${index}`);
    await fs.writeFile(path.join(approved, 'rewrite.txt'), `${before.join('\n')}\n`, 'utf8');
    const hunk = [
      '*** Begin Patch',
      '*** Update File: /workspace/rewrite.txt',
      '@@',
      ...before.map((line) => `-${line}`),
      ...before.map((_, index) => `+new-${index}`),
      '*** End Patch'
    ].join('\n');

    const reply = await core('tools/call', { name: 'apply_patch', arguments: { patch: hunk } });
    expect(reply.body.result?.isError, textOf(reply)).toBeFalsy();
    expect(textOf(reply)).toContain('Exit code: 0');
    expect(textOf(reply)).toContain('Success. Updated the following files:');
    expect(textOf(reply)).toContain('M /workspace/rewrite.txt');
    expect(textOf(reply)).not.toContain('(~+');
  });

  it('returns a small image without applying the text-section byte default', async () => {
    const reply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/pixel.png'] }
    });
    expect(textOf(reply)).not.toContain('image is too large to return');
    const content = reply.body.result?.content as Array<Record<string, unknown>>;
    expect(content.some((item) => item.type === 'image')).toBe(true);
  });

  it('charges base64 image content to the aggregate read cap and points large images to view_image', async () => {
    const target = path.join(approved, 'large-noise.png');
    await sharp(randomBytes(512 * 512 * 4), { raw: { width: 512, height: 512, channels: 4 } })
      .png({ compressionLevel: 0 })
      .toFile(target);

    const readReply = await core('tools/call', {
      name: 'read',
      arguments: { paths: ['/workspace/large-noise.png'] }
    });
    expect(readReply.body.result?.isError).toBe(true);
    expect(textOf(readReply)).toMatch(/aggregate output cap.*view_image/i);

    const imageReply = await core('tools/call', {
      name: 'view_image',
      arguments: { path: '/workspace/large-noise.png' }
    });
    expect(imageReply.body.result?.isError, textOf(imageReply)).not.toBe(true);
    expect((imageReply.body.result?.content as Array<{ type: string }>).some((item) => item.type === 'image')).toBe(true);
  });

  it('accepts a native filesystem path inside apply_patch', async () => {
    const target = path.join(approved, 'native-patch.txt');
    const patch = [
      '*** Begin Patch',
      `*** Add File: ${target}`,
      '+native-patch-ok',
      '*** End Patch'
    ].join('\n');
    const reply = await core('tools/call', { name: 'apply_patch', arguments: { patch } });
    expect(reply.body.result?.isError, textOf(reply)).toBeFalsy();
    expect(await fs.readFile(target, 'utf8')).toBe('native-patch-ok\n');
    expect(textOf(reply)).toContain('A /workspace/native-patch.txt');
    expect(textOf(reply)).not.toContain(approved);
  });

  it('normalizes native filesystem update, move and delete paths inside apply_patch', async () => {
    const source = path.join(approved, 'native-patch-source.txt');
    const moved = path.join(approved, 'native-patch-moved.txt');
    await fs.writeFile(source, 'before\n', 'utf8');

    const movePatch = [
      '*** Begin Patch',
      `*** Update File: ${source}`,
      `*** Move to: ${moved}`,
      '@@',
      '-before',
      '+after',
      '*** End Patch'
    ].join('\n');
    const movedReply = await core('tools/call', { name: 'apply_patch', arguments: { patch: movePatch } });
    expect(movedReply.body.result?.isError, textOf(movedReply)).toBeFalsy();
    await expect(fs.stat(source)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(moved, 'utf8')).toBe('after\n');
    expect(textOf(movedReply)).toContain('/workspace/native-patch-moved.txt');
    expect(textOf(movedReply)).not.toContain(approved);

    const deletePatch = ['*** Begin Patch', `*** Delete File: ${moved}`, '*** End Patch'].join('\n');
    const deletedReply = await core('tools/call', { name: 'apply_patch', arguments: { patch: deletePatch } });
    expect(deletedReply.body.result?.isError, textOf(deletedReply)).toBeFalsy();
    await expect(fs.stat(moved)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(textOf(deletedReply)).toContain('D /workspace/native-patch-moved.txt');
    expect(textOf(deletedReply)).not.toContain(approved);
  });

  it('does not leak the resolved real path when apply_patch fails after validation', async () => {
    const patch = [
      '*** Begin Patch',
      '*** Add File: /workspace/notes.txt/child.txt',
      '+cannot-land-under-a-file',
      '*** End Patch'
    ].join('\n');
    const reply = await core('tools/call', { name: 'apply_patch', arguments: { patch } });
    expect(reply.body.result?.isError).toBe(true);
    // The host errno text differs here: Windows can retain the safe virtual spelling while
    // POSIX reports ENOTDIR without a path. The invariant is that neither form leaks `approved`.
    expect(textOf(reply)).toMatch(/\/workspace\/notes\.txt\/child\.txt|Filesystem error \(ENOTDIR\)/);
    expect(textOf(reply)).not.toContain(approved);
  });
});

describe('exec_command and write_stdin', () => {
  beforeEach(() => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ command: true });
  });

  it('refuses an approved virtual path in opaque shell text instead of running against the drive root', async () => {
    const reply = await core('tools/call', {
      name: 'exec_command',
      arguments: { cmd: 'type /workspace/notes.txt', workdir: '/workspace' }
    });

    expect(reply.body.result?.isError).toBe(true);
    expect(textOf(reply)).toContain('INVALID_COMMAND_PATH');
    expect(textOf(reply)).toContain('/workspace/notes.txt');
    expect(textOf(reply)).toMatch(/relative path|native filesystem path/i);
    expect(textOf(reply)).toContain('No command was run');
  });

  it('intercepts explicit apply_patch shell invocations through the Codex patch runtime', async () => {
    const patch = [
      '*** Begin Patch',
      '*** Add File: intercepted.txt',
      '+intercepted-ok',
      '*** End Patch'
    ].join('\n');
    const reply = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmd: `apply_patch <<'PATCH'\n${patch}\nPATCH`,
        workdir: '/workspace'
      }
    });

    expect(reply.body.result?.isError, textOf(reply)).toBeFalsy();
    expect(textOf(reply)).toContain('Wall time: 0.0000 seconds');
    expect(textOf(reply)).toContain('Exit code: 0');
    expect(textOf(reply)).toContain('A intercepted.txt');
    expect(await fs.readFile(path.join(approved, 'intercepted.txt'), 'utf8')).toBe('intercepted-ok\n');
    expect(reply.body.result?.structuredContent).toMatchObject({
      wall_time_seconds: 0,
      output: expect.stringContaining('Success. Updated the following files:')
    });
    expect(reply.body.result?.structuredContent).not.toHaveProperty('exit_code');
    expect(reply.body.result?.structuredContent).not.toHaveProperty('session_id');
  });

  it('applies intercepted cd workdir exactly once', async () => {
    await fs.mkdir(path.join(approved, 'nested'), { recursive: true });
    const patch = [
      '*** Begin Patch',
      '*** Add File: from-cd.txt',
      '+nested-ok',
      '*** End Patch'
    ].join('\n');
    const reply = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmd: `cd nested && apply_patch <<'PATCH'\n${patch}\nPATCH`,
        workdir: '/workspace'
      }
    });

    expect(reply.body.result?.isError, textOf(reply)).toBeFalsy();
    expect(await fs.readFile(path.join(approved, 'nested', 'from-cd.txt'), 'utf8')).toBe('nested-ok\n');
    await expect(fs.stat(path.join(approved, 'nested', 'nested', 'from-cd.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a raw patch body passed as command with Codex implicit-invocation wording', async () => {
    const patch = ['*** Begin Patch', '*** Add File: implicit.txt', '+nope', '*** End Patch'].join('\n');
    const reply = await core('tools/call', {
      name: 'exec_command',
      arguments: { cmd: patch, workdir: '/workspace' }
    });
    expect(reply.body.result?.isError).toBe(true);
    expect(textOf(reply)).toBe(
      'apply_patch verification failed: patch detected without explicit call to apply_patch. Rerun as ["apply_patch", "<patch>"]'
    );
    await expect(fs.stat(path.join(approved, 'implicit.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not intercept through a missing cd target that the shell would have rejected', async () => {
    const missing = path.join(approved, 'missing-intercept-cwd');
    const patch = [
      '*** Begin Patch',
      '*** Add File: landed.txt',
      '+must-not-land',
      '*** End Patch'
    ].join('\n');
    const reply = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmd: `cd missing-intercept-cwd && apply_patch <<'PATCH'\n${patch}\nPATCH`,
        workdir: '/workspace'
      }
    });

    expect(reply.body.result?.isError).toBe(true);
    expect(textOf(reply)).toMatch(/not found/i);
    await expect(fs.stat(missing)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('accepts a native filesystem workdir inside an approved root', async () => {
    const reply = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmd: IS_WINDOWS ? 'Write-Output native-workdir-ok' : "printf '%s\\n' native-workdir-ok",
        workdir: approved,
        yield_time_ms: 5_000
      }
    });
    expect(reply.body.result?.isError).not.toBe(true);
    expect(textOf(reply)).toContain('native-workdir-ok');
  });

  it('uses the shared scrubbed child environment and exposes bundled ripgrep', async () => {
    // Unified exec used to construct a second, almost-identical environment instead of using
    // childEnv(). That copy missed the secret scrubber and the bundled-rg PATH prefix. Both are
    // contract properties, not implementation details: model-run commands must never inherit a
    // connector credential, and `rg` is a runtime the app deliberately ships for those commands.
    const heldSecret = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-must-never-reach-exec-command';
    try {
      const secret = await core('tools/call', {
        name: 'exec_command',
        arguments: {
          cmd: IS_WINDOWS
            ? "if ($env:OPENAI_API_KEY) { Write-Output 'LEAKED' } else { Write-Output 'SCRUBBED' }"
            : "if [ -n \"${OPENAI_API_KEY:-}\" ]; then printf '%s\\n' LEAKED; else printf '%s\\n' SCRUBBED; fi",
          workdir: '/workspace',
          yield_time_ms: 5_000
        }
      });
      expect(failed(secret), textOf(secret)).toBe(false);
      expect(textOf(secret)).toContain('SCRUBBED');
      expect(textOf(secret)).not.toContain('LEAKED');
    } finally {
      if (heldSecret === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = heldSecret;
    }

    const bundled = locateRipgrep();
    if (!bundled) return;
    const rg = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmd: IS_WINDOWS
          ? "Get-Command rg -CommandType Application | Select-Object -First 1 -ExpandProperty Source"
          : 'command -v rg',
        workdir: '/workspace',
        yield_time_ms: 5_000
      }
    });
    expect(failed(rg), textOf(rg)).toBe(false);
    expect(textOf(rg).toLowerCase()).toContain(bundled.toLowerCase());
  });

  it.runIf(IS_WINDOWS)('binds bare PowerShell rg to the bundled binary instead of a shadowing function', async () => {
    const bundled = locateRipgrep();
    if (!bundled) return;
    await fs.writeFile(path.join(approved, 'rg-shadow-target.txt'), 'needle-from-real-ripgrep\n', 'utf8');

    const reply = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        // A profile function is the live failure mode; defining it inline makes the regression
        // deterministic without touching the user's real PowerShell profile. The app's `rg`
        // contract is the bundled runtime, so this function must never receive the invocation.
        cmd: "function rg { Write-Output 'SHADOWED-RG'; exit 17 }; rg -n needle-from-real-ripgrep rg-shadow-target.txt",
        workdir: '/workspace',
        yield_time_ms: 5_000
      }
    });

    expect(failed(reply), textOf(reply)).toBe(false);
    expect(textOf(reply)).toContain('needle-from-real-ripgrep');
    expect(textOf(reply)).not.toContain('SHADOWED-RG');
    expect(reply.body.result?.structuredContent?.exit_code).toBe(0);
  });

  it.runIf(IS_WINDOWS)('expands a glob for the bundled ripgrep it just bound the command to', async () => {
    // Binding and expanding are two rewrites of the same command and they were composed in
    // the order that cancels one out: binding turns the leading `rg` into `& '<path>'`, which
    // the normalizer no longer recognises as ripgrep, so every ordinary `rg pattern *.txt`
    // went out with the asterisk still in it. Both halves had unit tests and both passed —
    // they were only ever called separately. This is the pair, through the real tool.
    const bundled = locateRipgrep();
    if (!bundled) return;
    await fs.writeFile(path.join(approved, 'glob-one.rgtxt'), 'needle-through-the-glob\n', 'utf8');
    await fs.writeFile(path.join(approved, 'glob-two.rgtxt'), 'nothing here\n', 'utf8');

    const reply = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmd: 'rg -n needle-through-the-glob *.rgtxt',
        workdir: '/workspace',
        yield_time_ms: 5_000
      }
    });

    expect(failed(reply), textOf(reply)).toBe(false);
    expect(textOf(reply)).toContain('needle-through-the-glob');
    expect(textOf(reply)).toContain('glob-one.rgtxt');
    // The literal asterisk reaching ripgrep is the failure: it reports `os error 123` and the
    // search silently answers nothing.
    expect(textOf(reply)).not.toContain('os error 123');
    expect(reply.body.result?.structuredContent?.exit_code).toBe(0);
  });

  it.runIf(IS_WINDOWS)('normalizes the recorded child-glob and balanced-quote failures through the real tool', async () => {
    const bundled = locateRipgrep();
    if (!bundled) return;
    await fs.mkdir(path.join(approved, 'test'), { recursive: true });
    await fs.writeFile(path.join(approved, 'test', 'computer-one.test.ts'), 'from "fsops.js"\n', 'utf8');
    await fs.writeFile(path.join(approved, 'test', 'computer-two.test.ts'), 'nothing here\n', 'utf8');

    const glob = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmd: 'rg -n fsops test/computer*.test.ts',
        workdir: '/workspace',
        yield_time_ms: 5_000
      }
    });
    expect(failed(glob), textOf(glob)).toBe(false);
    expect(textOf(glob)).toContain('computer-one.test.ts');
    expect(textOf(glob)).not.toContain('os error 123');

    const quote = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmd: String.raw`rg -n "from ['\"][^'\"]*fsops\.js['\"]" test/computer-one.test.ts`,
        workdir: '/workspace',
        yield_time_ms: 5_000
      }
    });
    expect(failed(quote), textOf(quote)).toBe(false);
    expect(textOf(quote)).toContain('from "fsops.js"');
    expect(textOf(quote)).not.toContain('regex parse error');
  });

  it('fails closed when an explicit shell name is unknown instead of silently switching languages', async () => {
    const reply = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmd: 'echo must-not-run',
        workdir: '/workspace',
        shell: 'definitely-not-a-shell'
      }
    });
    expect(reply.body.result?.isError).toBe(true);
    expect(textOf(reply)).toContain('SHELL_NOT_FOUND');
    expect(textOf(reply)).toContain('No command was run');
  });

  it.runIf(IS_WINDOWS)('does not replace a missing explicit pwsh path with Windows PowerShell 5.1', async () => {
    const missingPwsh = path.join(approved, 'missing', 'pwsh.exe');
    const reply = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmd: 'Write-Output one && Write-Output two',
        workdir: '/workspace',
        shell: missingPwsh
      }
    });
    expect(reply.body.result?.isError).toBe(true);
    expect(textOf(reply)).toContain('SHELL_NOT_FOUND');
    expect(textOf(reply)).not.toContain('valid statement separator');
  });

  it('advertises the current Codex exec_command and write_stdin schemas', async () => {
    const tools = toolList(await core('tools/list'));
    const exec = tools.find((tool) => tool.name === 'exec_command')!;
    const stdin = tools.find((tool) => tool.name === 'write_stdin')!;

    expect(Object.keys(exec.inputSchema.properties)).toEqual([
      'cmd',
      'cmds',
      'workdir',
      'tty',
      'yield_time_ms',
      'max_output_tokens',
      'teamwork',
      'shell',
      'login'
    ]);
    expect(exec.inputSchema.required ?? []).toEqual([]);
    expect(exec.inputSchema.additionalProperties).toBe(false);
    expect(exec.inputSchema.properties.workdir.type).toBe('string');
    expect(exec.inputSchema.properties.cmds.type).toBe('array');
    expect(exec.inputSchema.properties.cmds.items.type).toBe('string');
    expect(String(exec.inputSchema.properties.cmds.description)).toMatch(/one shell session/i);
    expect(String(exec.inputSchema.properties.cmds.description)).toMatch(/exit code/i);
    expect(exec.inputSchema.properties.tty.type).toBe('boolean');
    expect(exec.inputSchema.properties.yield_time_ms.type).toBe('number');
    expect(exec.inputSchema.properties.max_output_tokens.type).toBe('number');
    expect(exec.inputSchema.properties.shell.type).toBe('string');
    expect(exec.inputSchema.properties.login.type).toBe('boolean');
    for (const retired of ['cwd', 'env', 'cols', 'rows', 'max_lines']) {
      expect(exec.inputSchema.properties).not.toHaveProperty(retired);
    }
    expect(exec.outputSchema).toMatchObject({
      type: 'object',
      required: ['wall_time_seconds', 'output'],
      additionalProperties: false
    });

    expect(Object.keys(stdin.inputSchema.properties)).toEqual([
      'session_id',
      'chars',
      'yield_time_ms',
      'max_output_tokens'
    ]);
    expect(stdin.inputSchema.required).toEqual(['session_id']);
    expect(stdin.inputSchema.additionalProperties).toBe(false);
    expect(stdin.inputSchema.properties.session_id.type).toBe('number');
    expect(stdin.inputSchema.properties.chars.type).toBe('string');
    expect(stdin.inputSchema.properties.yield_time_ms.type).toBe('number');
    expect(String(stdin.inputSchema.properties.yield_time_ms.description)).toMatch(/empty polls default to 30000 ms/i);
    expect(String(stdin.inputSchema.properties.yield_time_ms.description)).toMatch(/batch output/i);
    expect(stdin.inputSchema.properties.max_output_tokens.type).toBe('number');
    for (const retired of ['cursor', 'close', 'signal', 'env', 'max_lines']) {
      expect(stdin.inputSchema.properties).not.toHaveProperty(retired);
    }
    expect(stdin.outputSchema).toEqual(exec.outputSchema);
  });

  it('runs cmds sequentially in one shell with labeled per-command exit codes', async () => {
    const commands = IS_WINDOWS
      ? [
          "$measuredBatchValue='same-shell'",
          'Write-Output "value=$measuredBatchValue"; cmd /c exit 7',
          'Write-Output "after=$measuredBatchValue"'
        ]
      : [
          "measuredBatchValue='same-shell'",
          "printf 'value=%s\\n' \"$measuredBatchValue\"; sh -c 'exit 7'",
          "printf 'after=%s\\n' \"$measuredBatchValue\""
        ];
    const reply = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmds: commands,
        workdir: '/workspace',
        yield_time_ms: 5_000
      }
    });
    const text = textOf(reply);
    expect(failed(reply), text).toBe(false);
    expect(text).toContain('--- command 1/3 ---');
    expect(text).toContain('--- command 2/3 ---');
    expect(text).toContain('--- command 3/3 ---');
    expect(text).toContain('--- exit code 7 ---');
    expect(text).toContain('value=same-shell');
    expect(text).toContain('after=same-shell');
    expect(reply.body.result?.structuredContent).toMatchObject({ exit_code: 7 });

    for (const arguments_ of [{}, { cmd: 'echo one', cmds: ['echo two'] }]) {
      const invalid = await core('tools/call', { name: 'exec_command', arguments: arguments_ });
      expect(failed(invalid), textOf(invalid)).toBe(true);
      expect(textOf(invalid)).toMatch(/exactly one of cmd or cmds/i);
    }
  });

  it('redacts synthetic credentials from final Core file and command results, including structured output', async () => {
    const secret = 'github_pat_' + 'A'.repeat(48);
    await fs.writeFile(path.join(approved, 'synthetic-secret-fixture.txt'), `safe line\n${secret}\n`, 'utf8');
    const read = await core('tools/call', { name: 'read', arguments: {
      paths: ['/workspace/synthetic-secret-fixture.txt']
    } });
    expect(failed(read), textOf(read)).toBe(false);
    expect(JSON.stringify(read.body.result)).not.toContain(secret);
    expect(textOf(read)).toContain('[redacted]');
    expect(textOf(read)).toContain('safe line');

    const command = IS_WINDOWS ? `Write-Output '${secret}'; Write-Output 'safe line'` : `printf '%s\\n' '${secret}' 'safe line'`;
    const exec = await core('tools/call', { name: 'exec_command', arguments: {
      cmd: command, workdir: '/workspace', yield_time_ms: 5000
    } });
    expect(failed(exec), textOf(exec)).toBe(false);
    expect(JSON.stringify(exec.body.result)).not.toContain(secret);
    expect(exec.body.result?.structuredContent?.output).toContain('[redacted]');
    expect(exec.body.result?.structuredContent?.output).toContain('safe line');
  });

  it('reads a batch exit per command, so one search finding nothing is not a failure', async () => {
    // The batch that `cmds` exists for is several searches at once, and a search that finds
    // nothing exits 1. Handing the wrapper script to the single-command classifier would ask
    // whether a `for` loop is a search, so the batch used to report a plain failure and invite
    // the model to run all of it again — the exact round trip batching was meant to remove.
    const searches = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        // `notes.txt` is intentionally overwritten by an earlier apply_patch regression in
        // this same end-to-end suite. Search an immutable fixture so the test does not depend
        // on file-order side effects that happened to differ across hosts.
        cmds: ['rg -n "export const name" src/app.ts', 'rg -n "no-such-pattern-anywhere" src/app.ts'],
        workdir: '/workspace',
        yield_time_ms: 20_000
      }
    });
    const searchText = textOf(searches);
    expect(searchText).toContain('--- exit code 1 ---');
    // Named per command, because only one of the two is the one that found nothing.
    expect(searchText).toMatch(/Command 2: Exit code 1 from/);
    expect(searchText).toContain('is a result, not a failure');

    // A real failure inside a batch stays a failure and gets no exoneration.
    const broken = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmds: IS_WINDOWS ? ['Write-Output first', 'cmd /c exit 3'] : ["printf '%s\\n' first", "sh -c 'exit 3'"],
        workdir: '/workspace',
        yield_time_ms: 20_000
      }
    });
    const brokenText = textOf(broken);
    expect(brokenText).toContain('--- exit code 3 ---');
    expect(brokenText).not.toContain('is a result, not a failure');
    // One exit code stands for two commands; the note says which one it came from.
    expect(brokenText).toContain('Batch: command 2 exited 3; the other command exited 0.');
    // ChatGPT shows the model the structured result, so the notes have to be there too (Chat On
    // Steroids 2.1.34, 7c719fee).
    expect(broken.body.result?.structuredContent?.supplemental_context).toContain('Note: Batch: command 2 exited 3; the other command exited 0.');
    expect(broken.body.result?.structuredContent?.output).not.toContain('Batch: command 2 exited');
  }, 60_000);

  it.skipIf(!IS_WINDOWS)('scopes parser recovery to its failed batch command after an earlier mutation', async () => {
    const reply = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmds: [
          "Set-Content -LiteralPath batch-parser-proof.txt -Value saved; Write-Output 'ParserError: source text only'",
          "Write-Output 'unterminated"
        ],
        workdir: '/workspace',
        yield_time_ms: 8_000
      }
    });
    const text = textOf(reply);
    expect(text).toContain('Batch: command 2 exited 1; the other command exited 0.');
    expect(text).toContain('Note: Command 2: PowerShell parsed none of the command');
    expect(text).not.toContain('Note: Command 1:');
    expect(text).not.toContain('Note: PowerShell parsed none');
    const proof = await core('tools/call', {
      name: 'read', arguments: { paths: ['/workspace/batch-parser-proof.txt'] }
    });
    expect(textOf(proof)).toContain('saved');
  });

  it('uses Codex response and session semantics for quick and interactive commands', async () => {
    const quick = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmd: IS_WINDOWS ? "Write-Output 'quick-ok'" : "printf '%s\\n' quick-ok",
        workdir: '/workspace',
        yield_time_ms: 5_000
      }
    });
    expect(quick.body.result?.isError).not.toBe(true);
    expect(textOf(quick)).toContain('quick-ok');
    expect(textOf(quick)).toContain('Process exited with code 0');
    expect(textOf(quick)).toContain('Chunk ID:');
    expect(quick.body.result?.structuredContent).toMatchObject({
      exit_code: 0,
      output: expect.stringContaining('quick-ok')
    });
    expect(typeof quick.body.result?.structuredContent?.chunk_id).toBe('string');
    expect(typeof quick.body.result?.structuredContent?.wall_time_seconds).toBe('number');

    await fs.writeFile(
      path.join(approved, 'interactive-stdin.cjs'),
      "const readline=require('node:readline'); const rl=readline.createInterface({input:process.stdin,crlfDelay:Infinity}); let n=0; rl.on('line',(line)=>{n++; console.log((n===1?'first=':'second=')+line); if(n===2) rl.close();});\n",
      'utf8'
    );
    const started = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmd: 'node interactive-stdin.cjs',
        workdir: '/workspace',
        tty: true,
        yield_time_ms: 25
      }
    });
    expect(started.body.result?.isError).not.toBe(true);
    expect(textOf(started)).toContain('Process running with session ID');
    const sessionIdText = textOf(started).match(/Process running with session ID (\d+)/)?.[1];
    expect(sessionIdText).toBeTruthy();
    const sessionId = Number(sessionIdText);

    // write_stdin sends bytes exactly as supplied. Without a newline ReadLine must keep waiting.
    const partial = await core('tools/call', {
      name: 'write_stdin',
      arguments: {
        session_id: sessionId,
        chars: 'raw-no-newline'
      }
    });
    expect(partial.body.result?.isError).not.toBe(true);
    expect(textOf(partial)).toContain(`Process running with session ID ${sessionId}`);
    expect(textOf(partial)).not.toContain('first=');
    expect(Number(partial.body.result?.structuredContent?.wall_time_seconds)).toBeLessThan(2);

    const first = await core('tools/call', {
      name: 'write_stdin',
      arguments: { session_id: sessionId, chars: '\r', yield_time_ms: 5_000 }
    });
    expect(first.body.result?.isError).not.toBe(true);
    expect(textOf(first)).toContain('first=raw-no-newline');
    expect(textOf(first)).toContain(`Process running with session ID ${sessionId}`);

    const second = await core('tools/call', {
      name: 'write_stdin',
      arguments: { session_id: sessionId, chars: 'done\r', yield_time_ms: 5_000 }
    });
    expect(second.body.result?.isError).not.toBe(true);
    expect(textOf(second)).toContain('second=done');
    expect(textOf(second)).toContain('Process exited with code 0');
    // The process buffer is drained per call; previously delivered output is not replayed.
    expect(textOf(second)).not.toContain('first=raw-no-newline');
  });

  it('runs in workdir and omits the old connector-specific cwd header', async () => {
    const readApp = IS_WINDOWS ? "Get-Content 'src/app.ts'" : "cat 'src/app.ts'";
    const named = await core('tools/call', {
      name: 'exec_command',
      arguments: { cmd: readApp, workdir: '/workspace', yield_time_ms: 5_000 }
    });
    expect(named.body.result?.isError).not.toBe(true);
    expect(textOf(named)).toContain('export const name = "app";');
    expect(textOf(named)).not.toContain('cwd: /workspace');

    const defaulted = await core('tools/call', {
      name: 'exec_command',
      arguments: { cmd: readApp, yield_time_ms: 5_000 }
    });
    expect(defaulted.body.result?.isError).not.toBe(true);
    expect(textOf(defaulted)).toContain('export const name = "app";');
    expect(textOf(defaulted)).not.toContain('default — no cwd was given');
  });

  it.runIf(IS_WINDOWS)('preserves Codex raw merged output instead of the retired connector CLIXML rewrite', async () => {
    const payload =
      '#< CLIXML<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">' +
      '<S S="Error">An empty pipe element is not allowed._x000D__x000A_</S></Objs>';
    const reply = await core('tools/call', {
      name: 'exec_command',
      arguments: {
        cmd: `[Console]::Error.Write('${payload}')`,
        workdir: '/workspace',
        yield_time_ms: 8_000
      }
    });
    expect(reply.body.result?.isError).not.toBe(true);
    expect(textOf(reply)).toContain('Output:');
    expect(textOf(reply)).toContain('#< CLIXML');
    expect(textOf(reply)).toContain('_x000D__x000A_');
  });
});

describe('agent-maintained plans over MCP', () => {
  it('never turns opted-in installation Prime into exact Plan ownership', async () => {
    ctx.sessionTools = true;
    const previous = getConfig();
    const owner = 'prime-fallback-plan-owner';
    const source = await createSession({ conversationId: owner });
    const other = await createSession({ conversationId: 'fallback-late-worker' });
    restoreAgentIdentity({ version: 1, conversationId: owner });
    const requestId = 'wfr_prime_fallback_plan';
    try {
      await saveConfig({ ...previous, multiAgent: { ...previous.multiAgent, allowUnattributedCalls: true } });
      const reply = await modern('tools/call', { name: 'update_plan', arguments: {
        plan: [{ step: 'Work assigned to Prime', status: 'in_progress' }]
      } }, { 'x-request-id': requestId });
      expect(failed(reply), textOf(reply)).toBe(true);
      expect(textOf(reply)).toContain('Exact chat identity');
      expect(await readSessionPlan(source.id)).toBeNull();
      expect(requestCorrelation(requestId)).toBeNull();
      observeRequestCorrelation({ requestId, conversationId: other.conversationId!, sessionId: other.id,
        messageId: 'late-fallback-proof', tool: 'update_plan', observedAt: Date.now() });
      expect(await readSessionPlan(source.id)).toBeNull();
      expect(await readSessionPlan(other.id)).toBeNull();
    } finally {
      resetAgentIdentityForTests();
      await saveConfig(previous);
    }
  });

  it('keeps exact callers and blocked Prime owners fenced with fallback enabled', async () => {
    ctx.sessionTools = true;
    const previous = getConfig();
    const owner = 'prime-fallback-blocked-owner';
    const source = await createSession({ conversationId: owner });
    const exact = await createSession({ conversationId: 'fallback-exact-other' });
    restoreAgentIdentity({ version: 1, conversationId: owner });
    try {
      await saveConfig({ ...previous, multiAgent: { ...previous.multiAgent, allowUnattributedCalls: true } });
      observeRequestCorrelation({ requestId: 'wfr_fallback_exact', conversationId: exact.conversationId!,
        sessionId: exact.id, messageId: 'fallback-exact-message', tool: 'update_plan', observedAt: Date.now() });
      const args = { plan: [{ step: 'Exact caller wins', status: 'in_progress' }] };
      expect(failed(await modern('tools/call', { name: 'update_plan', arguments: args },
        { 'x-request-id': 'wfr_fallback_exact' }))).toBe(false);
      expect(await readSessionPlan(source.id)).toBeNull();
      expect((await readSessionPlan(exact.id))?.plan[0]?.step).toBe('Exact caller wins');
      setChatBlocked(owner, true);
      const denied = await modern('tools/call', { name: 'update_plan', arguments: args },
        { 'x-request-id': 'wfr_fallback_blocked' });
      expect(failed(denied)).toBe(true);
      expect(await readSessionPlan(source.id)).toBeNull();
    } finally {
      resetBlockedChatsForTests();
      resetAgentIdentityForTests();
      await saveConfig(previous);
    }
  });

  it('does not assign calls to Prime when the opt-in is off or ingress is an app probe', async () => {
    ctx.sessionTools = true;
    const previous = getConfig();
    const owner = 'prime-fallback-opt-out';
    const source = await createSession({ conversationId: owner });
    restoreAgentIdentity({ version: 1, conversationId: owner });
    try {
      await saveConfig({ ...previous, multiAgent: { ...previous.multiAgent, allowUnattributedCalls: false } });
      const args = { plan: [{ step: 'Must not write', status: 'in_progress' }] };
      expect(failed(await modern('tools/call', { name: 'update_plan', arguments: args },
        { 'x-request-id': 'wfr_fallback_disabled' }))).toBe(true);
      await saveConfig({ ...previous, multiAgent: { ...previous.multiAgent, allowUnattributedCalls: true } });
      expect(failed(await modern('tools/call', { name: 'update_plan', arguments: args },
        { ...selfTestHeaders(), 'x-request-id': 'wfr_fallback_probe' }))).toBe(true);
      expect(await readSessionPlan(source.id)).toBeNull();
    } finally {
      resetAgentIdentityForTests();
      await saveConfig(previous);
    }
  });

  it('waits for the exact worker/Prime session on a late Plan call even with account-wide access enabled', async () => {
    ctx.sessionTools = true;
    const previous = getConfig();
    const source = await createSession({ conversationId: 'plan-shared-late-owner' });
    const requestId = 'wfr_plan_shared_late_owner';
    try {
      await saveConfig({ ...previous, multiAgent: { ...previous.multiAgent, allowUnattributedCalls: true } });
      setTimeout(() => observeRequestCorrelation({
        requestId, conversationId: 'plan-shared-late-owner', sessionId: source.id,
        messageId: 'msg-plan-shared-late-owner', tool: 'update_plan', observedAt: Date.now()
      }), 60).unref?.();
      const reply = await modern('tools/call', { name: 'update_plan', arguments: {
        plan: [{ step: 'Preserve exact Plan owner', status: 'in_progress' }]
      } }, { 'x-request-id': `${requestId}/att1` });
      expect(failed(reply), textOf(reply)).toBe(false);
      expect((await readSessionPlan(source.id))?.plan).toEqual([
        { step: 'Preserve exact Plan owner', status: 'in_progress' }
      ]);
      // No Companion elsewhere on the account must never silently adopt this session.
      const foreign = await modern('tools/call', { name: 'update_plan', arguments: { plan: [] } },
        { 'x-request-id': 'wfr_plan_shared_without_companion/att1' });
      expect(failed(foreign)).toBe(true);
      expect(textOf(foreign)).toContain('Exact chat identity');
      expect((await readSessionPlan(source.id))?.plan).toHaveLength(1);
      const read = await core('tools/call', { name: 'read', arguments: { paths: ['/workspace/src/app.ts'] } });
      expect(failed(read), textOf(read)).toBe(false);
    } finally {
      await saveConfig(previous);
    }
  });

  it('uses exact request proof without workers, refuses foreign targets and retired chats', async () => {
    ctx.sessionTools = true;
    ctx.agentTools = false;
    const source = await createSession({ conversationId: 'plan-http-source' });
    const other = await createSession({ conversationId: 'plan-http-other' });
    const args = { plan: [{ step: 'Implement the fix', details: 'Validate session ownership.', status: 'in_progress' }] };
    const send = (requestId: string | null, arguments_: Record<string, unknown> = args) => modern('tools/call',
      { name: 'update_plan', arguments: arguments_ }, requestId ? { 'x-request-id': `${requestId}/att1` } : {});
    expect(failed(await send(null))).toBe(true);
    expect(await readSessionPlan(source.id)).toBeNull();
    await appendEvent(source.id, {
      time: Date.now(),
      source: 'extension',
      kind: 'user_message',
      messageId: 'msg-wfr_plan_owned',
      turnId: 'plan-http-turn',
      message: { text: 'Implement the fix and validate session ownership.', chars: 49, truncated: false }
    });
    await appendEvent(source.id, {
      time: Date.now(),
      source: 'extension',
      kind: 'turn_start',
      turnId: 'plan-http-turn'
    });
    const prove = (requestId: string, conversationId = 'plan-http-source') => observeRequestCorrelation({
      requestId, conversationId, sessionId: source.id, messageId: `msg-${requestId}`, tool: 'update_plan', observedAt: Date.now()
    });
    expect(prove('wfr_plan_owned')).toBe('stored');
    expect(failed(await send('wfr_plan_owned', { ...args, session_id: other.id }))).toBe(true);
    expect(failed(await send('wfr_plan_owned'))).toBe(false);
    expect((await readSessionPlan(source.id))?.plan).toEqual(args.plan);
    expect(await readSessionPlan(other.id)).toBeNull();
    // The desktop view reads the same current document, without a second plan store.
    const { sessionControlsFor } = await import('../src/main/bridge.js');
    expect((await sessionControlsFor(source.id)).plan?.plan).toEqual(args.plan);
    expect(await rebindSession(source.id, 'plan-http-source', 'plan-http-destination')).toBe(true);
    expect(failed(await send('wfr_plan_owned', { plan: [] }))).toBe(true);
    expect(prove('wfr_plan_destination', 'plan-http-destination')).toBe('stored');
    expect(failed(await send('wfr_plan_destination', { plan: [] }))).toBe(false);
    expect((await readSessionPlan(source.id))?.plan).toEqual([]);
  });

  it('validates the Codex statuses and enforces recording disable after discovery', async () => {
    ctx.sessionTools = true;
    const declaration = toolList(await core('tools/list')).find(tool => tool.name === 'update_plan');
    expect(declaration?.inputSchema.required).toEqual(['plan']);
    expect(declaration?.inputSchema.additionalProperties).toBe(false);
    expect(failed(await core('tools/call', { name: 'update_plan', arguments: { plan: [
      { step: 'One', status: 'in_progress' }, { step: 'Two', status: 'in_progress' }
    ] } }))).toBe(true);
    ctx.sessionTools = false;
    const disabled = await core('tools/call', { name: 'update_plan', arguments: { plan: [] } });
    expect(failed(disabled)).toBe(true);
    expect(textOf(disabled)).toContain('Session recording');
  });
});

describe('exec sessions belong to the chat that opened them', () => {
  beforeEach(() => {
    ctx.readOnly = false;
    ctx.caps = withCaps({ command: true });
    // `session status` lists the running commands, which is the other place one chat could
    // learn another's session ids.
    ctx.sessionTools = true;
    // Ownership is process-global with no natural lifetime boundary, and clearing it can only
    // make the guard more permissive — never the other way round.
    resetExecOwnershipForTests();
  });

  /** What the page reports once it has seen this connector request leave a given chat. */
  const prove = (
    requestId: string,
    conversationId: string,
    sessionId = `session-${conversationId}`
  ) =>
    observeRequestCorrelation({
      requestId,
      conversationId,
      sessionId,
      messageId: `msg-${requestId}`,
      tool: 'exec_command',
      observedAt: Date.now()
    });

  /** A tools/call carrying the `x-request-id` ChatGPT sends, so the caller is identifiable. */
  const asChat = (requestId: string | null, name: string, args: Record<string, unknown>) =>
    modern(
      'tools/call',
      { name, arguments: args },
      requestId ? { 'x-request-id': `${requestId}/att1` } : {}
    );

  it('applies the restored native research lock to real effectful MCP dispatch', async () => {
    const owner = { conversationId: 'conv-native-parent', sessionId: 'session-conv-native-parent', primeRunId: null };
    const request = await prepareNativeDelegation({
      owner, assignments: [{ label: 'Read only', task: 'Inspect a source file' }],
      acknowledgement: 'Experimental parent research was explicitly enabled'
    });
    try {
      expect(prove('wfr_native_parent_denied', owner.conversationId, owner.sessionId)).toBe('stored');
      const denied = await asChat('wfr_native_parent_denied', 'exec_command', {
        cmd: 'echo should-not-run', workdir: '/workspace'
      });
      expect(failed(denied)).toBe(true);
      expect(textOf(denied)).toContain('NATIVE_DELEGATION_PARENT_LOCKED');
      expect(textOf(denied)).toContain('No effectful Eve tool ran');
      expect(prove('wfr_native_parent_read', owner.conversationId, owner.sessionId)).toBe('stored');
      const read = await asChat('wfr_native_parent_read', 'read', { paths: ['/workspace/notes.txt'] });
      expect(failed(read), textOf(read)).toBe(false);
    } finally {
      await closeNativeDelegation({ owner, requestId: request.id, disposition: 'closed' });
    }
  });

  it('refuses write_stdin from a chat that does not own the session, and keeps serving the one that does', async () => {
    expect(prove('wfr_execown_opener', 'conv-execown-opener')).toBe('stored');
    expect(prove('wfr_execown_stranger', 'conv-execown-stranger')).toBe('stored');

    await fs.writeFile(
      path.join(approved, 'owned-stdin.cjs'),
      "const readline=require('node:readline'); const rl=readline.createInterface({input:process.stdin,crlfDelay:Infinity}); rl.on('line',(line)=>{ console.log('echo='+line); if(line==='bye') rl.close(); });\n",
      'utf8'
    );

    const started = await asChat('wfr_execown_opener', 'exec_command', {
      cmd: 'node owned-stdin.cjs',
      workdir: '/workspace',
      tty: true,
      yield_time_ms: 25
    });
    expect(started.body.result?.isError).not.toBe(true);
    const sessionId = Number(textOf(started).match(/Process running with session ID (\d+)/)?.[1]);
    expect(Number.isInteger(sessionId)).toBe(true);

    // The other chat can name that small integer just as easily as its owner can. Codex never
    // has to think about this because its manager hangs off one conversation's services.
    const stranger = await asChat('wfr_execown_stranger', 'write_stdin', {
      session_id: sessionId,
      chars: 'stolen\r',
      yield_time_ms: 250
    });
    expect(stranger.body.result?.isError).toBe(true);
    expect(textOf(stranger)).toContain(
      `write_stdin failed: session ${sessionId} is not proven to belong to this durable ParadigmEve session.`
    );
    expect(textOf(stranger)).not.toContain('echo=stolen');

    // Caller identity is the authorization boundary. An unattributed call must not inherit
    // the owner's authority merely because it can guess the small numeric session id.
    const unproven = await asChat(null, 'write_stdin', {
      session_id: sessionId,
      chars: 'anon\r',
      yield_time_ms: 1_000
    });
    expect(unproven.body.result?.isError).toBe(true);
    expect(textOf(unproven)).toContain('is not proven to belong to this durable ParadigmEve session');
    expect(textOf(unproven)).not.toContain('echo=anon');

    // The replacement session contract exposes recordings only; the removed status action no
    // longer gives either owner or stranger a side channel into the process manager. Terminal
    // ownership remains entirely on write_stdin, where both refusals above exercised it.
    const recordings = await asChat('wfr_execown_stranger', 'session', { action: 'search' });
    expect(recordings.body.result?.isError).not.toBe(true);
    expect(textOf(recordings)).not.toMatch(new RegExp(`^\\s*${sessionId}\\s+pid `, 'm'));

    const owner = await asChat('wfr_execown_opener', 'write_stdin', {
      session_id: sessionId,
      chars: 'bye\r',
      yield_time_ms: 5_000
    });
    expect(owner.body.result?.isError).not.toBe(true);
    expect(textOf(owner)).toContain('echo=bye');
    expect(textOf(owner)).toContain('Process exited with code 0');
  });

  it('keeps a live process with the durable session across Compact & Resume and retires A', async () => {
    const chatA = 'f0f00005-1111-4111-8111-111111111111';
    const chatB = 'f0f00006-1111-4111-8111-111111111111';
    const summary = await createSession({ title: 'exec continuation owner', conversationId: chatA });
    expect(prove('wfr_exec_resume_a', chatA, summary.id)).toBe('stored');

    await fs.writeFile(
      path.join(approved, 'resume-stdin.cjs'),
      "const readline=require('node:readline'); const rl=readline.createInterface({input:process.stdin,crlfDelay:Infinity}); rl.on('line',(line)=>{ console.log('continued='+line); if(line==='done') rl.close(); });\n",
      'utf8'
    );
    const started = await asChat('wfr_exec_resume_a', 'exec_command', {
      cmd: 'node resume-stdin.cjs',
      workdir: '/workspace',
      tty: true,
      yield_time_ms: 25
    });
    const processId = Number(textOf(started).match(/Process running with session ID (\d+)/)?.[1]);
    expect(Number.isInteger(processId), textOf(started)).toBe(true);
    expect(execOwner(processId)).toBe(summary.id);

    expect(await rebindSession(summary.id, chatA, chatB)).toBe(true);
    expect(prove('wfr_exec_resume_b', chatB, summary.id)).toBe('stored');

    const continued = await asChat('wfr_exec_resume_b', 'write_stdin', {
      session_id: processId,
      chars: 'done\r',
      yield_time_ms: 5_000
    });
    expect(failed(continued), textOf(continued)).toBe(false);
    expect(textOf(continued)).toContain('continued=done');

    const stale = await asChat('wfr_exec_resume_a', 'read', { paths: ['/workspace/src/app.ts'] });
    expect(failed(stale)).toBe(true);
    expect(textOf(stale)).toContain('CONVERSATION_SUPERSEDED');
    expect(textOf(stale)).toContain('no local tool was run');
    // CoS #1700: the refusal says where the work continues.
    expect(textOf(stale)).toContain(`https://chatgpt.com/c/${chatB}`);
    expect(textOf(stale)).toContain('"exec continuation owner"');
  });

  it('names the newest chat after a second Compact & Resume, and the link alone for an unnamed chat', async () => {
    const [chatA, chatB, chatC] = ['f0f00015-1111-4111-8111-111111111111', 'f0f00016-1111-4111-8111-111111111111', 'f0f00017-1111-4111-8111-111111111111'];
    const named = await createSession({ title: 'twice moved', conversationId: chatA });
    expect(await rebindSession(named.id, chatA, chatB)).toBe(true);
    expect(await rebindSession(named.id, chatB, chatC)).toBe(true);
    const fromA = await supersededRefusal(chatA);
    expect(fromA).toContain(`https://chatgpt.com/c/${chatC}`);
    expect(fromA).not.toContain(chatB);
    expect(fromA).toContain('"twice moved"');
    expect(fromA).toContain('no local tool was run');

    const [chatD, chatE] = ['f0f00018-1111-4111-8111-111111111111', 'f0f00019-1111-4111-8111-111111111111'];
    const unnamed = await createSession({ conversationId: chatD });
    expect(await rebindSession(unnamed.id, chatD, chatE)).toBe(true);
    const fromD = await supersededRefusal(chatD);
    expect(fromD).toContain(`https://chatgpt.com/c/${chatE}`);
    expect(fromD).not.toContain('named');

    // No lineage: the plain refusal, never an error.
    expect(await supersededRefusal('f0f0001a-1111-4111-8111-111111111111'))
      .toBe('CONVERSATION_SUPERSEDED: Compact & Resume replaced this ChatGPT conversation. Its transcript remains readable, but it can no longer execute local tools. Continue only in the replacement chat; no local tool was run.');
  });

  it('refuses every tool from a chat whose handoff brief has been asked for, until the move is over', async () => {
    resetContinuationsForTests();
    const chatA = 'f0f00007-1111-4111-8111-111111111111';
    const chatB = 'f0f00008-1111-4111-8111-111111111111';
    const summary = await createSession({ title: 'compacting owner', conversationId: chatA });
    expect(prove('wfr_compact_a', chatA, summary.id)).toBe('stored');

    // A filed ticket alone changes nothing: the page may still be stopping the turn.
    const opened = await openContinuationNow(summary.id, chatA, true);
    const beforePrompt = await asChat('wfr_compact_a', 'read', { paths: ['/workspace/src/app.ts'] });
    expect(failed(beforePrompt), textOf(beforePrompt)).toBe(false);

    // The marked prompt is submitted. From here on the chat's calls are refused — whether the
    // turn Stop was clicked on really ended or, as on 2026-09-01, went on calling tools.
    expect((await beginContinuationSourceSendNow(opened.token))?.allowed).toBe(true);
    expect(await dispatchContinuationSourceSendNow(opened.token)).toBe(true);
    const duringHandoff = await asChat('wfr_compact_a', 'read', { paths: ['/workspace/src/app.ts'] });
    expect(failed(duringHandoff)).toBe(true);
    expect(textOf(duringHandoff)).toContain('COMPACTION_IN_PROGRESS');
    expect(textOf(duringHandoff)).toMatch(/no local tool was run/i);
    expect(textOf(duringHandoff)).toMatch(/write that brief now/i);

    // Still refused once the brief is stored and the replacement chat is on its way.
    await attachSummary(opened.token, 'SUMMARY\n'.repeat(40));
    const afterBrief = await asChat('wfr_compact_a', 'read', { paths: ['/workspace/src/app.ts'] });
    expect(textOf(afterBrief)).toContain('COMPACTION_IN_PROGRESS');

    // The commit hands the refusal over to the superseded attachment for good.
    expect(await rebindSession(summary.id, chatA, chatB)).toBe(true);
    expect(prove('wfr_compact_b', chatB, summary.id)).toBe('stored');
    abortContinuation(opened.token, 'the test moved the session by hand');
    const stale = await asChat('wfr_compact_a', 'read', { paths: ['/workspace/src/app.ts'] });
    expect(failed(stale)).toBe(true);
    expect(textOf(stale)).toContain('CONVERSATION_SUPERSEDED');
    const fresh = await asChat('wfr_compact_b', 'read', { paths: ['/workspace/src/app.ts'] });
    expect(failed(fresh), textOf(fresh)).toBe(false);
  });

  it('never fences the successor with its source compaction, and clears the source fence exactly once on commit', async () => {
    // 2026-10-01 (Eva): after a restart the replacement chat received its routed restart wake while
    // the source compaction was still open. The source must stay fenced; the successor must never
    // inherit that fence, and ownership confirmation must hand the source over to `superseded`.
    resetContinuationsForTests();
    const chatA = 'f0f00017-1111-4111-8111-111111111111';
    const chatB = 'f0f00018-1111-4111-8111-111111111111';
    const summary = await createSession({ title: 'compacting owner with live successor', conversationId: chatA });
    expect(prove('wfr_fence_a', chatA, summary.id)).toBe('stored');
    const opened = await openContinuationNow(summary.id, chatA, true);
    expect((await beginContinuationSourceSendNow(opened.token))?.allowed).toBe(true);
    expect(await dispatchContinuationSourceSendNow(opened.token)).toBe(true);
    await attachSummary(opened.token, 'SUMMARY\n'.repeat(40));

    // The successor is live and routed before the move has committed: its calls are its own.
    expect(prove('wfr_fence_b_early', chatB)).toBe('stored');
    const early = await asChat('wfr_fence_b_early', 'read', { paths: ['/workspace/src/app.ts'] });
    expect(failed(early), textOf(early)).toBe(false);
    expect(textOf(early)).not.toContain('COMPACTION_IN_PROGRESS');
    // The source stays fenced for the whole handoff.
    const source = await asChat('wfr_fence_a', 'read', { paths: ['/workspace/src/app.ts'] });
    expect(textOf(source)).toContain('COMPACTION_IN_PROGRESS');

    // Ownership confirmed: the committed move clears the source fence once, as superseded.
    expect(await claimContinuationNow(opened.token, 'cmd-successor')).not.toBeNull();
    expect((await beginContinuationDestinationSendNow(opened.token))?.allowed).toBe(true);
    expect(await dispatchContinuationDestinationSendNow(opened.token)).toBe(true);
    expect(await commitContinuation(opened.token, chatB)).toBe(true);
    expect(prove('wfr_fence_b_late', chatB, summary.id)).toBe('stored');
    const after = await asChat('wfr_fence_b_late', 'read', { paths: ['/workspace/src/app.ts'] });
    expect(failed(after), textOf(after)).toBe(false);
    const stale = await asChat('wfr_fence_a', 'read', { paths: ['/workspace/src/app.ts'] });
    expect(textOf(stale)).toContain('CONVERSATION_SUPERSEDED');
    expect(textOf(stale)).not.toContain('COMPACTION_IN_PROGRESS');
  });

  it('does not let a stale owner inherit a recycled process id during the new exec yield', async () => {
    // Model the real lifetime split directly: the manager has released an exited process id,
    // but the separate ownership registry still carries the chat that used to own it. Force
    // the next allocator pick to reuse that number so the race is deterministic instead of a
    // 1-in-99k lottery.
    await unifiedExecManager.terminateAllProcesses();
    const recycledId = 1_000;
    noteExecOwner(recycledId, 'session-conv-execown-old');
    expect(execOwner(recycledId)).toBe('session-conv-execown-old');
    expect(prove('wfr_execown_old_recycled', 'conv-execown-old')).toBe('stored');
    expect(prove('wfr_execown_new_recycled', 'conv-execown-new')).toBe('stored');

    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      // Block in the shell process itself. Spawning a second cold `node` here made this
      // ownership regression depend on hosted-runner process startup rather than on the
      // authority window it is meant to test. The shell is already the exec process and can
      // wait for one line of input without another child at all.
      const holdOpen = IS_WINDOWS
        ? "$line = [Console]::In.ReadLine(); Write-Output ('got=' + $line)"
        : "IFS= read -r line; printf 'got=%s\\n' \"$line\"";

      // Do not await. The process is registered while exec_command spends its initial yield
      // collecting output, which is the exact old authority window.
      const starting = asChat('wfr_execown_new_recycled', 'exec_command', {
        cmd: holdOpen,
        workdir: '/workspace',
        tty: true,
        yield_time_ms: 1_000
      });
      await vi.waitFor(
        () => {
          expect(unifiedExecManager.listProcesses().some((entry) => entry.processId === recycledId)).toBe(true);
        },
        { timeout: 5_000, interval: 10 }
      );

      // Allocation must have removed the stale principal before the new process became
      // writable. The old chat knows this integer from its own previous session, but it no
      // longer has authority over what now happens to occupy that slot.
      expect(execOwner(recycledId)).toBeNull();
      const stolen = await asChat('wfr_execown_old_recycled', 'write_stdin', {
        session_id: recycledId,
        chars: 'stolen\r',
        yield_time_ms: 50
      });
      expect(stolen.body.result?.isError).toBe(true);
      expect(textOf(stolen)).toContain('is not proven to belong to this durable ParadigmEve session');

      const started = await starting;
      expect(started.body.result?.isError, textOf(started)).not.toBe(true);
      expect(Number(textOf(started).match(/Process running with session ID (\d+)/)?.[1])).toBe(recycledId);
      expect(execOwner(recycledId)).toBe('session-conv-execown-new');
      expect(textOf(started)).not.toContain('got=');

      // Let the real owner release the shell normally. Besides proving the new principal did
      // receive authority, this keeps cleanup deterministic instead of spending the process
      // manager's kill grace period on an intentionally blocked test process.
      const owner = await asChat('wfr_execown_new_recycled', 'write_stdin', {
        session_id: recycledId,
        chars: 'owner\r',
        yield_time_ms: 5_000
      });
      expect(owner.body.result?.isError, textOf(owner)).not.toBe(true);
      expect(textOf(owner)).toContain('got=owner');
      expect(textOf(owner)).toContain('Process exited with code 0');
    } finally {
      random.mockRestore();
      await unifiedExecManager.terminateAllProcesses();
      resetExecOwnershipForTests();
    }
  });

  it('delivers completed output on an ordinary same-request call without leaking it', async () => {
    expect(prove('wfr_background_owner', 'conv-background-owner')).toBe('stored');
    expect(prove('wfr_background_other', 'conv-background-other')).toBe('stored');
    const started = await asChat('wfr_background_owner', 'exec_command', {
      cmd: IS_WINDOWS
        ? "Start-Sleep -Milliseconds 650; Write-Output 'background-e2e-once'; exit 7"
        : "sleep 0.65; printf '%s\\n' background-e2e-once; exit 7",
      workdir: '/workspace',
      yield_time_ms: 250
    });
    expect(failed(started), textOf(started)).toBe(false);
    const sessionId = Number(textOf(started).match(/Process running with session ID (\d+)/)?.[1]);
    expect(Number.isInteger(sessionId)).toBe(true);

    const owned = new Set([sessionId]);
    await vi.waitFor(() => expect(unifiedExecManager.exitedUnread(owned)).toHaveLength(1), {
      timeout: 5_000,
      interval: 20
    });
    const exitCode = unifiedExecManager.exitedUnread(owned)[0]!.exitCode;
    expect(exitCode).toBe(7);
    expect(unifiedExecManager.exitedUnread(new Set())).toEqual([]);

    const stranger = await asChat('wfr_background_other', 'read', { paths: ['/workspace/src/app.ts'] });
    expect(textOf(stranger)).not.toContain(`Background session ${sessionId}`);

    const later = await asChat('wfr_background_owner', 'read', { paths: ['/workspace/src/app.ts'] });
    expect(textOf(later)).toContain(`Background session ${sessionId} completed`);
    expect(textOf(later)).toContain(`Exit code: ${exitCode}`);
    expect(textOf(later)).toContain('background-e2e-once');
    expect(textOf(later)).not.toContain(`write_stdin(session_id=${sessionId}`);

    await new Promise(resolve => setTimeout(resolve, 5));
    const after = await asChat('wfr_background_owner', 'read', { paths: ['/workspace/src/app.ts'] });
    expect(textOf(after)).not.toContain(`Background session ${sessionId}`);
    expect(unifiedExecManager.exitedUnread(owned)).toEqual([]);
  });

  it('reoffers completed output after the real HTTP connection closes before publication', async () => {
    const requestId = 'wfr_background_disconnect';
    expect(prove(requestId, 'conv-background-disconnect')).toBe('stored');
    const started = await asChat(requestId, 'exec_command', {
      cmd: IS_WINDOWS ? "Start-Sleep -Milliseconds 650; Write-Output 'transport-replay'" : "sleep 0.65; echo transport-replay",
      workdir: '/workspace', yield_time_ms: 250
    });
    expect(failed(started), textOf(started)).toBe(false);
    const id = Number(textOf(started).match(/Process running with session ID (\d+)/)?.[1]);
    expect(Number.isInteger(id), textOf(started)).toBe(true);
    // Match the adjacent real-process test's deadline: PowerShell startup competes with
    // native compilation in the full suite and is not bounded by this command's 650 ms sleep.
    await vi.waitFor(() => expect(unifiedExecManager.exitedUnread(new Set([id]))).toHaveLength(1), {
      timeout: 5_000, interval: 20
    });
    const offer = unifiedExecManager.offerCompletedOutput.bind(unifiedExecManager);
    let publication: Parameters<typeof offer>[1] | undefined;
    let unblock!: () => void;
    const gate = new Promise<void>(resolve => { unblock = resolve; });
    const spy = vi.spyOn(unifiedExecManager, 'offerCompletedOutput').mockImplementation(async (...args) => {
      const result = await offer(...args);
      publication = args[1];
      await gate;
      return result;
    });
    const controller = new AbortController();
    const aborted = fetch(endpoint.url, {
      method: 'POST', signal: controller.signal,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-request-id': requestId },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name: 'read', arguments: { paths: ['/workspace/src/app.ts'] } } })
    }).catch(() => null);
    try {
      await vi.waitFor(() => expect(publication).toBeDefined());
      controller.abort();
      await aborted;
      await vi.waitFor(() => expect(publication?.failed).toBe(true));
    } finally { unblock(); spy.mockRestore(); }
    const replay = await asChat(requestId, 'read', { paths: ['/workspace/src/app.ts'] });
    expect(textOf(replay)).toContain('transport-replay');
    expect(unifiedExecManager.exitedUnread(new Set([id]))).toHaveLength(1);
    const receipt = await asChat(requestId, 'read', { paths: ['/workspace/src/app.ts'] });
    expect(textOf(receipt)).not.toContain('transport-replay');
    expect(unifiedExecManager.exitedUnread(new Set([id]))).toEqual([]);
  });

  it('refuses new commands at the unread-result bound, delivers a result, then admits after automatic receipt', async () => {
    const conversationId = 'conv-background-admission';
    const sessionIds: number[] = [];

    for (let index = 0; index < MAX_UNREAD_EXEC_RESULTS_PER_CONVERSATION; index++) {
      const requestId = `wfr_background_admission_${index}`;
      expect(prove(requestId, conversationId)).toBe('stored');
      const started = await asChat(requestId, 'exec_command', {
        cmd: IS_WINDOWS
          ? `while (!(Test-Path './delivery-release')) { Start-Sleep -Milliseconds 30 }; Write-Output 'owed-${index}'; exit ${index + 1}`
          : `while [ ! -f ./delivery-release ]; do sleep 0.03; done; printf '%s\\n' owed-${index}; exit ${index + 1}`,
        workdir: '/workspace',
        yield_time_ms: 100
      });
      const sessionId = Number(textOf(started).match(/Process running with session ID (\d+)/)?.[1]);
      expect(Number.isInteger(sessionId), textOf(started)).toBe(true);
      sessionIds.push(sessionId);
    }

    await fs.writeFile(path.join(approved, 'delivery-release'), 'ready');
    await vi.waitFor(
      () => expect(backgroundExecObligations(`session-${conversationId}`).exitedUnread.map((row) => row.processId)).toEqual(
        [...sessionIds].sort((left, right) => left - right)
      ),
      { timeout: 8_000, interval: 25 }
    );

    const blockedRequest = 'wfr_background_admission_blocked';
    expect(prove(blockedRequest, conversationId)).toBe('stored');
    const blocked = await asChat(blockedRequest, 'exec_command', {
      cmd: IS_WINDOWS ? "Write-Output 'must-not-run'" : "printf '%s\\n' must-not-run",
      workdir: '/workspace'
    });
    expect(failed(blocked)).toBe(true);
    expect(textOf(blocked)).toContain('EXEC_RESULTS_UNREAD');
    for (const sessionId of sessionIds) expect(textOf(blocked)).toContain(String(sessionId));

    expect(textOf(blocked)).toMatch(/Background session \d+ completed/);
    expect(textOf(blocked)).toContain('owed-');

    const admitted = await asChat(blockedRequest, 'exec_command', {
      cmd: IS_WINDOWS ? "Write-Output 'admitted-after-drain'" : "printf '%s\\n' admitted-after-drain",
      workdir: '/workspace',
      yield_time_ms: 5_000
    });
    expect(failed(admitted), textOf(admitted)).toBe(false);
    expect(textOf(admitted)).toContain('admitted-after-drain');

    for (const sessionId of sessionIds.slice(1)) {
      await asChat(blockedRequest, 'write_stdin', { session_id: sessionId, chars: '' });
    }
    await fs.unlink(path.join(approved, 'delivery-release'));
  });

  it('pings a live session left unpolled once, without blocking work or reaching another chat', async () => {
    expect(prove('wfr_background_unattended', 'conv-background-unattended')).toBe('stored');
    expect(prove('wfr_background_stranger', 'conv-background-stranger')).toBe('stored');
    const started = await asChat('wfr_background_unattended', 'exec_command', {
      cmd: IS_WINDOWS ? 'Start-Sleep -Seconds 30' : 'sleep 30',
      workdir: '/workspace',
      yield_time_ms: 250
    });
    const sessionId = Number(textOf(started).match(/Process running with session ID (\d+)/)?.[1]);
    expect(Number.isInteger(sessionId), textOf(started)).toBe(true);

    try {
      // Inside the threshold a live session is just work in progress, and says nothing.
      const quiet = await asChat('wfr_background_unattended', 'read', { paths: ['/workspace/src/app.ts'] });
      expect(textOf(quiet)).not.toContain(`Background session ${sessionId}`);

      backdateExecAttendanceForTests(sessionId, UNATTENDED_EXEC_NOTICE_MS + 60_000);

      const stranger = await asChat('wfr_background_stranger', 'read', { paths: ['/workspace/src/app.ts'] });
      expect(textOf(stranger)).not.toContain(`Background session ${sessionId}`);

      const pinged = await asChat('wfr_background_unattended', 'read', { paths: ['/workspace/src/app.ts'] });
      expect(textOf(pinged)).toContain(`Background session ${sessionId} has been running unpolled for 3m`);
      expect(textOf(pinged)).toContain(`write_stdin(session_id=${sessionId}, chars="")`);

      // A published reminder is suppressed until attendance starts a new idle span.
      expect(prove('wfr_background_unattended_next', 'conv-background-unattended')).toBe('stored');
      const again = await asChat('wfr_background_unattended_next', 'read', { paths: ['/workspace/src/app.ts'] });
      expect(textOf(again)).not.toContain(`Background session ${sessionId}`);

      // A reminder is not admission pressure. The session it names may be the point of the turn,
      // so unlike a completed unread result it never spends the exec_command budget.
      const admitted = await asChat('wfr_background_unattended', 'exec_command', {
        cmd: IS_WINDOWS ? "Write-Output 'still-admitted'" : "printf '%s\n' still-admitted",
        workdir: '/workspace',
        yield_time_ms: 5_000
      });
      expect(failed(admitted), textOf(admitted)).toBe(false);
      expect(textOf(admitted)).toContain('still-admitted');
    } finally {
      await unifiedExecManager.terminateProcess(sessionId);
    }
  });

  it('restarts the unattended clock when the owner polls, rather than reminding it of what it just did', async () => {
    expect(prove('wfr_background_attended', 'conv-background-attended')).toBe('stored');
    const started = await asChat('wfr_background_attended', 'exec_command', {
      cmd: IS_WINDOWS
        ? "while ($true) { Write-Output 'tick'; Start-Sleep -Milliseconds 200 }"
        : "while true; do printf '%s\n' tick; sleep 0.2; done",
      workdir: '/workspace',
      yield_time_ms: 250
    });
    const sessionId = Number(textOf(started).match(/Process running with session ID (\d+)/)?.[1]);
    expect(Number.isInteger(sessionId), textOf(started)).toBe(true);

    try {
      backdateExecAttendanceForTests(sessionId, UNATTENDED_EXEC_NOTICE_MS + 60_000);
      const polled = await asChat('wfr_background_attended', 'write_stdin', {
        session_id: sessionId,
        chars: '',
        // This assertion is about the attendance clock, not the ordinary model-facing poll
        // cadence. Keep it fast and explicit now that unattended progress polls default to a
        // transcript-friendly 30 second collection window.
        yield_time_ms: 5_000
      });
      expect(failed(polled), textOf(polled)).toBe(false);
      expect(textOf(polled)).toContain('tick');
      // The mark lands before the wait, so the poll cannot report the session it is attending.
      expect(textOf(polled)).not.toContain('has been running unpolled');

      const after = await asChat('wfr_background_attended', 'read', { paths: ['/workspace/src/app.ts'] });
      expect(textOf(after)).not.toContain(`Background session ${sessionId}`);
    } finally {
      await unifiedExecManager.terminateProcess(sessionId);
    }
  });
  // Ported from Chat On Steroids 2.1.34 (a9247655).
  it('names a still-running identical command from the same chat, and still starts the new one', async () => {
    expect(prove('wfr_duplicate_first', 'conv-duplicate')).toBe('stored');
    expect(prove('wfr_duplicate_retry', 'conv-duplicate')).toBe('stored');
    expect(prove('wfr_duplicate_stranger', 'conv-duplicate-stranger')).toBe('stored');
    const cmd = IS_WINDOWS ? 'Start-Sleep -Seconds 30' : 'sleep 30';
    const sessionOf = (result: Awaited<ReturnType<typeof asChat>>) =>
      Number(textOf(result).match(/Process running with session ID (\d+)/)?.[1]);
    const started: number[] = [];
    try {
      const first = await asChat('wfr_duplicate_first', 'exec_command', { cmd, workdir: '/workspace', yield_time_ms: 250 });
      started.push(sessionOf(first));
      expect(Number.isInteger(started[0]), textOf(first)).toBe(true);
      expect(textOf(first)).not.toContain('still running from earlier');

      // Another chat running the same command is its own business.
      const stranger = await asChat('wfr_duplicate_stranger', 'exec_command', { cmd, workdir: '/workspace', yield_time_ms: 250 });
      started.push(sessionOf(stranger));
      expect(textOf(stranger)).not.toContain('still running from earlier');

      // A different folder is a different command.
      await fs.mkdir(path.join(approved, 'elsewhere'), { recursive: true });
      const elsewhere = await asChat('wfr_duplicate_retry', 'exec_command', { cmd, workdir: '/workspace/elsewhere', yield_time_ms: 250 });
      started.push(sessionOf(elsewhere));
      expect(textOf(elsewhere)).not.toContain('still running from earlier');

      // The retry in the same chat and folder is not refused: running twice can be deliberate.
      const retry = await asChat('wfr_duplicate_retry', 'exec_command', { cmd, workdir: '/workspace', yield_time_ms: 250 });
      started.push(sessionOf(retry));
      expect(failed(retry), textOf(retry)).toBe(false);
      expect(Number.isInteger(started[3]), textOf(retry)).toBe(true);
      expect(started[3]).not.toBe(started[0]);
      expect(textOf(retry)).toContain(`still running from earlier in this chat as session ${started[0]} `);
      expect(textOf(retry)).toContain(`write_stdin(session_id=${started[0]}, chars="")`);
      // The structured result is what ChatGPT gives the model; the note must be in it (7c719fee).
      expect(retry.body.result?.structuredContent?.supplemental_context)
        .toContain(`still running from earlier in this chat as session ${started[0]} `);
      expect(first.body.result?.structuredContent).not.toHaveProperty('supplemental_context');

      // Delivery's own appendix (here the reminder about an unpolled session) joins the handler's
      // note in that field instead of replacing it.
      backdateExecAttendanceForTests(started[0]!, UNATTENDED_EXEC_NOTICE_MS + 60_000);
      expect(prove('wfr_duplicate_again', 'conv-duplicate')).toBe('stored');
      const again = await asChat('wfr_duplicate_again', 'exec_command', { cmd, workdir: '/workspace', yield_time_ms: 250 });
      started.push(sessionOf(again));
      const context = String(again.body.result?.structuredContent?.supplemental_context ?? '');
      expect(context).toContain('still running from earlier in this chat');
      expect(context).toContain(`Background session ${started[0]} has been running unpolled`);
      expect(context.indexOf('still running from earlier')).toBeLessThan(context.indexOf(`Background session ${started[0]}`));
    } finally {
      for (const id of started) if (Number.isInteger(id)) await unifiedExecManager.terminateProcess(id);
    }
  });

});

describe('the outcome a shell command is recorded with', () => {
  /** Runs `noteExec` the way a tool does, and reports what the recorder would store. */
  const outcomeOf = (
    result: { exitCode: number | null; timedOut?: boolean },
    preset: ToolOutcome | null = null
  ) => {
    const context: CallContext = {
      startedAt: Date.now(),
      transportKey: null,
      agent: null,
      caller: { transportKey: null, requestId: null, conversationId: null },
      outcome: preset,
      evidence: emptyEvidence()
    };
    runInCallContext(context, () => noteExec(result));
    // Nothing set means the dispatcher's fallback applies, and for a non-error tool result
    // that fallback is `ok` — which is exactly the bug this covers.
    return context.outcome ?? 'ok';
  };

  it('calls a completed non-zero exit the child’s own failure, not a success', () => {
    expect(outcomeOf({ exitCode: 1 })).toBe('process_exit_nonzero');
    expect(outcomeOf({ exitCode: 3 })).toBe('process_exit_nonzero');
  });

  it('leaves a clean exit and a still-running process alone', () => {
    expect(outcomeOf({ exitCode: 0 })).toBe('ok');
    // Still running: it has not failed yet, and saying it did would be a lie about a
    // dev server that is doing exactly what was asked of it.
    expect(outcomeOf({ exitCode: null })).toBe('ok');
  });

  it('blames this connector for a timeout, not the child', () => {
    expect(outcomeOf({ exitCode: null, timedOut: true })).toBe('tool_internal_error');
    expect(outcomeOf({ exitCode: 1, timedOut: true })).toBe('tool_internal_error');
  });

  it('never overwrites an outcome the tool layer set deliberately', () => {
    expect(outcomeOf({ exitCode: 1 }, 'tool_rejected')).toBe('tool_rejected');
  });

  it('does not let the guard downgrade a command error back to ok', () => {
    const context: CallContext = {
      startedAt: Date.now(),
      transportKey: null,
      agent: null,
      caller: { transportKey: null, requestId: null, conversationId: null },
      outcome: null,
      evidence: emptyEvidence()
    };
    runInCallContext(context, () => {
      noteExec({ exitCode: 7 });
      // This is what guard() does when the tool returns a normal ToolResult whose text says
      // the child exited non-zero. The more specific process outcome must survive it.
      noteOutcome('ok');
    });
    expect(context.outcome).toBe('process_exit_nonzero');
  });

  it('records the approved virtual start directory instead of duplicating a native host path', () => {
    const context: CallContext = {
      startedAt: Date.now(),
      transportKey: null,
      agent: null,
      caller: { transportKey: null, requestId: null, conversationId: null },
      outcome: null,
      evidence: emptyEvidence()
    };
    runInCallContext(context, () => noteExecStart({
      directory: '/projects/ParadigmEve',
      root: 'projects',
      allowedRoots: ['projects', 'downloads']
    }));
    expect(context.evidence.execStart).toEqual({
      directory: '/projects/ParadigmEve',
      root: 'projects',
      allowedRoots: ['projects', 'downloads']
    });
  });

  it('records a denied start capability without pretending a child was spawned', () => {
    const context: CallContext = {
      startedAt: Date.now(),
      transportKey: null,
      agent: null,
      caller: { transportKey: null, requestId: null, conversationId: null },
      outcome: null,
      evidence: emptyEvidence()
    };
    runInCallContext(context, () => noteExecStart({ allowedRoots: ['projects'], denied: true }));
    expect(context.evidence.execStart).toEqual({ allowedRoots: ['projects'], denied: true });
    expect(context.evidence.processSessionId).toBeNull();
    expect(context.evidence.running).toBeNull();
  });
});


/**
 * The user's own stop for a ChatGPT turn the page will not stop.
 *
 * The property under test is not "a flag is read" but the whole join: a block is stored against
 * a *conversation*, and the thing arriving over HTTP is a *request id*, so every assertion here
 * goes through the same exact ownership proof the connector uses in production. The two failure
 * directions matter equally — a block that does not reach the rogue chat is useless, and a block
 * that reaches anyone else is worse than useless.
 */
describe('blocked chats', () => {
  const ROGUE = 'conv-blocked-rogue';
  const BYSTANDER = 'conv-innocent-bystander';
  let proofSeq = 0;

  /** Proves one request id belongs to a chat, exactly as the page evidence path would. */
  const owned = (conversationId: string): string => {
    const requestId = `wfr_block_${++proofSeq}`;
    expect(
      observeRequestCorrelation({
        requestId,
        conversationId,
        sessionId: 'session-blocked-chats',
        messageId: `message-block-${proofSeq}`,
        tool: 'read',
        observedAt: Date.now()
      })
    ).toBe('stored');
    return requestId;
  };

  /**
   * The same proof, deliberately late: the page reporting *after* the call has already landed.
   *
   * This is the ordinary order, not an exotic one. A turn's first call races its own evidence,
   * and the wedged page this feature exists for is the slowest reporter there is. The recorder
   * has always waited for exactly this and filed the call under the chat it proves, which is why
   * a blocked chat could be seen running tools in its own timeline.
   */
  const provenLate = (conversationId: string, afterMs: number): string => {
    const seq = ++proofSeq;
    const requestId = `wfr_block_late_${seq}`;
    setTimeout(() => {
      observeRequestCorrelation({
        requestId,
        conversationId,
        sessionId: 'session-blocked-chats',
        messageId: `message-block-${seq}`,
        tool: 'read',
        observedAt: Date.now()
      });
    }, afterMs).unref?.();
    return requestId;
  };

  const readAs = (requestId: string | null, virtualPath = '/workspace/notes.txt'): Promise<any> =>
    modern(
      'tools/call',
      { name: 'read', arguments: { paths: [virtualPath] } },
      requestId ? { 'x-request-id': `${requestId}/att1` } : {}
    );

  beforeEach(() => resetBlockedChatsForTests());
  afterAll(() => resetBlockedChatsForTests());

  it('refuses a blocked chat’s call and tells the model to stop instead of retrying', async () => {
    setChatBlocked(ROGUE, true);
    const reply = await readAs(owned(ROGUE));
    const text = textOf(reply);

    expect(failed(reply)).toBe(true);
    expect(text).toContain('CHAT_BLOCKED');
    // The refusal has to end the turn, so it must forbid the retry loop a bare error invites
    // and name the one action that finishes.
    expect(text).toMatch(/no further tool calls/i);
    expect(text).toMatch(/final answer/i);
    // And no work may have happened behind it: the refusal is the whole result.
    expect(text).not.toContain('/workspace/notes.txt');
  });

  it('blocks every tool the chat has, not only the one it was blocked during', async () => {
    ctx.caps = withCaps({ command: true, create: true, edit: true });
    ctx.readOnly = false;
    setChatBlocked(ROGUE, true);

    for (const call of [
      { name: 'read', arguments: { paths: ['/workspace/notes.txt'] } },
      { name: 'exec_command', arguments: { cmd: 'echo rogue', workdir: '/workspace' } },
      { name: 'apply_patch', arguments: { patch: addPatch('/workspace/blocked.txt', ['nope']) } }
    ]) {
      const reply = await modern('tools/call', call, { 'x-request-id': `${owned(ROGUE)}/att1` });
      expect(textOf(reply), call.name).toContain('CHAT_BLOCKED');
    }
    // apply_patch was refused before it ran, not after it wrote.
    await expect(fs.access(path.join(approved, 'blocked.txt'))).rejects.toThrow();
  });

  it('never touches another chat, or a call it cannot place at all', async () => {
    setChatBlocked(ROGUE, true);

    const other = await readAs(owned(BYSTANDER));
    expect(failed(other)).toBe(false);
    expect(textOf(other)).toContain('/workspace/notes.txt');

    // No proof, no conversation, no block. Refusing here would punish an unrelated chat — or
    // a phone — for a turn this app cannot even show was theirs.
    const unproven = await readAs(null);
    expect(failed(unproven)).toBe(false);
    expect(textOf(unproven)).toContain('/workspace/notes.txt');
  });

  it('refuses the call whose page evidence proves the blocked chat only after it arrives', async () => {
    setChatBlocked(ROGUE, true);

    const reply = await readAs(provenLate(ROGUE, 40));

    expect(failed(reply)).toBe(true);
    expect(textOf(reply)).toContain('CHAT_BLOCKED');
    // The point of the whole gate: the file was never read, so there is nothing to file under
    // the blocked chat's timeline afterwards.
    expect(textOf(reply)).not.toContain('/workspace/notes.txt');
  });

  it('still lets a call through when the page never proves it at all', async () => {
    setChatBlocked(ROGUE, true);

    // The wait is bounded by the same window attribution uses, and it ends the same way:
    // unproven is unproven. A phone, or a chat with no extension behind it, is not the rogue
    // turn and is not refused for failing to prove it is not.
    const reply = await readAs('wfr_block_never_proven');

    expect(failed(reply)).toBe(false);
    expect(textOf(reply)).toContain('/workspace/notes.txt');
  });

  it('gives the chat its tools back the moment it is released, same request id and all', async () => {
    const requestId = owned(ROGUE);
    setChatBlocked(ROGUE, true);
    expect(textOf(await readAs(requestId))).toContain('CHAT_BLOCKED');

    setChatBlocked(ROGUE, false);
    const after = await readAs(requestId);
    expect(failed(after)).toBe(false);
    expect(textOf(after)).toContain('/workspace/notes.txt');
  });
});
