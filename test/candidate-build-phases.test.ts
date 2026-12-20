import { describe, expect, it } from 'vitest';
import { candidateStepFailure, prepareCandidateEnvironment, runCandidateBuildPhases } from '../scripts/candidate-build-phases.mjs';

function exercise({ failAt = '', dryRun = false, skipVerify = false, electron = false, dirty = false, localMainCandidate = false } = {}) {
  const calls: string[] = [];
  const commands: string[] = [];
  const record = (stage: string) => {
    calls.push(stage);
    if (stage === failAt) throw new Error(stage);
    return 3;
  };
  const exec = () => runCandidateBuildPhases({
    dryRun, skipVerify, dirty, localMainCandidate,
    checkGateway: () => record('gateway'),
    hasElectron: () => electron,
    step: (stage: string, command: string) => { commands.push(command); return record(stage); }
  });
  return { exec, calls, commands };
}

describe('candidate build ordering and refusal', () => {
  it('runs real preflights and small contracts before Electron preparation, full verification and packaging', () => {
    const { exec, calls } = exercise();
    expect(exec()).toEqual({ verifySeconds: 3, packageSeconds: 3 });
    expect(calls).toEqual(['gateway', 'Companion version preflight', 'locale preflight', 'candidate contracts', 'electron', 'verify', 'package']);
  });

  it.each(['gateway', 'Companion version preflight', 'locale preflight', 'candidate contracts', 'electron', 'verify'])(
    'stops the pipeline at a failed %s', failAt => {
      const { exec, calls } = exercise({ failAt });
      expect(exec).toThrow(failAt);
      expect(calls.at(-1)).toBe(failAt);
      expect(calls).not.toContain('package');
    }
  );

  it('skips only tests on explicit developer opt-out, not real input gates', () => {
    const { exec, calls, commands } = exercise({ skipVerify: true, electron: true, dirty: true });
    expect(exec()).toEqual({ verifySeconds: null, packageSeconds: 3 });
    expect(calls).toEqual(['gateway', 'Companion version preflight', 'locale preflight', 'package']);
    expect(commands.at(-1)).toContain('--allow-uncheckpointed');
    for (const failAt of ['gateway', 'Companion version preflight', 'locale preflight']) {
      const trial = exercise({ failAt, skipVerify: true });
      expect(trial.exec).toThrow(failAt);
      expect(trial.calls).not.toContain('package');
    }
  });

  it.each([false, true])('does not execute build phases for dry-run (skipVerify=%s)', skipVerify => {
    const { exec, calls } = exercise({ dryRun: true, skipVerify });
    expect(exec()).toBeNull();
    expect(calls).toEqual([]);
  });

  it('passes the private main option without removing clean checkpoint checks', () => {
    const { exec, commands } = exercise({ localMainCandidate: true });
    exec();
    expect(commands.at(-1)).toContain('--local-main-candidate');
    expect(commands.at(-1)).not.toContain('--allow-uncheckpointed');
  });

  it('reports spawn errors, signals and process failures distinctly', () => {
    expect(candidateStepFailure({ error: new Error('ENOENT'), status: null })).toBe('could not start: ENOENT');
    expect(candidateStepFailure({ signal: 'SIGTERM', status: null })).toBe('terminated by SIGTERM');
    expect(candidateStepFailure({ status: null })).not.toBeNull();
    expect(candidateStepFailure({ status: 1 })).toBe('exited 1');
    expect(candidateStepFailure({ status: 0 })).toBeNull();
  });

  it('honors CPU-only even when the caller exports the GPU variable', () => {
    const env = { EVE_PACKAGE_VULKAN: '1' };
    prepareCandidateEnvironment(env, false);
    expect(env).not.toHaveProperty('EVE_PACKAGE_VULKAN');
    prepareCandidateEnvironment(env, true);
    expect(env.EVE_PACKAGE_VULKAN).toBe('1');
  });
});
