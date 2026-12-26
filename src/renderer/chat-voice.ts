import { t } from './i18n.js';
export function appendChatDictation(draft: string, spoken: string, maxLength: number): string | null {
  const text = spoken.trim();
  if (!text) return null;
  const separator = draft.length > 0 && !/\s$/.test(draft) ? ' ' : '';
  const result = draft + separator + text;
  return result.length <= maxLength ? result : null;
}

type CaptureState = 'idle' | 'opening' | 'recording' | 'finalizing' | 'transcribing';
const AUDIO_LIMIT = 12 * 1024 * 1024;
const MAX_CAPTURE_MS = 60_000;
const HOLD_MS = 350;

export function initChatVoice(options: { owner: () => string; active: () => boolean; primeSession?:()=>string|null }): { cancel: () => void } {
  const button = document.getElementById('chatMic') as HTMLButtonElement;
  const status = document.getElementById('chatVoiceStatus') as HTMLElement;
  const input = document.getElementById('chatInput') as HTMLTextAreaElement;
  let state: CaptureState = 'idle';
  let epoch = 0;
  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let chunks: Blob[] = [];
  let byteCount = 0;
  let requestId: string | null = null;
  let primeCapture:string|null=null;
  let captureTimer: number | undefined;
  let finishAfterOpen = false;
  let pointerDownAt: number | null = null;
  let keyDownAt: number | null = null;
  let ignoreNextKeyboardClick = false;

  const paint = (message?: string): void => {
    const listening = state === 'recording' || state === 'opening' || state === 'finalizing';
    button.setAttribute('aria-pressed', String(listening));
    button.disabled = state === 'finalizing';
    button.classList.toggle('is-recording', listening);
    button.title = state === 'transcribing' ? 'Cancel local transcription'
      : listening ? 'Finish voice dictation' : 'Click to toggle microphone, or hold to talk. Local transcription only.';
    button.setAttribute('aria-label', state === 'transcribing' ? 'Cancel voice transcription'
      : listening ? 'Finish voice dictation' : 'Voice dictation: click to toggle or hold to talk');
    status.hidden = !message && state === 'idle';
    status.textContent = message ?? (state === 'opening' ? 'Opening microphone…'
      : state === 'recording' ? 'Recording locally — release a hold or click again to finish.'
        : state === 'finalizing' ? 'Finishing recording…'
          : state === 'transcribing' ? 'Transcribing locally… click the microphone again to cancel.' : '');
  };
  const releaseMicrophone = (): void => {
    if (captureTimer !== undefined) window.clearTimeout(captureTimer);
    captureTimer = undefined;
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
    void window.api.voiceRevokeMicrophone();
  };
  const releasePrimeCapture=():void=>{
    if(primeCapture)void window.api.cancelPrimeDictation(primeCapture);
    primeCapture=null;
  };
  const cancel = (): void => {
    epoch++;
    finishAfterOpen = false;
    pointerDownAt = null;
    keyDownAt = null;
    if (requestId) void window.api.voiceCancel(requestId);
    releasePrimeCapture();
    requestId = null;
    if (recorder?.state !== 'inactive') {
      if (recorder) { recorder.onstop = null; recorder.stop(); }
    }
    recorder = null;
    chunks = []; byteCount = 0;
    releaseMicrophone();
    state = 'idle';
    paint();
  };
  const finish = (): void => {
    if (state === 'opening') { finishAfterOpen = true; return; }
    if (state !== 'recording' || !recorder) return;
    state = 'finalizing';
    paint();
    recorder.stop();
  };
  const start = async (): Promise<void> => {
    if (state !== 'idle' || !options.active()) return;
    const startedOwner = options.owner();
    const prime=options.primeSession?.();
    const currentEpoch = ++epoch;
    state = 'opening'; finishAfterOpen = false; paint();
    try {
      if(prime){
        const held=await window.api.beginPrimeDictation(prime);
        if(!held.ok)throw new Error(held.error);
        if(currentEpoch!==epoch || !options.active() || startedOwner!==options.owner()){void window.api.cancelPrimeDictation(held.data);return;}
        primeCapture=held.data;
      }
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder ||
          !window.MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
        throw new Error('WebM/Opus microphone recording is unavailable.');
      }
      const grant = await window.api.voiceArmMicrophone();
      if (!grant.ok || !grant.data) throw new Error('Microphone permission was not granted.');
      if (currentEpoch !== epoch || !options.active() || startedOwner !== options.owner()) return;
      const opened = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      if (currentEpoch !== epoch || !options.active() || startedOwner !== options.owner()) {
        opened.getTracks().forEach(track => track.stop());
        return;
      }
      stream = opened;
      chunks = []; byteCount = 0;
      const localRecorder = new MediaRecorder(opened, { mimeType: 'audio/webm;codecs=opus' });
      recorder = localRecorder;
      localRecorder.ondataavailable = event => {
        if (currentEpoch !== epoch || !event.data.size) return;
        byteCount += event.data.size;
        if (byteCount > AUDIO_LIMIT) { cancel(); paint('Recording exceeded the local audio limit. Nothing was sent.'); return; }
        chunks.push(event.data);
      };
      localRecorder.onstop = () => {
        releaseMicrophone();
        recorder = null;
        if (currentEpoch !== epoch) return;
        const parts = chunks; const size = byteCount;
        chunks = []; byteCount = 0;
        if (size < 256) { releasePrimeCapture();state = 'idle'; paint('No speech recorded. Nothing was sent.'); return; }
        state = 'transcribing'; paint();
        void (async () => {
          try {
            const bytes = new Uint8Array(await new Blob(parts, { type: 'audio/webm' }).arrayBuffer());
            if (currentEpoch !== epoch) return;
            if(primeCapture){
              const id=primeCapture;requestId=id;
              const reviewed=await window.api.transcribePrimeDraft(id,bytes);
              if(currentEpoch!==epoch || startedOwner!==options.owner() || !options.active())return;
              if(!reviewed.ok)throw new Error(reviewed.error);
              primeCapture=null;state='idle';paint(t("Review the Echo draft, then press Send."));return;
            }
            const id = crypto.randomUUID(); requestId = id;
            const result = await window.api.voiceTranscribe(id, bytes);
            if (currentEpoch !== epoch || startedOwner !== options.owner() || !options.active()) return;
            if (!result.ok) throw new Error(result.error);
            const updated = appendChatDictation(input.value, result.data.text, input.maxLength);
            if (updated === null) {
              paint('Speech was empty or exceeds the composer limit. Nothing was sent.');
              return;
            }
            input.value = updated;
            input.dispatchEvent(new input.ownerDocument.defaultView!.Event('input', { bubbles: true }));
            input.focus();
            paint('Transcribed locally. Review the draft, then press Send to the selected provider.');
          } catch (error) {
            if (currentEpoch === epoch) {
              const prime=!!primeCapture;releasePrimeCapture();state='idle';
              paint(prime?t("This step failed ({0}). Try again.",[(error as Error).message]):'Voice transcription failed: ' + (error as Error).message);
            }
          } finally {
            if (currentEpoch === epoch) {
              requestId = null; state = 'idle';
              button.disabled = false;
            }
          }
        })();
      };
      localRecorder.start(250);
      state = 'recording'; paint();
      captureTimer = window.setTimeout(finish, MAX_CAPTURE_MS);
      if (finishAfterOpen) finish();
    } catch (error) {
      if (currentEpoch === epoch) {
        cancel();
        const code=(error as Error).message;
        paint(prime ? code.includes('ECHO_PRIME_DRAFT_BUSY') ? t("Review the Echo draft, then press Send.") :
          t("This step failed ({0}). Try again.",[code]) : 'Microphone unavailable: ' + code);
      }
    }
  };

  const toggle = (): void => {
    if (state === 'idle') void start();
    else if (state === 'opening' || state === 'recording') finish();
    else if (state === 'transcribing') cancel();
  };
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    if (state !== 'idle') { pointerDownAt = null; toggle(); return; }
    try { button.setPointerCapture?.(event.pointerId); } catch {}
    pointerDownAt = performance.now();
    void start();
  });
  button.addEventListener('pointerup', () => {
    if (pointerDownAt === null) return;
    const held = performance.now() - pointerDownAt;
    pointerDownAt = null;
    if (held >= HOLD_MS) finish();
  });
  button.addEventListener('pointercancel', cancel);
  button.addEventListener('click', event => {
    if (event.detail !== 0 || keyDownAt !== null) return;
    if (ignoreNextKeyboardClick) { ignoreNextKeyboardClick = false; return; }
    toggle();
  });
  button.addEventListener('keydown', event => {
    if (event.repeat || (event.key !== ' ' && event.key !== 'Enter')) return;
    event.preventDefault();
    keyDownAt = performance.now();
    ignoreNextKeyboardClick = true;
    if (state === 'idle') void start();
    else toggle();
  });
  button.addEventListener('keyup', event => {
    if (keyDownAt === null || (event.key !== ' ' && event.key !== 'Enter')) return;
    event.preventDefault();
    const held = performance.now() - keyDownAt;
    keyDownAt = null;
    if (held >= HOLD_MS) finish();
    window.setTimeout(() => { ignoreNextKeyboardClick = false; }, 0);
  });
  window.addEventListener('blur', () => {
    if (state === 'opening' || state === 'recording') cancel();
  });
  paint();
  return { cancel };
}
