import type { EchoAppStatus, EchoStartup } from '../main/echo-app.js';
import { ECHO_PLANNER_LABELS, ECHO_TEXT_PLANNERS, type EchoPlannerProvider, type EchoPlannerScreen, type EchoPlannerSettings, type EchoPlannerView } from '../shared/echo-planner.js';
import { $, el } from './dom.js';
import { announceEcho, echoVisionError, onEchoChange, tickRow } from './echo-vision-settings.js';
import { currentLanguage, onLanguageChange, t, ui } from './i18n.js';

const ERRORS: Record<string, string> = {
  ECHO_APP_ARCHIVE_MISMATCH: 'That file is not the Echo build this version of Eve was made for. Nothing was set up.',
  ECHO_VISION_DOWNLOAD_HASH_MISMATCH: 'The downloaded Echo build did not match its pinned SHA-256 and was deleted. Try again.',
  ECHO_VISION_DOWNLOAD_STALLED: 'The download stopped responding. Try again to continue where it stopped.',
  ECHO_VISION_DOWNLOAD_INCOMPLETE: 'The download ended early. Try again to continue where it stopped.',
  ECHO_APP_MODEL_MISSING: 'Download Echo Vision 1 above first.',
  ECHO_APP_SPEECH_MISSING: 'The speech model is missing. Press Set up Echo again.',
  ECHO_APP_NOTICE_REQUIRED: 'Read and accept the notice first.',
  ECHO_APP_NOT_SET_UP: 'Set up Echo first.',
  ECHO_APP_REPAIR_REQUIRED: 'Echo needs repair. Set it up again or use the pinned file you already have.',
  ECHO_APP_PROCESS_STATE_UNKNOWN: 'Could not check whether Echo is running. Quit Echo from its menu and try again.',
  ECHO_APP_RUNNING: 'Echo is still running. Quit it from its own menu, then try again.',
  ECHO_APP_ALREADY_RUNNING: 'Echo is already running. If it cannot reach Eve, quit it from its own menu, then press Start Echo again.',
  ECHO_APP_STOPPED_AT_START: 'Echo closed right after it started. Try again.',
  ECHO_APP_BUSY: 'Echo is already being set up or started.',
  FREEFALL_DOWNLOAD_ALREADY_RUNNING: 'The speech model is already being downloaded. Wait until it is done, then try again.'
};
export const echoAppError = (error: string): string => ERRORS[error] ? t(ERRORS[error]!) : t('This step failed ({0}). Try again.', [error]);
export const ECHO_CONTROL = { title: 'Let Echo use my mouse and keyboard', detail: 'Echo asks before risky steps, and before it changes files or runs a script in another app. Press Esc twice to stop it. You can keep using your mouse and keyboard: Echo puts the pointer back after each click and waits while you type.' };
export const echoReads = (): string => t('What Echo reads goes to the provider that plans. Without asking, it reads web pages, the window in front including parts you have not scrolled to, the file names in your folders and information about this computer. It also sends which programs are open, and the title of any other window only if your request mentions that program or a word in the title. When it starts, it asks once whether it may read files in your folders and close programs until you close Echo. If you choose "Ask each time" or do not answer within 2 minutes, it asks every time.')
  + ' ' + t('With each step, Echo also sends that provider your last five requests from the past 30 minutes, what it answered, and the app and window each one ended in. "Forget my recent requests" in Echo\'s menu clears them.');
export const echoSetupSize = (status: EchoAppStatus): string => t('Setup downloads {0} ({1} MB) from GitHub, checks it against a fixed SHA-256, and downloads the speech model (about 670 MB) if it is missing.', [status.archive, Math.round(status.bytes / 1e6)]);

export const ECHO_VOICE_NOTICE = 'https://github.com/absol89/echo/blob/eve/licenses/Supertonic-3-NOTICE.txt';
const NO_VOICE = new Set(['mt-MT', 'zh-CN', 'zh-TW']);

