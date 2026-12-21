import type { EchoAppStatus } from '../main/echo-app.js';
import { $, el } from './dom.js';

const ERRORS: Record<string, string> = {
  ECHO_APP_ARCHIVE_MISMATCH: 'That file is not the Echo build this version of Eve was made for. Nothing was set up.',
  ECHO_VISION_DOWNLOAD_HASH_MISMATCH: 'The downloaded Echo build did not match its pinned SHA-256 and was deleted. Try again.',
  ECHO_VISION_DOWNLOAD_STALLED: 'The download stopped responding. Try again to continue where it stopped.',
  ECHO_VISION_DOWNLOAD_INCOMPLETE: 'The download ended early. Try again to continue where it stopped.',
  ECHO_APP_MODEL_MISSING: 'Download Echo Vision 1 above first.',
  ECHO_APP_SPEECH_MISSING: 'The speech model is missing. Press Set up Echo again.',
  ECHO_APP_NOTICE_REQUIRED: 'Read and accept the notice first.',
  ECHO_APP_NOT_SET_UP: 'Set up Echo first.',
  ECHO_APP_RUNNING: 'Echo is still running. Quit it from its own menu, then try again.',
  ECHO_APP_BUSY: 'Echo is already being set up or started.'
};

export function initEchoAppSettings(): void {
  const heading = el('h2', 'settings-section-title', 'Echo: talk to your computer (optional, experimental)');
  const pane = el('div', 'pane');
  pane.id = 'echoAppPane';
  const about = el('p', 'muted');
  const row = el('label', 'setting');
  const text = el('span', 'setting-text');
  text.append(el('b', '', 'Let Echo use my mouse and keyboard'),
    el('em', '', 'Echo asks before risky steps. Press Esc twice to stop it, or take the mouse yourself.'));
  const accept = document.createElement('input');
  accept.type = 'checkbox';
  accept.id = 'echoAppAccept';
  row.append(text, accept);
  const button = (id: string, label: string): HTMLButtonElement => {
    const node = el('button', 'btn', label) as HTMLButtonElement;
    node.type = 'button';
    node.id = id;
    return node;
  };
  const setup = button('echoAppSetup', 'Set up Echo');
  const file = button('echoAppFile', 'Use a file I already have…');
  const start = button('echoAppStart', 'Start Echo');
  const remove = button('echoAppRemove', 'Remove Echo');
  const actions = el('div', 'step-actions');
  actions.append(setup, file, start, remove);
  const note = el('p', 'muted');
  note.id = 'echoAppNote';
  note.setAttribute('role', 'status');
  pane.append(about, row, actions, note);
  $('echoVisionPane').after(heading, pane);

  let status: EchoAppStatus | null = null;
  let busy = false;
  const paint = (): void => {
    const supported = status?.supported === true;
    about.textContent = !status ? '' : supported
      ? `Echo is a separate app. You talk, and it clicks and types for you. Setup downloads ${status.archive} (${Math.round(status.bytes / 1e6)} MB) from GitHub, checks it against a fixed SHA-256, and downloads the speech model (about 670 MB) if it is missing. While Echo works, screenshots and your request go to the AI provider whose key you save in Echo. Echo never updates itself.`
      : 'Voice with mouse and keyboard control works only on Windows for now. On this computer Echo Vision can describe a screenshot or find something in it.';
    row.hidden = !supported || !status?.installed;
    setup.hidden = !supported || (status?.installed === true && status.speech);
    file.hidden = !supported || status?.installed === true;
    start.hidden = remove.hidden = !supported || !status?.installed;
    setup.disabled = file.disabled = remove.disabled = busy;
    start.disabled = busy || !accept.checked || !status?.vision || !status.speech;
  };
  const act = async (working: string, done: string,
    work: () => Promise<{ ok: true; data: EchoAppStatus | null } | { ok: false; error: string }>): Promise<void> => {
    if (busy) return;
    busy = true;
    note.textContent = working;
    paint();
    const reply = await work();
    busy = false;
    if (reply.ok) status = reply.data ?? status;
    note.textContent = !reply.ok ? ERRORS[reply.error] ?? reply.error
      : !reply.data ? '' : status?.installed && !status.vision ? ERRORS.ECHO_APP_MODEL_MISSING! : done;
    paint();
  };
  const refresh = (): Promise<void> => act('', '', () => window.api.echoAppStatus());
  accept.addEventListener('change', paint);
  setup.addEventListener('click', () => void act('Downloading and setting up Echo…', 'Echo is set up.', () => window.api.echoAppSetup('download')));
  file.addEventListener('click', () => void act('Checking and unpacking Echo…', 'Echo is set up.', () => window.api.echoAppSetup('file')));
  start.addEventListener('click', () => void act('Starting Echo…', 'Echo was started. Look for it at the top of your screen.',
    () => window.api.echoAppStart(accept.checked)));
  remove.addEventListener('click', () => {
    if (window.confirm('Remove the Echo app? You can set it up again later.')) void act('Removing Echo…', 'Echo was removed.', () => window.api.echoAppRemove());
  });
  pane.addEventListener('pointerenter', () => { if (!busy && status?.installed && !status.vision) void refresh(); });
  void refresh();
}
