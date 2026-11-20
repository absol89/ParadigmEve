import { describe, expect, it } from 'vitest';
import {
  commentLayout,
  commentStartLine,
  fingerprints,
  newComments,
  removeReviewedComments,
  removableLineNumbers,
  scanComments
} from '../scripts/comment-ratchet.mjs';

describe('comment-only and inline cleanup', () => {
  it('recognizes real comments, not markers inside strings and regular expressions', () => {
    const source = [
      "const url = 'https://example.org/a'; // trailing note",
      'const expression = /\\/\\*literal\\*\\//;',
      '/* standalone block */',
      'const answer = 2;'
    ].join('\n');
    const comments = scanComments('src/file.ts', source);
    expect(comments.map(comment => commentStartLine(source, comment.start))).toEqual([1, 3]);
    expect(comments.map(comment => commentLayout(source, comment).standalone)).toEqual([false, true]);
    expect(removableLineNumbers(source, comments)).toEqual([3]);
  });

  it('removes reviewed comments from the bottom up without deleting code on shared rows', () => {
    const source = [
      '/* title */',
      'const left = 1; // notes after code',
      'const right = left /* punctuation */ + 2;',
      '/* bottom */',
      'console.log(right);'
    ].join('\n') + '\n';
    const change = removeReviewedComments('src/file.js', source, [1, 2, 3, 4]);
    expect(change.edits.map(edit => edit.line)).toEqual([4, 3, 2, 1]);
    expect(change.edits.map(edit => edit.standalone)).toEqual([true, false, false, true]);
    expect(change.source).toBe('const left = 1; \nconst right = left   + 2;\nconsole.log(right);\n');
    expect(scanComments('src/file.js', change.source)).toHaveLength(0);
  });

  it('preserves the line break in a multiline comment between code tokens', () => {
    const source = 'function example() {\n  return /* explanation\n  continued */ true;\n}\n';
    const change = removeReviewedComments('src/file.js', source, [2]);
    expect(change.source).toBe('function example() {\n  return \n true;\n}\n');
    expect(change.edits).toHaveLength(1);
    expect(change.edits[0]?.standalone).toBe(false);
  });

  it('preserves original CRLF when removing a whole standalone row', () => {
    const source = 'const a = 1;\r\n  // remove me\r\nconst b = 2;\r\n';
    expect(removeReviewedComments('src/file.js', source, [2]).source)
      .toBe('const a = 1;\r\nconst b = 2;\r\n');
  });

  it('fails closed if a selected comment is absent, ambiguous or protected', () => {
    expect(() => removeReviewedComments('src/file.js', 'let a = 1;\n', [1])).toThrow();
    expect(() => removeReviewedComments('src/file.js', '/*a*/ /*b*/ const a = 1;\n', [1])).toThrow();
    expect(() => removeReviewedComments('src/file.js', '/* @license MIT */\nconst a = 1;\n', [1])).toThrow();
  });
});

describe('ratcheted baseline', () => {
  it('allows deletion but rejects brand-new comments and extra copies', () => {
    const baseline = fingerprints(scanComments('src/file.js', '// pre-existing\nconst a = 1;\n'));
    const fewer = fingerprints(scanComments('src/file.js', 'const a = 1;\n'));
    const copied = fingerprints(scanComments('src/file.js', '// pre-existing\n// pre-existing\nconst a = 1;\n'));
    const added = fingerprints(scanComments('src/file.js', '// pre-existing\n// new rationale\nconst a = 1;\n'));
    expect(newComments(fewer, baseline)).toEqual([]);
    expect(newComments(copied, baseline)).toHaveLength(1);
    expect(newComments(added, baseline)).toHaveLength(1);
  });
});
