import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UI_LANGUAGES } from '../src/shared/ui-language.js';

let dom: JSDOM;
afterEach(() => { dom?.window.close(); vi.unstubAllGlobals(); vi.resetModules(); });

const ok = <T>(data: T) => ({ ok: true as const, data });
type State = { model?: string; runtime?: string; vram?: string; installed?: boolean; speech?: boolean };

async function open(options: State & { supported?: boolean } = {}) {
  const { supported = true, model = 'missing', runtime = 'missing', vram = 'unknown', installed = false, speech = false } = options;
  const vision = { supported: true, requirement: 'Needs a Vulkan graphics card with 8 GB or more of its own memory and a current graphics driver.',
    revision: 'r'.repeat(40), cardLicense: 'apache-2.0', modelBytes: 5_026_714_400, projectorBytes: 1_095_113_184, folder: 'x',
    runtime, model, downloading: null as unknown, server: 'stopped', device: null, vram };
  const app = { supported, commit: 'c', archive: 'echo.zip', bytes: 74_063_055, installed, speech, vision: model === 'ready', folder: 'x' };
  dom = new JSDOM('<div class="app-topbar"></div><div data-view="settings"><h2 class="settings-section-title">T</h2><div class="pane" id="transcriptionPane"></div></div>',
    { url: 'https://local.test/' });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  dom.window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); this.dispatchEvent(new dom.window.Event('close')); };
  let changed = (): void => {};
  const api = {
    onEchoAppChanged: vi.fn((listener: () => void) => { changed = listener; }),
    echoAppSupported: vi.fn(async () => ok(supported)),
    echoVisionStatus: vi.fn(async () => ok({ ...vision })),
    echoAppStatus: vi.fn(async () => ok({ ...app })),
    echoAppProgress: vi.fn(async (): Promise<unknown> => ok(null)),
    echoAppStartsWithWindows: vi.fn(async () => ok(null as 'current' | 'older' | null)),
    echoVisionDownload: vi.fn(async (): Promise<unknown> => { Object.assign(vision, { model: 'ready', runtime: 'ready' }); return ok({ ...vision }); }),
    echoVisionCancel: vi.fn(async () => ok(true)),
    echoAppSetup: vi.fn(async (): Promise<unknown> => { Object.assign(app, { installed: true, speech: true }); return ok({ ...app }); }),
    echoAppStart: vi.fn(async (): Promise<unknown> => ok({ ...app })),
    echoPlannerGet: vi.fn(async () => ok({ provider: 'chatgpt', model: '', providers: ['chatgpt', 'ollama'], helper: { model: '', reasoningEffort: '' } })),
    echoPlannerSet: vi.fn(async (next: object) => ok({ provider: 'ollama', model: '', providers: ['chatgpt', 'ollama'], helper: { model: '', reasoningEffort: '' }, ...next })),
    listOllamaModels: vi.fn(async () => ok([])),
    freefallStatus: vi.fn(async () => ok({ supported: true, platform: supported ? 'win32' : 'linux', executable: null, model: 'missing', modelPath: 'm', message: '' })),
    getState: vi.fn(async () => ok({ hasGoalKey: false })),
    voiceRevokeMicrophone: vi.fn(async () => ok(true))
  };
  Object.defineProperty(dom.window, 'api', { value: api });
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('Option', dom.window.Option);
  const { initLocalVoiceLab } = await import('../src/renderer/local-voice-lab.js');
  const show = initLocalVoiceLab(() => {});
  const opener = dom.window.document.querySelector<HTMLButtonElement>('.app-topbar button')!;
  const node = <T extends HTMLElement>(id: string): T => dom.window.document.getElementById(id) as T;
  const current = () => dom.window.document.querySelector<HTMLElement>('.echo-steps [aria-current="step"]')?.dataset.step;
  return { api, vision, changed: () => changed(), show, opener, node, current, body: () => dom.window.document.querySelector('dialog .plugin-dialog-body')! };
}

