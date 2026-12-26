import type { EchoAppStatus } from '../main/echo-app.js';
import type { EchoVisionStatus } from '../main/echo-vision.js';
import { $, el } from './dom.js';
import { onLanguageChange, t, ui } from './i18n.js';

const ERRORS: Record<string, string> = {
  ECHO_VISION_NOTICE_REQUIRED: 'Read and accept the notice first.',
  ECHO_VISION_PLATFORM_UNSUPPORTED: 'Echo Vision 1 is not offered on this computer.',
  ECHO_VISION_LOW_VRAM: 'No graphics card with 8 GB or more of its own memory was found. Tick "Use it anyway on this computer" to continue; it will be slow and may not start.',
  ECHO_VISION_DISK_SPACE_LOW: 'There is not enough free disk space for the model.',
  ECHO_VISION_DOWNLOAD_HASH_MISMATCH: 'A downloaded file did not match its pinned SHA-256 and was deleted. Try again.',
  ECHO_VISION_DOWNLOAD_STALLED: 'The download stopped responding. Download again to continue where it stopped.',
  ECHO_VISION_DOWNLOAD_INCOMPLETE: 'The download ended early. Download again to continue where it stopped.',
  ECHO_VISION_DOWNLOAD_ALREADY_RUNNING: 'A download is already running.',
  ECHO_VISION_NOT_DOWNLOADED: 'Download the model first.',
  ECHO_VISION_NOT_RUNNING: 'Start the model first.',
  ECHO_VISION_SERVER_STOPPED: 'The model stopped while loading. The graphics card may not have enough free memory.',
  ECHO_VISION_SERVER_TIMEOUT: 'The model did not finish loading within five minutes and was stopped.',
  ECHO_VISION_POINT_INVALID: 'The model did not return a usable position.',
  ECHO_VISION_REPLY_INCOMPLETE: 'Echo Vision stopped before its answer was complete. Try a shorter request.'
};
const ECHO_CHANGED = 'eve-echo-changed';
type EchoChange = { from: unknown; app?: EchoAppStatus };
export const announceEcho = (change: EchoChange): void => { window.dispatchEvent(new window.CustomEvent(ECHO_CHANGED, { detail: change })); };
export const onEchoChange = (listener: (change: EchoChange) => void): void => {
  window.addEventListener(ECHO_CHANGED, event => listener((event as CustomEvent<EchoChange>).detail));
};
export const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;
export const echoVisionError = (error: string): string => ERRORS[error] ? t(ERRORS[error]!) : t('This step failed ({0}). Try again.', [error]);
export const ECHO_VISION_ACCEPT = { title: 'I have read this and want to download it', detail: 'Nothing is downloaded until you tick this and press Download.' };
export const ECHO_VISION_SLOW = { title: 'Use it anyway on this computer', detail: 'Your graphics card has less than 8 GB. Expect long waits; loading may fail.' };

export function echoVisionNotice(now: EchoVisionStatus): string {
  return t('The model files are not part of Eve. They come from Hugging Face (deegoo/echo-vision-1, pinned revision {0}): {1} for the model and {2} for its image reader. Eve treats them as research and non-commercial use only, although the model page currently says {3}. Eve also downloads the llama.cpp program that runs them. Every file is checked against a fixed SHA-256.',
    [now.revision.slice(0, 12), gigabytes(now.modelBytes), gigabytes(now.projectorBytes), now.cardLicense]);
}

export function echoVisionDownloadText(row: NonNullable<EchoVisionStatus['downloading']>): string {
  return t('Downloading {0}: {1} of {2}', [row.file, gigabytes(row.received), gigabytes(row.total)]);
}

export function tickRow(id: string, title: string, detail: string): { row: HTMLElement; input: HTMLInputElement } {
  const row = el('label', 'setting');
  const text = el('span', 'setting-text');
  text.append(el('b', '', () => t(title)), el('em', '', () => t(detail)));
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = id;
  row.append(text, input);
  return { row, input };
}

