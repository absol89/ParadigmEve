import { describe, expect, it, vi } from 'vitest';
import type { MessageBoxOptions } from 'electron';
import { createNativeCommandApprovalPresenter, nativeCommandDetail } from '../src/main/codex/command-approval-native.js';

const request = () => ({
  id: 'fixture-request', expiresAt: 1_000, network: 'denied' as const,
  binding: {
    owner: { sessionId: 'owner-1', runId: null, workerId: null },
    argv: ['C:\\Toolchain\\fixture.exe', 'two words', 'a\nline', '\u202Eraw'] as const,
    initialInput: 'a\tb',
    cwd: 'C:\\Approved\\project',
    cwdIdentity: 'cwd',
    root: { grantId: 'root', canonicalPath: 'C:\\Approved', identity: 'root-id', revision: '1' },
    policy: { backend: 'qualified-fixture', fingerprint: 'version' }
  }
});

describe('app-owned native command approval presenter', () => {
  it('uses the trusted parent, exact escaped argument boundaries, scope and deny defaults', async () => {
    const parent = {};
    const resolveWindow = vi.fn(() => parent);
    const showMessageBox = vi.fn(async (_parent: object, _options: MessageBoxOptions) => ({ response: 1 }));
    const present = createNativeCommandApprovalPresenter({
      resolveWindow, isWindowLive: () => true, showMessageBox, now: () => 0
    });
    const input = request();
    expect(await present(input, new AbortController().signal)).toBe('allow_once');
    expect(resolveWindow).toHaveBeenCalledWith(input.binding.owner);
    const [window, options] = showMessageBox.mock.calls[0]!;
    expect(window).toBe(parent);
    expect(options).toMatchObject({ buttons: ['Deny', 'Run once'], defaultId: 0, cancelId: 0, noLink: true });
    const rows = options.detail!.split('\n');
    expect(rows.filter(row => row.startsWith('  argv[')).map(row => JSON.parse(row.split(' = ')[1]!))).toEqual(input.binding.argv);
    expect(options.detail).toContain('\\u202e');
    expect(options.detail).not.toContain('\u202E');
    expect(options.detail).toContain('Initial terminal input: "a\\tb"');
    expect(options.detail).toContain('Approved folder: ' + JSON.stringify(input.binding.root.canonicalPath));
    expect(options.detail).toContain('Network: Blocked');
  });

  it('does not open when the exact view cannot be displayed or a live parent is unavailable', async () => {
    expect(nativeCommandDetail({ ...request(), binding: { ...request().binding, argv: ['x', 'w'.repeat(1600)] } })).toBeNull();
    expect(nativeCommandDetail({ ...request(), network: 'allowed' })).toContain('Network: Allowed for this run');
    const showMessageBox = vi.fn();
    const present = createNativeCommandApprovalPresenter({
      resolveWindow: () => null, isWindowLive: () => false, showMessageBox, now: () => 0
    });
    expect(await present(request(), new AbortController().signal)).toBe('deny');
    expect(showMessageBox).not.toHaveBeenCalled();
  });

  it.each(['close', 'expired', 'retargeted', 'dialog-error'] as const)('denies on %s', async mode => {
    let parent = {};
    let now = 0;
    const present = createNativeCommandApprovalPresenter({
      resolveWindow: () => parent, isWindowLive: () => true, now: () => now,
      showMessageBox: async () => {
        if (mode === 'dialog-error') throw new Error('dialog failed');
        if (mode === 'expired') now = request().expiresAt;
        if (mode === 'retargeted') parent = {};
        return { response: mode === 'close' ? 0 : 1 };
      }
    });
    expect(await present(request(), new AbortController().signal)).toBe('deny');
  });

  it('discloses offline snapshot scope and escapes exact selected names without prompt injection', async () => {
    const parent = {};
    const showMessageBox = vi.fn(async (_parent: object, _options: MessageBoxOptions) => ({ response: 0 }));
    const present = createNativeCommandApprovalPresenter({
      resolveWindow: () => parent, isWindowLive: () => true, showMessageBox, now: () => 0
    });
    const files = ['notes.txt', 'x\nRun once\u202E.ps1', 'spaces and "quotes".txt'];
    expect(await present(request(), new AbortController().signal, files)).toBe('deny');
    const options = showMessageBox.mock.calls[0]![1];
    expect(options.detail).toContain('Runs offline against a snapshot. Original files stay unchanged.');
    expect(options.detail).toContain('\\u202e');
    const rows = options.detail!.split('\n').filter(row => row.startsWith('  input['));
    expect(rows.map(row => JSON.parse(row.slice(row.indexOf(' = ') + 3)))).toEqual(files);
    expect(options.detail!.split('\n')).not.toContain('Run once');
    expect(options.buttons).toEqual(['Deny', 'Run once']);
    expect(nativeCommandDetail(request())).not.toContain('snapshot');
    expect(nativeCommandDetail(request(), [])).toContain('Selected snapshot inputs: none');
  });

  it('refuses snapshot detail overflow and incompatible network scope without opening a dialog', async () => {
    const parent = {};
    const showMessageBox = vi.fn();
    const present = createNativeCommandApprovalPresenter({
      resolveWindow: () => parent, isWindowLive: () => true, showMessageBox, now: () => 0
    });
    const signal = new AbortController().signal;
    expect(await present(request(), signal, ['x'.repeat(1401)])).toBe('deny');
    expect(await present(request(), signal, Array.from({ length: 19 }, (_, i) => `input-${i}`))).toBe('deny');
    expect(await present({ ...request(), network: 'allowed' }, signal, ['private.txt'])).toBe('deny');
    expect(showMessageBox).not.toHaveBeenCalled();
  });

  it('dismisses pending native approval on cancel and ignores a late allow', async () => {
    const parent = {};
    const controller = new AbortController();
    let finish!: (value: { response: number }) => void;
    let nativeSignal: AbortSignal | undefined;
    const present = createNativeCommandApprovalPresenter({
      resolveWindow: () => parent, isWindowLive: () => true, now: () => 0,
      showMessageBox: async (_window, options) => {
        nativeSignal = options.signal;
        return new Promise(resolve => { finish = resolve; });
      }
    });
    const pending = present(request(), controller.signal);
    await Promise.resolve();
    expect(nativeSignal?.aborted).toBe(false);
    controller.abort();
    expect(nativeSignal?.aborted).toBe(true);
    expect(await pending).toBe('deny');
    finish({ response: 1 });
  });
});

