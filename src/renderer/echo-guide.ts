import type { EchoAppStatus } from '../main/echo-app.js';
import type { EchoVisionStatus } from '../main/echo-vision.js';
import { el } from './dom.js';
import { checkEchoConnection, ECHO_CONTROL, echoAppError, echoReads, echoSetupSize, plannerSettings, startupWarning, voiceOffer, watchEcho } from './echo-app-settings.js';
import { announceEcho, ECHO_VISION_ACCEPT, ECHO_VISION_SLOW, echoVisionDownloadText, echoVisionError, echoVisionNotice, gigabytes, tickRow } from './echo-vision-settings.js';
import { onLanguageChange, t, ui } from './i18n.js';

export type EchoStep = 'vision' | 'setup' | 'allow' | 'start';
export const ECHO_STEPS: ReadonlyArray<{ id: EchoStep; label: string }> = [
  { id: 'vision', label: 'Read the notice and download Echo Vision 1' },
  { id: 'setup', label: 'Set up Echo' },
  { id: 'allow', label: 'Let Echo use your mouse and keyboard' },
  { id: 'start', label: 'Start Echo' }
];

export function nextEchoStep(vision: Pick<EchoVisionStatus, 'model' | 'runtime'>, app: Pick<EchoAppStatus, 'installed' | 'speech'>, allowed: boolean): EchoStep {
  if (vision.model !== 'ready' || vision.runtime !== 'ready') return 'vision';
  if (!app.installed || !app.speech) return 'setup';
  return allowed ? 'start' : 'allow';
}

export const voiceControlLabel = (echo: boolean): string => echo ? 'Echo / FreeFall' : 'FreeFall';
export const voiceControlTitle = (): string => t('Talk to your computer: Echo uses your mouse and keyboard for you');
export const freefallPreviewLabel = (): string => t('FreeFall preview: not ready for voice on Windows');
export const echoWindowsOnly = (): string => t('Echo, which lets you talk to your computer and controls the mouse and keyboard for you, works only on Windows for now.');

const megabytes = (bytes: number): string => (bytes / 1e6).toFixed(0);

