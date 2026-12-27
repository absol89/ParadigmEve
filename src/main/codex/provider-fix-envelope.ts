import { createHash } from 'node:crypto';
import { z } from 'zod';
import { PROJECT_CHANGE_LIMITS, projectChangePathKey } from './project-change-manifest.js';

const format = 'eve-provider-fix-v1' as const;
export const PROVIDER_FIX_MAX_REPLY_BYTES = 8 * 1024 * 1024;
const hash = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const token = z.string().min(1).max(256).regex(/^[\x21-\x7e]+$/);
const bindingSchema = z.object({
  jobId: token, sessionId: token, provider: z.enum(['codex', 'claude']), model: token,
  expectedProviderSession: token.nullable(), projectId: z.string().uuid(),
  rootIdentity: token, projectIdentity: token, grantRevision: token, policyFingerprint: digest,
  baselineSha256: digest, candidateSha256: digest
}).strict();
export type FixBinding = Readonly<z.infer<typeof bindingSchema>>;
type FileVersion = Readonly<{ kind: 'ordinary'; identity: string; bytes: Uint8Array; sha256: string }>;

type Operation = 'add' | 'modify' | 'delete';
export type FixFile = Readonly<{ path: string; ancestorsVerified: boolean; parentIdentity: string; allowedOps: readonly Operation[];
  base: FileVersion | null; candidate: FileVersion | null }>;
type FrozenInput = Readonly<{ challenge: string }>;
type Stamp = readonly [string, number, string];
type Row = readonly [string, string, Stamp | null, Stamp | null, readonly Operation[]];
const snapshots = new WeakMap<FrozenInput, { binding: FixBinding; rows: Map<string, Row> }>();
function fail(reason: string): never { throw new Error('PROVIDER_FIX_' + reason); }

function plainText(s: string): boolean {
  return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufeff\ufffd\ud800-\udfff]/u.test(s);
}

function stamp(v: FileVersion | null): Stamp | null {
  if (v === null) return null;
  if (!v || v.kind !== 'ordinary' || !(v.bytes instanceof Uint8Array) ||
      !token.safeParse(v.identity).success || !digest.safeParse(v.sha256).success ||
      v.bytes.byteLength > PROJECT_CHANGE_LIMITS.maxFileBytes) fail('INVALID_FILE');
  const bytes = Buffer.from(v.bytes);
  if (hash(bytes) !== v.sha256) fail('SOURCE_DIGEST_CHANGED');
  let s: string;
  try { s = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return fail('UNSUPPORTED_TEXT'); }
  if (!plainText(s)) fail('UNSUPPORTED_TEXT');
  return [v.identity, bytes.length, v.sha256];
}