describe('tray-only native approval delivery', () => {
  it.each(['allow', 'cancel', 'revoked', 'denied-before-open'] as const)(
    'uses a transient topmost owner and fails closed: %s', async mode => {
      const shown = vi.fn();
      const destroy = vi.fn();
      const created = vi.fn();
      let finish!: (value: { response: number }) => void;
      const showMessageBox = vi.fn((_window: object, options: MessageBoxOptions) =>
        new Promise<{ response: number }>(resolve => {
          finish = resolve;
          options.signal?.addEventListener('abort', () => resolve({ response: 0 }), { once: true });
        }));
      vi.doMock('electron', () => ({
        BaseWindow: class {
          constructor(options: unknown) { created(options); }
          showInactive = shown;
          isDestroyed = () => false;
          destroy = destroy;
        },
        dialog: { showMessageBox }
      }));
      try {
        const { createElectronCommandApprovalPresenter } = await import('../src/main/codex/command-approval-native.js');
        let authorized = mode !== 'denied-before-open';
        const controller = new AbortController();
        const present = createElectronCommandApprovalPresenter(() => authorized);
        const pending = present({ ...request(), expiresAt: performance.now() + 10_000 }, controller.signal);
        if (!authorized) {
          expect(await pending).toBe('deny');
          expect(created).not.toHaveBeenCalled();
          return;
        }
        await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledOnce());
        expect(created).toHaveBeenCalledWith(expect.objectContaining({ alwaysOnTop: true, show: false, skipTaskbar: true }));
        expect(shown).toHaveBeenCalledOnce();
        expect(showMessageBox.mock.calls[0]![1]).toMatchObject({ defaultId: 0, cancelId: 0 });
        if (mode === 'cancel') controller.abort();
        else {
          if (mode === 'revoked') authorized = false;
          finish({ response: 1 });
        }
        expect(await pending).toBe(mode === 'allow' ? 'allow_once' : 'deny');
        await vi.waitFor(() => expect(destroy).toHaveBeenCalledOnce());
      } finally {
        vi.doUnmock('electron');
      }
    }
  );
});