export function voiceOffer(prefix: string, done: (status: EchoAppStatus) => void): { node: HTMLElement; paint: (status: EchoAppStatus | null, busy?: boolean) => void } {
  const node = el('div');
  node.id = `${prefix}Voice`;
  const { row, input: accept } = tickRow(`${prefix}VoiceAccept`, 'Give Echo a voice (optional)',
    'I accept the licence and its rules for use. Nothing is downloaded until you tick this box and choose Download the voice.');
  const missing = el('p', 'muted', () => t('Echo has no voice for the language you chose in Eve. It shows answers in that language as text only.'));
  const download = el('button', 'btn', () => t('Download the voice')) as HTMLButtonElement;
  const licence = el('button', 'btn btn-quiet', () => t('Licence and rules for use')) as HTMLButtonElement;
  download.type = licence.type = 'button';
  download.id = `${prefix}VoiceDownload`;
  licence.dataset.link = ECHO_VOICE_NOTICE;
  const actions = el('div', 'step-actions');
  actions.append(download, licence);
  const about = el('div');
  about.append(
    el('p', 'muted', () => t('Echo can read its answers aloud in 31 languages. This computer makes the voice; it is not a recording of a person. Anyone near the speakers hears it. "Speak answers" in Echo\'s menu turns it off.')),
    el('p', 'muted', () => t('The voice is the model Supertonic 3 by Supertone, about 400 MB from GitHub, and every file is checked against a fixed SHA-256. Its licence, BigScience Open RAIL-M, sets rules for use. For example, do not use it to break the law, to harm or deceive anyone, to imitate a person without consent or to give medical advice, and never share the speech without saying that a machine made it.')),
    missing, row, actions);
  const note = el('p', 'muted');
  note.id = `${prefix}VoiceNote`;
  note.setAttribute('role', 'status');
  node.append(about, note);
  let status: EchoAppStatus | null = null;
  let busy = false;
  let loading = false;
  let message: (() => string) | null = null;
  const paint = (next: EchoAppStatus | null = status, working = busy): void => {
    status = next;
    busy = working;
    const offered = status?.supported === true && status.installed && !status.voice;
    about.hidden = !offered;
    node.hidden = !offered && !message;
    missing.hidden = !NO_VOICE.has(currentLanguage());
    accept.disabled = loading;
    download.disabled = busy || loading || !accept.checked;
    note.textContent = message?.() ?? '';
  };
  accept.addEventListener('change', () => paint());
  download.addEventListener('click', () => void (async () => {
    if (!status || loading || !accept.checked) return;
    loading = true;
    message = () => t('Downloading. You can close this window; the download continues while Eve is open.');
    paint();
    const timer = window.setInterval(() => void (async () => {
      const reply = await window.api.echoAppProgress();
      if (!loading || !reply.ok || !reply.data) return;
      const { received, total } = reply.data;
      message = () => t('Downloading: {0} of {1} MB', [(received / 1e6).toFixed(0), (total / 1e6).toFixed(0)]);
      paint();
    })(), 1000);
    const reply = await window.api.echoVoiceDownload(accept.checked, status.voiceRevision);
    window.clearInterval(timer);
    loading = false;
    message = reply.ok ? () => t('Echo has its voice. If Echo is running, quit it from its own menu and start it again here.') : () => echoVisionError(reply.error);
    if (reply.ok) { status = reply.data; done(reply.data); }
    paint();
  })());
  onLanguageChange(() => paint());
  paint();
  return { node, paint };
}

export function watchEcho(update: () => void): void {
  window.api.onEchoAppChanged(update);
  window.addEventListener('focus', update);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) update(); });
}

