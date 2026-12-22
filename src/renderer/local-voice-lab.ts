import { DEFAULT_VOICE_GATE, LocalVoiceTurnGate } from '../shared/local-voice-turn.js';
import { createEchoGuide, echoWindowsOnly, freefallPreviewLabel, voiceControlLabel, voiceControlTitle } from './echo-guide.js';
import { t, ui } from './i18n.js';

export function initLocalVoiceLab(openSettings: () => void): () => void {
  const opener = document.createElement('button');
  opener.className = 'btn';
  opener.type = 'button';
  opener.textContent = voiceControlLabel(false);
  ui(opener, 'title', () => t('Set up the independent Freefall voice-control app'));
  document.querySelector('.app-topbar')?.append(opener);

  const dialog = document.createElement('dialog');
  dialog.className = 'plugin-dialog local-voice-lab';
  dialog.setAttribute('aria-labelledby', 'freefallTitle');
  dialog.innerHTML = `
    <div class="plugin-dialog-head"><h2 id="freefallTitle">FreeFall</h2>
      <button class="btn" type="button" data-voice="close" aria-label="Close FreeFall setup">Close</button></div>
    <div class="plugin-dialog-body">
      <p class="muted">Set up the independent Freefall voice-control app here. Use Freefall's own speech recognition, optional spoken replies and desktop-control settings. Eve does not recreate or run its agent, and your Eve chat microphone stays separate.</p>
      <section class="local-voice-external" aria-label="FreeFall setup">
        <h3>FreeFall setup · Windows/Linux preview</h3>
        <p class="muted">Freefall is a separate application. Eve can check its files and download its official installer, but never installs or launches it for you. Freefall asks separately for microphone, screen and computer-control permission; its provider may receive screenshots and voice.</p>
        <div class="freefall-step">
          <h4>1. Planner credentials</h4>
          <p class="muted">Freefall needs its own planner configuration. Eve can show whether an OpenRouter key is encrypted in Settings; this does not give the key to Freefall.</p>
          <div class="local-voice-actions"><button class="btn" type="button" data-voice="freefallSettings">Open OpenRouter settings</button>
            <button class="btn" type="button" data-voice="freefallKeyCopy">Copy result</button></div>
          <p data-voice="freefallKeyResult" role="status">OpenRouter credential not checked.</p>
          <p class="muted">If no key is saved, open Settings and enter it there. The Freefall brain needs a separate, explicitly authorized process-only environment; no credential transfer is available here.</p>
          <p data-voice="freefallKeyCopyFeedback" class="muted" aria-live="polite"></p>
        </div>
        <div class="freefall-step">
          <h4>2. Check installation and OS guide</h4>
          <div class="local-voice-actions"><button class="btn" type="button" data-voice="freefallCheck">Check Freefall files</button>
            <a data-voice="freefallReadme" class="btn" href="#" target="_blank" rel="noopener noreferrer" hidden>Official Freefall README for this OS</a>
            <button class="btn" type="button" data-voice="freefallCheckCopy">Copy result</button></div>
          <p data-voice="freefallCheckResult" role="status">Check Freefall files</p>
          <p class="muted" data-voice="freefallWindowsInstallHint">If Freefall is missing, download its installer below, install it yourself and check again.</p>
          <p data-voice="freefallCheckCopyFeedback" class="muted" aria-live="polite"></p>
        </div>
        <div class="freefall-step">
          <h4>3. Download or import optional files</h4>
          <p class="muted">Parakeet v3 supports 25 European languages. Download its ~670 MB INT8 model once into Freefall's standard local cache, with verified SHA-256 files and CC BY 4.0 attribution. Choose it in Freefall's own Voice settings after installing that app.</p>
          <div class="local-voice-actions">
            <button class="btn" type="button" data-voice="freefallDownload">Download latest Freefall</button>
            <button class="btn" type="button" data-voice="parakeetDownload">Download Parakeet v3</button>
            <button class="btn" type="button" data-voice="parakeetImport">Import Parakeet v3 archive</button>
            <button class="btn" type="button" data-voice="freefallCancel" disabled>Cancel download</button>
            <button class="btn" type="button" data-voice="freefallCopy" disabled>Copy download path</button>
            <button class="btn" type="button" data-voice="freefallDownloadCopy">Copy result</button>
          </div>
          <p data-voice="freefallDownloadResult" role="status" aria-live="polite">No external download was requested. You can continue using Eve's existing chat voice features.</p>
          <p class="muted">If a download fails, retry or import the pinned archive. A verified model cache does not prove that the local speech runtime works.</p>
          <p data-voice="freefallDownloadCopyFeedback" class="muted" aria-live="polite"></p>
        </div>
        <div class="freefall-step" data-voice="freefallPreview">
          <h4>4. Prepare a typed dry-run preview</h4>
          <p class="muted">Before the Windows dry-run, leave port 8766 unused. Stop any listener already using it, including optional Freefall HTTP MCP. Run the copyable freefall-windows command in a terminal: when --brain is free, the installed client starts and verifies its bundled brain. Prestarting a separate brain skips that ownership check and its named-hosted-only defaults.</p>
          <p class="muted">The example below is text to copy, never executed by Eve. Open Notepad first; --private notepad limits capture to that app. Double Esc stops a Freefall session.</p>
          <p data-voice="freefallCommand" class="freefall-command" role="status"></p>
          <div class="local-voice-actions"><button class="btn" type="button" data-voice="freefallCommandCopy">Copy typed dry-run command</button>
            <button class="btn" type="button" data-voice="freefallSessionCopy">Copy result</button></div>
          <p data-voice="freefallSessionResult" role="status">The Windows preview plans typed tasks in dry-run mode; it does not click or type. Speech runtime has not been verified. After Freefall verifies its runtime and Parakeet cache, select parakeet:v3 for a separate session in Freefall. No voice hotkey is assumed.</p>
          <p data-voice="freefallSessionCopyFeedback" class="muted" aria-live="polite"></p>
        </div>
        <p data-voice="freefallStatus" hidden>No external download was requested. You can continue using Eve's existing chat voice features.</p>
      </section>
      <details class="local-voice-legacy">
        <summary>Older local voice experiments (advanced)</summary>
        <p class="muted">Retained for compatibility and developer diagnostics; no longer Eve's primary standalone voice-control path. This legacy Whisper → local model → Supertonic test does not share Freefall's models, permissions or voice settings.</p>
      <p class="muted">Opt-in microphone. Audio stays local. Silence starts transcription; the local model replies; Supertonic speaks on CPU. No cloud fallback, automatic Eve actions or API key usage.</p>
      <p data-voice="setup" role="status" aria-live="polite">Local setup not checked yet.</p>
      <div class="local-voice-beta-row">
        <button class="btn local-voice-pill" type="button" data-voice="plato" role="switch" aria-checked="false"
          title="Experimental latent-bridge path. Off keeps the current Whisper → local model → Supertonic pipeline unchanged.">
          Plato's Key (beta) · Off
        </button>
        <span class="muted">Opt-in per dialog. Requires the local latent bridge on 127.0.0.1:7791; no silent fallback.</span>
      </div>
      <div class="local-voice-actions">
        <button class="btn primary" type="button" data-voice="check">Check local setup</button>
        <button class="btn" type="button" data-voice="refresh">Refresh installed models</button>
        <button class="btn" type="button" data-voice="settings">Ollama settings</button>
        <button class="btn" type="button" data-voice="warm">Warm selected model (no audio)</button>
        <button class="btn" type="button" data-voice="speaker">Test speakers (no LFM)</button>
      </div>
      <p class="muted">Ollama uses the endpoint and model already configured in Eve Settings, but only when the endpoint is local. Supertonic must be started separately at 127.0.0.1:7788.</p>
      <div class="local-voice-grid">
        <label>Conversation endpoint<select data-voice="provider"><option value="ollama">Ollama · local</option><option value="llamacpp">llama.cpp · local</option></select></label>
        <label>Conversation model<select data-voice="model"></select></label>
        <label>Speech language<select data-voice="lang"><option value="en">English</option><option value="sv">Swedish</option><option value="na">Automatic</option></select></label>
        <label>CPU voice<select data-voice="voice"><option>M1</option><option>F1</option><option>M2</option><option>F2</option><option>M3</option><option>F3</option><option>M4</option><option>F4</option><option>M5</option><option>F5</option></select></label>
        <label>Silence before sending <output data-voice="silence-value">1.8 s</output>
          <input data-voice="silence" type="range" min="500" max="3500" step="100" value="1800" /></label>
        <label>Microphone sensitivity <output data-voice="level-value">0.025</output>
          <input data-voice="level" type="range" min="0.005" max="0.12" step="0.005" value="0.025" /></label>
      </div>
      <div class="local-voice-actions">
        <button class="btn primary" type="button" data-voice="mic">Start listening</button>
        <button class="btn" type="button" data-voice="stopMic" disabled>Stop listening</button>
        <button class="btn" type="button" data-voice="ptt" disabled>Hold to talk</button>
        <button class="btn" type="button" data-voice="stop">Stop everything / cancel</button>
      </div>
      <p data-voice="status" role="status" aria-live="polite">Microphone off. Check local Ollama and Supertonic servers before starting.</p>
      <label>Typed test without microphone<input data-voice="typed" type="text" maxlength="1000" placeholder="Say something to the local model" /></label>
      <button class="btn" type="button" data-voice="ask">Send typed test to LFM and speak</button>
      <p class="muted">You said</p><p data-voice="heard" class="local-voice-content"></p>
      <button class="btn" type="button" data-voice="copy">Copy spoken request for an Eve chat</button>
      <p class="muted">Local model replied</p><p data-voice="answer" class="local-voice-content"></p>
      <p data-voice="timing" class="muted" aria-live="polite">Model timing appears here after the first reply.</p>
      </details>
    </div>`;
  document.body.append(dialog);
  const setMessage = (element: HTMLElement, render: () => string): void => {
    const node = Array.from(element.childNodes).find(child => child.nodeType === 3)
      ?? element.insertBefore(document.createTextNode(''), element.firstChild);
    ui(node, 'textContent', render);
  };
  const walker = document.createTreeWalker(dialog, 4);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest('script,style,svg,code,kbd,textarea,output,[data-voice="voice"],[translate="no"]')) continue;
    const original = node.data;
    const key = original.replace(/\s+/g, ' ').trim();
    if (key && key !== 'FreeFall') ui(node, 'textContent', () => original.replace(/\S[\s\S]*\S|\S/, () => t(key)));
  }
  for (const element of dialog.querySelectorAll<HTMLElement>('[title],[placeholder],[aria-label]')) {
    for (const attribute of ['title', 'placeholder', 'aria-label'] as const) {
      const original = element.getAttribute(attribute);
      if (original) ui(element, attribute, () => t(original));
    }
  }
  const field = <T extends HTMLElement>(name: string): T => dialog.querySelector<T>(`[data-voice="${name}"]`)!;
  const provider = field<HTMLSelectElement>('provider');
  const model = field<HTMLSelectElement>('model');
  const language = field<HTMLSelectElement>('lang');
  const voice = field<HTMLSelectElement>('voice');
  const silence = field<HTMLInputElement>('silence');
  const level = field<HTMLInputElement>('level');
  const status = field<HTMLParagraphElement>('status');
  const setupStatus = field<HTMLParagraphElement>('setup');
  const freefallStatus = field<HTMLParagraphElement>('freefallStatus');
  const freefallCheckButton = field<HTMLButtonElement>('freefallCheck');
  const freefallDownloadButton = field<HTMLButtonElement>('freefallDownload');
  const parakeetDownloadButton = field<HTMLButtonElement>('parakeetDownload');
  const parakeetImportButton = field<HTMLButtonElement>('parakeetImport');
  const freefallCancelButton = field<HTMLButtonElement>('freefallCancel');
  const freefallCopyButton = field<HTMLButtonElement>('freefallCopy');
  const freefallKeyResult = field<HTMLParagraphElement>('freefallKeyResult');
  const freefallCheckResult = field<HTMLParagraphElement>('freefallCheckResult');
  const freefallDownloadResult = field<HTMLParagraphElement>('freefallDownloadResult');
  const freefallSessionResult = field<HTMLParagraphElement>('freefallSessionResult');
  const freefallCommand = field<HTMLParagraphElement>('freefallCommand');
  const freefallPreview = field<HTMLElement>('freefallPreview');
  const freefallReadme = field<HTMLAnchorElement>('freefallReadme');
  const freefallCommandCopy = field<HTMLButtonElement>('freefallCommandCopy');
  const timingStatus = field<HTMLParagraphElement>('timing');
  const plato = field<HTMLButtonElement>('plato');
  const microphone = field<HTMLButtonElement>('mic');
  const stopMic = field<HTMLButtonElement>('stopMic');
  const ptt = field<HTMLButtonElement>('ptt');
  const ask = field<HTMLButtonElement>('ask');
  const speaker = field<HTMLButtonElement>('speaker');
  const warm = field<HTMLButtonElement>('warm');
  const check = field<HTMLButtonElement>('check');
  const refresh = field<HTMLButtonElement>('refresh');
  const heard = field<HTMLParagraphElement>('heard');
  const answer = field<HTMLParagraphElement>('answer');
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let mediaRecorder: MediaRecorder | null = null;
  let timer: number | undefined;
  let gate = new LocalVoiceTurnGate();
  let player: HTMLAudioElement | null = null;
  let playerUrl: string | null = null;
  let requestId: string | null = null;
  let recording: Blob[] = [];
  let finalizing = false;
  let busy = false;
  let generation = 0;
  let micOpening = false;
  let history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let configuredModel = '';
  let modelRefresh = 0;
  let platoEnabled = false;
  let freefallDownloading = false;
  let freefallSupported: boolean | undefined;
  let freefallPlatform: 'win32' | 'linux' | null = null;
  let freefallModelReady = false;
  let freefallStatusEpoch = 0;
  let freefallKeyEpoch = 0;
  let externalPath = '';
  const syncFreefallControls = (): void => {
    const blocked = freefallDownloading || freefallSupported === false;
    freefallCheckButton.disabled = freefallDownloading;
    freefallDownloadButton.hidden = freefallPlatform !== 'win32';
    field<HTMLElement>('freefallWindowsInstallHint').hidden = freefallPlatform !== 'win32';
    freefallDownloadButton.disabled = freefallDownloading || freefallPlatform !== 'win32';
    parakeetDownloadButton.disabled = blocked;
    parakeetImportButton.disabled = blocked;
    freefallCancelButton.disabled = !freefallDownloading;
    freefallCopyButton.disabled = freefallDownloading || !externalPath;
    field<HTMLButtonElement>('freefallSettings').disabled = freefallDownloading;
    field<HTMLButtonElement>('settings').disabled = freefallDownloading;
  };
  const renderFreefallSession = (): void => {
    freefallPreview.hidden = freefallPlatform !== 'win32';
    const command = freefallPlatform === 'win32'
      ? 'freefall-windows --brain ws://127.0.0.1:8766/v1/session --mode dry-run --private notepad --text "Describe what is visible"'
      : '';
    freefallCommandCopy.disabled = !command;
    setMessage(freefallCommand, () => command || t('Check Freefall files'));
    setMessage(freefallSessionResult, () => freefallModelReady
      ? t('Parakeet cache verified. Freefall speech runtime is not verified; check its speech-model status before opting into --stt parakeet:v3 for a separate session. The typed dry-run command does not enable speech.')
      : t('The Windows preview plans typed tasks in dry-run mode; it does not click or type. Speech runtime has not been verified. After Freefall verifies its runtime and Parakeet cache, select parakeet:v3 for a separate session in Freefall. No voice hotkey is assumed.'));
  };
  const writeFreefallDownload = (render: () => string): void => {
    setMessage(freefallStatus, render);
    setMessage(freefallDownloadResult, render);
  };

  const decimal = (value: number, digits: number): string => value.toLocaleString(document.documentElement.lang || undefined,
    { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const silenceValue = () => t('{0} s', [decimal(Number(silence.value) / 1000, 1)]);
  const levelValue = () => decimal(Number(level.value), 3);
  ui(field<HTMLOutputElement>('silence-value'), 'textContent', silenceValue);
  ui(field<HTMLOutputElement>('level-value'), 'textContent', levelValue);
  const note = (render: () => string): void => { setMessage(status, render); };
  const configGate = (): LocalVoiceTurnGate => new LocalVoiceTurnGate({ ...DEFAULT_VOICE_GATE,
    silenceMs: Number(silence.value), threshold: Number(level.value) });
  const updateControls = (): void => {
    setMessage(microphone, () => stream ? t('Listening · click to stop') : t('Start listening'));
    microphone.disabled = micOpening;
    stopMic.disabled = !stream;
    ptt.disabled = !stream || busy;
    ask.disabled = busy;
    speaker.disabled = busy;
    warm.disabled = busy || !model.value;
    check.disabled = busy;
    refresh.disabled = busy;
    plato.disabled = busy;
    provider.disabled = busy;
    model.disabled = busy;
  };
  const refreshModels = async (): Promise<void> => {
    const seq = ++modelRefresh;
    const endpoint = provider.value as 'ollama' | 'llamacpp';
    model.replaceChildren();
    updateControls();
    const response = await window.api.voiceModels(endpoint);
    if (seq !== modelRefresh || endpoint !== provider.value || !dialog.open) return;
    if (!response.ok) { note(() => t('Model discovery failed: {0}. Check the local endpoint in Settings.', [response.error])); return; }
    for (const item of response.data) {
      const option = document.createElement('option'); option.value = item; option.textContent = item;
      model.append(option);
    }
    if (endpoint === 'ollama') {
      const preferred = Array.from(model.options).find(option => option.value === configuredModel);
      const lfm = Array.from(model.options).find(option => option.value === 'eveal-lfm3:latest');
      if (preferred) model.value = preferred.value;
      else if (lfm) model.value = lfm.value;
    }
    if (!model.value) note(() => t('No local models found. Start Ollama or llama.cpp and refresh.'));
    updateControls();
  };

  const checkSetup = async (): Promise<void> => {
    setMessage(setupStatus, () => t('Checking the local transcription engine, Ollama settings, Supertonic and Plato bridge…'));
    const result = await window.api.voiceSetup();
    if (!dialog.open) return;
    if (!result.ok) { setMessage(setupStatus, () => t('Local setup check failed: {0}', [result.error])); return; }
    configuredModel = result.data.configuredModel;
    setMessage(setupStatus, () => {
      const asr = result.data.transcription === 'ready' ? t('Whisper models ready')
        : result.data.transcription === 'assets-missing' ? t('Whisper models missing — use Transcription setup')
        : t('Whisper runtime missing');
      const tts = result.data.speech === 'ready' ? t('Supertonic ready ({0})', [result.data.speechModel])
        : t('Supertonic is OFF — start the local speech server before the voice test');
      const bridge = result.data.plato === 'ready'
        ? t('Plato bridge ready ({0})', [result.data.platoModel])
        : t('Plato bridge unavailable/not calibrated');
      return t('Ollama: {0} · {1} · {2} · {3}.', [result.data.endpoint, asr, tts, bridge]);
    });
  };

  const checkFreefall = async (): Promise<void> => {
    const epoch = ++freefallStatusEpoch;
    setMessage(freefallCheckResult, () => t('Checking…'));
    const response = await window.api.freefallStatus().catch((error: unknown) =>
      ({ ok: false as const, error: String(error) }));
    if (!dialog.open || epoch !== freefallStatusEpoch) return;
    if (!response.ok) {
      freefallSupported = undefined;
      freefallPlatform = null;
      freefallModelReady = false;
      freefallReadme.hidden = true;
      freefallReadme.removeAttribute('href');
      renderFreefallSession();
      syncFreefallControls();
      setMessage(freefallCheckResult, () => t('Freefall setup check failed: {0}', [response.error]));
      setMessage(freefallStatus, () => t('Freefall setup check failed: {0}', [response.error]));
      return;
    }
    const s = response.data;
    freefallSupported = s.supported;
    freefallPlatform = s.supported && (s.platform === 'win32' || s.platform === 'linux') ? s.platform : null;
    freefallModelReady = s.supported && s.model === 'ready';
    const readme = freefallPlatform === 'win32'
      ? 'https://github.com/walidboulanouar/freefall/blob/v0.3.0/clients/windows/README.md'
      : freefallPlatform === 'linux'
        ? 'https://github.com/walidboulanouar/freefall/blob/v0.3.0/README.md' : '';
    freefallReadme.hidden = !readme;
    if (readme) freefallReadme.href = readme;
    else freefallReadme.removeAttribute('href');
    renderFreefallSession();
    syncFreefallControls();
    const modelState = () => s.model === 'ready' ? t('Ready') : s.model === 'incomplete' ? t('Incomplete') : t('Missing');
    const result = () => !s.supported
      ? (s.message === 'External Freefall setup is currently offered only on Windows x64 and Linux x64.'
        ? t('External Freefall setup is currently offered only on Windows x64 and Linux x64.') : s.message)
      : s.executable
        ? t('Freefall CLI: detected on PATH. Parakeet cache: {0}. Model location: {1}. Downloads are opt-in.', [modelState(), s.modelPath])
        : t('Freefall CLI: not detected on PATH (may be installed elsewhere). Parakeet cache: {0}. Model location: {1}. Downloads are opt-in.', [modelState(), s.modelPath]);
    setMessage(freefallCheckResult, result);
    setMessage(freefallStatus, result);
  };
  const prepareExternal = async (kind: 'freefall' | 'parakeet' | 'parakeet-import'): Promise<void> => {
    if (freefallDownloading || freefallSupported === false || (kind === 'freefall' && freefallPlatform !== 'win32')) return;
    ++freefallStatusEpoch;
    freefallDownloading = true;
    syncFreefallControls();
    writeFreefallDownload(() => kind === 'freefall'
      ? t('Downloading the latest verified Freefall release package. It will NOT be installed or executed.')
      : kind === 'parakeet-import'
        ? t('Checking…')
        : t('Downloading Parakeet v3 model files into Freefall’s user cache, verifying every SHA-256. No microphone or desktop access is activated.'));
    try {
      const result = kind === 'freefall'
        ? await window.api.freefallDownload()
        : kind === 'parakeet-import'
          ? await window.api.freefallImportParakeet()
          : await window.api.freefallDownloadParakeet();
      if (!dialog.open) return;
      if (!result.ok) { writeFreefallDownload(() => t('External download stopped: {0}', [result.error])); return; }
      const data = result.data;
      if (!data) {
        writeFreefallDownload(() => t('No external download was requested. You can continue using Eve\'s existing chat voice features.'));
        await checkFreefall();
        return;
      }
      externalPath = data.path;
      writeFreefallDownload(() => kind === 'freefall'
        ? t("Freefall {0} downloaded with SHA-256 verification to {1}. Install it yourself and review Freefall's own permission prompts. Nothing was launched.", ['version' in data ? data.version : '', data.path])
        : t('Parakeet v3 files verified in {0}. Select Parakeet v3 in Freefall Voice settings; no change to Eve chat transcription.', [data.path]));
      if (kind !== 'freefall') {
        freefallModelReady = true;
        renderFreefallSession();
      }
    } catch (error) {
      if (dialog.open) writeFreefallDownload(() => t('External setup failed: {0}', [(error as Error).message]));
    } finally {
      freefallDownloading = false;
      syncFreefallControls();
    }
  };

  const stopPlayback = (): void => {
    if (player) { player.pause(); player.onended?.(new Event('ended')); player.src = ''; player = null; }
    if (playerUrl) { URL.revokeObjectURL(playerUrl); playerUrl = null; }
  };
  const playWav = async (wav: Uint8Array, epoch: number): Promise<void> => {
    const src = URL.createObjectURL(new Blob([new Uint8Array(wav)], { type: 'audio/wav' }));
    if (epoch !== generation) { URL.revokeObjectURL(src); return; }
    playerUrl = src;
    const audio = new Audio(src);
    player = audio;
    note(() => t('Playing local speech…'));
    try {
      await new Promise<void>((resolve, reject) => {
        audio.onended = () => resolve();
        audio.onerror = () => reject(new Error('VOICE_PLAYBACK_FAILED'));
        void audio.play().catch(reject);
      });
    } finally { stopPlayback(); }
  };
  const stopMicrophone = (): void => {
    void window.api.voiceRevokeMicrophone();
    if (timer !== undefined) { window.clearInterval(timer); timer = undefined; }
    if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
    mediaRecorder = null;
    finalizing = false;
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
    if (context) void context.close();
    context = null;
    gate.cancel();
    updateControls();
  };
  const cancel = (): void => {
    generation += 1;
    if (requestId) void window.api.voiceCancel(requestId);
    requestId = null;
    busy = false;
    recording = [];
    history = [];
    stopPlayback();
    stopMicrophone();
    note(() => t('Stopped. Local audio capture and playback are off.'));
    updateControls();
  };

  const request = async <T>(call: (id: string) => Promise<{ ok: true; data: T } | { ok: false; error: string }>,
    epoch: number): Promise<T> => {
    const id = crypto.randomUUID(); requestId = id;
    const result = await call(id);
    if (epoch !== generation) throw new Error('VOICE_CANCELLED');
    requestId = null;
    if (!result.ok) throw new Error(result.error);
    return result.data;
  };

  const paintTiming = ({ elapsedMs, loadMs, generationMs, tokens }: {
    elapsedMs: number; loadMs: number | null; generationMs: number | null; tokens: number | null;
  }): void => {
    setMessage(timingStatus, () => {
      const parts = [t('Request {0}s', [decimal(elapsedMs / 1000, 1)])];
      if (loadMs !== null) parts.push(t('model loading {0}s', [decimal(loadMs / 1000, 1)]));
      if (generationMs !== null) parts.push(t('generation {0}s', [decimal(generationMs / 1000, 1)]));
      if (tokens !== null) parts.push(t('{0} tokens', [decimal(tokens, 0)]));
      return t('{0}. Compare with the next warm turn.', [parts.join(' · ')]);
    });
  };

  const localConversation = async (words: string, epoch: number): Promise<void> => {
    if (!words.trim()) { note(() => t('No intelligible speech was detected.')); return; }
    heard.textContent = words;
    note(() => t('Generating a short local reply…'));
    const reply = await request(id => window.api.voiceReply(id, provider.value as 'ollama' | 'llamacpp', model.value, words, history), epoch);
    answer.textContent = reply.text;
    paintTiming(reply);
    history.push({ role: 'user', content: words.slice(0, 600) }, { role: 'assistant', content: reply.text.slice(0, 600) });
    history = history.slice(-8);
    note(() => t('Synthesizing speech on CPU with Supertonic…'));
    const wav = await request(id => window.api.voiceSynthesize(id, reply.text, language.value as 'en' | 'sv' | 'na', voice.value), epoch);
    await playWav(wav, epoch);
  };

  const platoConversation = async (audio: Uint8Array, epoch: number): Promise<void> => {
    note(() => t("Running Plato's Key beta locally…"));
    const result = await request(id => window.api.voicePlatoTurn(
      id,
      audio,
      provider.value as 'ollama' | 'llamacpp',
      model.value,
      history,
      language.value as 'en' | 'sv' | 'na',
      voice.value
    ), epoch);
    heard.textContent = result.transcript;
    answer.textContent = result.reply;
    history.push(
      { role: 'user', content: result.transcript.slice(0, 600) },
      { role: 'assistant', content: result.reply.slice(0, 600) }
    );
    history = history.slice(-8);
    const { elapsedMs, bridge } = result;
    setMessage(timingStatus, () => t('Plato beta {0}s · {1}.', [decimal(elapsedMs / 1000, 1), bridge]));
    await playWav(result.audio, epoch);
  };

  const runTurn = async (audio?: Uint8Array, typed?: string): Promise<void> => {
    if (busy || !model.value) { note(() => t('Select an available local model before starting.')); return; }
    busy = true; updateControls();
    const epoch = generation;
    try {
      let words = typed ?? '';
      if (audio) {
        if (platoEnabled) {
          await platoConversation(audio, epoch);
          if (epoch === generation) note(stream ? () => t('Listening for your next turn…') : () => t('Ready for another local test.'));
          return;
        }
        note(() => t('Transcribing locally with Whisper…'));
        const result = await request(id => window.api.voiceTranscribe(id, audio), epoch);
        words = result.text;
        note(() => t('Transcribed locally ({0}).', [result.backend]));
      }
      if (typed && platoEnabled) note(() => t("Typed tests use the classic path because Plato's Key beta needs an audio latent source."));
      await localConversation(words, epoch);
      if (epoch === generation) note(stream ? () => t('Listening for your next turn…') : () => t('Ready for another local test.'));
    } catch (error) {
      if (epoch === generation) note(() => t('Local voice unavailable: {0}', [(error as Error).message]));
    } finally {
      if (epoch === generation) { busy = false; updateControls(); }
    }
  };

  const finishRecording = (): void => {
    const recorder = mediaRecorder;
    if (recorder?.state !== 'recording') return;
    finalizing = true;
    recorder.stop();
    note(() => t('Processing microphone turn…'));
  };
  const startRecording = (): void => {
    if (!mediaRecorder || busy || mediaRecorder.state !== 'inactive') return;
    recording = [];
    mediaRecorder.start(200);
    note(() => t('Speaking… pause to send your turn.'));
  };

  microphone.addEventListener('click', async () => {
    if (stream) { stopMicrophone(); note(() => t('Microphone disabled.')); return; }
    if (micOpening) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { note(() => t('Microphone capture is not supported here.')); return; }
    const epoch = generation;
    micOpening = true; updateControls();
    try {
      const selected = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
      if (!selected) { note(() => t('WebM/Opus microphone capture is unavailable on this system.')); return; }
      const grant = await window.api.voiceArmMicrophone();
      if (!grant.ok || !grant.data) { note(() => t('Microphone permission could not be granted.')); return; }
      if (!dialog.open || epoch !== generation) return;
      const opened = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (!dialog.open || epoch !== generation) {
        for (const track of opened.getTracks()) track.stop();
        return;
      }
      stream = opened;
      context = new AudioContext();
      await context.resume();
      const input = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser(); analyser.fftSize = 2048;
      input.connect(analyser);
      const pcm = new Float32Array(analyser.fftSize);
      mediaRecorder = new MediaRecorder(stream, { mimeType: selected });
      mediaRecorder.ondataavailable = (event) => { if (event.data.size > 0) recording.push(event.data); };
      mediaRecorder.onstop = () => {
        finalizing = false;
        const parts = recording; recording = [];
        if (!stream || !parts.length || busy) return;
        void new Blob(parts, { type: selected }).arrayBuffer().then(bytes => runTurn(new Uint8Array(bytes)));
      };
      gate = configGate();
      timer = window.setInterval(() => {
        if (!stream || busy || finalizing || !context) return;
        analyser.getFloatTimeDomainData(pcm);
        let power = 0;
        for (const sample of pcm) power += sample * sample;
        const rms = Math.sqrt(power / pcm.length);
        const event = gate.frame(Math.min(1, rms), performance.now(), player !== null);
        if (event === 'start') startRecording();
        else if (event === 'finish') finishRecording();
        else if (event === 'discard') { if (mediaRecorder?.state === 'recording') mediaRecorder.stop(); recording = []; }
      }, 100);
      note(() => t('Listening locally. Speak, then pause to send.'));
      updateControls();
    } catch (error) { stopMicrophone(); note(() => t('Microphone permission or initialization failed: {0}', [(error as Error).message])); }
    finally { micOpening = false; updateControls(); }
  });

  ptt.addEventListener('pointerdown', (event) => {
    if (!stream || busy) return;
    event.preventDefault();
    ptt.setPointerCapture(event.pointerId);
    if (gate.press(performance.now()) === 'start') startRecording();
  });
  const release = (): void => { if (gate.release(performance.now()) === 'finish') finishRecording(); };
  ptt.addEventListener('pointerup', release);
  ptt.addEventListener('pointercancel', release);
  ptt.addEventListener('keydown', event => {
    if (event.repeat || (event.key !== ' ' && event.key !== 'Enter')) return;
    event.preventDefault();
    if (stream && !busy && gate.press(performance.now()) === 'start') startRecording();
  });
  ptt.addEventListener('keyup', event => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); release(); } });

  const resetIdleGate = (): void => { if (!stream || (mediaRecorder?.state === 'inactive' && !busy)) gate = configGate(); };
  silence.addEventListener('input', () => { ui(field<HTMLOutputElement>('silence-value'), 'textContent', silenceValue); resetIdleGate(); });
  level.addEventListener('input', () => { ui(field<HTMLOutputElement>('level-value'), 'textContent', levelValue); resetIdleGate(); });
  ask.addEventListener('click', () => { const value = field<HTMLInputElement>('typed').value.trim(); if (value) void runTurn(undefined, value); });
  warm.addEventListener('click', async () => {
    if (busy || !model.value) return;
    const epoch = generation;
    busy = true; updateControls();
    try {
      note(() => t('Warming the selected local model… first loading may take a minute. Stop everything cancels it.'));
      const reply = await request(id => window.api.voiceReply(id, provider.value as 'ollama' | 'llamacpp',
        model.value, 'Respond with a single word: ready.'), epoch);
      paintTiming(reply);
      if (epoch === generation) note(() => t('Local model replied. It stays available for subsequent turns when supported by its server.'));
    } catch (error) {
      if (epoch === generation) note(() => t('Could not warm the local model: {0}', [(error as Error).message]));
    } finally { if (epoch === generation) { busy = false; updateControls(); } }
  });
  speaker.addEventListener('click', async () => {
    if (busy) return;
    const epoch = generation;
    busy = true; updateControls();
    try {
      note(() => t('Testing local speech only. The conversational model will not run…'));
      const sample = language.value === 'sv' ? 'Hej! Det här är ett test av den lokala rösten.' : 'Hello! This is a local speech test.';
      const wav = await request(id => window.api.voiceSynthesize(id, sample,
        language.value as 'en' | 'sv' | 'na', voice.value), epoch);
      await playWav(wav, epoch);
      if (epoch === generation) note(() => t('Speaker test passed. The microphone is still off unless you enabled it.'));
    } catch (error) {
      if (epoch === generation) note(() => t('Speaker test failed: {0}. Start local Supertonic on port 7788.', [(error as Error).message]));
    } finally { if (epoch === generation) { busy = false; updateControls(); } }
  });
  field<HTMLButtonElement>('copy').addEventListener('click', async () => {
    const text = heard.textContent?.trim();
    if (!text) { note(() => t('No spoken request to copy yet.')); return; }
    const copied = await window.api.writeClipboard(text);
    note(() => copied.ok && copied.data ? t('Copied. Paste into the Eve chat you choose; nothing was sent.') : t('Could not copy the request.'));
  });
  const checkFreefallKey = async (): Promise<void> => {
    const epoch = ++freefallKeyEpoch;
    setMessage(freefallKeyResult, () => t('Checking…'));
    try {
      const state = await window.api.getState();
      if (!dialog.open || epoch !== freefallKeyEpoch) return;
      if (!state.ok) { setMessage(freefallKeyResult, () => t('Freefall setup check failed: {0}', [state.error])); return; }
      setMessage(freefallKeyResult, () => state.data.hasGoalKey
        ? t('OpenRouter credential is present in Eve encrypted storage. It has not been shared with Freefall.')
        : t('No OpenRouter credential saved in Eve. Add one in Settings, or choose another planner in Freefall.'));
    } catch (error) {
      if (dialog.open && epoch === freefallKeyEpoch) {
        setMessage(freefallKeyResult, () => t('Freefall setup check failed: {0}', [String(error)]));
      }
    }
  };
  field<HTMLButtonElement>('freefallSettings').addEventListener('click', () => {
    if (freefallDownloading) return;
    dialog.close();
    openSettings();
    document.getElementById('goalKeyField')?.scrollIntoView({ block: 'center' });
  });
  const copyFreefallResult = (button: string, value: () => string, feedback: string): void => {
    field<HTMLButtonElement>(button).addEventListener('click', async () => {
      const copy = value().trim();
      if (!copy) return;
      const result = await window.api.writeClipboard(copy).then(response => response.ok && response.data, () => false);
      setMessage(field<HTMLParagraphElement>(feedback), () => result
        ? t('Copied to clipboard.') : t('Could not copy this result.'));
    });
  };
  copyFreefallResult('freefallKeyCopy', () => freefallKeyResult.textContent ?? '', 'freefallKeyCopyFeedback');
  copyFreefallResult('freefallCheckCopy', () => freefallCheckResult.textContent ?? '', 'freefallCheckCopyFeedback');
  copyFreefallResult('freefallDownloadCopy', () => freefallDownloadResult.textContent ?? '', 'freefallDownloadCopyFeedback');
  copyFreefallResult('freefallSessionCopy', () => freefallSessionResult.textContent ?? '', 'freefallSessionCopyFeedback');
  copyFreefallResult('freefallCommandCopy', () => freefallCommand.textContent ?? '', 'freefallSessionCopyFeedback');
  renderFreefallSession();
  syncFreefallControls();
  freefallCheckButton.addEventListener('click', () => { void checkFreefall(); });
  freefallDownloadButton.addEventListener('click', () => { void prepareExternal('freefall'); });
  parakeetDownloadButton.addEventListener('click', () => { void prepareExternal('parakeet'); });
  parakeetImportButton.addEventListener('click', () => { void prepareExternal('parakeet-import'); });
  freefallCancelButton.addEventListener('click', () => { void window.api.freefallCancelDownload(); });
  freefallCopyButton.addEventListener('click', async () => {
    const path = externalPath;
    if (!path) return;
    const epoch = ++freefallStatusEpoch;
    const copied = await window.api.writeClipboard(path).then(result => result.ok && result.data, () => false);
    if (dialog.open && epoch === freefallStatusEpoch) {
      setMessage(freefallStatus, () => copied
        ? t('Copied path: {0}', [path]) : t('Could not copy the path.'));
    }
  });
  provider.addEventListener('change', () => { history = []; void refreshModels(); });
  model.addEventListener('change', () => { history = []; updateControls(); });
  plato.addEventListener('click', () => {
    if (busy) return;
    platoEnabled = !platoEnabled;
    plato.setAttribute('aria-checked', String(platoEnabled));
    setMessage(plato, () => platoEnabled ? t("Plato's Key (beta) · On") : t("Plato's Key (beta) · Off"));
    plato.classList.toggle('is-on', platoEnabled);
    history = [];
    note(platoEnabled
      ? () => t("Plato's Key beta enabled. Voice turns require the calibrated local bridge; failures stay visible and there is no silent fallback.")
      : () => t('Classic local voice path selected.'));
  });
  const refreshLocalSetup = async (): Promise<void> => { await checkSetup(); await refreshModels(); };
  check.addEventListener('click', () => { void refreshLocalSetup(); });
  refresh.addEventListener('click', () => { void refreshModels(); });
  field<HTMLButtonElement>('settings').addEventListener('click', () => {
    if (freefallDownloading) return;
    dialog.close();
    openSettings();
    document.getElementById('ollamaWorkerEndpoint')?.scrollIntoView({ block: 'center' });
  });
  stopMic.addEventListener('click', () => { stopMicrophone(); note(() => t('Microphone stopped. Use Stop everything to cancel a running reply.')); });
  field<HTMLButtonElement>('stop').addEventListener('click', cancel);
  field<HTMLButtonElement>('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    ++freefallStatusEpoch;
    ++freefallKeyEpoch;
    cancel();
    if (freefallDownloading) void window.api.freefallCancelDownload();
  });
  const checkExternal = (): void => { void checkFreefall(); void checkFreefallKey(); };
  let echo: ReturnType<typeof createEchoGuide> | null = null;
  let preview: HTMLDetailsElement | null = null;
  const placeEcho = async (): Promise<void> => {
    const reply = await window.api.echoAppSupported?.();
    if (!reply?.ok) return;
    const body = dialog.querySelector('.plugin-dialog-body')!;
    if (!reply.data) {
      const line = document.createElement('p');
      line.className = 'muted echo-elsewhere';
      ui(line, 'textContent', echoWindowsOnly);
      body.prepend(line);
      return;
    }
    opener.textContent = voiceControlLabel(true);
    opener.classList.add('echo-opener');
    ui(opener, 'title', voiceControlTitle);
    ui(field<HTMLButtonElement>('close'), 'aria-label', () => t('Close'));
    dialog.querySelector('#freefallTitle')!.textContent = voiceControlLabel(true);
    echo = createEchoGuide(() => dialog.open);
    preview = document.createElement('details');
    preview.className = 'local-voice-legacy freefall-preview';
    const summary = document.createElement('summary');
    ui(summary, 'textContent', freefallPreviewLabel);
    preview.append(summary, ...body.children);
    body.append(echo.section, preview);
    preview.addEventListener('toggle', () => { if (preview!.open && dialog.open) checkExternal(); });
  };
  const placed = placeEcho();
  const open = (): void => {
    if (!dialog.open) dialog.showModal();
    void placed.then(() => {
      if (!dialog.open) return;
      if (echo) echo.open();
      if (!echo || preview!.open) checkExternal();
    });
  };
  opener.addEventListener('click', open);
  return open;
}
