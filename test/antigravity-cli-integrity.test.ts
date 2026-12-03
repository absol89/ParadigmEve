import { describe, expect, it } from 'vitest';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  assertOfficialAntigravitySignature,
  verifyOfficialAntigravityExecutable
} from '../src/main/antigravity-cli-integrity.js';

describe('Antigravity Windows executable identity', () => {
  it('accepts only a trusted Google Authenticode signer', () => {
    expect(() => assertOfficialAntigravitySignature({
      status: 'Valid', subject: 'CN=Google LLC, O=Google LLC, L=Mountain View, C=US'
    })).not.toThrow();
  });

  it('refuses unsigned, expired, and untrusted executables even if the filename is agy.exe', () => {
    for (const inspection of [
      { status: 'NotSigned', subject: '' },
      { status: 'HashMismatch', subject: 'CN=Google LLC, O=Google LLC, C=US' },
      { status: 'Valid', subject: 'CN=Google LLC, O=Another Company, C=US' },
      { status: 'Valid', subject: 'CN=Fake Google LLC, O=Fake Google LLC, C=US' },
      { status: 'Valid', subject: 'CN=Google LLC, O=Google LLC Imposter, C=US' }
    ]) {
      expect(() => assertOfficialAntigravitySignature(inspection))
        .toThrow('ANTIGRAVITY_GOOGLE_SIGNATURE_NOT_VERIFIED');
    }
  });

  it.skipIf(process.platform !== 'win32')('blocks an unsigned binary before it can be launched', async () => {
    const folder = await realpath(await mkdtemp(path.join(tmpdir(), 'eve-agy-signer-test-')));
    try {
      const candidate = path.join(folder, 'agy.exe');
      await writeFile(candidate, 'not a Google-signed binary');
      await expect(verifyOfficialAntigravityExecutable(candidate))
        .rejects.toThrow(/ANTIGRAVITY_(GOOGLE_SIGNATURE_NOT_VERIFIED|WINDOWS_TRUST_CHECK_FAILED)/);
      await expect(verifyOfficialAntigravityExecutable(path.join(folder, 'other.exe')))
        .rejects.toThrow('ANTIGRAVITY_OFFICIAL_CLI_PATH_REQUIRED');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
