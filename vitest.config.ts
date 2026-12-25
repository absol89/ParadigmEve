import { readFileSync } from 'node:fs';
import { configDefaults, defineConfig } from 'vitest/config';

const fullVerifySkips = JSON.parse(readFileSync('test/skip-in-full-verify.json', 'utf8')) as { files: Array<{ file: string }> };

const slowIntelMac = Boolean(process.env.CI) && process.platform === 'darwin' && process.arch === 'x64';

export default defineConfig(({ mode }) => ({
  define: { __TEST_SOL_RETIREMENT_AT__: String(Date.UTC(2100, 0, 1)) },
  test: {
    include: ['test/**/*.test.ts'],
    // Fails any run, even a single test file, when a text file has CRLF (`npm run fix:eol`).
    globalSetup: ['test/global-line-endings.ts'],
    // Transcription/Whisper are optional, candidate-tested features. Keep every
    // dedicated suite on the laptop, but do not require them on GitHub CI hosts.
    exclude: [
      ...configDefaults.exclude,
      ...(process.env.CI ? ['test/transcription-*.test.ts'] : []),
      ...(mode === 'verify' ? fullVerifySkips.files.map((entry) => entry.file) : [])
    ],
    setupFiles: [
      ...(mode === 'verify' ? ['test/skip-in-full-verify.ts'] : []),
      ...(slowIntelMac ? ['test/patient-waits.ts'] : [])
    ],
    environment: 'node',
    // This suite mixes real filesystem work, child processes, HTTP servers, Electron/native
    // helpers and worker threads. On an 8-way Windows host Vitest's full file parallelism can
    // starve otherwise-bounded tests long enough to create unrelated timeout/timing failures.
    // Four workers kept the existing 30 s contracts stable without serializing the suite.
    maxWorkers: process.env.EVE_VERIFY_SERIAL === '1' ? 1 : 4,
    // Real filesystem, real child processes and a real HTTP server, so the
    // defaults are too tight.
    testTimeout: slowIntelMac ? 90_000 : 30_000,
    hookTimeout: 30_000,
    env: {
      // Never let a test bind — or worse, fall through to — the shipped bridge range.
      CLF_BRIDGE_PORTS: '0',
      // In-process evidence arrives in microseconds or never; the production windows only
      // exist for a real browser that is seconds late. Without this the suite spent minutes
      // waiting out fifteen-second timeouts to prove calls stay unattributed.
      CLF_EVIDENCE_MS: '1500'
    }
  }
}));