describe('the order of the Echo setup', () => {
  const ready = { model: 'ready', runtime: 'ready' } as const;
  it.each([
    [{ model: 'missing', runtime: 'missing' }, { installed: true, speech: true }, true, 'vision'],
    [{ model: 'ready', runtime: 'missing' }, { installed: true, speech: true }, true, 'vision'],
    [{ model: 'partial', runtime: 'ready' }, { installed: false, speech: false }, false, 'vision'],
    [ready, { installed: false, speech: true }, true, 'setup'],
    [ready, { installed: true, speech: false }, true, 'setup'],
    [ready, { installed: true, speech: true }, false, 'allow'],
    [ready, { installed: true, speech: true }, true, 'start']
  ] as const)('%j %j allowed=%s goes to %s', async (vision, app, allowed, step) => {
    const { nextEchoStep } = await import('../src/renderer/echo-guide.js');
    expect(nextEchoStep(vision, app, allowed)).toBe(step);
  });
});

describe('the FreeFall button on Windows', () => {
  it('leads to Echo first and keeps FreeFall below it, collapsed and unchecked', async () => {
    const { api, opener, node, body } = await open();
    await vi.waitFor(() => expect(opener.textContent).toBe('Echo / FreeFall'));
    expect(opener.title).toContain('Talk to your computer');
    opener.click();
    await vi.waitFor(() => expect(node('echoGuideNext').textContent).toContain('Download Echo Vision 1 (6.1 GB)'));
    expect(node('echoGuideTitle').textContent).toBe('On Windows, use Echo (beta)');
    expect(body().firstElementChild!.className).toBe('echo-guide');
    const preview = body().querySelector<HTMLDetailsElement>('.freefall-preview')!;
    expect(preview.open).toBe(false);
    expect(preview.querySelector('summary')!.textContent).toContain('not ready for voice on Windows');
    expect(preview.querySelector('[data-voice="freefallDownload"]')).not.toBeNull();
    expect(api.freefallStatus).not.toHaveBeenCalled();
    preview.open = true;
    await vi.waitFor(() => expect(api.freefallStatus).toHaveBeenCalledOnce());
  });

  it('walks through every step with one button and never accepts anything for the user', async () => {
    const { api, vision, opener, node, current } = await open();
    opener.click();
    await vi.waitFor(() => expect(current()).toBe('vision'));
    const next = node('echoGuideNext');
    for (const id of ['echoGuideAccept', 'echoGuideSlow', 'echoGuideAllow']) expect(node<HTMLInputElement>(id).checked).toBe(false);
    expect(node('echoGuideDetail').textContent).toContain('non-commercial use only');
    next.click();
    expect(node('echoGuideNote').textContent).toContain('accept the notice');
    expect(dom.window.document.activeElement).toBe(node('echoGuideAccept'));
    expect(api.echoVisionDownload).not.toHaveBeenCalled();
    node('echoGuideAccept').click();
    next.click();
    await vi.waitFor(() => expect(current()).toBe('setup'));
    expect(api.echoVisionDownload).toHaveBeenCalledWith(true, vision.revision, false);
    expect(node('echoGuideDetail').textContent).toContain('74 MB');
    next.click();
    await vi.waitFor(() => expect(current()).toBe('allow'));
    expect(api.echoAppSetup).toHaveBeenCalledWith('download');
    next.click();
    expect(dom.window.document.activeElement).toBe(node('echoGuideAllow'));
    expect(api.echoAppStart).not.toHaveBeenCalled();
    expect(node('echoGuideVoice').hidden).toBe(false);
    expect(node<HTMLInputElement>('echoGuideVoiceAccept').checked).toBe(false);
    expect(node('echoGuideDetail').hidden).toBe(false);
    expect(node('echoGuideDetail').textContent).toContain('asks once whether it may read files');
    expect(node('echoGuideDetail').textContent).toContain('which programs are open');
    expect(node('echoGuideAfter').hidden).toBe(true);
    node('echoGuideAllow').click();
    expect(current()).toBe('start');
    next.click();
    await vi.waitFor(() => expect(node('echoGuideAfter').hidden).toBe(false));
    expect(api.echoAppStart).toHaveBeenCalledWith(true);
    for (const text of ['Live conversation', 'Esc twice', '"Start with Windows" off']) expect(node('echoGuideAfter').textContent).toContain(text);
    expect(node('echoGuideAfter').textContent).not.toContain('microphone by itself');
    dom.window.document.querySelector('dialog')!.close();
    opener.click();
    await vi.waitFor(() => expect(current()).toBe('allow'));
    expect(node<HTMLInputElement>('echoGuideAllow').checked).toBe(false);
    expect(api.echoPlannerSet).not.toHaveBeenCalled();
  });

  it('warns about a small graphics card and asks for a second yes before the model download', async () => {
    const { api, vision, opener, node, current } = await open();
    api.echoVisionDownload.mockImplementationOnce(async () => {
      Object.assign(vision, { runtime: 'ready', vram: 'low' });
      return { ok: false, error: 'ECHO_VISION_LOW_VRAM' };
    });
    opener.click();
    await vi.waitFor(() => expect(current()).toBe('vision'));
    expect(node('echoGuideWarning').hidden).toBe(true);
    node('echoGuideAccept').click();
    node('echoGuideNext').click();
    await vi.waitFor(() => expect(node('echoGuideWarning').hidden).toBe(false));
    expect(node('echoGuideWarning').textContent).toContain('less than 8 GB');
    node('echoGuideNext').click();
    expect(api.echoVisionDownload).toHaveBeenCalledOnce();
    expect(dom.window.document.activeElement).toBe(node('echoGuideSlow'));
    node('echoGuideSlow').click();
    node('echoGuideNext').click();
    await vi.waitFor(() => expect(api.echoVisionDownload).toHaveBeenLastCalledWith(true, vision.revision, true));
  });

  it('shows a download that is already running, and an error when Echo does not start', async () => {
    const { api, vision, opener, node, current } = await open();
    vision.downloading = { file: 'model.gguf', received: 2e9, total: 5e9 };
    opener.click();
    await vi.waitFor(() => expect(node('echoGuideProgress').textContent).toBe('Downloading model.gguf: 2.0 GB of 5.0 GB'));
    expect(node('echoGuideNext').getAttribute('aria-disabled')).toBe('true');
    node('echoGuideCancel').click();
    expect(api.echoVisionCancel).toHaveBeenCalledOnce();
    Object.assign(vision, { downloading: null, model: 'ready', runtime: 'ready' });
    api.echoAppStatus.mockResolvedValue(ok({ supported: true, installed: true, speech: true, vision: true } as never));
    dom.window.document.querySelector('dialog')!.close();
    opener.click();
    await vi.waitFor(() => expect(current()).toBe('allow'));
    node('echoGuideAllow').click();
    api.echoAppStart.mockResolvedValueOnce({ ok: false, error: 'ECHO_APP_ALREADY_RUNNING' });
    node('echoGuideNext').click();
    await vi.waitFor(() => expect(node('echoGuideNote').textContent).toContain('Echo is already running'));
    expect(node('echoGuideAfter').hidden).toBe(true);
  });

  it('shows that Echo is running instead of a start button, until Echo is closed', async () => {
    const { api, opener, node, changed } = await open({ model: 'ready', runtime: 'ready', installed: true, speech: true });
    const app = { supported: true, installed: true, speech: true, vision: true };
    api.echoAppStatus.mockResolvedValue(ok({ ...app, running: true } as never));
    opener.click();
    await vi.waitFor(() => expect(node('echoGuideNext').textContent).toBe('Echo is running'));
    expect(node('echoGuideAfter').hidden).toBe(false);
    expect(node('echoGuideNext').getAttribute('aria-disabled')).toBe('true');
    node('echoGuideNext').click();
    expect(api.echoAppStart).not.toHaveBeenCalled();
    api.echoAppStatus.mockResolvedValue(ok({ ...app, running: false } as never));
    node('echoGuideAfter').parentElement!.dispatchEvent(new dom.window.Event('pointerenter'));
    await vi.waitFor(() => expect(node('echoGuideNext').textContent).toBe('Start Echo'));
    expect(node('echoGuideAfter').hidden).toBe(true);
    for (const running of [true, false]) {
      api.echoAppStatus.mockResolvedValue(ok({ ...app, running } as never));
      changed();
      await vi.waitFor(() => expect(node('echoGuideNext').textContent).toBe(running ? 'Echo is running' : 'Start Echo'));
      expect(node('echoGuideAfter').hidden).toBe(!running);
    }
  });

  it('is reachable from Settings, where searching finds it, and both places agree on who plans', async () => {
    const { api, show, node } = await open({ model: 'ready', runtime: 'ready', installed: true, speech: true });
    const { initEchoVisionSettings } = await import('../src/renderer/echo-vision-settings.js');
    const { initEchoAppSettings } = await import('../src/renderer/echo-app-settings.js');
    const { filterSettingsSections } = await import('../src/renderer/dom.js');
    initEchoVisionSettings();
    initEchoAppSettings(show);
    await vi.waitFor(() => expect(node('echoAppGuide').hidden).toBe(false));
    const view = dom.window.document.querySelector<HTMLElement>('[data-view="settings"]')!;
    for (const word of ['Echo', 'voice', 'mouse', 'talk']) {
      filterSettingsSections(view, word);
      expect(node('echoAppPane').hidden, word).toBe(false);
    }
    node('echoAppGuide').click();
    await vi.waitFor(() => expect(node<HTMLSelectElement>('echoGuidePlannerProvider').value).toBe('chatgpt'));
    const select = node<HTMLSelectElement>('echoGuidePlannerProvider');
    select.value = 'ollama';
    select.dispatchEvent(new dom.window.Event('change'));
    await vi.waitFor(() => expect(node<HTMLSelectElement>('echoPlannerProvider').value).toBe('ollama'));
    expect(api.echoPlannerSet).toHaveBeenCalledWith({ provider: 'ollama', model: '' });
  });
});

