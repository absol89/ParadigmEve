import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

it('strict locale preflight rejects missing values and placeholder drift before a build', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'eve-locale-preflight-'));
  const scripts = path.join(root, 'scripts');
  const locales = path.join(root, 'src', 'renderer', 'locales');
  const setup = path.join(root, 'src', 'main');
  const translated = { 'Open {0}': 'Apri {0}', 'Ready': 'Pronto' };
  try {
    mkdirSync(scripts);
    mkdirSync(locales, { recursive: true });
    mkdirSync(setup, { recursive: true });
    copyFileSync('scripts/audit-locales.mjs', path.join(scripts, 'audit-locales.mjs'));
    writeFileSync(path.join(setup, 'setup-assistant.ts'), "update('stage', 'Ready');");
    for (const language of ['sv-SE', 'es-419', 'de', 'fr', 'pt-BR', 'ja', 'ko', 'zh-CN', 'zh-TW', 'ru', 'tr', 'vi']) {
      writeFileSync(path.join(locales, language + '.json'), JSON.stringify(translated));
    }
    const audit = (...flags: string[]) => spawnSync(process.execPath, [path.join(scripts, 'audit-locales.mjs'), ...flags], { encoding: 'utf8' });
    expect(audit('--strict').status).toBe(0);
    writeFileSync(path.join(locales, 'fr.json'), JSON.stringify({ 'Open {0}': 'Ouvrir {1}' }));
    const failed = audit('--strict');
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('missing key Ready');
    expect(failed.stderr).toContain('placeholder mismatch Open {0}');
    expect(audit().status).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
