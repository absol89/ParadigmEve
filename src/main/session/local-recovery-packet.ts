import { createHash } from 'node:crypto';
import { z } from 'zod';
import { redactCredentialText } from '../redaction.js';
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255}$/);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const positive = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const scopeSchema = z.object({
  sessionId: id, conversationId: id, projectId: id.nullable(), accountBinding: id.nullable()
}).strict();
const interval = z.object({ firstSeq: positive, lastSeq: positive }).strict();
const coverageSchema = z.object({
  status: z.enum(['complete', 'partial', 'corrupt', 'empty', 'not-recorded']),
  firstSeq: positive.nullable(), lastSeq: positive.nullable(),
  omittedBefore: z.boolean(), omittedAfter: z.boolean(), gaps: z.array(interval).max(32),
  scanRevision: revision
}).strict();
const kind = z.enum(['user_message', 'assistant_message']);
const ref = z.object({ kind, messageId: id }).strict();
const messageSchema = ref.extend({
  scope: scopeSchema, originSeq: positive, revision,
  finality: z.enum(['recorded', 'streaming', 'final', 'unknown']),
  inputDelivery: z.enum(['offered', 'confirmed', 'unknown']).optional(),
  truncated: z.boolean(), publicText: z.string().max(8192).nullable()
}).strict();
const planSchema = z.object({
  scope: scopeSchema, planId: id, revision: positive, state: z.enum(['active', 'archived', 'cancelled']),
  next: z.object({ itemId: id, status: z.enum(['todo','in_progress']), text: z.string().max(1000).nullable() }).strict().nullable()
}).strict();
const outboxSchema = z.object({
  scope: scopeSchema, id,
  state: z.enum(['queued', 'browser', 'tool', 'sent', 'cancelled', 'failed', 'decision', 'unknown']),
  offered: z.boolean(), sendAuthorized: z.boolean()
}).strict();
const evidenceSchema = z.object({
  scope: scopeSchema, coverage: coverageSchema, messages: z.array(messageSchema).max(32),
  plan: planSchema.nullable(), outbox: z.array(outboxSchema).max(32)
}).strict();
const selectionSchema = z.object({
  messages: z.array(ref).max(32).optional(), includePlanStep: z.boolean().optional(), note: z.string().max(4096).optional()
}).strict();

type RecoveryScope = z.infer<typeof scopeSchema>;
export type LocalRecoveryScope = RecoveryScope & { accountBinding: string };
/** Local desktop viewing is not proof of any provider account. Never a dispatch scope. */
export type LocalOnlyRecoveryScope = RecoveryScope & { accountBinding: null };
export type LocalRecoveryEvidence = z.infer<typeof evidenceSchema>;
export type RecoveryPreviewSelection = z.infer<typeof selectionSchema>;
export const recoveryPreviewSelectionSchema = selectionSchema;
type Ref = z.infer<typeof ref>;
export interface LocalRecoveryToken { sourceWatermark: string; previewDigest: string }
const invalid = (): never => { throw new Error('Invalid local recovery evidence'); };
const key = (r: Ref): string => r.kind + '\0' + r.messageId;
const byString = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const fingerprint = (label: string, data: unknown): string =>
  createHash('sha256').update('eve:local-recovery:v1:' + label + '\0').update(JSON.stringify(data)).digest('hex');
const sameScope = (a: RecoveryScope, b: RecoveryScope): boolean =>
  a.sessionId === b.sessionId && a.conversationId === b.conversationId &&
  a.accountBinding === b.accountBinding && a.projectId === b.projectId;
const blank = (c: LocalRecoveryEvidence['coverage']): boolean => c.status === 'empty' || c.status === 'not-recorded';

