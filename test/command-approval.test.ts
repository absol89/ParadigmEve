import { describe, expect, it } from 'vitest';
import { createCommandApprovalLifecycle, type CommandApprovalBinding } from '../src/main/codex/command-approval.js';

const fixture = (): CommandApprovalBinding => ({
  owner: { sessionId: 'session', runId: 'run', workerId: 'worker' },
  argv: ['fixture-program', 'fixture input'],
  initialInput: null,
  cwd: '/fixture/approved/subdir',
  cwdIdentity: 'original-working-directory',
  root: { grantId: 'approved-grant', canonicalPath: '/fixture/approved', identity: 'original-root-directory', revision: 'r1' },
  policy: { backend: 'test-confined-runner', fingerprint: 'policy-v1' }
});

describe('one-shot command approval lifecycle', () => {
  it('only consumes an exact approval once, and cancels outstanding duplicate approvals independently', () => {
    const lifecycle = createCommandApprovalLifecycle();
    const first = lifecycle.request(fixture())!;
    const duplicate = lifecycle.request(fixture())!;
    expect(first.id).not.toBe(duplicate.id);
    expect(lifecycle.consume(first.id, fixture())).toBe(false);
    expect(lifecycle.resolveTrustedDecision(first.id, fixture(), 'yes' as never)).toBe(false);
    expect(lifecycle.consume(first.id, fixture())).toBe(false);
    expect(lifecycle.resolveTrustedDecision(first.id, fixture(), 'allow_once')).toBe(true);
    expect(lifecycle.resolveTrustedDecision(first.id, fixture(), 'allow_once')).toBe(false);
    expect(lifecycle.consume(duplicate.id, fixture())).toBe(false);
    expect(lifecycle.consume(first.id, fixture())).toBe(true);
    expect(lifecycle.consume(first.id, fixture())).toBe(false);
    expect(lifecycle.resolveTrustedDecision(first.id, fixture(), 'allow_once')).toBe(false);
    expect(lifecycle.cancel(duplicate.id)).toBe(true);
  });

  it('snapshots its own immutable binding rather than retaining caller-owned argv or grant state', () => {
    const lifecycle = createCommandApprovalLifecycle();
    const base = fixture();
    const mutable = { ...base, argv: ['fixture-program', 'fixture input'] as [string, string], root: { ...base.root } };
    const pending = lifecycle.request(mutable)!;
    mutable.argv[1] = 'different argument';
    mutable.root.revision = 'r2';
    expect(pending.binding).toEqual(fixture());
    expect(Object.isFrozen(pending.binding.argv)).toBe(true);
    expect(Object.isFrozen(pending.binding.root)).toBe(true);
    expect(Object.isFrozen(pending.binding.owner)).toBe(true);
    expect(Object.isFrozen(pending.binding.policy)).toBe(true);
    expect(lifecycle.resolveTrustedDecision(pending.id, mutable, 'allow_once')).toBe(false);
    expect(lifecycle.resolveTrustedDecision(pending.id, fixture(), 'allow_once')).toBe(false);
  });

  it.each([
    ['executable', (b: CommandApprovalBinding) => ({ ...b, argv: ['different-program', ...b.argv.slice(1)] as const })],
    ['argument boundary', (b: CommandApprovalBinding) => ({ ...b, argv: ['fixture-program', 'fixture', 'input'] as const })],
    ['initial input', (b: CommandApprovalBinding) => ({ ...b, initialInput: 'different initial input' })],
    ['working directory', (b: CommandApprovalBinding) => ({ ...b, cwd: '/fixture/approved/other' })],
    ['working directory identity', (b: CommandApprovalBinding) => ({ ...b, cwdIdentity: 'replaced' })],
    ['root grant', (b: CommandApprovalBinding) => ({ ...b, root: { ...b.root, grantId: 'different-grant' } })],
    ['root path', (b: CommandApprovalBinding) => ({ ...b, root: { ...b.root, canonicalPath: '/fixture/other' } })],
    ['root identity', (b: CommandApprovalBinding) => ({ ...b, root: { ...b.root, identity: 'replaced-root' } })],
    ['grant revision', (b: CommandApprovalBinding) => ({ ...b, root: { ...b.root, revision: 'r2' } })],
    ['backend', (b: CommandApprovalBinding) => ({ ...b, policy: { ...b.policy, backend: 'unexpected-backend' } })],
    ['policy', (b: CommandApprovalBinding) => ({ ...b, policy: { ...b.policy, fingerprint: 'policy-v2' } })],
    ['session', (b: CommandApprovalBinding) => ({ ...b, owner: { ...b.owner, sessionId: 'another-session' } })],
    ['run', (b: CommandApprovalBinding) => ({ ...b, owner: { ...b.owner, runId: 'next-run' } })],
    ['worker', (b: CommandApprovalBinding) => ({ ...b, owner: { ...b.owner, workerId: 'another-worker' } })]
  ] as const)('rejects approval or consumption when %s changes', (_name, update) => {
    const lifecycle = createCommandApprovalLifecycle();
    const wrongDecision = lifecycle.request(fixture())!;
    expect(lifecycle.resolveTrustedDecision(wrongDecision.id, update(fixture()), 'allow_once')).toBe(false);
    expect(lifecycle.consume(wrongDecision.id, fixture())).toBe(false);
    const stale = lifecycle.request(fixture())!;
    expect(lifecycle.resolveTrustedDecision(stale.id, fixture(), 'allow_once')).toBe(true);
    expect(lifecycle.consume(stale.id, update(fixture()))).toBe(false);
    expect(lifecycle.consume(stale.id, fixture())).toBe(false);
  });

  it('expires pending and already approved requests on the deadline', () => {
    let time = 10;
    const lifecycle = createCommandApprovalLifecycle(() => time);
    const pending = lifecycle.request(fixture())!;
    const approved = lifecycle.request(fixture())!;
    expect(lifecycle.resolveTrustedDecision(approved.id, fixture(), 'allow_once')).toBe(true);
    time = pending.expiresAt;
    expect(lifecycle.resolveTrustedDecision(pending.id, fixture(), 'allow_once')).toBe(false);
    expect(lifecycle.consume(approved.id, fixture())).toBe(false);
  });

  it('honors explicit denial, cancellation, owner invalidation and root revocation', () => {
    const lifecycle = createCommandApprovalLifecycle();
    const base = fixture();
    const denied = lifecycle.request(base)!;
    const cancelled = lifecycle.request(base)!;
    const cancelledOwner = lifecycle.request(base)!;
    const removedRoot = lifecycle.request({ ...base, owner: { ...base.owner, sessionId: 'next-session' } })!;
    const separate = lifecycle.request({ ...base, root: { ...base.root, grantId: 'separate-root' }, owner: { ...base.owner, workerId: 'other-worker' } })!;
    expect(lifecycle.resolveTrustedDecision(denied.id, base, 'deny')).toBe(true);
    expect(lifecycle.resolveTrustedDecision(cancelled.id, base, 'allow_once')).toBe(true);
    expect(lifecycle.cancel(cancelled.id)).toBe(true);
    expect(lifecycle.resolveTrustedDecision(cancelledOwner.id, base, 'allow_once')).toBe(true);
    expect(lifecycle.cancelOwner(base.owner)).toBe(1);
    expect(lifecycle.revokeRoot(base.root.grantId)).toBe(1);
    expect(lifecycle.consume(denied.id, base)).toBe(false);
    expect(lifecycle.consume(cancelled.id, base)).toBe(false);
    expect(lifecycle.consume(cancelledOwner.id, base)).toBe(false);
    expect(lifecycle.resolveTrustedDecision(removedRoot.id, removedRoot.binding, 'allow_once')).toBe(false);
    expect(lifecycle.resolveTrustedDecision(separate.id, separate.binding, 'allow_once')).toBe(true);
    expect(lifecycle.consume(separate.id, separate.binding)).toBe(true);
  });

  it('refuses unidentified commands and bounds pending work without eviction of live approvals', () => {
    let time = 0;
    const lifecycle = createCommandApprovalLifecycle(() => time);
    const base = fixture();
    expect(lifecycle.request({ ...base, root: { ...base.root, identity: '' } })).toBeNull();
    expect(lifecycle.request({ ...base, owner: { ...base.owner, runId: null } })).toBeNull();
    const queue = Array.from({ length: 32 }, () => lifecycle.request(base)!);
    expect(queue.every(Boolean)).toBe(true);
    expect(lifecycle.request(base)).toBeNull();
    expect(lifecycle.resolveTrustedDecision(queue[0]!.id, base, 'allow_once')).toBe(true);
    time = queue[0]!.expiresAt;
    expect(lifecycle.request(base)).not.toBeNull();
    expect(lifecycle.consume(queue[0]!.id, base)).toBe(false);
  });
});