const translated = (language: string): Record<string, string> => JSON.parse(readFileSync(`src/renderer/locales/${language}.json`, 'utf8')) as Record<string, string>;

describe('changing the language while Echo is open', () => {
  const visible = (root: Element): string[] => {
    const texts: string[] = [];
    const walk = (element: Element): void => {
      if ((element as HTMLElement).hidden) return;
      for (const name of ['aria-label', 'placeholder', 'title']) if (element.getAttribute(name)) texts.push(element.getAttribute(name)!);
      for (const child of element.childNodes) {
        if (child.nodeType === 3 && child.textContent!.trim()) texts.push(child.textContent!.trim());
        else if (child.nodeType === 1) walk(child as Element);
      }
    };
    walk(root);
    return texts;
  };
  const english = (roots: Element[]): string[] => {
    const same = new Set(Object.entries(translated('ja')).filter(([key, value]) => key === value).map(([key]) => key));
    return roots.flatMap(visible).filter(text => /[A-Za-z]{3}/.test(text) && !/[\u3040-\u30ff\u4e00-\u9fff]/.test(text) && !same.has(text));
  };

  it('translates the dialog, both Settings panels, warnings, errors and progress at once, and back', async () => {
    const { api, vision, show, node, current, body } = await open();
    const { initEchoVisionSettings } = await import('../src/renderer/echo-vision-settings.js');
    const { initEchoAppSettings } = await import('../src/renderer/echo-app-settings.js');
    const { setLanguage } = await import('../src/renderer/i18n.js');
    const ja = translated('ja');
    api.echoAppStartsWithWindows.mockResolvedValue(ok('older'));
    initEchoVisionSettings();
    initEchoAppSettings(show);
    show();
    const guide = () => body().querySelector('.echo-guide')!;
    const panes = () => [guide(), node('echoVisionPane'), node('echoAppPane')];
    await vi.waitFor(() => { expect(current()).toBe('vision'); expect(node('echoGuideStartup').hidden).toBe(false); expect(node('echoAppStartup').hidden).toBe(false); expect(node('echoAppGuide').hidden).toBe(false); });

    setLanguage('ja');
    await vi.waitFor(() => expect(english(panes())).toEqual([]));
    expect(node('echoGuideNext').textContent).toBe(ja['Download Echo Vision 1 ({0})']!.replace('{0}', '6.1 GB'));
    expect(node('echoGuideStartup').textContent).toContain('"Start with Windows"');

    api.echoVisionDownload.mockImplementationOnce(async () => {
      Object.assign(vision, { runtime: 'ready', vram: 'low' });
      return { ok: false, error: 'ECHO_VISION_LOW_VRAM' };
    });
    node('echoGuideAccept').click();
    node('echoGuideNext').click();
    await vi.waitFor(() => expect(node('echoGuideWarning').hidden).toBe(false));
    await vi.waitFor(() => expect(english(panes())).toEqual([]));
    const lowMemory = node('echoGuideNote').textContent!;
    setLanguage('en');
    expect(node('echoGuideNote').textContent).toContain('No graphics card with 8 GB');
    expect(node('echoGuideWarning').textContent).toContain('less than 8 GB');
    setLanguage('ja');
    expect(node('echoGuideNote').textContent).toBe(lowMemory);

    vision.downloading = { file: 'model.gguf', received: 2e9, total: 5e9 };
    dom.window.document.querySelector('dialog')!.close();
    show();
    await vi.waitFor(() => expect(node('echoGuideProgress').textContent).toContain('2.0 GB'));
    setLanguage('de');
    expect(node('echoGuideProgress').textContent).toBe(translated('de')['Downloading {0}: {1} of {2}']!.replace('{0}', 'model.gguf').replace('{1}', '2.0 GB').replace('{2}', '5.0 GB'));
    expect(node('echoGuideBar').getAttribute('aria-label')).toBe(translated('de')['Download progress']);
    setLanguage('en');
    expect(node('echoGuideProgress').textContent).toBe('Downloading model.gguf: 2.0 GB of 5.0 GB');
  });

  it('keeps an accepted permission and a start error when the language changes', async () => {
    const { api, opener, node, current } = await open({ model: 'ready', runtime: 'ready', installed: true, speech: true });
    const { setLanguage } = await import('../src/renderer/i18n.js');
    opener.click();
    await vi.waitFor(() => expect(current()).toBe('allow'));
    node('echoGuideAllow').click();
    api.echoAppStart.mockResolvedValueOnce({ ok: false, error: 'ECHO_APP_ALREADY_RUNNING' });
    node('echoGuideNext').click();
    await vi.waitFor(() => expect(node('echoGuideNote').textContent).toContain('Echo is already running'));
    setLanguage('sv-SE');
    expect(node('echoGuideNote').textContent).toBe(translated('sv-SE')['Echo is already running. If it cannot reach Eve, quit it from its own menu, then press Start Echo again.']);
    expect(node<HTMLInputElement>('echoGuideAllow').checked).toBe(true);
    expect(api.echoAppStart).toHaveBeenCalledOnce();
    expect(api.echoPlannerSet).not.toHaveBeenCalled();
    node('echoGuideNext').click();
    await vi.waitFor(() => expect(node('echoGuideAfter').hidden).toBe(false));
    expect(node('echoGuideAfter').querySelector('h4')!.textContent).toBe(translated('sv-SE')['Echo is running. What to do now']);
    setLanguage('en');
    expect(node('echoGuideAfter').querySelector('h4')!.textContent).toBe('Echo is running. What to do now');
  });
});