export function startupWarning(id: string): { node: HTMLElement; refresh: () => Promise<void> } {
  let startup: EchoStartup = null;
  const text = (): string => startup === 'older'
    ? t('Echo starts with Windows on this computer. Started that way, it cannot plan through Eve and may turn on the microphone by itself. Turn off "Start with Windows" in Echo\'s menu.')
    : t('Echo starts with Windows on this computer. Started that way, it cannot plan through Eve. Turn off "Start with Windows" in Echo\'s menu.');
  const node = el('p', 'echo-warning', text);
  node.id = id;
  node.hidden = true;
  const refresh = async (): Promise<void> => {
    const reply = await window.api.echoAppStartsWithWindows();
    startup = reply.ok ? reply.data : null;
    node.hidden = !startup;
    ui(node, 'textContent', text);
  };
  window.addEventListener('focus', () => { if (!node.hidden) void refresh(); });
  return { node, refresh };
}

let recheckNotice: (() => Promise<void>) | null = null;
export const checkEchoConnection = async (error: string): Promise<void> => { if (error === 'ECHO_APP_ALREADY_RUNNING') await recheckNotice?.(); };

export function initEchoNotice(): void {
  const notice = el('div', 'notice');
  notice.id = 'echoNotice';
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  const idle = (): string => t('Echo is running, but it is not connected to Eve. Restart it so Eve can plan for it. This stops anything Echo is doing now, and it can use your mouse and keyboard again.');
  const text = el('span', '', idle);
  const restart = el('button', 'btn btn-quiet', () => t('Restart Echo')) as HTMLButtonElement;
  const close = el('button', 'btn btn-quiet', () => t('Close')) as HTMLButtonElement;
  restart.id = 'echoNoticeRestart';
  close.id = 'echoNoticeClose';
  restart.type = close.type = 'button';
  notice.append(text, restart, close);
  document.querySelector('.notices')?.append(notice);
  const say = (next: () => string): void => { ui(text, 'textContent', next); };
  recheckNotice = async () => {
    const reply = await window.api.echoAppUnconnected();
    if (!reply.ok || !reply.data) return;
    say(idle);
    restart.hidden = notice.hidden = false;
  };
  close.addEventListener('click', () => { notice.hidden = true; });
  restart.addEventListener('click', () => void (async () => {
    if (restart.disabled) return;
    restart.disabled = close.disabled = true;
    say(() => t('Restarting Echo…'));
    const reply = await window.api.echoAppRestart();
    restart.disabled = close.disabled = false;
    restart.hidden = reply.ok;
    say(reply.ok ? () => t(ECHO_STARTED) : () => echoAppError(reply.error));
  })());
  void recheckNotice();
}

const ECHO_STARTED = 'Echo was started. Look for it at the top of your screen. Hold AltGr+Space to talk to it, or tap AltGr+Space to type.';
const PLANNER_NAMES: Record<EchoPlannerProvider, string> = {
  chatgpt: 'ChatGPT (recommended)',
  claude: 'Claude Sonnet 5.6 (paid per step)',
  openrouter: 'OpenRouter (Claude and others, paid per step)',
  antigravity: 'Antigravity (Gemini)',
  copilot: 'Microsoft Copilot (may be less reliable)',
  ollama: 'Ollama (cloud models may be less reliable)',
  llamacpp: 'llama.cpp (on this computer)'
};
const TEXT_ONLY = 'It gets no screenshots: Echo Vision describes the screen in words on this computer, and that text goes to it with your request and the names of buttons and fields.';
const SLOW_TEXT = 'On an older graphics card, describing the screen can take a minute or more per step.';
const textOnly = (): string => `${t(TEXT_ONLY)} ${t(SLOW_TEXT)}`;
const SHARES_GPU = 'A model on this computer shares the graphics card with Echo Vision. On an 8 GB card it runs on the processor and is slow.';

