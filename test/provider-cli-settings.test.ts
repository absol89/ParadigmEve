import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it('checks the sign-in only when Settings opens and signs in only on a click', async () => {
  const dom = new JSDOM('<label class="setting"><input id="codexCliModel"></label><label class="setting"><input id="claudeCliModel"></label>', { url: 'http://localhost' });
  const state = vi.fn(async (provider: string) => ({ ok: true, data: { installed: true, loggedIn: provider === 'codex' } }));
  let finish!: (value: unknown) => void;
  const signIn = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  Object.assign(dom.window, { api: { providerCliSignInState: state, providerCliSignIn: signIn } });
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('localStorage', dom.window.localStorage);
  const { initProviderCliSettings, refreshProviderCliSignIn } = await import('../src/renderer/provider-cli-settings.js');
  const node = <T extends HTMLElement>(id: string): T => dom.window.document.getElementById(id) as T;
  initProviderCliSettings();
  expect(state).not.toHaveBeenCalled();
  refreshProviderCliSignIn();
  await vi.waitFor(() => expect(node('claudeCliSignInState').textContent).toBe('Not signed in.'));
  expect(node('codexCliSignInState').textContent).toBe('Signed in.');
  expect(node('codexCliSignIn').hidden).toBe(true);
  refreshProviderCliSignIn();
  expect(state).toHaveBeenCalledTimes(2);

  const button = node<HTMLButtonElement>('claudeCliSignIn');
  expect(button.hidden).toBe(false);
  expect(button.textContent).toBe('Sign in');
  expect(signIn).not.toHaveBeenCalled();
  button.click();
  expect(signIn).toHaveBeenCalledWith('claude');
  expect(node('claudeCliSignInState').textContent).toContain('in your browser');
  finish({ ok: true, data: { installed: true, loggedIn: false } });
  await vi.waitFor(() => expect(node('claudeCliSignInState').textContent).toBe('The sign-in did not finish. Try again.'));
  button.click();
  finish({ ok: true, data: { installed: true, loggedIn: true } });
  await vi.waitFor(() => expect(node('claudeCliSignInState').textContent).toBe('Signed in.'));
  expect(button.hidden).toBe(true);
  dom.window.close();
});
