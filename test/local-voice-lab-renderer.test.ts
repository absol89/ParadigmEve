import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { UI_LANGUAGES } from '../src/shared/ui-language.js';

describe('FreeFall setup and retained legacy voice diagnostics', () => {
  it('opens FreeFall first without starting the old voice stack or microphone; legacy checks remain explicit', async () => {
    const dom = new JSDOM('<header class="app-topbar"></header><input id="ollamaWorkerEndpoint" />', { url: 'https://local.test/' });
    const oldWindow = globalThis.window;
    const oldDocument = globalThis.document;
    Object.assign(globalThis, { window: dom.window, document: dom.window.document });
    dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    dom.window.HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open'); this.dispatchEvent(new dom.window.Event('close'));
    };
    dom.window.HTMLElement.prototype.scrollIntoView = () => undefined;
    const setup = vi.fn(async () => ({ ok: true as const, data: {
      endpoint: 'http://127.0.0.1:11434', configuredModel: 'chosen:latest',
      transcription: 'ready', speech: 'unavailable', speechModel: null, plato: 'unavailable', platoModel: null
    } }));
    const models = vi.fn(async () => ({ ok: true as const, data: ['eveal-lfm3:latest', 'chosen:latest'] }));
    const synth = vi.fn(async () => ({ ok: false as const, error: 'Server offline' }));
    const revoke = vi.fn(async () => ({ ok: true as const, data: true }));
    const freefallDownload = vi.fn(async () => ({ ok: true as const,
      data: { version: '0.3.0', path: 'C:/Freefall-windows-x64.msi', sha256: '1'.repeat(64) } }));
    const freefallModel = vi.fn(async () => ({ ok: true as const, data: {
      path: 'X:/test-model-cache/parakeet-tdt-0.6b-v3-int8', bytes: 670480073
    } }));
    const openSettings = vi.fn();
    Object.defineProperty(dom.window, 'api', { value: {
      voiceSetup: setup, voiceModels: models, voiceSynthesize: synth, voiceRevokeMicrophone: revoke,
      freefallStatus: vi.fn(async () => ({ ok: true as const, data: {
        supported: true, platform: 'win32', executable: null, model: 'missing',
        modelPath: 'X:/test-model-cache/parakeet-tdt-0.6b-v3-int8', message: 'external preview'
      } })),
      freefallDownload, freefallDownloadParakeet: freefallModel,
      freefallCancelDownload: vi.fn(async () => ({ ok: true as const, data: false })),
      writeClipboard: vi.fn(async () => ({ ok: true as const, data: true })),
      voicePlatoTurn: vi.fn(async () => ({ ok: false as const, error: 'Plato bridge offline' })),
      voiceCancel: vi.fn(async () => ({ ok: true, data: true }))
    } });
    try {
      const { initLocalVoiceLab } = await import('../src/renderer/local-voice-lab.js');
      initLocalVoiceLab(openSettings);
      const opener = dom.window.document.querySelector<HTMLButtonElement>('.app-topbar button')!;
      expect(opener.textContent).toBe('FreeFall');
      opener.click();
      expect(dom.window.document.querySelector('#freefallTitle')?.textContent).toBe('FreeFall');
      const { setLanguage } = await import('../src/renderer/i18n.js');
      const closeLabel = dom.window.document.querySelector<HTMLButtonElement>('[data-voice="close"]')!;
      setLanguage('sv-SE');
      expect(closeLabel.textContent).toBe('Stäng');
      setLanguage('en');
      expect(closeLabel.textContent).toBe('Close');
      const disclosure = dom.window.document.querySelector('.local-voice-external p.muted')!;
      const disclosureKey = disclosure.textContent!.trim();
      expect(disclosureKey).toContain('never installs or launches');
      for (const locale of UI_LANGUAGES) {
        if (locale === 'en') continue;
        const catalog = JSON.parse(readFileSync('src/renderer/locales/' + locale + '.json', 'utf8'));
        setLanguage(locale);
        expect(closeLabel.getAttribute('aria-label'), locale).toBe(catalog['Close FreeFall setup']);
        expect(disclosure.textContent, locale).toBe(catalog[disclosureKey]);
        expect(disclosure.textContent, locale).not.toBe(disclosureKey);
      }
      setLanguage('en');
      const external = dom.window.document.querySelector('.plugin-dialog-body > .local-voice-external');
      const legacy = dom.window.document.querySelector<HTMLDetailsElement>('.local-voice-legacy')!;
      expect(external).not.toBeNull();
      expect(legacy.open).toBe(false);
      await vi.waitFor(() => expect(dom.window.document.querySelector('[data-voice="freefallStatus"]')?.textContent)
        .toContain('Parakeet cache'));
      const freefallState = dom.window.document.querySelector('[data-voice="freefallStatus"]')!;
      const englishStatus = freefallState.textContent;
      setLanguage('sv-SE');
      expect(closeLabel.getAttribute('aria-label')).toBe('Stäng konfigurationen av FreeFall');
      expect(freefallState.textContent).toContain('Du väljer själv om du vill hämta filer.');
      expect(freefallState.textContent).toContain('X:/test-model-cache/parakeet-tdt-0.6b-v3-int8');
      setLanguage('en');
      expect(freefallState.textContent).toBe(englishStatus);
      const silence = dom.window.document.querySelector<HTMLInputElement>('[data-voice="silence"]')!;
      const silenceValue = dom.window.document.querySelector('[data-voice="silence-value"]')!;
      silence.value = '2500';
      silence.dispatchEvent(new dom.window.Event('input'));
      expect(silenceValue.textContent).toBe('2.5 s');
      setLanguage('sv-SE');
      expect(silenceValue.textContent).toBe('2,5 s');
      setLanguage('en');
      expect(setup).not.toHaveBeenCalled();
      expect(models).not.toHaveBeenCalled();
      expect(dom.window.document.querySelector<HTMLButtonElement>('[data-voice="stopMic"]')!.disabled).toBe(true);
      legacy.open = true;
      dom.window.document.querySelector<HTMLButtonElement>('[data-voice="check"]')!.click();
      await vi.waitFor(() => expect(dom.window.document.querySelector('[data-voice="setup"]')?.textContent)
        .toContain('Supertonic is OFF'));
      await vi.waitFor(() => expect(dom.window.document.querySelector<HTMLSelectElement>('[data-voice="model"]')!.value)
        .toBe('chosen:latest'));
      expect(dom.window.document.querySelector<HTMLButtonElement>('[data-voice="mic"]')?.textContent).toBe('Start listening');
      const plato = dom.window.document.querySelector<HTMLButtonElement>('[data-voice="plato"]')!;
      expect(plato.getAttribute('aria-checked')).toBe('false');
      expect(plato.textContent).toContain('Off');
      plato.click();
      expect(plato.getAttribute('aria-checked')).toBe('true');
      expect(plato.textContent).toContain('On');
      expect(dom.window.document.querySelector('[data-voice="status"]')?.textContent).toContain('no silent fallback');
      expect(dom.window.document.querySelector<HTMLButtonElement>('[data-voice="stopMic"]')!.disabled).toBe(true);
      expect(setup).toHaveBeenCalledOnce();
      expect(models).toHaveBeenCalledWith('ollama');
      expect(synth).not.toHaveBeenCalled();
      expect(freefallDownload).not.toHaveBeenCalled();
      expect(freefallModel).not.toHaveBeenCalled();
      dom.window.document.querySelector<HTMLButtonElement>('[data-voice="freefallDownload"]')!.click();
      await vi.waitFor(() => expect(freefallDownload).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(dom.window.document.querySelector('[data-voice="freefallStatus"]')?.textContent)
        .toContain('Nothing was launched'));
      dom.window.document.querySelector<HTMLButtonElement>('[data-voice="freefallCopy"]')!.click();
      await vi.waitFor(() => expect(dom.window.api.writeClipboard).toHaveBeenCalledWith('C:/Freefall-windows-x64.msi'));
      dom.window.document.querySelector<HTMLButtonElement>('[data-voice="speaker"]')!.click();
      await vi.waitFor(() => expect(synth).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(dom.window.document.querySelector('[data-voice="status"]')?.textContent)
        .toContain('Speaker test failed'));
      dom.window.document.querySelector<HTMLButtonElement>('[data-voice="settings"]')!.click();
      expect(openSettings).toHaveBeenCalledOnce();
      expect(revoke).toHaveBeenCalledOnce();
    } finally {
      Object.assign(globalThis, { window: oldWindow, document: oldDocument });
      dom.window.close();
    }
  });
});