export function plannerNote(view: Pick<EchoPlannerView, 'provider' | 'helper' | 'withoutScreenshots' | 'screen' | 'chatGptFree'>, model: { vision?: boolean; cloud?: boolean } | undefined): string {
  const { provider, helper } = view;
  const words = view.screen === 'text';
  if (provider === 'chatgpt') {
    const without = view.withoutScreenshots === 'free'
      ? t('ChatGPT works in a Temporary Chat without screenshots, because this looks like a Free account, which allows only a few picture uploads.')
      : view.withoutScreenshots === 'upload-failed' ? t('ChatGPT works in a Temporary Chat without screenshots for an hour, because the last picture upload failed.') : null;
    return [words ? textOnly() : without ? `${without} ${textOnly()}` : t('ChatGPT gets screenshots, your request and the names of buttons and fields, in a Temporary Chat.'),
      ...(view.screen === 'screenshots' && view.chatGptFree && !without ? [t('This looks like a Free account, which allows only a few picture uploads. If an upload fails, Echo uses a text description for an hour.')] : []),
      !helper.model ? t('It uses your ChatGPT plan and its message limits, and the model currently selected in ChatGPT.')
        : helper.reasoningEffort ? t('It uses your ChatGPT plan and its message limits, and the Goal helper model {0} with {1} reasoning.', [helper.model, helper.reasoningEffort])
          : t('It uses your ChatGPT plan and its message limits, and the Goal helper model {0}.', [helper.model]),
      t('Each step can take a minute or more; lower reasoning is faster.')].join(' ');
  }
  if (provider === 'claude') return [words ? textOnly() : t('Claude gets screenshots, your request and the names of buttons and fields.'),
    t('Anthropic charges each step to your API key, usually a few cents or less.')].join(' ');
  if (provider === 'antigravity') return [t('Antigravity uses the Google account or key you set up in Eve.'), textOnly()].join(' ');
  if (provider === 'copilot') return [t('Copilot uses the Microsoft account you connected in Eve.'), textOnly()].join(' ');
  if (provider === 'llamacpp') return [textOnly(), t(SHARES_GPU)].join(' ');
  const sees = words ? textOnly() : model?.vision ? t('This model can see: it gets screenshots, your request and the names of buttons and fields.')
    : model?.vision === false ? textOnly() : t('Eve checks at each step whether this model can see. If it can, it gets screenshots; otherwise it gets a text description of the screen.');
  if (provider === 'openrouter') return [sees, t('OpenRouter charges each step to the key saved in Eve, unless the model is free.')].join(' ');
  return [sees, model?.cloud ? t('It runs on Ollama\'s servers.') : t(SHARES_GPU)].join(' ');
}

type PlannerModel = { id: string; label: string; vision?: boolean; cloud?: boolean };
const ROUTER_FIRST = 'anthropic/claude-sonnet-5.6';
async function plannerModels(provider: EchoPlannerProvider): Promise<PlannerModel[]> {
  if (provider === 'openrouter') {
    const reply = await window.api.listOpenRouterModels();
    if (!reply.ok) throw new Error(reply.error);
    if (!reply.data.hasKey) throw new Error('Add your OpenRouter key in Settings → Agents & automation → API provider to send.');
    return reply.data.models.filter(({ id }) => !id.endsWith(':batch')).map(({ id, name, vision }) => ({ id, label: name, vision }))
      .sort((a, b) => Number(b.id === ROUTER_FIRST) - Number(a.id === ROUTER_FIRST));
  }
  const reply = provider === 'antigravity' ? await window.api.listGeminiModels()
    : provider === 'copilot' ? await window.api.listCopilotModels()
      : provider === 'ollama' ? await window.api.listOllamaModels() : await window.api.listLlamaCppModels();
  if (!reply.ok) throw new Error(reply.error);
  const rows: Array<{ id: string; name?: string; label?: string; vision?: boolean; cloud?: boolean }> = Array.isArray(reply.data) ? reply.data : reply.data.models;
  return rows.map(({ id, name, label, vision, cloud }) => ({ id, label: label ?? name ?? id, vision, cloud }));
}