export function freezeProviderFixInput(rawBinding: FixBinding, files: readonly FixFile[]): FrozenInput {
  const binding = bindingSchema.parse(rawBinding);
  if (!Array.isArray(files as unknown) || !files.length || files.length > PROJECT_CHANGE_LIMITS.maxFiles) fail('SCOPE_COUNT');
  const rows = new Map<string, Row>();
  const prefixes = new Map<string, readonly [string, boolean]>();
  let total = 0;
  for (const f of files) {
    if (!f || f.ancestorsVerified !== true || !token.safeParse(f.parentIdentity).success) fail('UNVERIFIED_LOCATION');
    const key = projectChangePathKey(f.path);
    if (f.path.split('/').some(s => /~[0-9]/u.test(s) || /^(?:CONIN\$|CONOUT\$|CLOCK\$)(?:\.|$)/iu.test(s))) fail('PATH_ALIAS');
    if (rows.has(f.path)) fail('DUPLICATE_PATH');
    const parts = f.path.split('/'), keys = key.split('/');
    let spelled = '', folded = '';
    for (let i=0; i<parts.length; i++) {
      spelled += '/' + parts[i]; folded += '/' + keys[i];
      const directory = i < parts.length - 1, prior = prefixes.get(folded);
      if (prior && (prior[0] !== spelled || prior[1] !== directory)) fail('PATH_ALIAS');
      prefixes.set(folded, [spelled, directory]);
    }
    total += (f.base?.bytes.byteLength ?? 0) + (f.candidate?.bytes.byteLength ?? 0);
    if (total > PROJECT_CHANGE_LIMITS.maxContentBytes) fail('SOURCE_BUDGET');
    const ops = f.allowedOps;
    if (!Array.isArray(ops as unknown) || !ops.length || ops.length>2 || new Set(ops).size!==ops.length ||
        ops.some(op => f.candidate === null ? op !== 'add' : op !== 'modify' && op !== 'delete')) fail('INVALID_OPERATION_SCOPE');
    rows.set(f.path, [f.path, f.parentIdentity, stamp(f.base), stamp(f.candidate), [...ops].sort()]);
  }
  const ordered = [...rows.values()].sort((a,b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const challenge = hash(JSON.stringify([format, binding, ordered]));
  const snapshot = Object.freeze({challenge});
  snapshots.set(snapshot, {binding,rows});
  return snapshot;
}

export type FixAuthority = Readonly<{
  current: FrozenInput; decision: 'allow' | 'deny' | 'revoked'; state: 'awaiting-result' | 'cancelled' | 'consumed'; runId: string
}>;
export type FixReceipt = Readonly<{
  challenge: string; jobId: string; runId: string; provider: FixBinding['provider']; launchedModel: string;
  providerSessionId: string | null; observedModels: readonly string[];
  outcome: 'finished' | 'failed' | 'cancelled' | 'timed-out'; processExited: boolean; exitCode: number | null;
  ok: boolean; complete: boolean; answerSha256: string
}>;
type Edit = Readonly<{ path: string; operation: 'add' | 'modify' | 'delete'; text: string | null; sha256: string | null; bytes: number }>;

function wire(raw: string): unknown {
  const widths: number[] = [];
  let quoted = false, escaped = false;
  for (let i=0; i<raw.length; i++) {
    const c=raw[i];
    if (quoted) {
      if (escaped) escaped=false;
      else if(c==='\\') escaped=true;
      else if(c==='"') quoted=false;
    } else if(c==='"') quoted=true;
    else if(c==='[') { if(widths.length===3) fail('WIRE_DEPTH'); widths.push(1); }
    else if(c===']') { if(!widths.length) fail('WIRE_SHAPE'); widths.pop(); }
    else if(c==='{' || c==='}') fail('WIRE_SHAPE');
    else if(c===',') {
      const n=widths.length;
      if (!n || (widths[n-1] = widths[n-1]! + 1) > (n===1 ? 3 : n===2 ? PROJECT_CHANGE_LIMITS.maxFiles : 4)) fail('WIRE_WIDTH');
    }
  }
  try { return JSON.parse(raw); } catch { return fail('WIRE_JSON'); }
}

export function validateProviderFix(frozen: FrozenInput, live: FixAuthority, receipt: FixReceipt | null, raw: string): readonly Edit[] {
  const source = snapshots.get(frozen);
  if (!source || !live || !snapshots.has(live.current) || frozen.challenge !== live.current.challenge ||
      live.decision !== 'allow' || live.state !== 'awaiting-result' || !token.safeParse(live.runId).success) fail('STALE_AUTHORITY');
  const {binding, rows} = source;
  if (!receipt || receipt.challenge !== frozen.challenge || receipt.jobId !== binding.jobId || receipt.runId !== live.runId ||
      receipt.provider !== binding.provider || receipt.launchedModel !== binding.model || !token.safeParse(receipt.providerSessionId).success ||
      (binding.expectedProviderSession !== null && binding.expectedProviderSession !== receipt.providerSessionId) ||
      !Array.isArray(receipt.observedModels) || receipt.observedModels.some(m=>m!==binding.model) ||
      receipt.outcome !== 'finished' || receipt.processExited !== true || receipt.ok !== true || receipt.exitCode !== 0 ||
      receipt.complete !== true) fail('INVALID_RECEIPT');
  if (typeof raw !== 'string' || raw.length > PROVIDER_FIX_MAX_REPLY_BYTES ||
      Buffer.byteLength(raw,'utf8') > PROVIDER_FIX_MAX_REPLY_BYTES || !plainText(raw) || hash(raw) !== receipt.answerSha256) fail('INVALID_ANSWER');
  const value = wire(raw);
  if (!Array.isArray(value) || value.length!==3 || value[0]!==format || value[1]!==frozen.challenge ||
      !Array.isArray(value[2]) || value[2].length===0 || value[2].length>rows.size) fail('WIRE_SHAPE');
  const seen = new Set<string>();
  const edits: Edit[] = [];
  for (const edit of value[2]) {
    if (!Array.isArray(edit) || edit.length!==4) fail('EDIT_SHAPE');
    const [path,op,before,after] = edit;
    const row = rows.get(path);
    if (!row || seen.has(path) || !row[4].includes(op)) fail('OUT_OF_SCOPE');
    seen.add(path);
    const existing = row[3];
    if (before !== (existing?.[2] ?? null)) fail('WRONG_CANDIDATE_FILE');
    if (op === 'delete' && existing && after === null) {
      edits.push(Object.freeze({path,operation:op,text:null,sha256:null,bytes:0})); continue;
    }
    if ((op !== 'add' && op !== 'modify') || (op==='add') !== (existing===null) ||
        typeof after !== 'string' || !plainText(after)) fail('INVALID_OPERATION');
    const bytes=Buffer.byteLength(after,'utf8'), sha256=hash(after);
    if (bytes>PROJECT_CHANGE_LIMITS.maxFileBytes || sha256===before) fail('INVALID_REPLACEMENT');
    edits.push(Object.freeze({path,operation:op,text:after,sha256,bytes}));
  }
  return Object.freeze(edits);
}
