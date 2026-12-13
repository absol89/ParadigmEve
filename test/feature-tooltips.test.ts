import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(process.cwd(), 'src/renderer');
const html = readFileSync(resolve(root, 'index.html'), 'utf8').replaceAll('&amp;', '&');
const descriptions = [
  'Pins keep useful messages, prompts, and results as bookmarks in Threads.',
  'Plans are persistent task checklists for work that continues across chats.',
  'Schedule runs saved local reminders and routines.',
  'Archive lets you review locally recorded chats and tool results without changing the source chats.',
  'Threads organize saved Pins by topic; Quilts group related Threads.',
  'Workers are delegated AI helpers that perform bounded tasks with reviewable results.',
  "Compact & Resume carries a long chat's handoff into a fresh conversation while preserving the work session."
];
const languages = ['de', 'es-419', 'fr', 'ja', 'ko', 'pt-BR', 'ru', 'sv-SE', 'tr', 'vi', 'zh-CN', 'zh-TW'];

describe('plain-language feature hover help', () => {
  it('explains each short feature name without changing the visible name', () => {
    for (const description of descriptions) expect(html).toContain(`title="${description}"`);
    expect(html).toContain('>Pins</button>');
    expect(html).toContain('>Plans</button>');
    expect(html).toContain('>Archive</button>');
    expect(html).toContain('Quilts group related Threads');
  });

  it.each(languages)('localizes every hover explanation in %s', language => {
    const catalog = JSON.parse(readFileSync(resolve(root, `locales/${language}.json`), 'utf8')) as Record<string, string>;
    for (const description of descriptions) {
      expect(typeof catalog[description]).toBe('string');
      expect(catalog[description]?.length).toBeGreaterThan(15);
      expect(catalog[description]).not.toBe(description);
    }
  });
});