export function initEchoVisionSettings(): void {
  const heading = el('h2', 'settings-section-title', () => t('Echo Vision 1 (optional, beta)'));
  const pane = el('div', 'pane');
  pane.id = 'echoVisionPane';
  const button = (id: string, label: string): HTMLButtonElement => {
    const node = el('button', 'btn', () => t(label)) as HTMLButtonElement;
    node.type = 'button';
    node.id = id;
    return node;
  };
  const requirement = el('p', 'muted');
  const notice = el('p', 'muted');
  notice.id = 'echoVisionNotice';
  const accept = tickRow('echoVisionAccept', ECHO_VISION_ACCEPT.title, ECHO_VISION_ACCEPT.detail);
  const slow = tickRow('echoVisionLowVram', ECHO_VISION_SLOW.title, ECHO_VISION_SLOW.detail);
  const progress = el('p', 'muted');
  progress.id = 'echoVisionProgress';
  progress.setAttribute('role', 'status');
  const download = button('echoVisionDownload', 'Download');
  const cancel = button('echoVisionCancel', 'Cancel download');
  const start = button('echoVisionStart', 'Start');
  const stop = button('echoVisionStop', 'Stop');
  const remove = button('echoVisionRemove', 'Delete downloaded files');
  const question = document.createElement('input');
  question.type = 'text';
  question.maxLength = 500;
  question.id = 'echoVisionQuestion';
  ui(question, 'placeholder', () => t('Ask about the image, or name something in it to find'));
  ui(question, 'aria-label', () => t('Question about the image, or the item to find'));
  const describe = button('echoVisionDescribe', 'Describe an image…');
  const locate = button('echoVisionLocate', 'Find it in an image…');
  const answer = el('p');
  answer.id = 'echoVisionAnswer';
  answer.setAttribute('role', 'status');
  const setup = el('div', 'step-actions');
  setup.append(download, cancel, start, stop, remove);
  const use = el('div', 'step-actions');
  use.append(describe, locate);
  const field = el('div', 'field');
  field.append(question, use, answer);
  pane.append(el('p', 'muted', () => t('A vision model that runs on this computer. It can describe a screenshot or point to something in it. It never clicks or types. Images stay on this computer.')),
    requirement, notice, accept.row, slow.row, setup, progress, field);
  $('transcriptionPane').after(heading, pane);

  let status: EchoVisionStatus | null = null;
  let busy = false;
  let note: (() => string) | null = null;
  let reply: (() => string) | null = null;
  let timer: number | undefined;

  const paint = (): void => {
    const now = status;
    const downloading = Boolean(now?.downloading);
    const ready = now?.model === 'ready' && now.runtime === 'ready';
    const running = now?.server === 'running';
    requirement.textContent = now ? t(now.requirement) : '';
    notice.textContent = now ? echoVisionNotice(now) : '';
    accept.row.hidden = !now?.supported || ready;
    slow.row.hidden = !now?.supported || now.vram !== 'low';
    download.hidden = !now?.supported || ready;
    download.disabled = busy || !accept.input.checked;
    download.textContent = now?.model === 'partial' ? t('Continue download') : t('Download');
    cancel.hidden = !downloading;
    start.hidden = !ready || running;
    start.disabled = busy;
    stop.hidden = !running && now?.server !== 'starting';
    remove.hidden = !now || (now.model === 'missing' && now.runtime === 'missing');
    remove.disabled = busy;
    field.hidden = !running;
    describe.disabled = locate.disabled = busy;
    const card = now?.device ? [now.device.name, (now.device.totalMiB / 1024).toFixed(0)] : null;
    progress.textContent = now?.downloading ? echoVisionDownloadText(now.downloading)
      : note ? note()
        : now?.server === 'starting' ? t('Loading the model…')
          : running ? card ? t('Running. Graphics card: {0} ({1} GB).', card) : t('Running.')
            : ready ? card ? t('Downloaded, not running. Graphics card: {0} ({1} GB).', card) : t('Downloaded, not running.') : '';
    answer.textContent = reply ? reply() : '';
  };
  const refresh = async (): Promise<void> => {
    const result = await window.api.echoVisionStatus();
    if (result.ok) status = result.data;
    else note = () => echoVisionError(result.error);
    paint();
  };
  const act = async (work: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>, changes = true): Promise<void> => {
    if (busy) return;
    busy = true;
    note = null;
    paint();
    timer = window.setInterval(() => void refresh(), 1000);
    try {
      const result = await work();
      if (!result.ok) note = () => echoVisionError(result.error);
    } finally {
      window.clearInterval(timer);
      busy = false;
      await refresh();
      if (changes) announceEcho({ from: pane });
    }
  };
  const ask = (mode: 'describe' | 'locate'): Promise<void> => act(async () => {
    const text = question.value.trim();
    if (mode === 'locate' && !text) { reply = () => t('Name what to find first.'); return { ok: true, data: null }; }
    reply = () => t('Working…');
    paint();
    const result = await window.api.echoVisionAsk(mode, text);
    if (!result.ok) reply = () => echoVisionError(result.error);
    else if (!result.data) reply = null;
    else {
      const { point, text: words, milliseconds } = result.data;
      const seconds = (milliseconds / 1000).toFixed(1);
      reply = () => point
        ? t('Found at {0}, {1} pixels from the top left ({2} s).', [point.x, point.y, seconds])
        : t('{0} ({1} s)', [words, seconds]);
    }
    return { ok: true, data: null };
  }, false);

  accept.input.addEventListener('change', paint);
  download.addEventListener('click', () => void act(() => window.api.echoVisionDownload(accept.input.checked, status?.revision ?? '', slow.input.checked)));
  cancel.addEventListener('click', () => void window.api.echoVisionCancel());
  start.addEventListener('click', () => void act(() => window.api.echoVisionStart(slow.input.checked)));
  stop.addEventListener('click', () => void window.api.echoVisionStop().then(refresh));
  remove.addEventListener('click', () => {
    if (window.confirm(t('Delete the downloaded Echo Vision 1 files? You can download them again later.'))) void act(() => window.api.echoVisionRemove());
  });
  describe.addEventListener('click', () => void ask('describe'));
  locate.addEventListener('click', () => void ask('locate'));
  pane.addEventListener('pointerenter', () => { if (!busy && status?.server === 'running') void refresh(); });
  onEchoChange(({ from }) => { if (!busy && from !== pane) void refresh(); });
  onLanguageChange(paint);
  void refresh();
}