export function createEchoGuide(isOpen: () => boolean): { section: HTMLElement; open: () => void } {
  const section = el('section', 'echo-guide');
  section.setAttribute('aria-labelledby', 'echoGuideTitle');
  const title = el('h3', '', () => t('On Windows, use Echo (beta)'));
  title.id = 'echoGuideTitle';
  const intro = el('p', '', () => t('Talk to your computer, and Echo uses your mouse and keyboard for you. FreeFall on Windows has no voice or approval prompts yet.'));

  const startup = startupWarning('echoGuideStartup');

  const list = el('ol', 'echo-steps');
  const rows = ECHO_STEPS.map(({ id, label }) => {
    const row = el('li');
    row.dataset.step = id;
    const done = el('span', 'sr-only');
    row.append(el('span', '', () => t(label)), done);
    list.append(row);
    return { row, done };
  });

  const detail = el('p', 'muted');
  detail.id = 'echoGuideDetail';
  const requirement = el('p', 'muted');
  const warning = el('p', 'echo-warning', () => t('Your graphics card has less than 8 GB of its own memory. Echo will be slow and may not start.'));
  warning.id = 'echoGuideWarning';
  const accept = tickRow('echoGuideAccept', ECHO_VISION_ACCEPT.title, ECHO_VISION_ACCEPT.detail);
  const slow = tickRow('echoGuideSlow', ECHO_VISION_SLOW.title, ECHO_VISION_SLOW.detail);
  const control = tickRow('echoGuideAllow', ECHO_CONTROL.title, ECHO_CONTROL.detail);

  const voice = voiceOffer('echoGuide', next => { app = next; paint(); announceEcho({ from: section, app: next }); });

  const main = el('button', 'btn btn-solid') as HTMLButtonElement;
  main.type = 'button';
  main.id = 'echoGuideNext';
  const cancel = el('button', 'btn', () => t('Cancel download')) as HTMLButtonElement;
  cancel.type = 'button';
  cancel.id = 'echoGuideCancel';
  const actions = el('div', 'local-voice-actions');
  actions.append(main, cancel);
  const bar = document.createElement('progress');
  bar.id = 'echoGuideBar';
  ui(bar, 'aria-label', () => t('Download progress'));
  const progress = el('p', 'muted');
  progress.id = 'echoGuideProgress';
  const note = el('p', 'echo-note');
  note.id = 'echoGuideNote';
  note.setAttribute('role', 'status');

  const after = el('div', 'echo-after');
  after.id = 'echoGuideAfter';
  const tips = el('ul');
  tips.append(
    el('li', '', () => t('Echo is at the top of your screen. Hold AltGr+Space to talk to it, or tap AltGr+Space to type. To let it listen all the time, turn on Live conversation in its menu. The microphone stays off until you talk in one of these ways or click the microphone button.')),
    el('li', '', () => t('Press Esc twice to stop it. You can keep using your mouse and keyboard: Echo puts the pointer back after each click and waits while you type.')),
    el('li', '', () => t('Leave "Start with Windows" off in Echo\'s menu, and start Echo from Eve. If Windows starts it, it cannot plan through Eve.')));
  after.append(el('h4', '', () => t('Echo is running. What to do now')), tips);
  const plannerSlot = el('div');
  section.append(title, intro, startup.node, list, detail, requirement, warning, accept.row, slow.row, control.row, actions, bar, progress, note, after, voice.node, plannerSlot);

  let vision: EchoVisionStatus | null = null;
  let app: EchoAppStatus | null = null;
  let busy: 'check' | EchoStep | null = null;
  let message: (() => string) | null = null;
  let received: { received: number; total: number } | null = null;
  let started = false;
  let cancelled = false;
  let missed = false;
  let timer: number | undefined;

  const step = (): EchoStep | null => vision && app ? nextEchoStep(vision, app, control.input.checked) : null;
  const working = (): boolean => busy !== null || Boolean(vision?.downloading);
  const missingTick = (now: EchoStep | null): HTMLInputElement | null =>
    now === 'vision' && !accept.input.checked ? accept.input
      : now === 'vision' && vision?.vram === 'low' && !slow.input.checked ? slow.input
        : now === 'allow' ? control.input : null;

  const runs = (now: EchoStep | null): boolean => app?.running === true && (now === 'allow' || now === 'start');

  const paint = (): void => {
    const now = step();
    const index = ECHO_STEPS.findIndex(row => row.id === now);
    rows.forEach(({ row, done }, at) => {
      const finished = index > at || (started && now === 'start');
      row.classList.toggle('is-done', finished);
      done.textContent = finished ? ` ${t('Done')}` : '';
      if (at === index && !finished) row.setAttribute('aria-current', 'step');
      else row.removeAttribute('aria-current');
    });
    detail.hidden = !now;
    detail.textContent = now === 'vision' ? echoVisionNotice(vision!) : now === 'setup' ? echoSetupSize(app!) : now ? echoReads() : '';
    requirement.hidden = now !== 'vision';
    requirement.textContent = vision ? t(vision.requirement) : '';
    accept.row.hidden = now !== 'vision';
    warning.hidden = slow.row.hidden = now !== 'vision' || vision?.vram !== 'low';
    control.row.hidden = now !== 'allow' && now !== 'start';
    const active = working();
    accept.input.disabled = slow.input.disabled = control.input.disabled = active;
    main.textContent = !now ? busy ? t('Checking…') : t('Try again')
      : now === 'vision' ? vision!.model === 'partial' ? t('Continue download') : t('Download Echo Vision 1 ({0})', [gigabytes(vision!.modelBytes + vision!.projectorBytes)])
        : now === 'setup' ? t('Set up Echo') : app?.running ? t('Echo is running') : t('Start Echo');
    control.row.hidden ||= app?.running === true;
    main.setAttribute('aria-disabled', String(active || runs(now) || missingTick(now) !== null));
    cancel.hidden = !vision?.downloading;
    const row = vision?.downloading ?? received;
    bar.hidden = !row;
    if (row) { bar.max = row.total; bar.value = row.received; }
    progress.hidden = !row;
    progress.textContent = vision?.downloading ? echoVisionDownloadText(vision.downloading)
      : received ? t('Downloading: {0} of {1} MB', [megabytes(received.received), megabytes(received.total)]) : '';
    note.textContent = message?.() ?? '';
    after.hidden = !started;
    voice.paint(now === 'allow' || now === 'start' ? app : null, active);
  };

  const readVision = async (): Promise<void> => {
    const reply = await window.api.echoVisionStatus();
    if (reply.ok) vision = reply.data;
    else message = () => echoVisionError(reply.error);
  };
  const readApp = async (): Promise<void> => {
    const reply = await window.api.echoAppStatus();
    if (reply.ok) app = reply.data;
    else message = () => echoAppError(reply.error);
  };
  const watch = (): void => {
    if (timer !== undefined || !isOpen() || !working()) return;
    timer = window.setInterval(() => void (async () => {
      if (!isOpen() || !working()) { window.clearInterval(timer); timer = undefined; return; }
      if (busy === 'setup') {
        const reply = await window.api.echoAppProgress();
        received = reply.ok && busy === 'setup' ? reply.data : null;
      } else await readVision();
      paint();
    })(), 1000);
  };
  const run = async (kind: 'check' | EchoStep, work: () => Promise<void>): Promise<void> => {
    if (busy) return;
    busy = kind;
    paint();
    watch();
    try { await work(); }
    catch (error) { const text = String((error as Error).message); message = () => echoAppError(text); }
    finally { busy = null; received = null; paint(); watch(); }
    if (missed) void follow();
  };
  const follow = async (): Promise<void> => {
    missed = busy !== null;
    if (busy || !app || !isOpen()) return;
    const reply = await window.api.echoAppStatus();
    if (busy) { missed = true; return; }
    if (!reply.ok) return;
    app = reply.data;
    started = runs(step());
    paint();
  };
  const refresh = (): Promise<void> => run('check', async () => {
    message = null;
    await Promise.all([readVision(), readApp()]);
    started = runs(step());
  });

  const next = async (): Promise<void> => {
    if (working()) return;
    const now = step();
    if (!now) return refresh();
    if (runs(now)) return;
    const tick = missingTick(now);
    if (tick) {
      message = () => tick === control.input ? t('Allow the mouse and keyboard first.')
        : tick === slow.input ? t('Read the warning and tick "Use it anyway on this computer" first.') : echoAppError('ECHO_APP_NOTICE_REQUIRED');
      paint();
      tick.focus();
      return;
    }
    if (now === 'vision') {
      cancelled = false;
      await run('vision', async () => {
        message = () => t('Downloading. You can close this window; the download continues while Eve is open.');
        paint();
        const reply = await window.api.echoVisionDownload(accept.input.checked, vision!.revision, slow.input.checked);
        await readVision();
        message = reply.ok ? () => t('Echo Vision 1 is downloaded. Next: set up Echo.')
          : cancelled ? () => t('The download was cancelled. It continues where it stopped when you start it again.') : () => echoVisionError(reply.error);
        announceEcho({ from: section });
      });
      return;
    }
    if (now === 'setup') {
      await run('setup', async () => {
        message = () => t('Downloading and setting up Echo…');
        paint();
        const reply = await window.api.echoAppSetup('download');
        if (!reply.ok) { message = () => echoAppError(reply.error); await readApp(); return; }
        app = reply.data ?? app;
        message = () => t('Echo is set up. Next: allow the mouse and keyboard, then start it.');
        if (app) announceEcho({ from: section, app });
      });
      return;
    }
    await run('start', async () => {
      message = () => t('Starting Echo…');
      paint();
      const reply = await window.api.echoAppStart(control.input.checked);
      if (reply.ok) app = reply.data;
      else void checkEchoConnection(reply.error);
      started = reply.ok;
      message = reply.ok ? null : () => echoAppError(reply.error);
      if (reply.ok) announceEcho({ from: section, app: reply.data });
    });
    if (started) after.scrollIntoView?.({ block: 'nearest' });
  };

  for (const input of [accept.input, slow.input, control.input]) input.addEventListener('change', () => { message = null; paint(); });
  main.addEventListener('click', () => void next());
  cancel.addEventListener('click', () => { cancelled = true; void window.api.echoVisionCancel(); });
  onLanguageChange(paint);
  section.addEventListener('pointerenter', () => {
    if (started && !busy) void follow();
  });
  watchEcho(() => void follow());

  return {
    section,
    open: () => {
      if (!plannerSlot.firstChild) plannerSlot.append(plannerSettings('echoGuidePlanner'));
      void startup.refresh();
      if (busy) { paint(); watch(); return; }
      control.input.checked = false;
      started = false;
      void refresh();
    }
  };
}
