import type { ProviderSignIn } from '../main/mcp/provider-cli-tool.js';
import { $, el } from './dom.js';
import { onLanguageChange, t, ui } from './i18n.js';

const LABELS = { codex: 'Codex CLI', claude: 'Claude Code' } as const;
const RECHECK_MS = 30_000;
type Provider = keyof typeof LABELS;
type Reply = { ok: true; data: ProviderSignIn } | { ok: false; error: string };

const checks: Array<() => Promise<void>> = [];

function addSignIn(provider: Provider): void {
  const row = el('div', 'setting');
  const text = el('span', 'setting-text');
  const state = el('em');
  state.id = `${provider}CliSignInState`;
  state.setAttribute('role', 'status');
  text.append(el('b', '', () => t('{0} sign-in', [LABELS[provider]])), state);
  const button = el('button', 'btn') as HTMLButtonElement;
  button.type = 'button';
  button.id = `${provider}CliSignIn`;
  row.append(text, button);
  $(provider + 'CliModel').closest('.setting')!.after(row);

  let reply: Reply | null = null;
  let phase: 'idle' | 'checking' | 'signing-in' = 'idle';
  let request = 0;
  let checkedAt = 0;
  let unfinished = false;

  const words = (): string => {
    if (phase === 'signing-in') return t('Finish signing in in your browser. This updates when you are done.');
    if (phase === 'checking' || !reply) return t('Checking…');
    if (!reply.ok) return t('This step failed ({0}). Try again.', [reply.error]);
    if (!reply.data.installed) return t('Not installed, or its signature could not be verified.');
    if (reply.data.loggedIn) return t('Signed in.');
    return unfinished ? t('The sign-in did not finish. Try again.') : t('Not signed in.');
  };
  const paint = (): void => {
    state.textContent = words();
    const signedOut = reply?.ok === true && reply.data.installed && reply.data.loggedIn !== true;
    button.hidden = phase === 'checking' || !reply || (reply.ok && reply.data.loggedIn === true);
    button.textContent = signedOut || phase === 'signing-in' ? t('Sign in') : t('Check again');
  };
  const ask = async (next: 'checking' | 'signing-in'): Promise<void> => {
    const mine = ++request;
    phase = next;
    unfinished = false;
    paint();
    const answer = await (next === 'signing-in' ? window.api.providerCliSignIn(provider) : window.api.providerCliSignInState(provider));
    if (mine !== request) return;
    reply = answer;
    checkedAt = Date.now();
    unfinished = next === 'signing-in';
    phase = 'idle';
    paint();
  };

  button.addEventListener('click', () => {
    const canSignIn = phase === 'signing-in' || (reply?.ok === true && reply.data.installed);
    void ask(canSignIn ? 'signing-in' : 'checking');
  });
  checks.push(async () => {
    if (phase === 'idle' && Date.now() - checkedAt >= RECHECK_MS) await ask('checking');
  });
  onLanguageChange(paint);
  ui(button, 'aria-label', () => t('{0} sign-in', [LABELS[provider]]));
  paint();
}

export function initProviderCliSettings(): void {
  addSignIn('codex');
  addSignIn('claude');
}

export function refreshProviderCliSignIn(): void {
  for (const check of checks) void check();
}
