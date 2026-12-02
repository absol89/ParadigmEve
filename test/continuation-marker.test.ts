import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONTINUATION_MARKER, continuationMarkerOf } from '../src/shared/session.js';

const TOKEN = '9TrLcrd37Lf7b64FZMJ9MQ';

describe('Compact & Resume marker', () => {
  it('accepts the plain marker and the escaped-Markdown hard break a fresh-chat composer sends', () => {
    for (const text of [
      `[[CLF-RESUME:${TOKEN}]]\n\nContinuing a ParadigmEve session.`,
      // Live 2026-09-27: the replacement chat's bootstrap arrived with `\` hard breaks.
      `[[CLF-RESUME:${TOKEN}]]\\\n\\\nContinuing a ParadigmEve session.`,
      `[[CLF-HANDOFF:${TOKEN}]]`
    ]) {
      expect(CONTINUATION_MARKER.exec(text)?.slice(1)).toEqual([text.includes('HANDOFF') ? 'HANDOFF' : 'RESUME', TOKEN]);
    }
  });

  it('still refuses a marker glued to other text', () => {
    expect(CONTINUATION_MARKER.exec(`[[CLF-RESUME:${TOKEN}]]x`)).toBeNull();
    expect(CONTINUATION_MARKER.exec(`[[CLF-RESUME:${TOKEN}]]\\x`)).toBeNull();
  });

  it('reads the marker back from escaped Markdown page text', () => {
    const token = 'YJ-UJVhzSXEjFMhLSG9e5A';
    const escaped = `\\[\\[CLF\\-HANDOFF:YJ\\-UJVhzSXEjFMhLSG9e5A\\]\\]\\\nWrite the brief.`;
    expect(CONTINUATION_MARKER.exec(escaped)).toBeNull();
    expect(continuationMarkerOf(escaped)).toMatchObject({ kind: 'HANDOFF', token });
    expect(continuationMarkerOf(`[[CLF-RESUME:${token}]]\nGo.`)).toMatchObject({ kind: 'RESUME', token });
    expect(continuationMarkerOf(`x \\[\\[CLF\\-HANDOFF:${TOKEN}\\]\\]`)).toBeNull();
  });

  it('keeps the escaped grammar identical in the Companion', () => {
    const content = readFileSync('extension/content.js', 'utf8');
    const session = readFileSync('src/shared/session.ts', 'utf8');
    const grammar = /const CONTINUATION_MARKER_ESCAPED = (.+);/;
    expect(content.match(grammar)?.[1]).toBe(session.match(grammar)?.[1]);
  });

  it('is mirrored exactly by the Companion, which cannot import it', () => {
    const content = readFileSync('extension/content.js', 'utf8');
    expect(content).toContain(`const CONTINUATION_MARKER = ${CONTINUATION_MARKER.toString()};`);
  });
});
