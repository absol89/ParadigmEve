export function candidateStepFailure(result) {
  if (result.error) return `could not start: ${result.error.message}`;
  if (result.signal) return `terminated by ${result.signal}`;
  return result.status === 0 ? null : `exited ${result.status ?? 'without a status'}`;
}

export function prepareCandidateEnvironment(env, withGpu) {
  if (withGpu) env.EVE_PACKAGE_VULKAN = '1';
  else delete env.EVE_PACKAGE_VULKAN;
}

export function runCandidateBuildPhases({ step, checkGateway, hasElectron, skipVerify, dryRun = false, dirty, localMainCandidate = false }) {
  if (dryRun) return null;
  checkGateway();
  step('Companion version preflight', 'node scripts/verify-companion-build.mjs');
  step('locale preflight', 'node scripts/audit-locales.mjs --strict');
  if (!skipVerify) step('candidate contracts', 'npm run test:candidate-contracts');
  if (!hasElectron()) step('electron', 'node node_modules/electron/install.js');
  const verifySeconds = skipVerify ? null : step('verify', 'npm run verify:ci');
  const packageSeconds = step('package', `node scripts/package.mjs --platform win32 --arch x64${dirty ? ' --allow-uncheckpointed' : localMainCandidate ? ' --local-main-candidate' : ''}`);
  return { verifySeconds, packageSeconds };
}
