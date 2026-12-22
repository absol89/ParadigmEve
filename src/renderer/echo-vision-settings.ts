import type { EchoVisionStatus } from '../main/echo-vision.js';
import { $, el } from './dom.js';

const ERRORS: Record<string, string> = {
  ECHO_VISION_NOTICE_REQUIRED: 'Read and accept the notice first.',
  ECHO_VISION_PLATFORM_UNSUPPORTED: 'Echo Vision 1 is not offered on this computer.',
  ECHO_VISION_LOW_VRAM: 'No graphics card with 8 GB or more of its own memory was found. Tick "Use it anyway" to continue; it will be slow and may not start.',
  ECHO_VISION_DISK_SPACE_LOW: 'There is not enough free disk space for the model.',
  ECHO_VISION_DOWNLOAD_HASH_MISMATCH: 'A downloaded file did not match its pinned SHA-256 and was deleted. Try again.',
  ECHO_VISION_DOWNLOAD_STALLED: 'The download stopped responding. Download again to continue where it stopped.',
  ECHO_VISION_DOWNLOAD_INCOMPLETE: 'The download ended early. Download again to continue where it stopped.',
  ECHO_VISION_DOWNLOAD_ALREADY_RUNNING: 'A download is already running.',
  ECHO_VISION_NOT_DOWNLOADED: 'Download the model first.',
  ECHO_VISION_NOT_RUNNING: 'Start the model first.',
  ECHO_VISION_SERVER_STOPPED: 'The model stopped while loading. The graphics card may not have enough free memory.',
  ECHO_VISION_SERVER_TIMEOUT: 'The model did not finish loading within five minutes and was stopped.',
  ECHO_VISION_POINT_INVALID: 'The model did not return a usable position.'
};
const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;
const message = (error: string): string => ERRORS[error] ?? error;

export function initEchoVisionSettings(): void {
  const heading = el('h2', 'settings-section-title', 'Echo Vision 1 (optional, experimental)');
  const pane = el('div', 'pane');
  pane.id = 'echoVisionPane';
  const button = (id: string, label: string): HTMLButtonElement => {
    const node = el('button', 'btn', label) as HTMLButtonElement;
    node.type = 'button';
    node.id = id;
    return node;
  };
  const check = (id: string, title: string, detail: string): { row: HTMLElement; input: HTMLInputElement } => {
    const row = el('label', 'setting');
    const text = el('span', 'setting-text');
    text.append(el('b', '', title), el('em', '', detail));
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.id = id;
    row.append(text, input);
    return { row, input };
  };
  const requirement = el('p', 'muted');
  const notice = el('p', 'muted');
  notice.id = 'echoVisionNotice';
  const accept = check('echoVisionAccept', 'I have read this and want to download it', 'Nothing is downloaded until you tick this and press Download.');
  const slow = check('echoVisionLowVram', 'Use it anyway on this computer', 'Your graphics card has less than 8 GB. Expect long waits; loading may fail.');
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
  question.placeholder = 'Ask about the image, or name something in it to find';
  question.setAttribute('aria-label', 'Question about the image, or the item to find');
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
  pane.append(el('p', 'muted', 'A vision model that runs on this computer. It can describe a screenshot or point to something in it. It never clicks or types. Images stay on this computer.'),
    requirement, notice, accept.row, slow.row, setup, progress, field);
  $('transcriptionPane').after(heading, pane);

  let status: EchoVisionStatus | null = null;
  let busy = false;
  let note = '';
  let timer: number | undefined;

  const paint = (): void => {
    const now = status;
    const downloading = Boolean(now?.downloading);
    const ready = now?.model === 'ready' && now.runtime === 'ready';
    const running = now?.server === 'running';
    requirement.textContent = now?.requirement ?? '';
    notice.textContent = now ? `The model files are not part of Eve. They come from Hugging Face (deegoo/echo-vision-1, pinned revision ${now.revision.slice(0, 12)}): ${gigabytes(now.modelBytes)} for the model and ${gigabytes(now.projectorBytes)} for its image reader. Eve treats them as research and non-commercial use only, although the model page currently says ${now.cardLicense}. Eve also downloads the llama.cpp program that runs them. Every file is checked against a fixed SHA-256.` : '';
    accept.row.hidden = !now?.supported || ready;
    slow.row.hidden = !now?.supported || now.vram !== 'low';
    download.hidden = !now?.supported || ready;
    download.disabled = busy || !accept.input.checked;
    download.textContent = now?.model === 'partial' ? 'Continue download' : 'Download';
    cancel.hidden = !downloading;
    start.hidden = !ready || running;
    start.disabled = busy;
    stop.hidden = !running && now?.server !== 'starting';
    remove.hidden = !now || (now.model === 'missing' && now.runtime === 'missing');
    remove.disabled = busy;
    field.hidden = !running;
    describe.disabled = locate.disabled = busy;
    const card = now?.device ? ` Graphics card: ${now.device.name} (${(now.device.totalMiB / 1024).toFixed(0)} GB).` : '';
    progress.textContent = now?.downloading
      ? `Downloading ${now.downloading.file}: ${gigabytes(now.downloading.received)} of ${gigabytes(now.downloading.total)}`
      : note || (now?.server === 'starting' ? 'Loading the model…' : running ? `Running.${card}` : ready ? `Downloaded, not running.${card}` : '');
  };
  const refresh = async (): Promise<void> => {
    const reply = await window.api.echoVisionStatus();
    if (reply.ok) status = reply.data;
    else note = message(reply.error);
    paint();
  };
  const act = async (work: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>): Promise<void> => {
    if (busy) return;
    busy = true;
    note = '';
    paint();
    timer = window.setInterval(() => void refresh(), 1000);
    try {
      const reply = await work();
      if (!reply.ok) note = message(reply.error);
    } finally {
      window.clearInterval(timer);
      busy = false;
      await refresh();
    }
  };
  const ask = (mode: 'describe' | 'locate'): Promise<void> => act(async () => {
    const text = question.value.trim();
    if (mode === 'locate' && !text) { answer.textContent = 'Name what to find first.'; return { ok: true, data: null }; }
    answer.textContent = 'Working…';
    const reply = await window.api.echoVisionAsk(mode, text);
    if (!reply.ok) answer.textContent = message(reply.error);
    else if (!reply.data) answer.textContent = '';
    else {
      const seconds = (reply.data.milliseconds / 1000).toFixed(1);
      answer.textContent = reply.data.point
        ? `Found at ${reply.data.point.x}, ${reply.data.point.y} pixels from the top left (${seconds} s).`
        : `${reply.data.text} (${seconds} s)`;
    }
    return { ok: true, data: null };
  });

  accept.input.addEventListener('change', paint);
  download.addEventListener('click', () => void act(() => window.api.echoVisionDownload(accept.input.checked, status?.revision ?? '', slow.input.checked)));
  cancel.addEventListener('click', () => void window.api.echoVisionCancel());
  start.addEventListener('click', () => void act(() => window.api.echoVisionStart(slow.input.checked)));
  stop.addEventListener('click', () => void window.api.echoVisionStop().then(refresh));
  remove.addEventListener('click', () => {
    if (window.confirm('Delete the downloaded Echo Vision 1 files? You can download them again later.')) void act(() => window.api.echoVisionRemove());
  });
  describe.addEventListener('click', () => void ask('describe'));
  locate.addEventListener('click', () => void ask('locate'));
  pane.addEventListener('pointerenter', () => { if (!busy && status?.server === 'running') void refresh(); });
  void refresh();
}
