import { createHash } from 'node:crypto';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { projectChangeTarget, type ProjectChangeProposal } from './project-change-apply.js';

export const REVIEW_FILE_BYTES = 64 * 1024;
const LCS_CELLS = 250_000;
type Row = { mark: ' ' | '+' | '-'; line: string };
export type PreviewKind = 'text' | 'binary' | 'oversize' | 'baseline-unavailable' | 'content-unavailable';
export interface ProjectChangePreview {
  readonly path: string; readonly operation: 'add' | 'modify' | 'delete'; readonly kind: PreviewKind; readonly text: string;
}

const split = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
function changedRows(a: string[], b: string[]): Row[] {
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a[a.length - end - 1] === b[b.length - end - 1]) end++;
  const left = a.slice(start, a.length - end), right = b.slice(start, b.length - end);
  const rows: Row[] = a.slice(0, start).map(line => ({ mark: ' ', line }));
  if ((left.length + 1) * (right.length + 1) > LCS_CELLS) {
    for (const line of left) rows.push({ mark: '-', line });
    for (const line of right) rows.push({ mark: '+', line });
  } else {
    const stride = right.length + 1, dp = new Uint32Array((left.length + 1) * stride);
    for (let i = left.length - 1; i >= 0; i--) {
      for (let j = right.length - 1; j >= 0; j--) {
        dp[i*stride+j] = left[i] === right[j] ? 1 + dp[(i+1)*stride+j+1]! : Math.max(dp[(i+1)*stride+j]!, dp[i*stride+j+1]!);
      }
    }
    let i = 0, j = 0;
    while (i < left.length || j < right.length) {
      if (i < left.length && j < right.length && left[i] === right[j]) {
        rows.push({ mark: ' ', line: left[i++]! }); j++;
      } else if (i < left.length && (j >= right.length || dp[(i+1)*stride+j]! >= dp[i*stride+j+1]!)) {
        rows.push({ mark: '-', line: left[i++]! });
      } else rows.push({ mark: '+', line: right[j++]! });
    }
  }
  for (const line of end ? a.slice(-end) : []) rows.push({ mark: ' ', line });
  return rows;
}

function displayLine(row: Row): string {
  const hasLf = row.line.endsWith('\n');
  const raw = hasLf ? row.line.slice(0,-1) : row.line;
  const escaped = raw.replace(/[\\\p{Cc}\p{Cf}\u2028\u2029]/gu, c => c === '\\' ? '\\\\' : c === '\r' ? '\\r' :
    c === '\t' ? '\\t' : '\\u' + c.codePointAt(0)!.toString(16).padStart(4,'0'));
  return row.mark + escaped + (hasLf ? '\\n' : '');
}

export function textHunks(before: string, after: string): string {
  const rows = changedRows(split(before), split(after)), ranges: [number,number][] = [];
  for (let i=0; i<rows.length; i++) {
    if (rows[i]!.mark === ' ') continue;
    const start = Math.max(0,i-2), end = Math.min(rows.length,i+3), prev = ranges.at(-1);
    if (prev && prev[1] >= start) prev[1] = end; else ranges.push([start,end]);
  }
  const output: string[] = [];
  let old = 1, next = 1, at = 0;
  for (const [start,end] of ranges) {
    while (at < start) { old++; next++; at++; }
    const a=old,b=next;
    while (at < end) { const mark=rows[at++]!.mark; if (mark!=='+') old++; if (mark!=='-') next++; }
    output.push('@@ -'+(old===a?a-1:a)+','+(old-a)+' +'+(next===b?b-1:b)+','+(next-b)+' @@');
    for (let i=start;i<end;i++) output.push(displayLine(rows[i]!));
  }
  return output.join('\n');
}

async function verifiedBytes(file: FileHandle, version: {bytes:number;sha256:string}, identity?: string): Promise<Buffer> {
  const initial = await file.stat({bigint:true});
  if (!initial.isFile() || initial.nlink!==1n || initial.size!==BigInt(version.bytes) ||
    (identity!==undefined && initial.dev+':'+initial.ino!==identity)) throw new Error('version-changed');
  const bytes=Buffer.alloc(version.bytes);
  for (let offset=0;offset<bytes.length;) {
    const {bytesRead}=await file.read(bytes,offset,bytes.length-offset,offset);
    if (!bytesRead) throw new Error('version-changed'); offset+=bytesRead;
  }
  const final=await file.stat({bigint:true});
  if (final.mtimeNs!==initial.mtimeNs || final.ctimeNs!==initial.ctimeNs || final.size!==initial.size ||
    createHash('sha256').update(bytes).digest('hex')!==version.sha256) throw new Error('version-changed');
  return bytes;
}

function decode(bytes: Buffer): string | null {
  try {
    const value = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(value) ? null : value;
  } catch { return null; }
}

export async function previewProjectChange(p: ProjectChangeProposal, root: string, index: number): Promise<ProjectChangePreview> {
  if (!Number.isSafeInteger(index) || index<0 || index>=p.manifest.changes.length) throw new Error('INVALID_REVIEW_FILE');
  const change=p.manifest.changes[index]!;
  const result=(kind:PreviewKind,text=''):ProjectChangePreview=>({path:change.path,operation:change.operation,kind,text});
  if (Math.max(change.before?.bytes??0,change.after?.bytes??0)>REVIEW_FILE_BYTES) return result('oversize');
  let before: Buffer=Buffer.alloc(0), after: Buffer=Buffer.alloc(0);
  try {
    const target=await projectChangeTarget(root,change);
    if (!target) return result('baseline-unavailable');
    const info=await lstat(target,{bigint:true}).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT') return null; throw e;});
    if (change.before) {
      if (!info?.isFile() || info.nlink!==1n || info.dev+':'+info.ino!==change.before.identity || await realpath(target)!==target) {
        return result('baseline-unavailable');
      }
      const file=await open(target,'r');
      try { before=await verifiedBytes(file,change.before,change.before.identity); } finally { await file.close(); }
    } else if(info) return result('baseline-unavailable');
  } catch { return result('baseline-unavailable'); }
  try {
    if(change.after) after=await p.withVerifiedContent(change.after, file=>verifiedBytes(file,change.after!));
  } catch { return result('content-unavailable'); }
  const a=decode(before),b=decode(after);
  if(a===null || b===null) return result('binary');
  return result('text',textHunks(a,b));
}
