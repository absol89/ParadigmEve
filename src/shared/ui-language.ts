export const UI_LANGUAGES = [
  'en',
  'sv-SE',
  'es-419',
  'de',
  'fr',
  'pt-BR',
  'ja',
  'ko',
  'zh-CN',
  'zh-TW',
  'ru',
  'tr',
  'vi',
  'bg-BG',
  'hr-HR',
  'cs-CZ',
  'da-DK',
  'nl-NL',
  'et-EE',
  'fi-FI',
  'el-GR',
  'hu-HU',
  'it-IT',
  'lv-LV',
  'lt-LT',
  'mt-MT',
  'pl-PL',
  'pt-PT',
  'ro-RO',
  'sk-SK',
  'sl-SI',
  'es-ES',
  'uk-UA'
] as const;

export type UiLanguage = (typeof UI_LANGUAGES)[number];

export function isUiLanguage(value: unknown): value is UiLanguage {
  return typeof value === 'string' && (UI_LANGUAGES as readonly string[]).includes(value);
}
