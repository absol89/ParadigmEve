import { promises as fs } from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GOAL_SYSTEM_PROMPT } from '../src/shared/goal.js';

type Handler = (event: unknown, payload: unknown) => Promise<unknown>;
const handlers = new Map<string, Handler>();
const nativeConsent = vi.hoisted(() => vi.fn(async () => ({ response: 1 })));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel)
  },
  BrowserWindow: class {},
  clipboard: { readText: () => '', writeText: () => undefined },
  dialog: { showMessageBox: nativeConsent, showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] })) },
  shell: { openExternal: vi.fn(async () => undefined), openPath: vi.fn(async () => ''), showItemInFolder: vi.fn() },
  nativeTheme: { themeSource: 'system' },
  safeStorage: {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    getSelectedStorageBackend: vi.fn(() => 'dpapi'),
    encryptStringAsync: vi.fn(async (value: string) => Buffer.from(value, 'utf8')),
    decryptStringAsync: vi.fn(async (buffer: Buffer) => ({ result: buffer.toString('utf8'), shouldReEncrypt: false }))
  },
  app: { getPath: () => '', getVersion: vi.fn(() => '2.5.2'), getAppPath: () => process.cwd(), isPackaged: false }
}));

vi.mock('../src/main/extension-path.js', () => ({ extensionDir: () => process.cwd() }));
vi.mock('../src/main/browser.js', () => ({ openInPreferredBrowser: vi.fn(async () => 'chrome.exe') }));
vi.mock('../src/main/setup-assistant.js', () => ({
  openSetupAssistantLink: vi.fn(async () => undefined),
  openParadigmEveChromeProfile: vi.fn(async () => undefined),
  onSetupAssistantChange: vi.fn(() => () => undefined),
  paradigmeEveBrowserWindowOpen: vi.fn(async () => false),
  restoreParadigmEveBrowser: vi.fn(async () => undefined),
  setupAssistantSnapshot: vi.fn(() => ({ stage: 'idle', running: false, detail: '', error: null })),
  startSetupAssistant: vi.fn(async () => ({ stage: 'idle', running: false, detail: '', error: null })),
  stopSetupAssistant: vi.fn(async () => undefined),
  SetupAssistantStoppedError: class SetupAssistantStoppedError extends Error {}
}));

const { defaultConfig, getConfig, initConfigPath, saveConfig } = await import('../src/main/config.js');
const { initSecretsPath } = await import('../src/main/secrets.js');
const { initSessionStore, resetSessionStoreForTests } = await import('../src/main/session/store.js');
const { flushDurable, initDurableStore } = await import('../src/main/durable.js');
const { stopBridge } = await import('../src/main/bridge.js');
const { registerIpc } = await import('../src/main/ipc.js');
const { makeTempDir, removeTempDir } = await import('./helpers.js');

