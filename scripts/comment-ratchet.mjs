import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import babelParser from '@babel/parser';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = path.join(root, 'docs', 'maintenance', 'comment-baseline.json');
const sourceExtensions = new Set([
  '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.css', '.scss',
  '.html', '.cs', '.ps1', '.psm1', '.sh', '.command', '.nsh', '.yml', '.yaml',
]);
const excludedPrefixes = [
  'eveal/fixtures/', 'agent-arena/fixtures/', 'agent-arena/v0.2/fixtures/',
  'agent-arena/v0.3/fixtures/', 'transcription-engine/.vendor/',
];

export function isFirstPartySource(file) {
  const normalized = file.replaceAll('\\', '/');
  return sourceExtensions.has(path.extname(normalized).toLowerCase()) &&
    !excludedPrefixes.some(prefix => normalized.startsWith(prefix)) &&
    !/(^|\/)(node_modules|release|out|build|resources)\//.test(normalized);
}

function findPattern(source, pattern, kind, output) {
  for (const match of source.matchAll(pattern)) {
    output.push({ start: match.index, end: match.index + match[0].length, kind, raw: match[0] });
  }
}

function quotedCommentStart(line, marker) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const character = line[i];
    if (character === '\\' && quote === '"') { i += 1; continue; }
    if (quote && character === quote) { quote = null; continue; }
    if (!quote && (character === '"' || character === "'")) { quote = character; continue; }
    if (!quote && character === marker && (i === 0 || /\s/.test(line[i - 1]))) return i;
  }
  return -1;
}

function lineComments(source, marker, kind, output) {
  let offset = 0;
  for (const line of source.split('\n')) {
    const index = quotedCommentStart(line, marker);
    if (index >= 0 && !(offset === 0 && line.startsWith('#!'))) {
      const raw = line.slice(index).replace(/\r$/, '');
      output.push({ start: offset + index, end: offset + index + raw.length, kind, raw });
    }
    offset += line.length + 1;
  }
}

export function scanComments(file, source) {
  const ext = path.extname(file).toLowerCase();
  const comments = [];
  if (['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'].includes(ext)) {
    const plugins = ['decorators-legacy'];
    if (['.ts', '.tsx', '.mts', '.cts'].includes(ext)) plugins.push('typescript');
    if (['.tsx', '.jsx'].includes(ext)) plugins.push('jsx');
    const tree = babelParser.parse(source, {
      sourceType: 'unambiguous', plugins, errorRecovery: true, allowReturnOutsideFunction: true,
    });
    for (const comment of tree.comments || []) {
      comments.push({
        start: comment.start, end: comment.end,
        kind: comment.type === 'CommentLine' ? 'line' : 'block',
        raw: source.slice(comment.start, comment.end),
      });
    }
  } else if (ext === '.cs') {
    findPattern(source, /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, 'csharp', comments);
  } else if (ext === '.css' || ext === '.scss') {
    findPattern(source, /\/\*[\s\S]*?\*\//g, 'block', comments);
  } else if (ext === '.html') {
    findPattern(source, /<!--[\s\S]*?-->/g, 'html', comments);
  } else if (ext === '.ps1' || ext === '.psm1') {
    findPattern(source, /<#[\s\S]*?#>/g, 'block', comments);
    lineComments(source, '#', 'line', comments);
    return comments.filter(entry => !comments.some(other => other.kind === 'block' &&
      other.start <= entry.start && other.end >= entry.end && other !== entry)).sort((a, b) => a.start - b.start);
  } else if (ext === '.sh' || ext === '.command' || ext === '.yml' || ext === '.yaml') {
    lineComments(source, '#', 'line', comments);
  } else if (ext === '.nsh') {
    lineComments(source, ';', 'line', comments);
  }
  return comments.sort((a, b) => a.start - b.start);
}

export function commentStartLine(source, offset) {
  let line = 1;
  for (let index = 0; index < offset; index += 1) if (source[index] === '\n') line += 1;
  return line;
}

export function commentLayout(source, comment) {
  const lineStart = source.lastIndexOf('\n', comment.start - 1) + 1;
  const nextLine = source.indexOf('\n', comment.end);
  const lineEnd = nextLine < 0 ? source.length : nextLine + 1;
  const before = source.slice(lineStart, comment.start);
  const after = source.slice(comment.end, lineEnd);
  return {
    line: commentStartLine(source, comment.start),
    standalone: !before.trim() && !after.trim(),
    lineStart,
    lineEnd,
  };
}

export function removeReviewedComments(file, source, startLines) {
  const selected = new Set(startLines);
  if (!selected.size || [...selected].some(line => !Number.isInteger(line) || line < 1)) {
    throw new Error('Supply at least one positive starting line number');
  }
  const comments = scanComments(file, source);
  const chosen = comments.filter(comment => selected.has(commentStartLine(source, comment.start)));
  if (chosen.length !== selected.size || chosen.some(comment =>
    /@(?:license|preserve|ts-(?:ignore|expect-error))\b|SPDX-License-Identifier|copyright|eslint-(?:disable|enable)|#__PURE__|# sourceMappingURL/i.test(comment.raw))) {
    throw new Error('Selected comment is missing, ambiguous or protected; review it manually');
  }
  let result = source;
  const edits = [];
  for (const comment of chosen.sort((left, right) => right.start - left.start)) {
    const layout = commentLayout(source, comment);
    const start = layout.standalone ? layout.lineStart : comment.start;
    const end = layout.standalone ? layout.lineEnd : comment.end;
    const replacement = layout.standalone ? '' :
      (comment.kind === 'line' ? '' : comment.raw.match(/\r\n|\n|\r/g)?.join('') || ' ');
    result = result.slice(0, start) + replacement + result.slice(end);
    edits.push({ ...layout, kind: comment.kind, start, end, replacement });
  }
  return { source: result, edits };
}

export function removableLineNumbers(source, comments) {
  const lines = source.split('\n');
  const starts = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const fragments = Array.from({ length: lines.length }, () => []);
  let lineIndex = 0;
  for (const comment of comments) {
    while (lineIndex + 1 < starts.length && starts[lineIndex + 1] <= comment.start) lineIndex += 1;
    for (let row = lineIndex; row < starts.length && starts[row] < comment.end; row += 1) {
      fragments[row].push([
        Math.max(0, comment.start - starts[row]),
        Math.min(lines[row].length, comment.end - starts[row]),
      ]);
    }
  }
  const removable = [];
  for (let row = 0; row < lines.length; row += 1) {
    if (!fragments[row].length) continue;
    let remaining = lines[row];
    for (const [start, end] of fragments[row].sort((a, b) => b[0] - a[0])) {
      remaining = remaining.slice(0, start) + remaining.slice(end);
    }
    if (!remaining.trim()) removable.push(row + 1);
  }
  return removable;
}

function fingerprint(comment) {
  const normalized = comment.raw.replace(/\r\n?/g, '\n').trim();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 24);
}

export function fingerprints(comments) {
  const counts = new Map();
  for (const comment of comments) {
    const hash = fingerprint(comment);
    counts.set(hash, (counts.get(hash) || 0) + 1);
  }
  return Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b)));
}

