import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import babelParser from '@babel/parser';
import { removeReviewedComments, scanComments } from './comment-ratchet.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function option(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
const sourcePath = option('--file');
const sourceLines = option('--lines');
const category = option('--category');
const write = args.includes('--write');
const ext = path.extname(sourcePath || '');
const supported = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
if (!sourcePath || !sourceLines || !supported.has(ext)) {
  throw new Error('Usage: node scripts/delete-comments.mjs --file path.js --lines 3,20 --category tautology|stale|decision|excuse [--adr ADR.md | --private-report docs/evidence/report.md] [--write]');
}
const absolute = path.resolve(root, sourcePath);
if (!absolute.startsWith(root + path.sep) || !existsSync(absolute)) throw new Error('Source must exist under the repository');
const relative = path.relative(root, absolute).replaceAll('\\', '/');
execFileSync('git', ['ls-files', '--error-unmatch', '--', relative], { cwd: root, stdio: 'pipe' });
if (write && !['tautology', 'stale', 'decision', 'excuse'].includes(category)) {
  throw new Error('A reviewed category is mandatory before writing');
}
if (write && category === 'decision' && (!option('--adr') ||
  !existsSync(path.resolve(root, option('--adr'))))) throw new Error('Move the decision to an existing ADR first');
const privateRoot = path.resolve(root, 'docs/evidence');
const privateReport = option('--private-report') ? path.resolve(root, option('--private-report')) : null;
if (args.includes('--issue')) {
  throw new Error('Public GitHub issues are prohibited for unpublished comment remediation. Use a private local report.');
}
if (write && category === 'excuse' && (!privateReport ||
  !privateReport.startsWith(privateRoot + path.sep) ||
  !privateReport.endsWith('.md') || !existsSync(privateReport))) {
  throw new Error('Record the remediation in an existing private Markdown file under ignored docs/evidence/ before removing an Excuse');
}
const source = readFileSync(absolute, 'utf8');
const lines = sourceLines.split(',').map(value => Number(value));
const { source: changed, edits } = removeReviewedComments(relative, source, lines);

function tokens(text) {
  const plugins = ['decorators-legacy'];
  if (['.ts', '.tsx', '.mts', '.cts'].includes(ext)) plugins.push('typescript');
  if (['.tsx', '.jsx'].includes(ext)) plugins.push('jsx');
  const parsed = babelParser.parse(text, { sourceType: 'unambiguous', allowReturnOutsideFunction: true, plugins, tokens: true });
  return (parsed.tokens || []).filter(token => typeof token.type !== 'string' || !token.type.startsWith('Comment'))
    .map(token => [token.type.label, text.slice(token.start, token.end)]);
}
if (JSON.stringify(tokens(source)) !== JSON.stringify(tokens(changed))) {
  throw new Error('Source tokens changed; refusing edit; inspect comments that share lines with code');
}
if (scanComments(relative, source).length - scanComments(relative, changed).length !== edits.length) {
  throw new Error('Parsed comment count changed unexpectedly; refusing edit');
}
for (const edit of edits) {
  console.log(relative + ':' + edit.line + ' ' + (edit.standalone ? 'standalone row' : 'inline/mixed row') +
    ' [' + edit.start + '..' + edit.end + ']');
}
if (write) {
  writeFileSync(absolute, changed, 'utf8');
  console.log('Removed ' + edits.length + ' reviewed comments bottom-up');
} else {
  console.log('Dry run only. Use --write with a category and required ADR/issue evidence after review.');
}