const PLANNER_CHANGED = 'eve-echo-planner-changed';
export function plannerSettings(prefix = 'echoPlanner'): HTMLElement {
  const box = el('div');
  box.id = prefix;
  const field = (id: string, label: string, hint: string): { row: HTMLElement; select: HTMLSelectElement } => {
    const row = el('label', 'setting');
    const text = el('span', 'setting-text');
    text.append(el('b', '', () => t(label)), el('em', '', () => t(hint)));
    const select = document.createElement('select');
    select.id = id;
    row.append(text, select);
    return { row, select };
  };
  const provider = field(`${prefix}Provider`, 'Who plans for Echo', 'Decides each next step. Echo Vision finds the spot on your screen, and Echo clicks and types.');
  const model = field(`${prefix}Model`, 'Model', 'The model that plans.');
  const screen = field(`${prefix}Screen`, 'How Echo shows the screen', 'Screenshots go to the chosen AI as they are. For a text description, Echo Vision reads the screen on this computer and only its words are sent, which takes longer.');
  const note = el('p', 'muted');
  note.id = `${prefix}Note`;
  note.setAttribute('role', 'status');
  const keyRow = el('label', 'setting');
  const keyText = el('span', 'setting-text');
  const key = document.createElement('input');
  const keyRemove = el('button', 'btn btn-quiet', () => t('Remove stored key')) as HTMLButtonElement;
  key.id = `${prefix}Key`;
  key.type = 'password';
  key.autocomplete = 'off';
  key.spellcheck = false;
  keyRemove.id = `${prefix}KeyRemove`;
  keyRemove.type = 'button';
  keyRow.hidden = keyRemove.hidden = true;
  keyText.append(el('b', '', () => t('Anthropic API key')),
    el('em', '', () => t('Create one at platform.claude.com. Eve stores it with secure OS credential storage and sends it only to Anthropic. A Claude subscription does not replace it.')));
  keyRow.append(keyText, key);
  box.append(provider.row, model.row, keyRow, keyRemove, screen.row, note);
  let view: EchoPlannerView | null = null;
  let models: PlannerModel[] = [];
  let listed: EchoPlannerProvider | null = null;
  let turn = 0;

  const show = async (): Promise<void> => {
    if (!view) return;
    const current = view;
    const mine = ++turn;
    if (listed !== current.provider) { models = []; listed = null; }
    provider.select.replaceChildren(...current.providers.map(id => new Option(t(PLANNER_NAMES[id]), id, false, id === current.provider)));
    const claude = current.provider === 'claude';
    model.row.hidden = current.provider === 'chatgpt' || claude;
    keyRow.hidden = !claude;
    keyRemove.hidden = !claude || !current.claudeKey;
    key.placeholder = current.claudeKey ? t('•••••••• stored') : '';
    const fill = (first: string): void => {
      const rows = current.model && !models.some(row => row.id === current.model) ? [{ id: current.model, label: current.model }, ...models] : models;
      model.select.replaceChildren(new Option(first, ''), ...rows.map(row => new Option(row.label, row.id, false, row.id === current.model)));
    };
    const explain = (): void => {
      const picked = models.find(row => row.id === current.model);
      const wordsOnly = ECHO_TEXT_PLANNERS.includes(current.provider) || picked?.vision === false;
      const pictures = new Option(wordsOnly ? t('Screenshots (not possible with this choice)') : t('Screenshots'), 'screenshots');
      pictures.disabled = wordsOnly;
      screen.select.replaceChildren(new Option(t('Automatic (recommended)'), ''), pictures, new Option(t('Text description'), 'text'));
      screen.select.value = wordsOnly && current.screen === 'screenshots' ? '' : current.screen ?? '';
      note.textContent = plannerNote(current, picked);
    };
    explain();
    if (current.provider === 'chatgpt' || claude) return;
    const first = current.provider === 'antigravity' ? t('Default model') : t('Choose a model…');
    fill(listed ? first : t('Loading models…'));
    if (listed) return;
    try {
      const loaded = await plannerModels(current.provider);
      if (mine !== turn) return;
      models = loaded;
      listed = current.provider;
      fill(first);
      explain();
    } catch (error) {
      if (mine !== turn) return;
      fill(t('No models found'));
      note.textContent = t('{0} is not ready: {1}', [ECHO_PLANNER_LABELS[current.provider], t((error as Error).message)]);
    }
  };
  const save = async (next: EchoPlannerSettings): Promise<void> => {
    const reply = await window.api.echoPlannerSet(next);
    if (reply.ok) view = reply.data;
    await show();
    if (!reply.ok) note.textContent = echoAppError(reply.error);
    else window.dispatchEvent(new window.CustomEvent(PLANNER_CHANGED, { detail: { from: box, view: reply.data } }));
  };
  const saveKey = async (value: string): Promise<void> => {
    const reply = await window.api.setAnthropicKey(value);
    if (!reply.ok) { note.textContent = t(reply.error); return; }
    if (key.value.trim() === value) key.value = '';
    const next = await window.api.echoPlannerGet();
    if (!next.ok) { note.textContent = echoAppError(next.error); return; }
    view = next.data;
    await show();
    window.dispatchEvent(new window.CustomEvent(PLANNER_CHANGED, { detail: { from: box, view: next.data } }));
  };
  key.addEventListener('change', () => { if (key.value.trim()) void saveKey(key.value.trim()); });
  keyRemove.addEventListener('click', () => void saveKey(''));
  window.addEventListener(PLANNER_CHANGED, event => {
    const { from, view: next } = (event as CustomEvent<{ from: unknown; view: EchoPlannerView }>).detail;
    if (from !== box) { view = next; void show(); }
  });
  onLanguageChange(() => void show());
  const chosen = (modelId: string): EchoPlannerSettings => ({ provider: provider.select.value as EchoPlannerProvider, model: modelId,
    ...(screen.select.value ? { screen: screen.select.value as EchoPlannerScreen } : {}) });
  provider.select.addEventListener('change', () => void save(chosen('')));
  model.select.addEventListener('change', () => void save(chosen(model.select.value)));
  screen.select.addEventListener('change', () => void save(chosen(view?.model ?? '')));
  const load = async (): Promise<void> => {
    const reply = await window.api.echoPlannerGet();
    if (reply.ok) { view = reply.data; void show(); } else note.textContent = echoAppError(reply.error);
  };
  box.addEventListener('pointerenter', () => { if (view?.provider === 'chatgpt' || (view?.provider === 'openrouter' && !listed)) void load(); });
  void load();
  return box;
}

