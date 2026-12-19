import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { acquirePackagingLock } from '../scripts/package-run-lock.mjs';

describe('packager ownership', () => {
  it('refuses concurrent staging and releases only its own receipt', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'eve-package-lock-'));
    try {
      const release = acquirePackagingLock(root, { label: 'c10', token: 'untrusted', pid: -1, started: 'invalid' });
      const receipt = path.join(root, 'node_modules', '.cache', 'paradigmeve-packaging-owner', 'owner.json');
      const first = JSON.parse(readFileSync(receipt, 'utf8'));
      expect(first).toMatchObject({ label: 'c10', pid: process.pid });
      expect(first.token).not.toBe('untrusted');
      expect(Number.isNaN(Date.parse(first.started))).toBe(false);
      expect(() => acquirePackagingLock(root, { label: 'c9' })).toThrow('Another package operation');
      release();
      const next = acquirePackagingLock(root, { label: 'c9' });
      expect(JSON.parse(readFileSync(receipt, 'utf8')).label).toBe('c9');
      release();
      expect(JSON.parse(readFileSync(receipt, 'utf8')).label).toBe('c9');
      next();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
