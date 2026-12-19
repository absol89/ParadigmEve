import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeAntigravityAcpLaunch } from '../src/main/antigravity-acp-policy.js';
import { inputArgs } from '../src/main/session/input.js';
import { matchesNewChatReceipt } from '../src/shared/input.js';
import type { GeminiModelCatalog, GeminiModelOption } from '../src/shared/session.js';
import { geminiEffortSliderSteps, resolveGeminiEffort, resolveGeminiModel } from '../src/renderer/chat-provider.js';

const neon: GeminiModelOption = {
  id: 'gemini-4-neon',
  label: 'Gemini 4 Neon',
  efforts: ['low', 'medium', 'high', 'xhigh'],
  defaultEffort: 'high'
};

const pro31: GeminiModelOption = {
  id: 'gemini-3.1-pro',
  label: 'Gemini 3.1 Pro',
  efforts: ['low', 'high'],
  defaultEffort: 'low'
};

describe('Gemini chat model dropdown and 4-position effort slider helpers', () => {
  it('preserves an explicit unavailable model instead of choosing the new catalog default', () => {
    const helium: GeminiModelOption = { ...neon, id: 'gemini-helium', label: 'Gemini Helium' };
    const catalog: GeminiModelCatalog = {
      models: [helium, neon], defaultModelId: helium.id, defaultEffort: 'high', cliVersion: '1.5.21',
      authMode: 'oauth-personal', hasKey: false, oauthSignedIn: true
    };
    expect(resolveGeminiModel(catalog, 'gemini-4-hydrogen')).toBeNull();
    expect(resolveGeminiModel(catalog, 'gemini-4-neon')).toBe(neon);
    expect(resolveGeminiModel(catalog, 'gemini-helium')).toBe(helium);
    expect(resolveGeminiModel(catalog, 'default')).toBeNull();
    expect(resolveGeminiModel(catalog, undefined)).toBeNull();
  });

  it('exposes 4 fixed slider steps and locks xhigh until account verification completes', () => {
    const unverified = geminiEffortSliderSteps(neon, false);
    expect(unverified.map(s => [s.effort, s.available])).toEqual([
      ['low', true],
      ['medium', true],
      ['high', true],
      ['xhigh', false]
    ]);
    expect(unverified[3]!.lockReason).toContain('Sign in with Google');
    expect(resolveGeminiEffort(neon, 'xhigh', false)).toBe('high');

    const verified = geminiEffortSliderSteps(neon, true);
    expect(verified.map(s => [s.effort, s.available])).toEqual([
      ['low', true],
      ['medium', true],
      ['high', true],
      ['xhigh', true]
    ]);
    expect(resolveGeminiEffort(neon, 'xhigh', true)).toBe('xhigh');
  });

  it('locks unsupported model levels on Gemini 3.1 Pro and clamps when switching models', () => {
    const steps = geminiEffortSliderSteps(pro31, true);
    expect(steps.map(s => [s.effort, s.available])).toEqual([
      ['low', true],
      ['medium', false],
      ['high', true],
      ['xhigh', false]
    ]);
    expect(resolveGeminiEffort(pro31, 'xhigh', true)).toBe('low');
    expect(resolveGeminiEffort(pro31, 'high', true)).toBe('high');
  });

  it('accepts supported Gemini thinking efforts in inputArgs while keeping other providers strict', () => {
    const base = {
      id: '11111111-1111-4111-8111-111111111111',
      sessionId: null,
      text: 'Hello',
      model: 'gemini-4-neon',
      provider: 'gemini' as const,
      reasoningEffort: 'xhigh' as const,
      mode: 'auto' as const,
      dueAt: Date.now()
    };
    expect(inputArgs.safeParse(base).success).toBe(true);
    expect(inputArgs.safeParse({ ...base, reasoningEffort: 'pro' }).success).toBe(false);
    expect(inputArgs.safeParse({ ...base, nativeMode: 'think' }).success).toBe(false);
    expect(inputArgs.safeParse({ ...base, provider: 'ollama', model: 'qwen3', reasoningEffort: 'high' }).success).toBe(false);
  });

  it('matches new Gemini chat receipts by exact provider and model', () => {
    expect(matchesNewChatReceipt(
      {
        state: 'sent',
        deliveredSessionId: 's-1',
        conversationId: 'ollama-1',
        deliveredAt: Date.now(),
        provider: 'gemini',
        model: 'gemini-4-neon'
      },
      { id: 's-1', conversationId: 'ollama-1', provider: { id: 'gemini', model: 'gemini-4-neon', reasoningEffort: 'high' } }
    )).toBe(true);
  });

  it('keeps delegated and project workers strictly on gemini-api-key while allowing oauth-personal for orchestrator chat', () => {
    const root = path.resolve('tmp-policy-check');
    const common = {
      executable: path.join(root, 'run', 'agy.exe'),
      cwd: path.join(root, 'project'),
      profileRoot: path.join(root, 'oauth-profile')
    };
    expect(() => describeAntigravityAcpLaunch({
      ...common, purpose: 'delegated-worker', auth: { method: 'oauth-personal' }
    })).toThrow('ANTIGRAVITY_API_KEY_AUTH_ONLY');
    expect(() => describeAntigravityAcpLaunch({
      ...common, purpose: 'project-worker', auth: { method: 'oauth-personal' }
    })).toThrow('ANTIGRAVITY_API_KEY_AUTH_ONLY');
    const orchestrator = describeAntigravityAcpLaunch({
      ...common, purpose: 'orchestrator', auth: { method: 'oauth-personal' }
    });
    expect(orchestrator.env.GEMINI_API_KEY).toBeUndefined();
    expect(orchestrator.env.USERPROFILE).toBe(common.profileRoot);
  });
});