it('warns when Windows starts Echo by itself, and clears the warning once that is off', async () => {
  const { api, opener, node } = await open({ model: 'ready', runtime: 'ready', installed: true, speech: true });
  await vi.waitFor(() => expect(opener.textContent).toBe('Echo / FreeFall'));
  api.echoAppStartsWithWindows.mockResolvedValue(ok('older'));
  opener.click();
  await vi.waitFor(() => expect(node('echoGuideStartup').hidden).toBe(false));
  expect(node('echoGuideStartup').textContent).toContain('may turn on the microphone by itself');
  api.echoAppStartsWithWindows.mockResolvedValue(ok('current'));
  dom.window.dispatchEvent(new dom.window.Event('focus'));
  await vi.waitFor(() => expect(node('echoGuideStartup').textContent).not.toContain('microphone'));
  expect(node('echoGuideStartup').hidden).toBe(false);
  expect(node('echoGuideStartup').textContent).toContain('cannot plan through Eve');
  api.echoAppStartsWithWindows.mockResolvedValue(ok(null));
  dom.window.dispatchEvent(new dom.window.Event('focus'));
  await vi.waitFor(() => expect(node('echoGuideStartup').hidden).toBe(true));
});

it('keeps the FreeFall button and dialog on Linux and macOS, with one line about Echo', async () => {
  const { api, opener, node, body } = await open({ supported: false });
  opener.click();
  await vi.waitFor(() => expect(api.freefallStatus).toHaveBeenCalledOnce());
  expect(opener.textContent).toBe('FreeFall');
  expect(node('echoGuideTitle')).toBeNull();
  expect(body().querySelector('.freefall-preview')).toBeNull();
  expect(body().querySelectorAll('.echo-elsewhere')).toHaveLength(1);
  expect(body().querySelector('.echo-elsewhere')!.textContent).toContain('only on Windows for now');
  expect(body().querySelector(':scope > .local-voice-external')).not.toBeNull();
});

