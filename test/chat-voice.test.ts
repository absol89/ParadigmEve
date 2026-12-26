import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { appendChatDictation, initChatVoice } from '../src/renderer/chat-voice.js';

describe('chat microphone dictation', () => {
  afterEach(() => vi.restoreAllMocks());

  it('appends recognized speech without overwriting the unsent draft', () => {
    expect(appendChatDictation('Check the last', ' commit ', 16000)).toBe('Check the last commit');
    expect(appendChatDictation('Go\n', ' back ', 16000)).toBe('Go\nback');
    expect(appendChatDictation('draft', ' ', 16000)).toBeNull();
    expect(appendChatDictation('1234', '567', 6)).toBeNull();
  });

  it('toggles capture and transcribes into the same composer without sending to a provider', async () => {
    const dom = new JSDOM('<div class="app" data-screen="chat"><form id="composer"><textarea id="chatInput" maxlength="16000">Existing draft</textarea><button type="button" id="chatMic"></button><p id="chatVoiceStatus" hidden></p></form></div>', { url: 'https://local.test/' });
    const old = {
      window: globalThis.window, document: globalThis.document,
      navigator: globalThis.navigator, MediaRecorder: globalThis.MediaRecorder
    };
    const stopTrack = vi.fn();
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }));
    Object.defineProperty(dom.window.navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    class Recorder {
      static isTypeSupported = () => true;
      state = 'inactive';
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor(_stream: unknown, _options: unknown) {}
      start(): void { this.state = 'recording'; }
      stop(): void {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob([new Uint8Array(400)]) });
        this.onstop?.();
      }
    }
    const api = {
      voiceArmMicrophone: vi.fn(async () => ({ ok: true as const, data: true })),
      voiceRevokeMicrophone: vi.fn(async () => ({ ok: true as const, data: true })),
      voiceTranscribe: vi.fn(async () => ({ ok: true as const, data: { text: 'latest commit', backend: 'vulkan' } })),
      voiceCancel: vi.fn(async () => ({ ok: true as const, data: true })),
      beginPrimeDictation:vi.fn(async()=>({ok:true as const,data:'voice-input-id'})),
      transcribePrimeDraft:vi.fn(async()=>({ok:true as const,data:{status:'pending_human_review'}})),
      cancelPrimeDictation:vi.fn(async()=>({ok:true as const,data:true})),
      sendInput: vi.fn()
    };
    Object.defineProperty(dom.window, 'api', { configurable: true, value: api });
    Object.assign(dom.window, { MediaRecorder: Recorder });
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, MediaRecorder: Recorder });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
    try {
      const owner = () => 'chat-123:v1';
      let assignedPrime:string|null=null;
      const voice = initChatVoice({ owner, active: () => true,primeSession:()=>assignedPrime });
      const button = dom.window.document.getElementById('chatMic') as HTMLButtonElement;
      const input = dom.window.document.getElementById('chatInput') as HTMLTextAreaElement;
      const onInput = vi.fn(); input.addEventListener('input', onInput);
      expect(getUserMedia).not.toHaveBeenCalled();
      button.click();
      await vi.waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'));
      button.click();
      await vi.waitFor(() => expect(input.value).toBe('Existing draft latest commit'));
      expect(onInput).toHaveBeenCalledOnce();
      expect(api.voiceTranscribe).toHaveBeenCalledOnce();
      expect(api.sendInput).not.toHaveBeenCalled();
      expect(stopTrack).toHaveBeenCalledOnce();
      expect(button.getAttribute('aria-pressed')).toBe('false');
      button.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0 }));
      await vi.waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'));
      await new Promise(resolve => setTimeout(resolve, 375));
      button.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true, button: 0 }));
      await vi.waitFor(() => expect(api.voiceTranscribe).toHaveBeenCalledTimes(2));
      expect(input.value).toBe('Existing draft latest commit latest commit');
      expect(api.sendInput).not.toHaveBeenCalled();
      expect(api.beginPrimeDictation).not.toHaveBeenCalled();
      input.value='';assignedPrime='session-a';button.click();
      await vi.waitFor(()=>expect(stopTrack).toHaveBeenCalledTimes(2));
      await vi.waitFor(()=>expect(getUserMedia).toHaveBeenCalledTimes(3));
      button.click();
      await vi.waitFor(()=>expect(api.transcribePrimeDraft).toHaveBeenCalledWith('voice-input-id',expect.any(Uint8Array)));
      expect(input.value).toBe('');
      expect(api.voiceTranscribe).toHaveBeenCalledTimes(2);expect(api.sendInput).not.toHaveBeenCalled();
      expect(dom.window.document.querySelector('#chatVoiceStatus')?.textContent).toBe('Review the Echo draft, then press Send.');
      voice.cancel();
    } finally {
      Object.assign(globalThis, { window: old.window, document: old.document, MediaRecorder: old.MediaRecorder });
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: old.navigator });
      dom.window.close();
    }
  });

  it('discards late transcription after a chat selection changes', async () => {
    const dom = new JSDOM('<form id="composer"><textarea id="chatInput" maxlength="16000">Preserved</textarea><button type="button" id="chatMic"></button><p id="chatVoiceStatus" hidden></p></form>', { url: 'https://local.test/' });
    const old = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator, MediaRecorder: globalThis.MediaRecorder };
    class Recorder {
      static isTypeSupported = () => true;
      state = 'inactive';
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start(): void { this.state = 'recording'; }
      stop(): void { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob([new Uint8Array(400)]) }); this.onstop?.(); }
    }
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, MediaRecorder: Recorder });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
    Object.assign(dom.window, { MediaRecorder: Recorder });
    Object.defineProperty(dom.window.navigator, 'mediaDevices', {
      configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop: vi.fn() }] }) }
    });
    let answer!: (result: { ok: true; data: { text: string; backend: string } }) => void;
    const voiceTranscribe = vi.fn(() => new Promise<{ ok: true; data: { text: string; backend: string } }>(resolve => { answer = resolve; }));
    const voiceCancel = vi.fn(async () => ({ ok: true, data: true }));
    Object.defineProperty(dom.window, 'api', { configurable: true, value: {
      voiceArmMicrophone: async () => ({ ok: true, data: true }),
      voiceRevokeMicrophone: async () => ({ ok: true, data: true }),
      voiceCancel, voiceTranscribe
    } });
    try {
      let owner = 'first';
      const voice = initChatVoice({ owner: () => owner, active: () => true });
      const button = dom.window.document.getElementById('chatMic') as HTMLButtonElement;
      button.click();
      await vi.waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'));
      button.click();
      await vi.waitFor(() => expect(voiceTranscribe).toHaveBeenCalledOnce());
      owner = 'second';
      voice.cancel();
      answer({ ok: true, data: { text: 'unsafe for wrong chat', backend: 'vulkan' } });
      await Promise.resolve(); await Promise.resolve();
      expect((dom.window.document.getElementById('chatInput') as HTMLTextAreaElement).value).toBe('Preserved');
      expect(voiceCancel).toHaveBeenCalledOnce();
    } finally {
      Object.assign(globalThis, { window: old.window, document: old.document, MediaRecorder: old.MediaRecorder });
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: old.navigator });
      dom.window.close();
    }
  });
});