describe('Windows 10 unsandboxed mode IPC boundary', () => {
  let dir: string;
  let containedReady = false;
  let unsandboxedReady = false;
  let currentWindow = {
    setBackgroundColor: vi.fn(),
    setTitleBarOverlay: vi.fn(),
    isDestroyed: () => false,
    webContents: { send: vi.fn() }
  };

  const trustedEvent = () => ({ sender: currentWindow.webContents });
  const setUnsandboxed = (value: unknown, event: { sender: object } = trustedEvent()) =>
    handlers.get('settings:setUnsandboxedProgramsEnabled')!(event, value) as Promise<any>;
  const setUnsandboxedAuto = (value: unknown, event: { sender: object } = trustedEvent()) =>
    handlers.get('settings:setUnsandboxedProgramsAutoApprove')!(event, value) as Promise<any>;
  const save = (patch: unknown, base: unknown = getConfig()) =>
    handlers.get('settings:save')!(trustedEvent(), { patch, base }) as Promise<any>;

  beforeAll(async () => {
    dir = await makeTempDir('clf-win10-ipc-');
    initConfigPath(dir);
    initSecretsPath(dir);
    initSessionStore(dir);
    initDurableStore(dir);
    registerIpc(
      () => currentWindow as any,
      () => undefined,
      null,
      undefined,
      () => containedReady,
      () => unsandboxedReady
    );
  });

  afterAll(async () => {
    await stopBridge();
    await flushDurable();
    resetSessionStoreForTests();
    await removeTempDir(dir);
  });

  beforeEach(async () => {
    containedReady = false;
    unsandboxedReady = false;
    nativeConsent.mockReset().mockResolvedValue({ response: 1 });
    await saveConfig({ ...defaultConfig(), roots: [], readOnly: false });
  });

  it('governs unsandboxed opt-in and auto-approve separately from sandbox-only settings and Win11 readiness', async () => {
    expect(getConfig().unsandboxedProgramsEnabled).toBe(false);
    expect(getConfig().unsandboxedProgramsAutoApprove).toBe(false);

    await save({ unsandboxedProgramsEnabled: true, unsandboxedProgramsAutoApprove: true });
    await save({ ...getConfig(), unsandboxedProgramsEnabled: true, unsandboxedProgramsAutoApprove: true });
    expect(getConfig().unsandboxedProgramsEnabled).toBe(false);
    expect(getConfig().unsandboxedProgramsAutoApprove).toBe(false);

    expect(await setUnsandboxed(true)).toMatchObject({ ok: false, error: 'UNSANDBOXED_PROGRAMS_UNAVAILABLE' });
    expect(await setUnsandboxedAuto(true)).toMatchObject({ ok: false, error: 'UNSANDBOXED_PROGRAMS_UNAVAILABLE' });

    unsandboxedReady = true;
    expect(await setUnsandboxed(true)).toMatchObject({ ok: false, error: 'UNSANDBOXED_PROGRAMS_UNAVAILABLE' });

    await saveConfig({ ...getConfig(), roots: [{ name: 'work', path: dir }], readOnly: true });
    expect(await setUnsandboxed(true)).toMatchObject({ ok: false, error: 'UNSANDBOXED_PROGRAMS_UNAVAILABLE' });

    await saveConfig({ ...getConfig(), readOnly: false, containedProgramsEnabled: true, containedProgramsAutoApprove: true });
    expect(await setUnsandboxed(true, { sender: {} })).toMatchObject({ ok: false });
    expect(await setUnsandboxed('true')).toMatchObject({ ok: false });
    expect(await setUnsandboxedAuto(true)).toMatchObject({ ok: false, error: 'UNSANDBOXED_PROGRAMS_UNAVAILABLE' });

    containedReady = true;
    const win11State = await handlers.get('state:get')!(trustedEvent(), undefined) as any;
    expect(win11State.data).toMatchObject({
      containedProgramsAvailable: true,
      unsandboxedProgramsAvailable: true
    });
    expect(await setUnsandboxed(true)).toMatchObject({ ok: true });
    expect(getConfig()).toMatchObject({ containedProgramsAutoApprove: true, unsandboxedProgramsAutoApprove: false });
    expect(await setUnsandboxedAuto(true)).toMatchObject({ ok: true });
    expect(await setUnsandboxed(false)).toMatchObject({ ok: true });
    expect(getConfig()).toMatchObject({ containedProgramsEnabled: true, containedProgramsAutoApprove: true,
      unsandboxedProgramsEnabled: false, unsandboxedProgramsAutoApprove: false });
    containedReady = false;
    nativeConsent.mockResolvedValueOnce({ response: 0 });
    expect(await setUnsandboxed(true)).toMatchObject({ ok: false, error: 'UNSANDBOXED_PROGRAMS_CONSENT_NOT_GRANTED' });
    expect(getConfig().unsandboxedProgramsEnabled).toBe(false);
    const enabledReply = await setUnsandboxed(true);
    expect(enabledReply).toMatchObject({
      ok: true,
      data: {
        containedProgramsAvailable: false,
        unsandboxedProgramsAvailable: true,
        config: {
          unsandboxedProgramsEnabled: true,
          unsandboxedProgramsAutoApprove: false,
          capabilities: { command: false }
        }
      }
    });

    expect(await setUnsandboxedAuto(true, { sender: {} })).toMatchObject({ ok: false });
    nativeConsent.mockResolvedValueOnce({ response: 0 });
    expect(await setUnsandboxedAuto(true)).toMatchObject({ ok: false, error: 'UNSANDBOXED_PROGRAMS_CONSENT_NOT_GRANTED' });
    expect(getConfig().unsandboxedProgramsAutoApprove).toBe(false);
    const autoReply = await setUnsandboxedAuto(true);
    expect(autoReply).toMatchObject({
      ok: true,
      data: {
        config: {
          unsandboxedProgramsEnabled: true,
          unsandboxedProgramsAutoApprove: true,
          capabilities: { command: false }
        }
      }
    });

    unsandboxedReady = false;
    const disabledReply = await setUnsandboxed(false);
    expect(disabledReply).toMatchObject({
      ok: true,
      data: {
        containedProgramsAvailable: false,
        unsandboxedProgramsAvailable: false,
        config: {
          unsandboxedProgramsEnabled: false,
          unsandboxedProgramsAutoApprove: false,
          capabilities: { command: false }
        }
      }
    });
  });
});

