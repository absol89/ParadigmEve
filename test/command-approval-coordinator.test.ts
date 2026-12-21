import { describe, expect, it, vi } from 'vitest';
import { createCommandApprovalCoordinator, type CommandIntent, type QualifiedCommand } from '../src/main/codex/command-approval-coordinator.js';

const intent: CommandIntent = { argv: ['fixture', '--check'], cwd: '/project', initialInput: null };
const prepared = (): QualifiedCommand => ({
  executableIdentity: 'executable-1',
  network: 'denied',
  autoApproveScope: null,
  binding: {
    owner: { sessionId: 'owner-1', runId: null, workerId: null },
    argv: ['/toolchain/fixture', '--check'],
    initialInput: null,
    cwd: '/project',
    cwdIdentity: 'cwd-identity',
    policy: { backend: 'qualified-fixture-backend', fingerprint: 'version-1' },
    root: { grantId: 'grant-1', canonicalPath: '/project', identity: 'root-identity', revision: '1' }
  }
});

describe('contained command approval coordinator', () => {
  it('uses only a native decision and dispatches the canonical snapshot exactly once', async () => {
    const resolveLive = vi.fn(async () => prepared());
    const showNativeDecision = vi.fn(async () => 'allow_once' as const);
    const dispatchPinned = vi.fn((_command: QualifiedCommand, _signal: AbortSignal) => 'launched');
    const coordinator = createCommandApprovalCoordinator({ resolveLive, showNativeDecision, dispatchPinned });
    expect(await coordinator.submit({ ...intent, approval: 'allow_once' } as CommandIntent)).toEqual({ ok: true, approval: 'native-allow-once', dispatched: 'launched' });
    expect(resolveLive).toHaveBeenCalledTimes(2);
    expect(showNativeDecision).toHaveBeenCalledTimes(1);
    expect(dispatchPinned).toHaveBeenCalledTimes(1);
    expect(dispatchPinned.mock.calls[0]?.[0].binding.argv).toEqual(['/toolchain/fixture', '--check']);
  });

  it.each([
    ['owner', (q: QualifiedCommand) => ({ ...q, binding: { ...q.binding, owner: { ...q.binding.owner, sessionId: 'new-owner' } } })],
    ['root revision', (q: QualifiedCommand) => ({ ...q, binding: { ...q.binding, root: { ...q.binding.root, revision: '2' } } })],
    ['working directory identity', (q: QualifiedCommand) => ({ ...q, binding: { ...q.binding, cwdIdentity: 'new-id' } })],
    ['executable identity', (q: QualifiedCommand) => ({ ...q, executableIdentity: 'new-executable-id' })],
    ['argument scope', (q: QualifiedCommand) => ({ ...q, binding: { ...q.binding, argv: ['/toolchain/fixture', '--other'] as const } })],
    ['initial input', (q: QualifiedCommand) => ({ ...q, binding: { ...q.binding, initialInput: 'different packet' } })],
    ['policy fingerprint', (q: QualifiedCommand) => ({ ...q, binding: { ...q.binding, policy: { ...q.binding.policy, fingerprint: 'version-2' } } })],
    ['backend', (q: QualifiedCommand) => ({ ...q, binding: { ...q.binding, policy: { ...q.binding.policy, backend: 'other' } } })],
    ['network access', (q: QualifiedCommand) => ({ ...q, network: 'allowed' as const })],
    ['revoked permission', () => null]
  ] as const)('rejects human approval if %s changed', async (_label, change) => {
    const resolveLive = vi.fn<() => Promise<QualifiedCommand | null>>()
      .mockResolvedValueOnce(prepared()).mockResolvedValueOnce(change(prepared()));
    const dispatchPinned = vi.fn();
    const coordinator = createCommandApprovalCoordinator({
      resolveLive, showNativeDecision: async () => 'allow_once', dispatchPinned
    });
    expect(await coordinator.submit(intent)).toEqual({ ok: false, reason: 'changed-or-expired' });
    expect(dispatchPinned).not.toHaveBeenCalled();
  });

  it('honors expiry and owner or grant cancellation while the dialog is open', async () => {
    for (const invalidate of ['expire', 'owner', 'grant'] as const) {
      let now = 0;
      const dispatchPinned = vi.fn();
      const coordinator = createCommandApprovalCoordinator({
        resolveLive: async () => prepared(), dispatchPinned, now: () => now,
        showNativeDecision: async request => {
          if (invalidate === 'expire') now = request.expiresAt;
          if (invalidate === 'owner') coordinator.cancelOwner(request.binding.owner);
          if (invalidate === 'grant') coordinator.revokeRoot(request.binding.root.grantId);
          return 'allow_once';
        }
      });
      expect(await coordinator.submit(intent)).toEqual({ ok: false, reason: 'changed-or-expired' });
      expect(dispatchPinned).not.toHaveBeenCalled();
    }
  });

  it('does not trust caller-supplied approval, and can auto-approve only qualified offline project work', async () => {
    const dispatchPinned = vi.fn();
    const showNativeDecision = vi.fn(async () => 'deny' as const);
    let command = prepared();
    const coordinator = createCommandApprovalCoordinator({ resolveLive: async () => command, showNativeDecision, dispatchPinned });
    expect(await coordinator.submit({ ...intent, approval: 'allow_once' } as CommandIntent)).toEqual({ ok: false, reason: 'denied' });
    command = { ...command, network: 'allowed', autoApproveScope: 'verified-project-only' };
    expect(await coordinator.submit(intent)).toEqual({ ok: false, reason: 'denied' });
    expect(showNativeDecision).toHaveBeenCalledTimes(2);
    expect(dispatchPinned).not.toHaveBeenCalled();
    command = { ...command, network: 'denied' };
    expect((await coordinator.submit(intent)).ok).toBe(true);
    expect(showNativeDecision).toHaveBeenCalledTimes(2);
    expect(dispatchPinned).toHaveBeenCalledTimes(1);
  });

  it('does not dispatch on abort, callback failure or an unavailable qualified backend', async () => {
    const dispatchPinned = vi.fn();
    const controller = new AbortController();
    const coordinator = createCommandApprovalCoordinator({
      resolveLive: async () => prepared(), dispatchPinned,
      showNativeDecision: async () => { controller.abort(); return 'allow_once'; }
    });
    expect((await coordinator.submit(intent, controller.signal)).ok).toBe(false);
    const unavailable = createCommandApprovalCoordinator({
      resolveLive: async () => null,
      showNativeDecision: async () => { throw new Error('dialog should not be needed'); }, dispatchPinned
    });
    expect(await unavailable.submit(intent)).toEqual({ ok: false, reason: 'unavailable' });
    const broken = createCommandApprovalCoordinator({
      resolveLive: async () => prepared(),
      showNativeDecision: async () => { throw new Error('dialog closed'); }, dispatchPinned
    });
    expect(await broken.submit(intent)).toEqual({ ok: false, reason: 'denied' });
    expect(dispatchPinned).not.toHaveBeenCalled();
  });
});
