export const ECHO_PLANNER_PROVIDERS = ['chatgpt', 'claude', 'openrouter', 'antigravity', 'copilot', 'ollama', 'llamacpp'] as const;
export type EchoPlannerProvider = (typeof ECHO_PLANNER_PROVIDERS)[number];

export const CLAUDE_PLANNER_MODEL = 'claude-sonnet-5-6';

export const ECHO_PLANNER_SCREENS = ['screenshots', 'text'] as const;
export type EchoPlannerScreen = (typeof ECHO_PLANNER_SCREENS)[number];
export const ECHO_TEXT_PLANNERS: readonly EchoPlannerProvider[] = ['antigravity', 'copilot', 'llamacpp'];

export interface EchoPlannerSettings {
  provider: EchoPlannerProvider;
  model: string;
  screen?: EchoPlannerScreen;
}

export const DEFAULT_ECHO_PLANNER_SETTINGS: EchoPlannerSettings = { provider: 'chatgpt', model: '' };

export const ECHO_PLANNER_LABELS: Record<EchoPlannerProvider, string> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude Sonnet 5.6',
  openrouter: 'OpenRouter',
  antigravity: 'Antigravity (Gemini)',
  copilot: 'Microsoft Copilot',
  ollama: 'Ollama',
  llamacpp: 'llama.cpp'
};

export function echoPlannerProvidersFor(platform: string): EchoPlannerProvider[] {
  return ECHO_PLANNER_PROVIDERS.filter(provider => provider !== 'copilot' || platform === 'win32');
}

export interface EchoPlannerView extends EchoPlannerSettings {
  providers: EchoPlannerProvider[];
  helper: { model: string | null; reasoningEffort: string | null };
  claudeKey?: boolean;
  chatGptFree?: boolean;
  withoutScreenshots?: 'free' | 'upload-failed' | null;
}