export function initEchoAppSettings(openGuide: () => void = () => {}): void {
  const heading = el('h2', 'settings-section-title', () => t('Echo: talk to your computer (optional, beta)'));
  const pane = el('div', 'pane');
  pane.id = 'echoAppPane';
  const about = el('p', 'muted');
  const { row, input: accept } = tickRow('echoAppAccept', ECHO_CONTROL.title, ECHO_CONTROL.detail);
  const button = (id: string, label: string): HTMLButtonElement => {
    const node = el('button', 'btn', () => t(label)) as HTMLButtonElement;
    node.type = 'button';
    node.id = id;
    return node;
  };
  const guide = button('echoAppGuide', 'Set up Echo step by step');
  const setup = button('echoAppSetup', 'Set up Echo');
  const file = button('echoAppFile', 'Use a file I already have…');
  const start = button('echoAppStart', 'Start Echo');
  const remove = button('echoAppRemove', 'Remove Echo');
  const actions = el('div', 'step-actions');
  actions.append(guide, setup, file, start, remove);
  const note = el('p', 'muted');
  note.id = 'echoAppNote';
  note.setAttribute('role', 'status');
  const planner = plannerSettings();
  const startup = startupWarning('echoAppStartup');
  const voice = voiceOffer('echoApp', next => { status = next; paint(); announceEcho({ from: pane, app: next }); });
  pane.append(about, startup.node, planner, voice.node, row, actions, note);
  $('echoVisionPane').after(heading, pane);

  let status: EchoAppStatus | null = null;
  let busy = false;
  let missed = false;
  let message: (() => string) | null = null;
  const paint = (): void => {
    const supported = status?.supported === true;
    about.textContent = !status ? '' : !supported
      ? t('Voice with mouse and keyboard control works only on Windows for now. On this computer Echo Vision can describe a screenshot or find something in it.')
      : [t('Echo is a separate app for voice control. You talk, and it clicks and types for you.'), echoSetupSize(status),
        t('While Echo works, Eve sends each planning step to the provider you choose below, so Echo needs no API key.'), echoReads(),
        t('Echo uses its own copy of Echo Vision, so starting it stops the one above.'),
        t('If you pick a planner with your own API key in Echo\'s menu instead, screenshots go to that provider.'),
        t('Echo never updates itself.')].join(' ');
    note.textContent = message?.() ?? (status?.repairNeeded ? echoAppError('ECHO_APP_REPAIR_REQUIRED') : '');
    voice.paint(status, busy);
    row.hidden = !supported || !status?.installed;
    planner.hidden = guide.hidden = !supported;
    setup.hidden = !supported || (status?.installed === true && status.speech);
    file.hidden = !supported || status?.installed === true;
    start.hidden = remove.hidden = !supported || !status?.installed;
    setup.disabled = file.disabled = remove.disabled = busy;
    start.textContent = status?.running ? t('Echo is running') : t('Start Echo');
    start.disabled = busy || status?.running === true || !accept.checked || !status?.vision || !status.speech;
  };
  const act = async (working: string, done: string,
    work: () => Promise<{ ok: true; data: EchoAppStatus | null } | { ok: false; error: string }>): Promise<void> => {
    if (busy) return;
    busy = true;
    message = working ? () => t(working) : null;
    paint();
    const reply = await work();
    if (reply.ok) status = reply.data ?? status;
    else {
      void checkEchoConnection(reply.error);
      if (reply.error === 'ECHO_APP_REPAIR_REQUIRED') {
        const refreshed = await window.api.echoAppStatus();
        if (refreshed.ok) status = refreshed.data;
      }
    }
    message = !reply.ok ? () => echoAppError(reply.error)
      : !reply.data ? null : status?.installed && !status.vision ? () => echoAppError('ECHO_APP_MODEL_MISSING') : done ? () => t(done) : null;
    busy = false;
    paint();
    if (working && reply.ok && reply.data) announceEcho({ from: pane, app: reply.data });
    if (missed) void follow();
  };
  const follow = async (): Promise<void> => {
    missed = busy;
    if (busy) return;
    const reply = await window.api.echoAppStatus();
    if (busy) { missed = true; return; }
    if (!reply.ok) return;
    if (status?.running && !reply.data.running) message = null;
    status = reply.data;
    paint();
  };
  const refresh = (): Promise<void> => act('', '', () => window.api.echoAppStatus());
  accept.addEventListener('change', paint);
  guide.addEventListener('click', openGuide);
  setup.addEventListener('click', () => void act('Downloading and setting up Echo…', 'Echo is set up.', () => window.api.echoAppSetup('download')));
  file.addEventListener('click', () => void act('Checking and unpacking Echo…', 'Echo is set up.', () => window.api.echoAppSetup('file')));
  start.addEventListener('click', () => void act('Starting Echo…', ECHO_STARTED,
    () => window.api.echoAppStart(accept.checked)));
  remove.addEventListener('click', () => {
    if (window.confirm(t('Remove the Echo app? You can set it up again later.'))) void act('Removing Echo…', 'Echo was removed.', () => window.api.echoAppRemove());
  });
  pane.addEventListener('pointerenter', () => {
    void startup.refresh();
    if (!busy && status?.installed && (!status.vision || status.running)) void follow();
  });
  watchEcho(() => { if (status?.installed) void follow(); });
  onEchoChange(({ from, app }) => {
    if (from === pane || busy) return;
    if (app) { status = app; paint(); } else void refresh();
  });
  onLanguageChange(paint);
  void startup.refresh();
  void refresh();
}