it('has every Echo string in every language catalog with the same placeholders', () => {
  const keys = new Set<string>();
  for (const file of ['src/renderer/echo-guide.ts', 'src/renderer/echo-app-settings.ts', 'src/renderer/echo-vision-settings.ts']) {
    for (const [, call, literal] of readFileSync(file, 'utf8').matchAll(/(\bt\(\s*)?('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*")/g)) {
      const text = runInNewContext(literal!) as string;
      if (call || /^(?:[A-Z].* |llama\.cpp )/.test(text)) keys.add(text);
    }
  }
  for (const [, text] of readFileSync('src/main/echo-vision.ts', 'utf8').matchAll(/requirement: '([^']+)'/g)) keys.add(text!);
  expect(keys.size).toBeGreaterThan(100);
  const slots = (text: string) => [...text.matchAll(/\{\d+\}/g)].map(match => match[0]).sort().join();
  for (const language of UI_LANGUAGES.filter(name => name !== 'en')) {
    const catalog = translated(language);
    expect([...keys].filter(key => !catalog[key] || slots(catalog[key]!) !== slots(key)), language).toEqual([]);
    expect([...keys].filter(key => key.split(' ').length > 5 && catalog[key] === key), language).toEqual([]);
    for (const [part, label] of [['Press Set up Echo again', 'Set up Echo'], ['press Start Echo again', 'Start Echo'], ['and tick "Use it anyway', 'Use it anyway on this computer'],
      ['own memory was found', 'Use it anyway on this computer'], ['tick this and press Download', 'Download']] as const) {
      expect(catalog[[...keys].find(key => key.includes(part))!], `${language}: ${part}`).toContain(catalog[label]);
    }
  }
});
