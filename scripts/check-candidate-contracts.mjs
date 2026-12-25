import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { candidateStepFailure } from './candidate-build-phases.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const tests = [
  'test/candidate-build-phases.test.ts',
  'test/fresh-install-acceptance.test.ts',
  'test/local-candidate-preflight.test.ts',
  'test/parakeet-ui-locales.test.ts',
  'test/parakeet-package-contract.test.ts',
  'test/parakeet-provision.test.ts',
  'test/companion-build-verifier.test.ts',
  'test/copilot-gateway-packaging.test.ts',
  'test/package-run-lock.test.ts',
  'test/package-git-provenance.test.ts',
  'test/packaging.test.ts'
];
const missing = tests.filter(file => !existsSync(new URL('../' + file, import.meta.url)));
if (missing.length) {
  console.error('Candidate contract test file missing: ' + missing.join(', '));
  process.exitCode = 1;
} else {
  const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
  const mcpCases = 'model-facing surfaces|teaches primes to reuse sleeping workers|keeps the packaged manual readable without approved roots while its namespace stays read-only|exposes no reusable agent identity credential and only the scoped heartbeat continuity capability';
  for (const args of [[...tests], ['test/mcp.test.ts', 'test/agents.test.ts', '-t', mcpCases]]) {
    const result = spawnSync(process.execPath, [vitest, 'run', ...args], { cwd: root, stdio: 'inherit', windowsHide: true });
    const failure = candidateStepFailure(result);
    if (!failure) continue;
    console.error('Candidate contract tests ' + failure);
    process.exitCode = 1;
    break;
  }
}
