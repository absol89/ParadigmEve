import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const state = vi.hoisted(() => ({
  userData: '',
  config: { roots: [], agentRuntime: { antigravity: { executablePath: 'fixture-agy', authMode: 'oauth-personal', shell: 'off' } } },
  save: vi.fn(),
  stage: vi.fn()
}));
vi.mock('electron', () => ({ app: { getPath: () => state.userData } }));
vi.mock('../src/main/config.js', () => ({ getConfig: () => state.config, updateConfig: state.save }));
vi.mock('../src/main/secrets.js', () => ({ getSecret: async () => 'synthetic-paid-key', hasSecret: async () => true }));
vi.mock('../src/main/antigravity-cli-integrity.js', () => ({ verifyOfficialAntigravityExecutable: async () => {} }));
vi.mock('../src/main/antigravity-run.js', () => ({ stageAntigravityOAuthLogin: state.stage, stageAntigravityRun: state.stage }));
vi.mock('../src/main/antigravity-acp.js', () => ({ discoverAntigravityModels: vi.fn() }));
vi.mock('../src/main/exec.js', () => ({ terminateProcessTree: vi.fn() }));
vi.mock('../src/main/logger.js', () => ({ logInfo: vi.fn(), logWarn: vi.fn() }));

import { captureGeminiAuthorization } from '../src/main/gemini-authorization.js';
import { geminiOAuthProfileDirectory, geminiOAuthVerifiedAt, setGeminiAuthMode, signOutGeminiOAuth } from '../src/main/gemini-acp-service.js';

afterEach(async () => { if (state.userData) await rm(state.userData, { recursive: true, force: true }); });

describe('Gemini auth ownership', () => {
  it('revokes an authorized OAuth process before signing out and does not silently select a paid key', async () => {
    state.userData = await mkdtemp(path.join(os.tmpdir(), 'eve-auth-test-'));
    state.config.agentRuntime.antigravity.authMode = 'oauth-personal';
    const root = geminiOAuthProfileDirectory();
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, 'eve-oauth-verified.json'), JSON.stringify({ verifiedAt: 123, cliVersion: 'test' }));
    expect(await geminiOAuthVerifiedAt()).toBe(123);
    const old = captureGeminiAuthorization();
    const signingOut = signOutGeminiOAuth();
    expect(old.signal.aborted).toBe(true);
    expect(() => captureGeminiAuthorization()).toThrow('ANTIGRAVITY_AUTH_CHANGE_IN_PROGRESS');
    expect(await signingOut).toMatchObject({ authMode: 'oauth-personal', oauthSignedIn: false, hasKey: true });
    expect(await geminiOAuthVerifiedAt()).toBeNull();
    expect(captureGeminiAuthorization().generation).toBeGreaterThan(old.generation);
    expect(state.stage).not.toHaveBeenCalled();
  });

  it('does not expose new authority until the explicit auth mode transaction settles', async () => {
    state.userData = await mkdtemp(path.join(os.tmpdir(), 'eve-auth-test-'));
    state.config.agentRuntime.antigravity.authMode = 'oauth-personal';
    let publish!: () => void;
    state.save.mockImplementationOnce(async (update: (config: typeof state.config) => typeof state.config) => {
      await new Promise<void>(resolve => { publish = resolve; });
      state.config = update(state.config);
      return state.config;
    });
    const old = captureGeminiAuthorization();
    const changing = setGeminiAuthMode('gemini-api-key');
    expect(old.signal.aborted).toBe(true);
    expect(() => captureGeminiAuthorization()).toThrow('ANTIGRAVITY_AUTH_CHANGE_IN_PROGRESS');
    await expect(setGeminiAuthMode('oauth-personal')).rejects.toThrow('ANTIGRAVITY_AUTH_CHANGE_IN_PROGRESS');
    publish();
    expect(await changing).toMatchObject({ authMode: 'gemini-api-key' });
    expect(captureGeminiAuthorization().signal.aborted).toBe(false);
    expect(state.stage).not.toHaveBeenCalled();
  });
});