export function newComments(current, baseline) {
  return Object.entries(current).flatMap(([hash, count]) =>
    count > (baseline?.[hash] || 0) ? [{ hash, excess: count - (baseline?.[hash] || 0) }] : []);
}

function trackedFiles() {
  return [...new Set(execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  }).split('\0'))].filter(file => file && isFirstPartySource(file) && existsSync(path.join(root, file)));
}

function inventory() {
  const files = {};
  const entries = [];
  let commentOnlyLines = 0;
  let commentBlocks = 0;
  for (const file of trackedFiles()) {
    const source = readFileSync(path.join(root, file), 'utf8');
    const comments = scanComments(file, source);
    files[file] = fingerprints(comments);
    const starts = [0];
    for (let i = 0; i < source.length; i += 1) if (source[i] === '\n') starts.push(i + 1);
    let row = 0;
    for (const comment of comments) {
      while (row + 1 < starts.length && starts[row + 1] <= comment.start) row += 1;
      entries.push({ file, line: row + 1, kind: comment.kind, hash: fingerprint(comment),
        category: 'UNREVIEWED', text: comment.raw });
    }
    commentOnlyLines += removableLineNumbers(source, comments).length;
    commentBlocks += comments.length;
  }
  return { files, entries, commentBlocks, commentOnlyLines };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const report = inventory();
  if (args.has('--snapshot')) {
    if (existsSync(baselinePath)) throw new Error('Baseline exists; changing it requires a reviewed migration.');
    mkdirSync(path.dirname(baselinePath), { recursive: true });
    writeFileSync(baselinePath, JSON.stringify({
      version: 1, sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
      files: report.files,
    }, null, 2) + '\n');
  }
  if (args.has('--inventory')) {
    const file = path.join(root, 'docs', 'evidence', 'comment-inventory.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(report.entries, null, 2) + '\n');
    console.log('Private review queue: ' + file);
  }
  const top = Object.entries(report.files)
    .map(([file, hashes]) => [file, Object.values(hashes).reduce((sum, count) => sum + count, 0)])
    .sort((a, b) => b[1] - a[1]).slice(0, 12);
  console.log('First-party source files: ' + Object.keys(report.files).length);
  console.log('Comment tokens/blocks: ' + report.commentBlocks);
  console.log('Standalone comment-only lines: ' + report.commentOnlyLines);
  console.log('Top files by comment count:\n' + top.map(([file, count]) => '  ' + count + ' ' + file).join('\n'));
  if (args.has('--check')) {
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
    if (baseline.version !== 1) throw new Error('Unsupported comment baseline version');
    const violations = [];
    for (const [file, hashes] of Object.entries(report.files)) {
      for (const { hash, excess } of newComments(hashes, baseline.files[file])) {
        const entry = report.entries.find(item => item.file === file && item.hash === hash);
        violations.push(file + ':' + (entry?.line || '?') + ' +' + excess + ' new comment(s)');
      }
    }
    if (violations.length) {
      console.error('Comment ratchet rejected new comments:\n' + violations.slice(0, 30).join('\n'));
      if (violations.length > 30) console.error('... ' + (violations.length - 30) + ' more');
      process.exitCode = 1;
    } else {
      console.log('Comment ratchet: PASS (no new comment signatures or excess copies)');
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