function sanitize(text: string): string {
  const clean = text.replace(/[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '');
  const sensitiveAssignment =
    /\b(?:[a-z0-9_-]*(?:password|passwd|authorization|cookie|token|secret|api[_-]?key)|(?:[a-z0-9_-]+[_-])?key)["']?\s*[:=]/i;
  if (/-----BEGIN [^\n]{0,64}PRIVATE KEY-----|\[\[(?:CLF-|PARADIGMEVE[-_])|<(?:think|analysis)(?:\s[^>]*|)>/i.test(clean) ||
      sensitiveAssignment.test(clean)) return '[withheld]';
  return redactCredentialText(clean).replace(/\r\n?/g, '\n').trim();
}
function excerpt(value: string | null, enabled: boolean) {
  if (!enabled || value === null) return null;
  const text = sanitize(value);
  if (!text) return null;
  let bytes = 0, end = 0;
  for (const point of text) {
    bytes += Buffer.byteLength(point);
    if (bytes > 768) break;
    end += point.length;
  }
  return { text: text.slice(0, end), clipped: end < text.length };
}

export function buildLocalRecoveryPreview(scope: LocalRecoveryScope, evidence: LocalRecoveryEvidence, selection: RecoveryPreviewSelection = {}) {
  if (typeof scope?.accountBinding !== 'string') return invalid();
  return buildPreview(scope, evidence, selection);
}

/** Explicitly separate local-only packets from account-verified recovery. */
export function buildLocalOnlyRecoveryPreview(scope: LocalOnlyRecoveryScope, evidence: LocalRecoveryEvidence, selection: RecoveryPreviewSelection = {}) {
  if (scope?.accountBinding !== null) return invalid();
  return { ...buildPreview(scope, evidence, selection), accountVerification: 'unverified-local-only' as const };
}

function buildPreview(scope: RecoveryScope, evidence: LocalRecoveryEvidence, selection: RecoveryPreviewSelection) {
  if (!Array.isArray(evidence?.messages) || evidence.messages.length > 32 ||
      !Array.isArray(evidence?.outbox) || evidence.outbox.length > 32 ||
      !Array.isArray(evidence?.coverage?.gaps) || evidence.coverage.gaps.length > 32 ||
      (selection?.messages !== undefined && (!Array.isArray(selection.messages) || selection.messages.length > 32))) invalid();
  const s = scopeSchema.safeParse(scope), e = evidenceSchema.safeParse(evidence), v = selectionSchema.safeParse(selection);
  if (!s.success || !e.success || !v.success) return invalid();
  const data = e.data, options = v.data, owner = s.data, c = data.coverage;
  if (!sameScope(owner, data.scope)) invalid();
  const scoped = [...data.messages, ...data.outbox, ...(data.plan ? [data.plan] : [])];
  if (scoped.some(row => !sameScope(owner, row.scope))) invalid();
  if (data.plan && data.plan.state !== 'active' && data.plan.next) invalid();
  if ((c.firstSeq === null) !== (c.lastSeq === null) || (c.firstSeq !== null && c.firstSeq > c.lastSeq!)) invalid();
  if (c.firstSeq === null && (data.messages.length || c.gaps.length || c.status === 'complete')) invalid();
  if ((blank(c) || c.status === 'complete') && (c.omittedBefore || c.omittedAfter || c.gaps.length)) invalid();
  if (blank(c) && c.firstSeq !== null) invalid();
  c.gaps.sort((a,b) => a.firstSeq - b.firstSeq);
  for (const [i,g] of c.gaps.entries()) {
    if (g.firstSeq > g.lastSeq || g.firstSeq < c.firstSeq! || g.lastSeq > c.lastSeq! ||
        (i > 0 && c.gaps[i-1]!.lastSeq >= g.firstSeq)) invalid();
  }
  const msg = data.messages.sort((a,b) => a.originSeq - b.originSeq || byString(key(a), key(b)));
  const ids = new Set(msg.map(key)), selected = (options.messages ?? []).map(key);
  if (ids.size !== msg.length || new Set(selected).size !== selected.length || selected.some(k => !ids.has(k))) invalid();
  const messages = msg.map(({ kind, messageId, originSeq, finality, inputDelivery, truncated, revision, publicText }) => {
    if (originSeq < c.firstSeq! || originSeq > c.lastSeq! || c.gaps.some(g => g.firstSeq <= originSeq && originSeq <= g.lastSeq) ||
        (kind === 'user_message' ? finality !== 'recorded' || inputDelivery === undefined :
          finality === 'recorded' || inputDelivery !== undefined)) invalid();
    const eligible = kind === 'assistant_message' || inputDelivery === 'confirmed';
    return { kind, messageId, originSeq, finality, ...(kind === 'user_message' ? { inputDelivery } : {}),
      truncated, revision, excerpt: excerpt(publicText, eligible && selected.includes(key({ kind, messageId }))) };
  });
  const ob = data.outbox.sort((a,b) => byString(a.id, b.id));
  if (new Set(ob.map(row => row.id)).size !== ob.length) invalid();
  const outbox = ob.map(({ id, state, offered, sendAuthorized }) => ({ id, state, offered, sendAuthorized }));
  const p = data.plan;
  const plan = p ? { planId: p.planId, revision: p.revision, state: p.state, use: 'recorded-plan-not-a-new-order' as const,
    next: p.next ? { itemId: p.next.itemId, status: p.next.status, excerpt: excerpt(p.next.text, !!options.includePlanStep) } : null } : null;
  const quote = excerpt(options.note ?? null, true);
  const local = !!(messages.length || outbox.length || plan);
  const packet = {
    version: 1 as const, origin: !local && quote ? 'user-note' as const : 'eve-local' as const, use: 'historical-data-only' as const,
    coverage: { status: c.status, firstSeq: c.firstSeq, lastSeq: c.lastSeq, omittedBefore: c.omittedBefore,
      omittedAfter: c.omittedAfter, gaps: c.gaps },
    messages, plan, outbox, outboxPolicy: 'ledger-state-only-never-replay' as const,
    note: quote ? { origin: 'user-note' as const, ...quote } : null
  };
  if (Buffer.byteLength(JSON.stringify(packet)) > 65536) return invalid();
  const sourceWatermark = fingerprint('source', data);
  const selectionWatermark = fingerprint('choices', [selected.sort(byString), !!options.includePlanStep, options.note ?? '']);
  const previewDigest = fingerprint('preview', [sourceWatermark, selectionWatermark, packet]);
  return { packet, source: owner, hasContent: local || !!quote, selectionWatermark, token: { sourceWatermark, previewDigest } };
}
export function matchesLocalRecoveryPreview(token: LocalRecoveryToken, fresh: ReturnType<typeof buildLocalRecoveryPreview>): boolean {
  return fresh.hasContent && token.sourceWatermark === fresh.token.sourceWatermark &&
    token.previewDigest === fresh.token.previewDigest &&
    token.previewDigest === fingerprint('preview', [fresh.token.sourceWatermark, fresh.selectionWatermark, fresh.packet]);
}
