import { DEFAULT_VOICE_GATE, LocalVoiceTurnGate } from '../shared/local-voice-turn.js';
import { t, ui } from './i18n.js';

export function initLocalVoiceLab(openSettings: () => void): void {
  const opener = document.createElement('button');
  opener.className = 'btn';
  opener.type = 'button';
  opener.textContent = 'FreeFall';
  opener.title = 'Set up the independent Freefall voice-control app';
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
        <p class="muted">Parakeet v3 supports 25 European languages. Download its ~670 MB INT8 model once into Freefall's standard local cache, with verified SHA-256 files and CC BY 4.0 attribution. Choose it in Freefall's own Voice settings after installing that app.</p>
        <div class="local-voice-actions">
          <button class="btn" type="button" data-voice="freefallCheck">Check Freefall files</button>
          <button class="btn" type="button" data-voice="freefallDownload">Download latest Freefall</button>
          <button class="btn" type="button" data-voice="parakeetDownload">Download Parakeet v3</button>
          <button class="btn" type="button" data-voice="freefallCancel" disabled>Cancel download</button>
          <button class="btn" type="button" data-voice="freefallCopy" disabled>Copy download path</button>
        </div>
        <p data-voice="freefallStatus" role="status" aria-live="polite">No external download was requested. You can continue using Eve's existing chat voice features.</p>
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
  const walker = document.createTreeWalker(dialog, 4);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest('script,style,svg,code,kbd,textarea,[translate="no"]')) continue;
    const original = node.data;
    const key = original.replace(/\s+/g, ' ').trim();
    if (key) ui(node, 'textContent', () => original.replace(/\S[\s\S]*\S|\S/, t(key)));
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
  const freefallDownloadButton = field<HTMLButtonElement>('freefallDownload');
  const parakeetDownloadButton = field<HTMLButtonElement>('parakeetDownload');
  const freefallCancelButton = field<HTMLButtonElement>('freefallCancel');
  const freefallCopyButton = field<HTMLButtonElement>('freefallCopy');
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
  let externalPath = '';

  const note = (value: string): void => { status.textContent = value; };
  const configGate = (): LocalVoiceTurnGate => new LocalVoiceTurnGate({ ...DEFAULT_VOICE_GATE,
    silenceMs: Number(silence.value), threshold: Number(level.value) });
  const updateControls = (): void => {
    microphone.textContent = stream ? 'Listening · click to stop' : 'Start listening';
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
    if (!response.ok) { note(`Model discovery failed: ${response.error}. Check the local endpoint in Settings.`); return; }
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
    if (!model.value) note('No local models found. Start Ollama or llama.cpp and refresh.');
    updateControls();
  };

  const checkSetup = async (): Promise<void> => {
    setupStatus.textContent = 'Checking the local transcription engine, Ollama settings, Supertonic and Plato bridge…';
    const result = await window.api.voiceSetup();
    if (!dialog.open) return;
    if (!result.ok) { setupStatus.textContent = `Local setup check failed: ${result.error}`; return; }
    configuredModel = result.data.configuredModel;
    const asr = result.data.transcription === 'ready' ? 'Whisper models ready'
      : result.data.transcription === 'assets-missing' ? 'Whisper models missing — use Transcription setup'
      : 'Whisper runtime missing';
    const tts = result.data.speech === 'ready' ? `Supertonic ready (${result.data.speechModel})`
      : 'Supertonic is OFF — start the local speech server before the voice test';
    const bridge = result.data.plato === 'ready'
      ? `Plato bridge ready (${result.data.platoModel})`
      : 'Plato bridge unavailable/not calibrated';
    setupStatus.textContent = `Ollama: ${result.data.endpoint} · ${asr} · ${tts} · ${bridge}.`;
  };

  const checkFreefall = async (): Promise<void> => {
    const response = await window.api.freefallStatus();
    if (!dialog.open) return;
    if (!response.ok) { freefallStatus.textContent = `Freefall setup check failed: ${response.error}`; return; }
    const s = response.data;
    freefallStatus.textContent = !s.supported
      ? s.message
      : `Freefall CLI: ${s.executable ? 'detected on PATH' : 'not detected on PATH (may be installed elsewhere)'}. Parakeet cache: ${s.model}. Model location: ${s.modelPath}. Downloads are opt-in.`;
  };
  const downloadExternal = async (kind: 'freefall' | 'parakeet'): Promise<void> => {
    if (freefallDownloading) return;
    freefallDownloading = true;
    freefallDownloadButton.disabled = true;
    parakeetDownloadButton.disabled = true;
    freefallCancelButton.disabled = false;
    freefallStatus.textContent = kind === 'freefall'
      ? 'Downloading the latest verified Freefall release package. It will NOT be installed or executed.'
      : 'Downloading Parakeet v3 model files into Freefall’s user cache, verifying every SHA-256. No microphone or desktop access is activated.';
    try {
      const result = kind === 'freefall'
        ? await window.api.freefallDownload()
        : await window.api.freefallDownloadParakeet();
      if (!dialog.open) return;
      if (!result.ok) { freefallStatus.textContent = `External download stopped: ${result.error}`; return; }
      externalPath = result.data.path;
      freefallCopyButton.disabled = false;
      freefallStatus.textContent = kind === 'freefall'
        ? `Freefall ${'version' in result.data ? result.data.version : ''} downloaded with SHA-256 verification to ${externalPath}. Install it yourself and review Freefall's own permission prompts. Nothing was launched.`
        : `Parakeet v3 files verified in ${externalPath}. Select Parakeet v3 in Freefall Voice settings; no change to Eve chat transcription.`;
    } catch (error) {
      if (dialog.open) freefallStatus.textContent = `External setup failed: ${(error as Error).message}`;
    } finally {
      freefallDownloading = false;
      freefallDownloadButton.disabled = false;
      parakeetDownloadButton.disabled = false;
      freefallCancelButton.disabled = true;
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
    note('Playing local speech…');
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
    note('Stopped. Local audio capture and playback are off.');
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

  const paintTiming = (reply: { elapsedMs: number; loadMs: number | null; generationMs: number | null; tokens: number | null }): void => {
    const parts = [`Request ${(reply.elapsedMs / 1000).toFixed(1)}s`];
    if (reply.loadMs !== null) parts.push(`model loading ${(reply.loadMs / 1000).toFixed(1)}s`);
    if (reply.generationMs !== null) parts.push(`generation ${(reply.generationMs / 1000).toFixed(1)}s`);
    if (reply.tokens !== null) parts.push(`${reply.tokens} tokens`);
    timingStatus.textContent = parts.join(' · ') + '. Compare with the next warm turn.';
  };

  const localConversation = async (words: string, epoch: number): Promise<void> => {
    if (!words.trim()) { note('No intelligible speech was detected.'); return; }
    heard.textContent = words;
    note('Generating a short local reply…');
    const reply = await request(id => window.api.voiceReply(id, provider.value as 'ollama' | 'llamacpp', model.value, words, history), epoch);
    answer.textContent = reply.text;
    paintTiming(reply);
    history.push({ role: 'user', content: words.slice(0, 600) }, { role: 'assistant', content: reply.text.slice(0, 600) });
    history = history.slice(-8);
    note('Synthesizing speech on CPU with Supertonic…');
    const wav = await request(id => window.api.voiceSynthesize(id, reply.text, language.value as 'en' | 'sv' | 'na', voice.value), epoch);
    await playWav(wav, epoch);
  };

  const platoConversation = async (audio: Uint8Array, epoch: number): Promise<void> => {
    note("Running Plato's Key beta locally…");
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
    timingStatus.textContent = `Plato beta ${(result.elapsedMs / 1000).toFixed(1)}s · ${result.bridge}.`;
    await playWav(result.audio, epoch);
  };

  const runTurn = async (audio?: Uint8Array, typed?: string): Promise<void> => {
    if (busy || !model.value) { note('Select an available local model before starting.'); return; }
    busy = true; updateControls();
    const epoch = generation;
    try {
      let words = typed ?? '';
      if (audio) {
        if (platoEnabled) {
          await platoConversation(audio, epoch);
          if (epoch === generation) note(stream ? 'Listening for your next turn…' : 'Ready for another local test.');
          return;
        }
        note('Transcribing locally with Whisper…');
        const result = await request(id => window.api.voiceTranscribe(id, audio), epoch);
        words = result.text;
        note(`Transcribed locally (${result.backend}).`);
      }
      if (typed && platoEnabled) note("Typed tests use the classic path because Plato's Key beta needs an audio latent source.");
      await localConversation(words, epoch);
      if (epoch === generation) note(stream ? 'Listening for your next turn…' : 'Ready for another local test.');
    } catch (error) {
      if (epoch === generation) note(`Local voice unavailable: ${(error as Error).message}`);
    } finally {
      if (epoch === generation) { busy = false; updateControls(); }
    }
  };

  const finishRecording = (): void => {
    const recorder = mediaRecorder;
    if (recorder?.state !== 'recording') return;
    finalizing = true;
    recorder.stop();
    note('Processing microphone turn…');
  };
  const startRecording = (): void => {
    if (!mediaRecorder || busy || mediaRecorder.state !== 'inactive') return;
    recording = [];
    mediaRecorder.start(200);
    note('Speaking… pause to send your turn.');
  };

  microphone.addEventListener('click', async () => {
    if (stream) { stopMicrophone(); note('Microphone disabled.'); return; }
    if (micOpening) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { note('Microphone capture is not supported here.'); return; }
    const epoch = generation;
    micOpening = true; updateControls();
    try {
      const selected = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
      if (!selected) { note('WebM/Opus microphone capture is unavailable on this system.'); return; }
      const grant = await window.api.voiceArmMicrophone();
      if (!grant.ok || !grant.data) { note('Microphone permission could not be granted.'); return; }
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
      note('Listening locally. Speak, then pause to send.');
      updateControls();
    } catch (error) { stopMicrophone(); note(`Microphone permission or initialization failed: ${(error as Error).message}`); }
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
  silence.addEventListener('input', () => { field<HTMLOutputElement>('silence-value').textContent = `${(Number(silence.value) / 1000).toFixed(1)} s`; resetIdleGate(); });
  level.addEventListener('input', () => { field<HTMLOutputElement>('level-value').textContent = Number(level.value).toFixed(3); resetIdleGate(); });
  ask.addEventListener('click', () => { const value = field<HTMLInputElement>('typed').value.trim(); if (value) void runTurn(undefined, value); });
  warm.addEventListener('click', async () => {
    if (busy || !model.value) return;
    const epoch = generation;
    busy = true; updateControls();
    try {
      note('Warming the selected local model… first loading may take a minute. Stop everything cancels it.');
      const reply = await request(id => window.api.voiceReply(id, provider.value as 'ollama' | 'llamacpp',
        model.value, 'Respond with a single word: ready.'), epoch);
      paintTiming(reply);
      if (epoch === generation) note('Local model replied. It stays available for subsequent turns when supported by its server.');
    } catch (error) {
      if (epoch === generation) note(`Could not warm the local model: ${(error as Error).message}`);
    } finally { if (epoch === generation) { busy = false; updateControls(); } }
  });
  speaker.addEventListener('click', async () => {
    if (busy) return;
    const epoch = generation;
    busy = true; updateControls();
    try {
      note('Testing local speech only. The conversational model will not run…');
      const sample = language.value === 'sv' ? 'Hej! Det här är ett test av den lokala rösten.' : 'Hello! This is a local speech test.';
      const wav = await request(id => window.api.voiceSynthesize(id, sample,
        language.value as 'en' | 'sv' | 'na', voice.value), epoch);
      await playWav(wav, epoch);
      if (epoch === generation) note('Speaker test passed. The microphone is still off unless you enabled it.');
    } catch (error) {
      if (epoch === generation) note(`Speaker test failed: ${(error as Error).message}. Start local Supertonic on port 7788.`);
    } finally { if (epoch === generation) { busy = false; updateControls(); } }
  });
  field<HTMLButtonElement>('copy').addEventListener('click', async () => {
    const text = heard.textContent?.trim();
    if (!text) { note('No spoken request to copy yet.'); return; }
    const copied = await window.api.writeClipboard(text);
    note(copied.ok && copied.data ? 'Copied. Paste into the Eve chat you choose; nothing was sent.' : 'Could not copy the request.');
  });
  field<HTMLButtonElement>('freefallCheck').addEventListener('click', () => { void checkFreefall(); });
  freefallDownloadButton.addEventListener('click', () => { void downloadExternal('freefall'); });
  parakeetDownloadButton.addEventListener('click', () => { void downloadExternal('parakeet'); });
  freefallCancelButton.addEventListener('click', () => { void window.api.freefallCancelDownload(); });
  freefallCopyButton.addEventListener('click', async () => {
    if (!externalPath) return;
    const result = await window.api.writeClipboard(externalPath);
    if (dialog.open) freefallStatus.textContent = result.ok && result.data
      ? `Copied path: ${externalPath}` : 'Could not copy the path.';
  });
  provider.addEventListener('change', () => { history = []; void refreshModels(); });
  model.addEventListener('change', () => { history = []; updateControls(); });
  plato.addEventListener('click', () => {
    if (busy) return;
    platoEnabled = !platoEnabled;
    plato.setAttribute('aria-checked', String(platoEnabled));
    plato.textContent = "Plato's Key (beta) · " + (platoEnabled ? 'On' : 'Off');
    plato.classList.toggle('is-on', platoEnabled);
    history = [];
    note(platoEnabled
      ? "Plato's Key beta enabled. Voice turns require the calibrated local bridge; failures stay visible and there is no silent fallback."
      : 'Classic local voice path selected.');
  });
  const refreshLocalSetup = async (): Promise<void> => { await checkSetup(); await refreshModels(); };
  check.addEventListener('click', () => { void refreshLocalSetup(); });
  refresh.addEventListener('click', () => { void refreshModels(); });
  field<HTMLButtonElement>('settings').addEventListener('click', () => {
    dialog.close();
    openSettings();
    document.getElementById('ollamaWorkerEndpoint')?.scrollIntoView({ block: 'center' });
  });
  stopMic.addEventListener('click', () => { stopMicrophone(); note('Microphone stopped. Use Stop everything to cancel a running reply.'); });
  field<HTMLButtonElement>('stop').addEventListener('click', cancel);
  field<HTMLButtonElement>('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    cancel();
    if (freefallDownloading) void window.api.freefallCancelDownload();
  });
  opener.addEventListener('click', () => { dialog.showModal(); void checkFreefall(); });
}
