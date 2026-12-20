export function candidateStepFailure(result: {
  status?: number | null;
  signal?: string | null;
  error?: Error;
}): string | null;

export function prepareCandidateEnvironment(env: Record<string, string | undefined>, withGpu: boolean): void;

export function runCandidateBuildPhases(options: {
  step: (stage: string, command: string) => number;
  checkGateway: () => void;
  hasElectron: () => boolean;
  skipVerify?: boolean;
  dryRun?: boolean;
  dirty?: boolean;
  localMainCandidate?: boolean;
}): { verifySeconds: number | null; packageSeconds: number } | null;