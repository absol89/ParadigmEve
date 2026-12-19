import { describe, expect, it } from 'vitest';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const targets = JSON.parse(readFileSync('src/shared/parakeet-ui-locales.json', 'utf8')) as
  Array<{ speech: string; ui: string; name: string }>;
const catalog = JSON.parse(readFileSync('src/renderer/locales/sv-SE.json', 'utf8')) as Record<string, string>;
const run = (...args: string[]) => spawnSync(process.execPath, [
  'scripts/parakeet-ui-translation-batches.mjs', ...args
], { encoding: 'utf8', windowsHide: true });

describe('Parakeet v3 language coverage without claiming untranslated UI', () => {
  it('records NVIDIA’s exact 25 ASR languages and distinct European locale variants', () => {
    expect(targets.map(item => item.speech)).toEqual([
      'bg', 'hr', 'cs', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'de',
      'el', 'hu', 'it', 'lv', 'lt', 'mt', 'pl', 'pt', 'ro', 'sk',
      'sl', 'es', 'sv', 'ru', 'uk'
    ]);
    expect(new Set(targets.map(item => item.ui)).size).toBe(25);
    expect(targets.find(item => item.speech === 'es')?.ui).toBe('es-ES');
    expect(targets.find(item => item.speech === 'pt')?.ui).toBe('pt-PT');
    expect(targets.every(item => item.name.trim())).toBe(true);
  });

  it('exports translation batches with all English UI keys and stable placeholders', () => {
    const outcome = run('--locale', 'mt-MT', '--export', '--batch', '0');
    expect(outcome.status).toBe(0);
    const result = JSON.parse(outcome.stdout) as { strings: Record<string, string>; totalBatches: number; locale: string };
    expect(result.locale).toBe('mt-MT');
    expect(result.totalBatches).toBe(Math.ceil(Object.keys(catalog).length / 80));
    expect(Object.keys(result.strings)).toEqual(Object.keys(catalog).slice(0, 80));
    expect(Object.entries(result.strings).every(([key, value]) => key === value)).toBe(true);
  });

  it('refuses incomplete translations rather than writing misleading English locale files', () => {
    const existing = 'src/renderer/locales/mt-MT.json';
    const before = readFileSync(existing);
    const parts = mkdtempSync(path.join(os.tmpdir(), 'eve-locale-parts-'));
    try {
      writeFileSync(path.join(parts, 'batch-0.json'), JSON.stringify({
        locale: 'mt-MT', strings: { 'New chat': 'Taħdita ġdida' }
      }));
      const outcome = run('--locale', 'mt-MT', '--assemble', '--parts', parts);
      expect(outcome.status).not.toBe(0);
      expect(outcome.stderr).toContain('Incomplete mt-MT catalog');
      expect(readFileSync(existing)).toEqual(before);
    } finally { rmSync(parts, { recursive: true, force: true }); }
  });
});