describe('Windows 10 unsandboxed renderer labels and controls', () => {
  let dom: JSDOM | null = null;

  afterEach(() => {
    dom?.window.close();
    dom = null;
    vi.resetModules();
  });

  it('shows positive host and auto switches and selects auto by mode', async () => {
    const html = await fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'index.html'), 'utf8');
    dom = new JSDOM(html, { url: 'https://local.test/', pretendToBeVisual: true });
    const w = dom.window;
    Object.assign(globalThis, {
      window: w,
      document: w.document,
      HTMLElement: w.HTMLElement,
      Element: w.Element,
      Node: w.Node,
      DocumentFragment: w.DocumentFragment,
      HTMLInputElement: w.HTMLInputElement,
      HTMLSelectElement: w.HTMLSelectElement,
      HTMLTextAreaElement: w.HTMLTextAreaElement,
      HTMLButtonElement: w.HTMLButtonElement
    });
    if (!(w.HTMLElement.prototype as any).scrollIntoView) (w.HTMLElement.prototype as any).scrollIntoView = () => {};

    let stateListener: (next: any) => void = () => undefined;
    const baseConfig = {
      onboarding: { complete: false },
      roots: [{ name: 'repo', path: 'C:\\repo' }],
      readOnly: false,
      containedProgramsEnabled: true,
      containedProgramsAutoApprove: true,
      unsandboxedProgramsEnabled: false,
      unsandboxedProgramsAutoApprove: false,
      capabilities: {
        browse: true, search: true, read: true, metadata: true,
        create: false, edit: false, move: false, deleteFile: false, command: false,
        screen: false, control: false, clipboardRead: false, clipboardWrite: false
      },
      tunnel: { kind: 'openai', tunnelId: 'tunnel_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', desktopTunnelId: '', binaryPath: '' },
      ui: { minimizeToTray: true, autoConnect: false, privacyScreenshots: false, theme: 'light' },
      sessions: { record: true, retainDays: 30, advisoryTokens: 300000, limitTokens: 400000 },
      compaction: { auto: true, autoTokens: 300000 },
      multiAgent: { enabled: false, maxWorkers: 2, allowUnattributedCalls: false, recoverAgentTabs: true },
      mcp: { connectorName: 'Eve', instructions: '' },
      goal: {
        enabled: false,
        models: { openrouter: ['deepseek/deepseek-v4-flash'], custom: [] },
        reasoning: 'default' as const,
        prompt: DEFAULT_GOAL_SYSTEM_PROMPT
      }
    };
    const initialState: any = {
      config: baseConfig,
      containedProgramsAvailable: false,
      unsandboxedProgramsAvailable: true,
      status: { state: 'disconnected', detail: '', publicUrl: null, localUrl: null, handshakeAt: null, lastRequestAt: null, lastToolCallAt: null, health: null, surfaces: [] },
      hasApiKey: false,
      hasGoalKey: false,
      resolvedBinary: null,
      bundledTunnelVersion: null,
      bridge: { running: true, port: 8765, paired: false, present: false, lastSeenAt: null, extensionVersion: null },
      update: { current: '2.5.2', latest: null, stage: 'idle', error: null, checkedAt: null }
    };

    const calls: Array<{ method: string; enabled: boolean }> = [];
    const ok = (data: any) => Promise.resolve({ ok: true, data });
    const api: any = new Proxy({
      getState: () => ok(initialState),
      getLog: () => ok([]),
      getSwarm: () => ok({ running: false, runId: null, agents: [], maxWorkers: 2, pendingReports: 0 }),
      onStateChanged: (fn: any) => { stateListener = fn; return () => undefined; },
      onLogEntry: () => () => undefined,
      onSwarmChanged: () => () => undefined,
      onSessionChanged: () => () => undefined,
      listSessions: () => ok({ sessions: [], activeId: null, pressure: [] }),
      setContainedProgramsEnabled: (enabled: boolean) => {
        calls.push({ method: 'setContainedProgramsEnabled', enabled });
        return ok({ ...structuredClone(initialState), config: { ...baseConfig, containedProgramsEnabled: enabled } });
      },
      setUnsandboxedProgramsEnabled: (enabled: boolean) => {
        calls.push({ method: 'setUnsandboxedProgramsEnabled', enabled });
        return ok({
          ...structuredClone(initialState),
          config: { ...baseConfig, unsandboxedProgramsEnabled: enabled, unsandboxedProgramsAutoApprove: false }
        });
      },
      setUnsandboxedProgramsAutoApprove: (enabled: boolean) => {
        calls.push({ method: 'setUnsandboxedProgramsAutoApprove', enabled });
        return ok({
          ...structuredClone(initialState),
          config: { ...baseConfig, unsandboxedProgramsEnabled: true, unsandboxedProgramsAutoApprove: enabled }
        });
      }
    }, { get(target, prop) { if (prop in target) return (target as any)[prop]; return (..._args: any[]) => ok(null); } });
    Object.defineProperty(w, 'api', { value: api, configurable: true });

    await import('../src/renderer/main.js');
    await new Promise(resolve => setTimeout(resolve, 0));

    const runGroup = w.document.querySelector('[data-group="run"]')!;
    const inputs = [...runGroup.querySelectorAll<HTMLInputElement>('input')];
    expect(inputs).toHaveLength(3);
    expect(inputs.map(input => [input.disabled, input.checked])).toEqual([[false, false], [false, false], [true, false]]);
    expect(runGroup.querySelector('.group-count')?.textContent).toBe('Off');
    expect(runGroup.textContent).toContain('Run unsandboxed');
    expect(runGroup.textContent).toContain('outside approved folders');
    expect(runGroup.textContent).toContain('Auto-approve in approved folders');
    expect(w.document.getElementById('antigravityShell')).toBeNull();

    inputs[0]!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls[0]).toEqual({ method: 'setUnsandboxedProgramsEnabled', enabled: true });
    expect(runGroup.querySelector('.group-count')?.textContent).toBe('On (unsandboxed)');
    expect(inputs.map(input => [input.disabled, input.checked])).toEqual([[false, true], [false, true], [false, false]]);

    inputs[2]!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls[1]).toEqual({ method: 'setUnsandboxedProgramsAutoApprove', enabled: true });
    expect(runGroup.querySelector('.group-count')?.textContent).toBe('On (unsandboxed · auto)');
    expect(inputs.map(input => [input.disabled, input.checked])).toEqual([[false, true], [false, true], [false, true]]);

    stateListener({ ...structuredClone(initialState), containedProgramsAvailable: true });
    expect(inputs.map(input => input.checked)).toEqual([true, false, true]);
    inputs[1]!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls[2]).toEqual({ method: 'setUnsandboxedProgramsEnabled', enabled: true });
    expect(inputs.map(input => input.checked)).toEqual([true, true, false]);
    stateListener({
      ...structuredClone(initialState),
      containedProgramsAvailable: true,
      unsandboxedProgramsAvailable: false,
      config: { ...baseConfig, containedProgramsEnabled: true, containedProgramsAutoApprove: false }
    });
    expect(runGroup.querySelector('.group-count')?.textContent).toBe('On');
    expect(runGroup.textContent).toContain('Original files stay unchanged.');
    expect(runGroup.textContent).toContain('Auto-approve in approved folders');
    expect(runGroup.textContent).toContain('Run unsandboxed');
    expect(inputs.map(input => [input.disabled, input.checked])).toEqual([[false, true], [true, false], [false, false]]);

    stateListener({
      ...structuredClone(initialState),
      containedProgramsAvailable: false,
      unsandboxedProgramsAvailable: false,
      config: {
        ...baseConfig,
        containedProgramsEnabled: false,
        containedProgramsAutoApprove: false,
        unsandboxedProgramsEnabled: false,
        unsandboxedProgramsAutoApprove: false
      }
    });
    expect(runGroup.querySelector('.group-count')?.textContent).toBe('Unavailable');
    expect(inputs.every(input => input.disabled && !input.checked)).toBe(true);
  });
});
