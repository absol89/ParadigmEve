import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../extension/chatgpt-dom.js', import.meta.url), 'utf8');
interface DomApi {
  insertPrompt(text: string, mode?: boolean | 'append', failure?: (reason: string) => void): boolean;
  enterProject(entry: { id: string; sourceConversationId: string }, current?: () => boolean, failure?: (reason: string) => void): Promise<boolean>;
  sidebarListsProject(id: string): boolean | null;
  composerActions(): { host: HTMLElement; before: HTMLElement | null } | null;
  composerVisible(): boolean;
  generating(): boolean;
  composer(): HTMLElement | null;
  stopButton(): HTMLButtonElement | null;
  sendButton(): HTMLButtonElement | null;
  temporaryChatReady(): boolean;
  confirmTemporaryChatIntroduction(): void;
  errors(): Array<{ text: string; recoverable: boolean; blocking?: boolean }>;
  captureComposerDraft(text: string, current?: () => boolean): { current(): boolean; clear(unsent?: boolean): Promise<boolean>; dispose(): void; attachments(nodes: Element[]): void };
  visibleModelSelection(): { model: string; reasoningEffort?: string } | null;
  hasComposerAttachments(): boolean;
  stopGeneration(current: () => boolean): boolean;
  inspectModelSettings(current?: () => boolean, failure?: (reason: string) => void, nativeDefault?: () => void): Promise<Array<{id: string; label: string; efforts: string[]}> | null>;
  send(options?: { acceptanceTimeoutMs?: number; stillCurrent?: () => boolean; beforeSend?: () => Promise<boolean> }): Promise<boolean>;
  selectModelSettings(model: string | null, effort: string | null, current?: () => boolean): Promise<boolean>;
  uploadImages(images: Array<{ name: string; dataUrl: string; history?: true }>, current?: () => boolean, draft?: ReturnType<DomApi['captureComposerDraft']>, files?: File[]): Promise<boolean>;
  uploadFailureReason(): string | null;
}
let dom: JSDOM;
let document: Document;
let api: DomApi;
let box: HTMLElement;
let button: HTMLButtonElement;
beforeEach(() => {
  vi.useFakeTimers();
  dom = new JSDOM('<form><div id="prompt-textarea" contenteditable="true">Exact app prompt</div><div data-testid="composer-trailing-actions"><button type="button" aria-haspopup="menu">Medium</button><button type="button" data-testid="send-button">Send</button></div></form>', { url: 'https://chatgpt.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  document = dom.window.document;
  Object.defineProperty(dom.window.HTMLElement.prototype, 'getClientRects', { value() { return this.hidden ? [] : [{ width: 10, height: 10 }]; } });
  dom.window.eval(source);
  api = (dom.window as unknown as { CLF_DOM: DomApi }).CLF_DOM;
  box = document.getElementById('prompt-textarea')!;
  button = document.querySelector('[data-testid="send-button"]')!;
});
afterEach(() => { dom.window.close(); vi.useRealTimers(); });
describe('linked native Project absence evidence', () => {
  const project = 'g-p-11111111222233334444555555555555';
  const other = 'g-p-99999999888877776666555555555555';
  function sidebar(ids: string[], collapsed = 'false', create = true) {
    const section = document.createElement('section');
    section.setAttribute('data-app-action-sidebar-section', '');
    section.setAttribute('data-app-action-sidebar-section-collapsed', collapsed);
    if (create) section.innerHTML = '<button data-app-action-sidebar-project-create="">New project</button>';
    for (const id of ids) {
      const row = document.createElement('div');
      row.setAttribute('data-app-action-sidebar-project-id', id);
      section.append(row);
    }
    document.body.append(section);
  }
  it('proves a listed Project exists, even with a collapsed row, or is absent from one expanded list', () => {
    sidebar([other, project.toUpperCase()]);
    expect(api.sidebarListsProject(project)).toBe(true);
    expect(api.sidebarListsProject('g-p-00000000000000000000000000000000')).toBe(false);
  });
  it('does not infer deletion from a closed sidebar, collapsed Projects section or missing project controls', () => {
    expect(api.sidebarListsProject(project)).toBeNull();
    sidebar([other], 'true');
    expect(api.sidebarListsProject(project)).toBeNull();
    document.querySelector('[data-app-action-sidebar-section]')?.remove();
    sidebar([other], 'false', false);
    expect(api.sidebarListsProject(project)).toBeNull();
  });
});
function user(text: string) {
  const section = document.createElement('section');
  section.setAttribute('data-testid', 'conversation-turn-1');
  section.setAttribute('data-turn', 'user');
  section.setAttribute('data-turn-id', 'turn-one');
  const message = document.createElement('div');
  message.setAttribute('data-message-id', 'message-one');
  message.setAttribute('data-message-author-role', 'user');
  message.textContent = text;
  section.append(message); document.body.append(section);
}

describe('one native HTML edit for prepared text', () => {
  beforeEach(() => {
    document.execCommand = (command, _ui, value) => {
      const selection = document.getSelection();
      if (command !== 'insertHTML' || document.activeElement !== box || !selection?.rangeCount) return false;
      const range = selection.getRangeAt(0);
      range.deleteContents();
      const template = document.createElement('template');
      template.innerHTML = value || '';
      range.insertNode(template.content);
      return true;
    };
  });
  it('hands a 96000-character multiline frame to the editor once without native per-line editing', () => {
    const value = ('Literal <abc> & "quoted" instructions.\n\n').repeat(2600).slice(0, 96000);
    const nativeEdit = vi.spyOn(document, 'execCommand');
    const events = vi.spyOn(document, 'dispatchEvent');
    const pasted = vi.fn(); box.addEventListener('paste', pasted);
    expect(api.insertPrompt(value, true)).toBe(true);
    expect(nativeEdit).toHaveBeenCalledOnce();
    expect(nativeEdit).toHaveBeenCalledWith('insertHTML', false, expect.any(String));
    expect(events).not.toHaveBeenCalled();
    expect(pasted).not.toHaveBeenCalled();
    expect(box.querySelectorAll('p')).toHaveLength(0);
    expect(box.querySelector('abc')).toBeNull();
    expect(box.innerHTML.replaceAll('<br>', '\n')).toContain('&lt;abc&gt;');
    expect(box.textContent!.replace(/\s/g, '')).toBe(value.replace(/\s/g, ''));
  });
  it('preserves an existing draft when native editing refuses it without falling back', () => {
    const nativeEdit = vi.fn(() => false); document.execCommand = nativeEdit;
    expect(api.insertPrompt('replacement', true)).toBe(false);
    expect(box.textContent).toBe('Exact app prompt');
    expect(nativeEdit).toHaveBeenCalledOnce();
  });
  it.each(['replace', 'append', 'empty'] as const)('uses the browser range for one %s edit even when a cold custom paste handler drops text', mode => {
    const original = mode === 'empty' ? '' : 'Original draft';
    box.textContent = original;
    const pasted = vi.fn((event: Event) => event.preventDefault());
    box.addEventListener('paste', pasted);
    const nativeEdit = vi.spyOn(document, 'execCommand');
    expect(api.insertPrompt('Replacement', mode === 'append' ? 'append' : true)).toBe(true);
    expect(nativeEdit).toHaveBeenCalledOnce();
    expect(pasted).not.toHaveBeenCalled();
    expect(box.textContent).toBe(mode === 'append' ? original + 'Replacement' : 'Replacement');
  });
  it('does not edit a host replaced while it takes focus', () => {
    const nativeEdit = vi.spyOn(document, 'execCommand');
    box.focus = () => box.replaceWith(box.cloneNode(true));
    expect(api.insertPrompt('Replacement', true)).toBe(false);
    expect(nativeEdit).not.toHaveBeenCalled();
    expect(document.getElementById('prompt-textarea')!.textContent).toBe('Exact app prompt');
  });
  it.each(['refused', 'modified', 'replaced', 'exception'])('reports only bounded predicate metadata for %s insertion', kind => {
    const secret = 'PRIVATE authored prompt';
    document.execCommand = () => {
      if (kind === 'refused') return false;
      if (kind === 'modified') box.textContent = 'Other text';
      if (kind === 'replaced') box.replaceWith(box.cloneNode(true));
      if (kind === 'exception') throw new Error(secret);
      return true;
    };
    const failure = vi.fn();
    expect(api.insertPrompt(secret, true, failure)).toBe(false);
    expect(failure).toHaveBeenCalledOnce();
    const reason = failure.mock.calls[0]![0];
    expect(reason).toBe({ refused: 'native_edit_rejected', modified: 'text_mismatch', replaced: 'editor_replaced', exception: 'insertion_exception' }[kind]);
    expect(reason).not.toContain(secret);
    expect(reason).not.toContain('Other text');
  });
  it('restores an originally empty draft through one native inline edit', () => {
    const nativeEdit = vi.spyOn(document, 'execCommand');
    expect(api.insertPrompt('', true)).toBe(true);
    expect(box.textContent).toBe('');
    expect(nativeEdit).toHaveBeenCalledOnce();
    expect(nativeEdit).toHaveBeenCalledWith('insertHTML', false, '<br>');
  });
  it('refuses another draft before native editing', () => {
    const nativeEdit = vi.spyOn(document, 'execCommand');
    expect(api.insertPrompt('replacement')).toBe(false);
    expect(nativeEdit).not.toHaveBeenCalled();
  });
  it('retains the exact editor lease through paragraph normalization but rejects changed content and remounts', () => {
    box.textContent = 'First line\nSecond line';
    const draft = api.captureComposerDraft(box.textContent);
    box.innerHTML = '<p>First line</p><p>Second line</p>';
    expect(draft.current()).toBe(true);
    box.lastElementChild!.textContent = 'Different line';
    expect(draft.current()).toBe(false);
    box.innerHTML = '<p>First line</p><p>Second line</p>';
    box.replaceWith(box.cloneNode(true));
    expect(draft.current()).toBe(false);
    draft.dispose();
  });
});

describe('composer identity', () => {
  it('recognizes the current id-less ChatGPT textbox inside the native composer form', () => {
    box.removeAttribute('id');
    box.setAttribute('role', 'textbox');
    box.className = 'ProseMirror';

    expect(api.composerVisible()).toBe(true);
    expect(api.composerActions()?.host).toBe(document.querySelector('[data-testid="composer-trailing-actions"]'));
  });

  it('fails closed when more than one id-less native composer candidate exists', () => {
    box.removeAttribute('id');
    box.setAttribute('role', 'textbox');
    const duplicate = document.createElement('form');
    duplicate.innerHTML =
      '<div role="textbox" contenteditable="true"></div><button type="button" aria-label="Start Voice"></button>';
    document.body.append(duplicate);

    expect(api.composerVisible()).toBe(false);
  });
});

// Ported from Chat On Steroids 2.1.34 (d46f5ab7, 1a38096b, 8e7af659, 16859e6e).
describe('native Project entry readiness', () => {
  const entry = { id: 'g-p-11111111222233334444555555555555', sourceConversationId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' };
  const projectUrl = `https://chatgpt.com/g/${entry.id}-example/project`;
  function sourceLink(markup = `<a href="${projectUrl}"><span data-testid="project-folder-icon"></span>Project</a>`) {
    dom.reconfigure({ url: `https://chatgpt.com/c/${entry.sourceConversationId}` });
    const header = document.createElement('header');
    header.innerHTML = markup;
    document.body.prepend(header);
    return header.querySelector('a')!;
  }

  function sidebarProjectRow(id = entry.id, label = 'Example Academy') {
    const row = document.createElement('div');
    row.setAttribute('data-sidebar-project-mode', 'chatgpt');
    row.setAttribute('data-app-action-sidebar-project-row', '');
    row.setAttribute('data-app-action-sidebar-project-id', id);
    row.setAttribute('data-app-action-sidebar-project-label', label);
    row.setAttribute('role', 'button');
    row.setAttribute('aria-expanded', 'true');
    row.innerHTML = `<button type="button" data-uniform aria-haspopup="menu" aria-label="Projektaktionen für ${label}"></button>
      <span style="opacity:0"><button type="button" data-uniform aria-label="Neuer Chat in ${label}"></button></span>`;
    return row;
  }

  it('enters through the exact native Project new-chat button when the new shell has no home link', async () => {
    dom.reconfigure({ url: `https://chatgpt.com/g/${entry.id}-example/c/${entry.sourceConversationId}` });
    box.textContent = '';
    const sidebar = document.createElement('nav');
    const wanted = sidebarProjectRow();
    const foreign = sidebarProjectRow('g-p-99999999888877776666555555555555');
    const hidden = sidebarProjectRow();
    hidden.style.display = 'none';
    sidebar.append(foreign, hidden, wanted);
    document.body.prepend(sidebar);
    const newChat = wanted.querySelectorAll('button')[1]!;
    const clicks = vi.fn(() => { dom.reconfigure({ url: projectUrl }); });
    const otherClicks = vi.fn();
    newChat.addEventListener('click', clicks);
    for (const node of sidebar.querySelectorAll('button')) {
      if (node !== newChat) node.addEventListener('click', otherClicks);
    }
    const entered = api.enterProject(entry);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await entered).toBe(true);
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(otherClicks).not.toHaveBeenCalled();
  });

  it('refuses ambiguous native Project new-chat buttons rather than guessing', async () => {
    dom.reconfigure({ url: `https://chatgpt.com/c/${entry.sourceConversationId}` });
    box.textContent = '';
    const row = sidebarProjectRow();
    row.append(row.querySelectorAll('button')[1]!.cloneNode(true));
    document.body.prepend(row);
    const clicks = vi.fn();
    row.querySelectorAll('button').forEach(button => button.addEventListener('click', clicks));
    const failure = vi.fn();
    const entered = api.enterProject(entry, undefined, failure);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await entered).toBe(false);
    expect(clicks).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledWith('source-ready-timeout:last=candidate-count-2');
  });

  it('reveals the collapsed sidebar and Projects section once before entering the exact Project', async () => {
    dom.reconfigure({ url: `https://chatgpt.com/c/${entry.sourceConversationId}` });
    box.textContent = '';
    const opener = document.createElement('button');
    opener.setAttribute('data-testid', 'open-sidebar-button');
    opener.setAttribute('aria-expanded', 'false');
    document.body.prepend(opener);
    const section = document.createElement('section');
    section.setAttribute('data-app-action-sidebar-section', '');
    section.setAttribute('data-app-action-sidebar-section-heading', 'Projects');
    section.setAttribute('data-app-action-sidebar-section-collapsed', 'true');
    section.innerHTML = '<button data-app-action-sidebar-section-toggle aria-expanded="false">Projekte</button>';
    const toggle = section.querySelector('button')!;
    const row = sidebarProjectRow();
    const openSidebar = vi.fn(() => { opener.remove(); document.body.prepend(section); });
    const openProjects = vi.fn(() => {
      section.setAttribute('data-app-action-sidebar-section-collapsed', 'false');
      toggle.setAttribute('aria-expanded', 'true');
      section.append(row);
    });
    const newChat = vi.fn(() => { dom.reconfigure({ url: projectUrl }); });
    opener.addEventListener('click', openSidebar);
    toggle.addEventListener('click', openProjects);
    row.querySelectorAll('button')[1]!.addEventListener('click', newChat);
    expect(await api.enterProject(entry)).toBe(true);
    expect(openSidebar).toHaveBeenCalledTimes(1);
    expect(openProjects).toHaveBeenCalledTimes(1);
    expect(newChat).toHaveBeenCalledTimes(1);
  });

  it('waits for the mounted source editor before spending its one native click', async () => {
    const link = sourceLink();
    box.textContent = '';
    box.remove();
    const clicks = vi.fn((event: Event) => event.preventDefault());
    link.addEventListener('click', clicks);
    const entered = api.enterProject(entry);
    // The native header can mount before its source chat. A premature click can be
    // swallowed while the provider is hydrating, leaving the one-click attempt spent.
    await Promise.resolve();
    expect(clicks).not.toHaveBeenCalled();
    link.addEventListener('click', () => {
      dom.reconfigure({ url: projectUrl });
      box.replaceWith(box.cloneNode(true));
    });
    document.querySelector('form')!.prepend(box);
    expect(await entered).toBe(true);
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the October 2026 header link', `<a href="/g/${entry.id}/project" data-discover="true"><span><span><svg></svg></span><span>Homelab</span></span></a>`]
  ])('enters through %s, which no longer carries the folder icon test id', async (_shape, markup) => {
    // Measured 2026-10-01: every Compact & resume from a Project chat failed with "could not
    // open the source Project" because the header link lost data-testid="project-folder-icon".
    const link = sourceLink(markup);
    box.textContent = '';
    link.addEventListener('click', event => { event.preventDefault(); dom.reconfigure({ url: projectUrl }); box.replaceWith(box.cloneNode(true)); });
    expect(await api.enterProject(entry)).toBe(true);
  });

  it('enters through the current Project chrome link when it is no longer inside header or banner', async () => {
    // Measured 2026-10-04: the native Project-home link is still exact and same-origin, but
    // ChatGPT moved it out of both <header> and [role="banner"]. Restricting discovery to those
    // two old shells leaves zero candidates and Compact & resume fails before Send.
    dom.reconfigure({ url: `https://chatgpt.com/c/${entry.sourceConversationId}` });
    const chrome = document.createElement('div');
    chrome.innerHTML = `<a href="/g/${entry.id}/project" data-discover="true"><span>Homelab</span></a>`;
    document.body.prepend(chrome);
    const link = chrome.querySelector('a')!;
    box.textContent = '';
    const clicks = vi.fn((event: Event) => {
      event.preventDefault();
      dom.reconfigure({ url: projectUrl });
      box.replaceWith(box.cloneNode(true));
    });
    link.addEventListener('click', clicks);
    const entered = api.enterProject(entry);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await entered).toBe(true);
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it('never uses an exact Project-home link rendered only inside a conversation turn', async () => {
    dom.reconfigure({ url: `https://chatgpt.com/c/${entry.sourceConversationId}` });
    user('Earlier turn');
    const turn = document.querySelector('section[data-testid^="conversation-turn"]')!;
    const transcriptLink = document.createElement('a');
    transcriptLink.href = `/g/${entry.id}/project`;
    transcriptLink.textContent = 'Project link quoted in chat';
    turn.querySelector('[data-message-author-role="user"]')!.append(transcriptLink);
    const transcriptClicks = vi.fn((event: Event) => event.preventDefault());
    transcriptLink.addEventListener('click', transcriptClicks);
    const entered = api.enterProject(entry);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(transcriptClicks).not.toHaveBeenCalled();
    expect(await entered).toBe(false);
  });

  it('accepts the Project home when ChatGPT keeps the same editor element', async () => {
    // Measured 2026-10-01: from a Project chat, the header link leads to the Project home in
    // the same editor element. Waiting for a new editor failed every Compact & resume there.
    const link = sourceLink(`<a href="/g/${entry.id}/project"><span>Homelab</span></a>`);
    box.textContent = '';
    user('Earlier turn');
    const turn = document.querySelector('section[data-testid^="conversation-turn"]')!;
    const kept = box;
    link.addEventListener('click', event => {
      event.preventDefault();
      dom.reconfigure({ url: `https://chatgpt.com/g/${entry.id}/project` });
      dom.window.setTimeout(() => turn.remove(), 300);
    });
    const entered = api.enterProject(entry);
    await vi.advanceTimersByTimeAsync(200);
    // Still the source's turns on screen: not entered yet.
    let settled = false; void entered.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(await entered).toBe(true);
    expect(document.getElementById('prompt-textarea')).toBe(kept);
  });

  it('enters while turns of an earlier page stay mounted but undisplayed', async () => {
    // Measured 2026-10-01: the app's tab keeps its redirect steps as hidden pages, turns included.
    const link = sourceLink(`<a href="/g/${entry.id}/project"><span>Homelab</span></a>`);
    box.textContent = '';
    user('Earlier turn');
    const turn = document.querySelector('section[data-testid^="conversation-turn"]')!;
    link.addEventListener('click', event => {
      event.preventDefault();
      dom.reconfigure({ url: `https://chatgpt.com/g/${entry.id}/project` });
      const kept = document.createElement('div');
      kept.setAttribute('data-app-shell-page-surface', 'true'); kept.style.display = 'none';
      turn.replaceWith(kept); kept.append(turn);
    });
    expect(await api.enterProject(entry)).toBe(true);
    expect(turn.isConnected).toBe(true);
  });

  it('ignores the header of an earlier page ChatGPT keeps undisplayed', async () => {
    // Measured 2026-10-01: a replacement tab's header held the Project link twice, one on a kept,
    // undisplayed page. Counting both refused the only real link and the resume failed.
    const link = sourceLink(`<div data-app-shell-page-surface="true" style="display:none"><a href="/g/${entry.id}/project"><span>Homelab</span></a></div><a href="/g/${entry.id}/project"><span>Homelab</span></a>`);
    const shown = document.querySelectorAll('header a')[1]!;
    box.textContent = '';
    const clicks = vi.fn((event: Event) => { event.preventDefault(); dom.reconfigure({ url: `https://chatgpt.com/g/${entry.id}/project` }); });
    shown.addEventListener('click', clicks);
    expect(await api.enterProject(entry)).toBe(true);
    expect(clicks).toHaveBeenCalledTimes(1);
    void link;
  });

  it('refuses two header links to the same Project instead of guessing', async () => {
    const link = sourceLink(`<a href="/g/${entry.id}/project"><span>A</span></a><a href="/g/${entry.id}/project"><span>B</span></a>`);
    box.textContent = '';
    const clicks = vi.fn((event: Event) => event.preventDefault());
    document.querySelectorAll('header a').forEach(node => node.addEventListener('click', clicks));
    const failure = vi.fn();
    const entered = api.enterProject(entry, undefined, failure);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await entered).toBe(false);
    expect(failure).toHaveBeenCalledWith('source-ready-timeout:last=candidate-count-2');
    expect(clicks).not.toHaveBeenCalled();
    void link;
  });

  it('gives the native transition its own deadline after source loading', async () => {
    const link = sourceLink();
    box.textContent = '';
    box.remove();
    let clicks = 0;
    link.addEventListener('click', event => {
      event.preventDefault(); clicks++;
      dom.window.setTimeout(() => {
        dom.reconfigure({ url: projectUrl });
        box.replaceWith(box.cloneNode(true));
      }, 2_000);
    });
    const entered = api.enterProject(entry);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(clicks).toBe(0);
    document.querySelector('form')!.prepend(box);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await entered).toBe(true);
    expect(clicks).toBe(1);
  });

  it('lets a large source chat take longer than the transition deadline to load (#212)', async () => {
    // The published reproduction: a source ready at 13 s failed against the old shared 12 s.
    const link = sourceLink();
    box.textContent = '';
    box.remove();
    let clicks = 0;
    link.addEventListener('click', event => {
      event.preventDefault(); clicks++;
      dom.window.setTimeout(() => { dom.reconfigure({ url: projectUrl }); box.replaceWith(box.cloneNode(true)); }, 2_000);
    });
    const entered = api.enterProject(entry);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(clicks).toBe(0);
    document.querySelector('form')!.prepend(box);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await entered).toBe(true);
    expect(clicks).toBe(1);
  });

  it('still gives up on a native transition that does not arrive within its own deadline', async () => {
    const link = sourceLink();
    let clicks = 0;
    link.addEventListener('click', event => { event.preventDefault(); clicks++; });
    box.textContent = '';
    const failure = vi.fn();
    const entered = api.enterProject(entry, undefined, failure);
    await vi.advanceTimersByTimeAsync(12_500);
    expect(clicks).toBe(1);
    expect(await entered).toBe(false);
    expect(failure).toHaveBeenCalledWith('transition-timeout:last=source-route');
  });

  it('clicks again when ChatGPT rewrites the source route under the first click', async () => {
    // Measured 2026-10-10: a replacement tab opens /c/<id>; ChatGPT rewrites it to /g/<id>/c/<chat>
    // and then to /g/<id>-<name>/c/<chat>. A click between the two was taken by the router and
    // dropped by the second rewrite, so the entry timed out on the source chat (8 of 14 attempts).
    const link = sourceLink(`<a href="/g/${entry.id}/project"><span>Homelab</span></a>`);
    box.textContent = '';
    let clicks = 0;
    link.addEventListener('click', event => {
      event.preventDefault(); clicks++;
      if (clicks === 1) {
        // The router's own rewrite takes this click away.
        dom.window.setTimeout(() => dom.reconfigure({ url: `https://chatgpt.com/g/${entry.id}-homelab/c/${entry.sourceConversationId}` }), 200);
        return;
      }
      dom.reconfigure({ url: projectUrl });
    });
    const entered = api.enterProject(entry);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await entered).toBe(true);
    expect(clicks).toBe(2);
  });

  it('stops clicking after two rewrites and still gives up within the transition deadline', async () => {
    const link = sourceLink(`<a href="/g/${entry.id}/project"><span>Homelab</span></a>`);
    box.textContent = '';
    let clicks = 0;
    link.addEventListener('click', event => {
      event.preventDefault(); clicks++;
      dom.window.setTimeout(() => dom.reconfigure({ url: `https://chatgpt.com/g/${entry.id}-v${clicks}/c/${entry.sourceConversationId}` }), 100);
    });
    const failure = vi.fn();
    const entered = api.enterProject(entry, undefined, failure);
    await vi.advanceTimersByTimeAsync(12_500);
    expect(await entered).toBe(false);
    expect(clicks).toBe(3);
    expect(failure).toHaveBeenCalledWith(expect.stringMatching(/^transition-timeout:last=source-route/));
  });

  it('reports a Project route whose editor never becomes ready after the one click', async () => {
    const link = sourceLink();
    box.textContent = '';
    link.addEventListener('click', event => {
      event.preventDefault();
      dom.reconfigure({ url: projectUrl });
      box.remove();
    });
    const failure = vi.fn();
    const entered = api.enterProject(entry, undefined, failure);
    await vi.advanceTimersByTimeAsync(12_500);
    expect(await entered).toBe(false);
    expect(failure).toHaveBeenCalledWith('transition-timeout:last=composer-not-ready');
  });

  it('reports visible source turns as the last observation when the Project transition times out', async () => {
    const link = sourceLink();
    box.textContent = '';
    user('Earlier turn');
    link.addEventListener('click', event => {
      event.preventDefault();
      dom.reconfigure({ url: projectUrl });
    });
    const failure = vi.fn();
    const entered = api.enterProject(entry, undefined, failure);
    await vi.advanceTimersByTimeAsync(12_500);
    expect(await entered).toBe(false);
    expect(failure).toHaveBeenCalledWith('transition-timeout:last=source-turns-remain');
  });

  it.each([
    ['missing', 'source-ready-timeout:last=source-not-ready'],
    ['draft', 'source-ready-timeout:last=source-not-ready'],
    ['cancelled', 'current-lost'],
    ['foreign-route', 'wrong-route-before-click']
  ])('never clicks an unready or retired source: %s', async (reason, expectedFailure) => {
    const link = sourceLink();
    box.textContent = reason === 'draft' ? 'Keep my draft' : '';
    box.remove();
    let current = true;
    const clicks = vi.fn((event: Event) => event.preventDefault());
    link.addEventListener('click', clicks);
    const failure = vi.fn();
    const entered = api.enterProject(entry, () => current, failure);
    if (reason === 'cancelled') current = false;
    if (reason === 'foreign-route') dom.reconfigure({ url: 'https://chatgpt.com/c/bbbbbbbb-1111-4222-8333-444444444444' });
    if (reason !== 'missing') document.querySelector('form')!.prepend(box);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await entered).toBe(false);
    expect(failure).toHaveBeenCalledWith(expectedFailure);
    expect(clicks).not.toHaveBeenCalled();
    if (reason === 'draft') expect(box.textContent).toBe('Keep my draft');
  });
});

describe('one native Send and bounded acceptance observation', () => {
  it.each([false, true])('retires only the unchanged accepted composer text (new draft: %s)', async edited => {
    document.execCommand = command => { if (command === 'delete') box.replaceChildren(); return true; };
    button.addEventListener('click', () => {
      dom.reconfigure({ url: 'https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' });
      user('Exact app prompt');
      if (edited) box.textContent = 'My next unsent draft';
    });
    expect(await api.send()).toBe(true);
    expect(box.textContent).toBe(edited ? 'My next unsent draft' : '');
  });
  it('says at once when ChatGPT has switched off every upload field', async () => {
    for (let i = 0; i < 4; i += 1) {
      const input = document.createElement('input'); input.type = 'file'; input.accept = i % 2 ? 'image/*' : ''; input.disabled = true;
      document.querySelector('form')!.append(input);
    }
    expect(await api.uploadImages([{ name: 'screen-1.webp', dataUrl: 'data:image/webp;base64,AAAA' }])).toBe(false);
    expect(api.uploadFailureReason()).toBe('uploads-unavailable');
  });
  it('recognizes the Stop control without a test id, only in the message box form and by its exact label', () => {
    button.removeAttribute('data-testid'); button.setAttribute('aria-label', 'Stop');
    expect(api.stopButton()).toBe(button);
    expect(api.generating()).toBe(true);
    expect(api.sendButton()).toBeNull();
    button.setAttribute('aria-label', 'Stop dictation');
    expect(api.generating()).toBe(false);
    button.setAttribute('aria-label', 'Stop');
    document.body.append(button);
    expect(api.generating()).toBe(false);
  });
  it.each(['Enviar', '送信', ''])('finds the message box, Send and Stop by icon in any language (%s)', label => {
    box.removeAttribute('id'); box.setAttribute('role', 'textbox');
    document.querySelector('[data-testid="composer-trailing-actions"]')!.removeAttribute('data-testid');
    button.removeAttribute('data-testid');
    const show = (type: 'submit' | 'button', d: string, extra = '') => {
      button.type = type; button.setAttribute('aria-label', label);
      button.innerHTML = `<svg viewBox="0 0 20 20"><path d="${d}"></path>${extra}</svg>`;
    };
    show('submit', 'M9.33467 16.6663V4.93978L1 1Z');
    expect(api.composer()).toBe(box);
    expect(api.sendButton()).toBe(button);
    expect(api.generating()).toBe(false);
    show('button', 'M4.5 5.75C4.5 5.05964 5 5 5 4.5Z');
    expect(api.stopButton()).toBe(button);
    expect(api.sendButton()).toBeNull();
    show('button', 'M9.33467 16.6663V4.93978L1 1Z');
    expect(api.sendButton()).toBeNull();
    show('button', 'M4.5 5.75C4.5 5.05964 5 5 5 4.5Z', '<path d="M1 1Z"></path>');
    expect(api.stopButton()).toBeNull();
  });
  it('does not take a Stop label for ChatGPT when the page has no message box', () => {
    box.remove();
    button.removeAttribute('data-testid'); button.setAttribute('aria-label', 'Stop');
    expect(api.generating()).toBe(false);
    expect(api.stopGeneration(() => true)).toBe(false);
  });
  it('recognizes the live Stop answering composer-submit control without treating Start Voice as Stop', () => {
    button.dataset.testid = 'composer-submit-button'; button.setAttribute('aria-label', 'Stop answering');
    const clicked = vi.fn(); button.addEventListener('click', clicked);
    expect(api.stopGeneration(() => true)).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
    button.setAttribute('aria-label', 'Start Voice');
    expect(api.stopGeneration(() => true)).toBe(false);
  });
  it.each(['Remove file:', 'Remove file 1:'])('recognizes %s attachment-only drafts before helper cleanup', (label) => {
    box.textContent = '';
    expect(api.hasComposerAttachments()).toBe(false);
    const tile = document.createElement('button'); tile.setAttribute('aria-label', `${label} user.webp`);
    document.querySelector('form')!.append(tile);
    expect(api.hasComposerAttachments()).toBe(true);
    tile.remove();
    const upload = document.createElement('span'); upload.setAttribute('data-inline-file-uploading', '');
    document.querySelector('form')!.append(upload);
    expect(api.hasComposerAttachments()).toBe(true);
  });
  it('stops only a visible enabled native control while exact ownership remains current', () => {
    button.dataset.testid = 'stop-button';
    const clicks = vi.fn(); button.addEventListener('click', clicks);
    expect(api.stopGeneration(() => false)).toBe(false);
    button.disabled = true;
    expect(api.stopGeneration(() => true)).toBe(false);
    button.disabled = false; button.hidden = true;
    expect(api.stopGeneration(() => true)).toBe(false);
    button.hidden = false;
    let checks = 0;
    expect(api.stopGeneration(() => ++checks === 1)).toBe(false);
    expect(clicks).not.toHaveBeenCalled();
    expect(api.stopGeneration(() => true)).toBe(true);
    expect(clicks).toHaveBeenCalledTimes(1);
  });
  it('accepts a composer clear after the old 3-second deadline without sending twice', async () => {
    const clicks = vi.fn(() => dom.window.setTimeout(() => { box.textContent = ''; }, 3200));
    button.addEventListener('click', clicks);
    const result = api.send();
    let settled = false; void result.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(3100);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(101);
    expect(await result).toBe(true);
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it('times out once after 30 seconds and never clicks a Send that stays disabled', async () => {
    const clicks = vi.fn(); button.addEventListener('click', clicks);
    const result = api.send({ acceptanceTimeoutMs: Infinity });
    await vi.advanceTimersByTimeAsync(30000);
    expect(await result).toBe(false);
    expect(clicks).toHaveBeenCalledTimes(1);
    button.disabled = true;
    const disabled = api.send();
    await vi.advanceTimersByTimeAsync(30000);
    expect(await disabled).toBe(false);
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it('allows fresh conversation assignment only with a new exact user message', async () => {
    button.addEventListener('click', () => {
      dom.reconfigure({ url: 'https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' });
      user('Exact app prompt');
    });
    expect(await api.send()).toBe(true);
  });

  it('does not accept navigation to an unrelated conversation with an empty composer', async () => {
    button.addEventListener('click', () => {
      dom.reconfigure({ url: 'https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' });
      box.textContent = ''; user('An unrelated user message');
    });
    const result = api.send({ acceptanceTimeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toBe(false);
  });

  it('fails closed when target ownership is revoked before late acceptance', async () => {
    let current = true;
    const clicks = vi.fn(); button.addEventListener('click', clicks);
    const result = api.send({ stillCurrent: () => current });
    current = false; box.textContent = '';
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toBe(false);
    expect(clicks).toHaveBeenCalledTimes(1);
  });

  it('does not retarget an existing conversation even when the new page contains matching text', async () => {
    dom.reconfigure({ url: 'https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' });
    button.addEventListener('click', () => {
      dom.reconfigure({ url: 'https://chatgpt.com/c/bbbbbbbb-cccc-dddd-eeee-ffffffffffff' });
      user('Exact app prompt');
    });
    expect(await api.send()).toBe(false);
  });

  it('does not confuse missing word boundaries with exact submitted text', async () => {
    box.textContent = 'a b';
    button.addEventListener('click', () => user('ab'));
    const result = api.send({ acceptanceTimeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toBe(false);
  });

  it('preserves adjacent rich-editor paragraphs when matching the submitted message', async () => {
    box.innerHTML = '<p>first line</p><p>second line</p>';
    button.addEventListener('click', () => user('first line\nsecond line'));
    expect(await api.send()).toBe(true);
  });

  it('does not mistake a remounted historical message for the newly submitted prompt', async () => {
    user('Exact app prompt');
    button.addEventListener('click', () => {
      document.querySelector('section')!.remove();
      user('Exact app prompt');
    });
    const result = api.send({ acceptanceTimeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toBe(false);
  });
});

describe('composer-owned controls and Send readiness', () => {
  it.each(['allowed', 'revoked', 'replaced', 'deadline'])('authorizes only a ready Send and rechecks after authorization (%s)', async state => {
    button.disabled = true;
    let release!: (allowed: boolean) => void;
    const authorize = vi.fn(() => new Promise<boolean>(resolve => { release = resolve; }));
    const clicks = vi.fn(() => { box.textContent = ''; });
    button.addEventListener('click', clicks);
    const sending = api.send({ beforeSend: authorize, acceptanceTimeoutMs: 2000 });
    await vi.advanceTimersByTimeAsync(500);
    expect(authorize).not.toHaveBeenCalled();
    button.disabled = false;
    await vi.advanceTimersByTimeAsync(1);
    expect(authorize).toHaveBeenCalledTimes(1);
    button.setAttribute('aria-label', 'Send prompt');
    if (state === 'replaced') button.replaceWith(button.cloneNode(true));
    if (state === 'deadline') await vi.advanceTimersByTimeAsync(2000);
    release(state !== 'revoked');
    await vi.advanceTimersByTimeAsync(2000);
    expect(await sending).toBe(state === 'allowed');
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(clicks).toHaveBeenCalledTimes(state === 'allowed' ? 1 : 0);
  });

  it.each(['disabled', 'aria-disabled', 'unmounted'])('waits for the same draft and its %s Send control without synthetic Enter', async state => {
    const trailing = button.parentElement!;
    if (state === 'disabled') button.disabled = true;
    if (state === 'aria-disabled') button.setAttribute('aria-disabled', 'true');
    if (state === 'unmounted') button.remove();
    const clicks = vi.fn(() => { box.textContent = ''; });
    const keys = vi.fn();
    button.addEventListener('click', clicks); box.addEventListener('keydown', keys);
    const result = api.send({ acceptanceTimeoutMs: 2000 });
    let settled = false; void result.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(900);
    expect(settled).toBe(false);
    expect(clicks).not.toHaveBeenCalled();
    expect(keys).not.toHaveBeenCalled();
    button.disabled = false; button.removeAttribute('aria-disabled'); trailing.append(button);
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toBe(true);
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(keys).not.toHaveBeenCalled();
  });

  it.each(['draft', 'editor', 'route', 'authority', 'other-generation'])('revokes a waiting Send when its %s changes', async reason => {
    button.remove();
    const keys = vi.fn(); box.addEventListener('keydown', keys);
    const clicks = vi.fn(); button.addEventListener('click', clicks);
    let current = true;
    const result = api.send({ acceptanceTimeoutMs: 2000, stillCurrent: () => current });
    await vi.advanceTimersByTimeAsync(50);
    if (reason === 'draft') box.textContent = 'A newer user draft';
    if (reason === 'editor') box.replaceWith(box.cloneNode(true));
    if (reason === 'route') dom.reconfigure({ url: 'https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' });
    if (reason === 'authority') current = false;
    if (reason === 'other-generation') {
      const stop = document.createElement('button'); stop.dataset.testid = 'stop-button';
      document.querySelector('form')!.append(stop);
    }
    document.querySelector('form')!.append(button);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toBe(false);
    expect(clicks).not.toHaveBeenCalled();
    expect(keys).not.toHaveBeenCalled();
  });

  it.each(['hidden', 'inert', 'transcript', 'other-form'])('does not let a %s Stop control block this composer', async place => {
    const stale = document.createElement('button'); stale.dataset.testid = 'stop-button';
    const host = document.createElement(place === 'other-form' ? 'form' : 'section');
    if (place === 'hidden') host.hidden = true;
    if (place === 'inert') host.setAttribute('inert', '');
    if (place === 'transcript') host.dataset.testid = 'conversation-turn-100';
    host.append(stale);
    if (place === 'hidden' || place === 'inert') document.querySelector('form')!.prepend(host);
    else document.body.prepend(host);
    expect(api.generating()).toBe(false);
    button.addEventListener('click', () => { box.textContent = ''; });
    expect(await api.send()).toBe(true);
  });

  it('uses only the visible Send in the current form and never a quoted or hidden control', async () => {
    const stale = button.cloneNode(true) as HTMLButtonElement;
    stale.hidden = true; button.parentElement!.prepend(stale);
    const quote = document.createElement('section'); quote.dataset.testid = 'conversation-turn-100';
    const quotedSend = button.cloneNode(true); quote.append(quotedSend); document.body.prepend(quote);
    const wrong = vi.fn(); stale.addEventListener('click', wrong); quotedSend.addEventListener('click', wrong);
    const clicks = vi.fn(() => { box.textContent = ''; }); button.addEventListener('click', clicks);
    expect(api.sendButton()).toBe(button);
    expect(await api.send()).toBe(true);
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(wrong).not.toHaveBeenCalled();
  });

  it('does not guess between two visible Send controls while the composer is remounting', async () => {
    const duplicate = button.cloneNode(true) as HTMLButtonElement;
    button.parentElement!.append(duplicate);
    const wrong = vi.fn(); duplicate.addEventListener('click', wrong);
    const clicks = vi.fn(() => { box.textContent = ''; }); button.addEventListener('click', clicks);
    expect(api.sendButton()).toBeNull();
    const result = api.send({ acceptanceTimeoutMs: 2000 });
    expect(clicks).not.toHaveBeenCalled();
    duplicate.remove(); await vi.advanceTimersByTimeAsync(0);
    expect(await result).toBe(true);
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(wrong).not.toHaveBeenCalled();
  });
});

function upload() {
  const input = document.createElement('input');
  input.id = 'upload-photos'; input.type = 'file'; input.accept = 'image/*';
  Object.defineProperty(input, 'files', { writable: true, value: [] });
  document.querySelector('form')!.append(input);
  class Transfer {
    files: File[] = [];
    items = { add: (file: File) => { this.files.push(file); } };
  }
  Object.defineProperty(dom.window, 'DataTransfer', { value: Transfer });
  return input;
}
describe('native image readiness', () => {
  it.each(['wrong filename', 'multiple actions', 'outside attachments'])('rejects a shell attachment lookalike: %s', variant => {
    const holder = document.createElement('div'); holder.setAttribute('data-composer-attachments', '');
    holder.innerHTML = '<div role="button" aria-label="app.webp"><img alt="app.webp"><button aria-label="Remover app.webp"></button></div>';
    if (variant === 'wrong filename') holder.querySelector('img')!.alt = 'other.webp';
    if (variant === 'multiple actions') holder.firstElementChild!.append(document.createElement('button'));
    if (variant === 'outside attachments') holder.removeAttribute('data-composer-attachments');
    document.querySelector('form')!.append(holder);
    expect(api.hasComposerAttachments()).toBe(false);
  });
  it.each(['same stem', 'timestamped stem', 'wrong stem', 'wrong dimensions', 'extra attachment'])(
    'checks a PNG renamed to WebP in the sibling-control composer: %s', async variant => {
      const input = upload(); input.accept = '';
      const stem = '{F60D7F3F-DD2F-4643-A730-A41275DD1252}';
      const file = new dom.window.File(['png fixture'], stem + '.png', { type: 'image/png' });
      const header = new dom.window.ArrayBuffer(24);
      const view = new dom.window.DataView(header);
      view.setUint32(0, 0x89504e47);
      view.setUint32(4, 0x0d0a1a0a);
      view.setUint32(8, 13);
      view.setUint32(12, 0x49484452);
      view.setUint32(16, 40);
      view.setUint32(20, 30);
      Object.defineProperty(file, 'arrayBuffer', { value: () => Promise.resolve(header) });
      Object.defineProperty(file, 'slice', { value: () => file });
      const draft = api.captureComposerDraft('Exact app prompt');
      input.addEventListener('change', () => {
        const area = document.createElement('div'); area.setAttribute('data-composer-attachments', '');
        const tile = (name: string) => {
          const row = document.createElement('div');
          row.innerHTML = `<button aria-label="${name}"><img alt="${name}" src="data:image/webp;base64,YQ=="></button><div><button aria-label="Remove ${name}"></button></div>`;
          Object.defineProperties(row.querySelector('img')!, {
            complete: { value: true }, naturalWidth: { value: variant === 'wrong dimensions' ? 41 : 40 },
            naturalHeight: { value: 30 }
          });
          return row;
        };
        const previewStem = variant === 'wrong stem' ? 'unrelated' : variant === 'timestamped stem' ? stem + '(20261221-011514)' : stem;
        area.append(tile(previewStem + '.webp'));
        if (variant === 'extra attachment') area.append(tile('unrelated.webp'));
        document.querySelector('form')!.append(area);
      });
      const ready = api.uploadImages([], () => true, draft, [file]);
      expect(api.hasComposerAttachments()).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      const accepted = variant === 'same stem' || variant === 'timestamped stem';
      expect(await ready, api.uploadFailureReason() || undefined).toBe(accepted);
      expect(draft.current()).toBe(accepted);
      draft.dispose();
    });
  it('recognizes the shell image tile by filename and its unique localized remove action', async () => {
    const input = upload(); input.id = '_r_image_';
    const draft = api.captureComposerDraft('Exact app prompt');
    document.execCommand = command => { if (command === 'delete') box.replaceChildren(); return true; };
    input.addEventListener('change', () => {
      const holder = document.createElement('div'); holder.setAttribute('data-composer-attachments', '');
      holder.innerHTML = '<div role="button" aria-label="app.webp"><img alt="app.webp"><button aria-label="Remover app.webp"></button></div>';
      holder.querySelector('button')!.addEventListener('click', () => holder.remove());
      document.querySelector('form')!.append(holder);
    });
    expect(await api.uploadImages([{ name: 'app.webp', dataUrl: 'data:image/webp;base64,YQ==' }], () => true, draft)).toBe(true);
    expect(api.hasComposerAttachments()).toBe(true);
    expect(await draft.clear()).toBe(true);
    expect(api.hasComposerAttachments()).toBe(false); draft.dispose();
  });
  it.each([false, true])('uses the current composer upload kind with dynamic ids (files=%s)', async files => {
    const input = upload(); input.id = '_r_photo_';
    if (files) { input.id = '_r_file_'; input.accept = ''; }
    const media = document.createElement('input'); media.type = 'file'; media.accept = 'image/*,video/*';
    input.after(media);
    const foreign = input.cloneNode() as HTMLInputElement; foreign.id = 'upload-photos';
    document.body.prepend(foreign);
    const wrong = vi.fn(); foreign.addEventListener('change', wrong); media.addEventListener('change', wrong);
    input.addEventListener('change', () => {
      const tile = document.createElement('button'); tile.setAttribute('aria-label', 'Remove file: app.webp');
      document.querySelector('form')!.append(tile);
    });
    const image = { name: 'app.webp', dataUrl: 'data:image/webp;base64,YQ==' };
    const originals = files ? [new dom.window.File(['bytes'], image.name, { type: 'image/webp' })] : [];
    expect(await api.uploadImages(files ? [] : [image], () => true, undefined, originals)).toBe(true);
    expect(wrong).not.toHaveBeenCalled();
  });
  it.each([[false, 'Fotos anhängen'], [true, 'Dateien anhängen'], [false, 'second photo field']] as const)(
    'chooses among the camera, media, photo and file fields (files=%s, %s)', async (files, label) => {
      const photos = upload(); photos.multiple = true;
      const field = (accept: string, multiple: boolean) => {
        const input = document.createElement('input');
        input.type = 'file'; input.accept = accept; input.multiple = multiple;
        Object.defineProperty(input, 'files', { writable: true, value: [] });
        return input;
      };
      const camera = field('image/*', false); camera.setAttribute('capture', 'environment');
      const media = field('image/*,video/*', true), any = field('', true);
      photos.before(camera, media); photos.after(any);
      const wanted = files ? any : photos;
      wanted.setAttribute('aria-label', label);
      const changed: HTMLInputElement[] = [];
      for (const input of [camera, media, photos, any]) input.addEventListener('change', () => {
        changed.push(input);
        const tile = document.createElement('button'); tile.setAttribute('aria-label', 'Remove file: app.webp');
        document.querySelector('form')!.append(tile);
      });
      const image = { name: 'app.webp', dataUrl: 'data:image/webp;base64,YQ==' };
      const originals = files ? [new dom.window.File(['bytes'], image.name, { type: 'image/webp' })] : [];
      const ambiguous = label === 'second photo field';
      if (ambiguous) photos.after(field('image/*', true));
      expect(await api.uploadImages(files ? [] : [image], () => true, undefined, originals)).toBe(!ambiguous);
      expect(changed).toEqual(ambiguous ? [] : [wanted]);
    });
  it.each(['same text', 'edited text', 'after sending'])('clears unsent text only from an unchanged replacement message box: %s', async variant => {
    document.execCommand = command => { if (command === 'delete') document.getElementById('prompt-textarea')!.textContent = ''; return true; };
    const draft = api.captureComposerDraft('Exact app prompt');
    const next = box.cloneNode(true) as HTMLElement;
    if (variant === 'edited text') next.textContent += ' and mine';
    box.replaceWith(next);
    const cleared = variant === 'same text';
    expect(await draft.clear(variant !== 'after sending')).toBe(cleared);
    expect(next.textContent === '').toBe(cleared);
    draft.dispose();
  });
  it.each(['duplicate', 'disabled', 'foreign'])('does not dispatch an upload with %s native ownership', async reason => {
    const input = upload(); const changed = vi.fn(); input.addEventListener('change', changed);
    if (reason === 'duplicate') input.after(input.cloneNode());
    if (reason === 'disabled') input.disabled = true;
    if (reason === 'foreign') document.body.append(input);
    expect(await api.uploadImages([{ name: 'app.webp', dataUrl: 'data:image/webp;base64,YQ==' }])).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });
  it.each(['rename', 'replacement', 'extra file', 'cancel'])('retains exact image upload nodes across %s while processing', async change => {
    const input = upload();
    const tile = document.createElement('button');
    tile.setAttribute('aria-label', 'Remove file 1: app.webp');
    let current = true;
    input.addEventListener('change', () => {
      document.querySelector('form')!.append(tile);
      button.setAttribute('aria-disabled', 'true');
    });
    const uploaded = api.uploadImages([{ name: 'app.webp', dataUrl: 'data:image/webp;base64,YQ==' }], () => current);
    await vi.advanceTimersByTimeAsync(0);
    if (change === 'rename') tile.setAttribute('aria-label', 'Remove file 1: app(1).webp');
    if (change === 'replacement') tile.replaceWith(tile.cloneNode(true));
    if (change === 'extra file') tile.after(tile.cloneNode(true));
    if (change === 'cancel') current = false;
    button.setAttribute('aria-disabled', 'false');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60000);
    expect(await uploaded).toBe(change === 'rename');
  });
  it('waits for ARIA-only Send readiness after an attachment tile appears', async () => {
    const input = upload();
    input.addEventListener('change', () => {
      const tile = document.createElement('button');
      tile.setAttribute('aria-label', 'Remove file 1: app.webp');
      document.querySelector('form')!.append(tile);
      button.setAttribute('aria-disabled', 'true');
    });
    const uploaded = api.uploadImages([{ name: 'app.webp', dataUrl: 'data:image/webp;base64,YQ==' }]);
    let ready = false; void uploaded.then(value => { ready = value; });
    await vi.advanceTimersByTimeAsync(0);
    expect(button.disabled).toBe(false);
    expect(ready).toBe(false);
    button.setAttribute('aria-disabled', 'false');
    await vi.advanceTimersByTimeAsync(0);
    expect(await uploaded).toBe(true);
  });
  it('uploads original Markdown bytes and recognizes localized native file actions without duplicate tiles', async () => {
    const input = upload(); input.id = 'upload-files'; input.accept = '';
    const draft = api.captureComposerDraft('Exact app prompt');
    document.execCommand = command => { if (command === 'delete') box.replaceChildren(); return true; };
    input.addEventListener('change', () => {
      const tile = document.createElement('div'); tile.setAttribute('role', 'group'); tile.setAttribute('aria-label', 'Notes.md');
      tile.innerHTML = '<div data-default-action="true"><button aria-label="Notes.md"></button></div><button aria-label="Remove file 1: Notes.md"></button>';
      tile.lastElementChild!.addEventListener('click', () => tile.remove());
      document.querySelector('form')!.append(tile);
    });
    const file = new dom.window.File(['# exact markdown'], 'Notes.md', { type: 'text/markdown' });
    expect(await api.uploadImages([], () => true, draft, [file])).toBe(true);
    expect(input.files?.[0]).toBe(file);
    expect(api.hasComposerAttachments()).toBe(true);
    expect(await draft.clear()).toBe(true);
    expect(api.hasComposerAttachments()).toBe(false); draft.dispose();
  });
  it('does not hold a small app attachment claim for ten minutes when ChatGPT never confirms its tile', async () => {
    upload().accept = '';
    const file = new dom.window.File(['small screenshot'], 'screenshot.png', { type: 'image/png' });
    const uploaded = api.uploadImages([], () => true, undefined, [file]);
    let settled = false; void uploaded.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await uploaded).toBe(false);
    expect(api.uploadFailureReason()).toContain('timeout requested=1');
  });
  it('withdraws only the exact prepared app text and ready attachment nodes before Send', async () => {
    const input = upload();
    document.execCommand = command => { if (command === 'delete') box.replaceChildren(); return true; };
    const draft = api.captureComposerDraft('Exact app prompt');
    const tile = document.createElement('button'); tile.type = 'button'; tile.setAttribute('aria-label', 'Remove file 1: app.webp');
    tile.addEventListener('click', () => tile.remove());
    input.addEventListener('change', () => document.querySelector('form')!.append(tile));
    expect(await api.uploadImages([{ name: 'app.webp', dataUrl: 'data:image/webp;base64,YQ==' }], () => true, draft)).toBe(true);
    expect(await draft.clear()).toBe(true);
    expect(tile.isConnected).toBe(false); expect(box.textContent).toBe(''); draft.dispose();
  });
  it.each(['edited text', 'extra attachment', 'replacement attachment', 'navigation'])('preserves the entire draft after %s breaks exact ownership', async reason => {
    const input = upload();
    document.execCommand = command => { if (command === 'delete') box.replaceChildren(); return true; };
    let current = true;
    const draft = api.captureComposerDraft('Exact app prompt', () => current);
    const tile = document.createElement('button'); tile.type = 'button'; tile.setAttribute('aria-label', 'Remove file 1: app.webp');
    const removed = vi.fn(); tile.addEventListener('click', removed);
    input.addEventListener('change', () => document.querySelector('form')!.append(tile));
    expect(await api.uploadImages([{ name: 'app.webp', dataUrl: 'data:image/webp;base64,YQ==' }], () => current, draft)).toBe(true);
    if (reason === 'edited text') box.textContent += ' user change';
    if (reason === 'extra attachment') tile.after(tile.cloneNode(true));
    if (reason === 'replacement attachment') tile.replaceWith(tile.cloneNode(true));
    if (reason === 'navigation') current = false;
    expect(await draft.clear()).toBe(false);
    expect(removed).not.toHaveBeenCalled(); expect(box.textContent).not.toBe(''); draft.dispose();
  });
  it.each(['Remove file:', 'Remove file 1:'])('waits for matching %s attachment and upload completion before Send', async (label) => {
    const input = upload();
    const tile = document.createElement('button'); tile.type = 'button';
    tile.setAttribute('aria-label', `${label} example.webp`); tile.setAttribute('aria-busy', 'true');
    input.addEventListener('change', () => document.querySelector('form')!.append(tile));
    const result = api.uploadImages([{ name: 'example.webp', dataUrl: 'data:image/webp;base64,YQ==' }]);
    let settled = false; void result.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    tile.removeAttribute('aria-busy');
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toBe(true);
  });

  it('rejects invalid attachments before changing the native file input', async () => {
    const input = upload(); const changed = vi.fn(); input.addEventListener('change', changed);
    expect(await api.uploadImages([{ name: 'bad.webp', dataUrl: 'data:image/png;base64,YQ==' }])).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });

  it('does not add app images to an existing attachment-only draft', async () => {
    const input = upload(); const changed = vi.fn(); input.addEventListener('change', changed);
    const tile = document.createElement('button'); tile.setAttribute('aria-label', 'Remove file: personal.webp');
    document.querySelector('form')!.append(tile);
    expect(await api.uploadImages([{ name: 'app.webp', dataUrl: 'data:image/webp;base64,YQ==' }])).toBe(false);
    expect(changed).not.toHaveBeenCalled();
    expect(tile.isConnected).toBe(true);
  });

  it('refuses extra attachments added while the requested upload is completing', async () => {
    const input = upload();
    input.addEventListener('change', () => {
      for (const name of ['app.webp', 'personal.webp']) {
        const tile = document.createElement('button'); tile.setAttribute('aria-label', `Remove file: ${name}`);
        document.querySelector('form')!.append(tile);
      }
    });
    expect(await api.uploadImages([{ name: 'app.webp', dataUrl: 'data:image/webp;base64,YQ==' }])).toBe(false);
    expect(document.querySelectorAll('[aria-label^="Remove file:"]')).toHaveLength(2);
  });

  it('requires distinct new tiles with exact filenames rather than substring matches', async () => {
    const input = upload();
    const form = document.querySelector('form')!;
    const old = document.createElement('button'); old.setAttribute('aria-label', 'Other action'); form.append(old);
    const tile = document.createElement('button'); tile.setAttribute('aria-label', 'Remove file: data.webp');
    input.addEventListener('change', () => form.append(tile));
    const result = api.uploadImages(Array.from({ length: 2 }, () => ({ name: 'a.webp', dataUrl: 'data:image/webp;base64,YQ==' })));
    let settled = false; void result.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    tile.setAttribute('aria-label', 'Remove file: a.webp');
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    const second = document.createElement('button'); second.setAttribute('aria-label', 'Remove file: a.webp'); form.append(second);
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toBe(true);
  });

  it('accepts an immediately renamed synthetic history image but still fences ordinary attachments', async () => {
    const input = upload();
    const form = document.querySelector('form')!;
    input.addEventListener('change', () => {
      const history = document.createElement('button');
      history.setAttribute('aria-label', 'Remove file: image.png');
      form.append(history);
    });
    expect(await api.uploadImages([{ name: 'earlier-image-1.webp', dataUrl: 'data:image/webp;base64,YQ==', history: true }])).toBe(true);

    document.querySelectorAll('button[aria-label]').forEach(node => node.remove());
    input.addEventListener('change', () => {
      const ordinary = document.createElement('button');
      ordinary.setAttribute('aria-label', 'Remove file: renamed.png');
      form.append(ordinary);
    }, { once: true });
    expect(await api.uploadImages([{ name: 'user.webp', dataUrl: 'data:image/webp;base64,YQ==' }])).toBe(false);
  });

  it('keeps a history-only upload confirmed when ChatGPT remounts its attachment tile', async () => {
    const input = upload();
    const form = document.querySelector('form')!;
    let first: HTMLButtonElement | null = null;
    input.addEventListener('change', () => {
      first = document.createElement('button');
      first.setAttribute('aria-label', 'Remove file: image.png');
      first.setAttribute('aria-busy', 'true');
      form.append(first);
    });
    const result = api.uploadImages([{ name: 'earlier-image-1.webp', dataUrl: 'data:image/webp;base64,YQ==', history: true }]);
    await vi.advanceTimersByTimeAsync(0);
    const replacement = document.createElement('button');
    replacement.setAttribute('aria-label', 'Remove file: image.png');
    first!.remove(); form.append(replacement);
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toBe(true);
  });
});


describe('provider limit notice', () => {
  // 2026-10-13: GPT-6's lost-stream notice was not recognised, so no interrupted-response reload ran.
  it.each(['This response couldn’t load', "This response couldn't load", 'Stream cache expired', 'Resume stream unavailable'])(
    'recognizes %s as a recoverable transport failure', notice => {
      const card = document.createElement('div'); card.setAttribute('role', 'alert'); card.textContent = notice;
      document.body.append(card);
      expect(api.errors()).toEqual([expect.objectContaining({ recoverable: true, text: notice })]);
    });
  it('does not take an alert that merely mentions a response that could not load for a failure', () => {
    const card = document.createElement('div'); card.setAttribute('role', 'alert');
    card.textContent = 'Why this response couldn’t load on Tuesday';
    document.body.append(card);
    expect(api.errors()).toEqual([]);
  });
  it('recognizes the free-plan chat-paused usage card as a blocking provider limit', () => {
    const card = document.createElement('section');
    card.innerHTML = '<h2>Chat paused until usage resets at 10:57 PM</h2><p>You\'ve reached the limit for chats that include files or images. Start a new text-only chat or upgrade to continue now.</p><button>New chat</button><button>Upgrade</button>';
    document.body.append(card);
    expect(api.errors()).toEqual([expect.objectContaining({
      blocking: true,
      recoverable: false,
      text: expect.stringContaining('Chat paused until usage resets at 10:57 PM')
    })]);
  });
  it('records and acknowledges the exact access notice once without accepting other dialogs', () => {
    const notice = document.createElement('div'); notice.setAttribute('role', 'dialog');
    notice.innerHTML = '<h2>Too many requests</h2><p>We have temporarily limited access to conversations to protect your data. Please wait a few minutes.</p><button>Got it</button>';
    document.body.append(notice);
    const click = vi.fn(); notice.querySelector('button')!.addEventListener('click', click);
    expect(api.errors()).toEqual([expect.objectContaining({ blocking: true, recoverable: false })]);
    expect(click).toHaveBeenCalledTimes(1);
    api.errors(); expect(click).toHaveBeenCalledTimes(1);
    const unrelated = notice.cloneNode(true) as HTMLElement;
    unrelated.querySelector('h2')!.textContent = 'Permission required';
    const accept = vi.fn(); unrelated.querySelector('button')!.addEventListener('click', accept);
    document.body.append(unrelated); api.errors(); expect(accept).not.toHaveBeenCalled();
    const hidden = notice.cloneNode(true) as HTMLElement; hidden.setAttribute('aria-hidden', 'true');
    hidden.querySelector('button')!.addEventListener('click', accept); document.body.append(hidden);
    api.errors(); expect(accept).not.toHaveBeenCalled();
  });
  it('recognizes only the visible provider access-limit dialog as a blocking nontransport error', () => {
    const notice = document.createElement('div');
    notice.innerHTML = '<h2>Too many requests</h2><p>We have temporarily limited access to conversations to protect your data. Please wait a few minutes.</p>';
    document.body.append(notice);
    expect(api.errors()).toEqual([]);
    notice.setAttribute('role', 'dialog');
    expect(api.errors()).toEqual([expect.objectContaining({ blocking: true, recoverable: false, text: expect.stringContaining('Too many requests') })]);
    notice.querySelector('p')!.setAttribute('role', 'alert');
    expect(api.errors()).toHaveLength(1);
    notice.setAttribute('aria-hidden', 'true'); expect(api.errors()).toEqual([]);
    notice.querySelector('p')!.removeAttribute('role');
    notice.removeAttribute('aria-hidden'); notice.querySelector('p')!.textContent = 'An article about rate limits';
    expect(api.errors()).toEqual([]);
  });
});

describe('rendered temporary-chat state independent of language', () => {
  function toggle(label: string, checked: boolean) {
    const control = document.createElement('button');
    control.setAttribute('aria-label', label);
    control.innerHTML = `<svg style="opacity:${checked ? 0 : 1}"><use href="/cdn/assets/sprites-shell-anyhash.svg#chat-temp"></use></svg><svg aria-hidden="true" style="opacity:${checked ? 1 : 0}"><use href="/cdn/assets/sprites-shell-anyhash.svg#chat-temp-checked"></use></svg>`;
    document.body.append(control);
    return control;
  }
  function currentToggle(label: string, active: boolean) {
    const control = document.createElement('button');
    control.setAttribute('aria-label', label);
    const paths = [
      'M16.8525 7.06128C17.1968 6.93341 17.5801 7.10859 17.708 7.45288Z',
      'M2.29199 7.45288C2.41986 7.10859 2.80317 6.93341 3.14746 7.06128Z',
      'M11.957 7.40698C12.1557 7.09821 12.5671 7.00824 12.8756 7.20697Z'
    ];
    if (active) paths.push('M9.99902 2.25171C11.8772 2.25171 13.6066 2.88171 14.9531 3.93042Z');
    control.innerHTML = `<svg viewBox="0 0 20 20">${paths.map(d => `<path d="${d}"></path>`).join('')}</svg>`;
    document.body.append(control);
    return control;
  }
  it.each(['beliebig', '任意', ''])('reads the current four-path active temporary-chat icon with arbitrary label %s (upstream #472)', label => {
    currentToggle(label, true);
    expect(api.temporaryChatReady()).toBe(true);
  });
  it('does not mistake the current three-path inactive temporary-chat icon for active mode', () => {
    currentToggle('Temporary chat', false);
    expect(api.temporaryChatReady()).toBe(false);
  });
  it('accepts the current Temporary Chat introduction wording', () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.innerHTML = '<h2>Temporary chat</h2><p>This chat won\'t appear in history.</p><button>Continue</button>';
    document.body.append(dialog);
    const clicked = vi.fn();
    dialog.querySelector('button')!.addEventListener('click', clicked);
    api.confirmTemporaryChatIntroduction();
    expect(clicked).toHaveBeenCalledOnce();
  });
  it.each(['Temporären Chat ausschalten', 'Temporary chat enabled', 'Turn off temporary chat', ''])('reads the checked glyph with arbitrary label %s', label => {
    toggle(label, true);
    expect(api.temporaryChatReady()).toBe(true);
  });
  function incognitoToggle(icon: string, label: string): HTMLButtonElement {
    const control = document.createElement('button');
    Object.defineProperty(control, 'getClientRects', { value: () => [{}] });
    control.setAttribute('aria-label', label);
    control.innerHTML = [16, 20].map(size => `<span${size === 16 ? ' style="display:none"' : ''}><svg viewBox="0 0 ${size} ${size}"><use href="/cdn/assets/icons-b0cfb79ad5c0e376.svg#${icon}-light-${size}"></use></svg></span>`).join('');
    document.body.append(control);
    return control;
  }
  it.each(['Turn off temporary chat', '任意', ''])('reads the filled incognito icon with arbitrary label %s', label => {
    incognitoToggle('codex-icon-incognito-fill', label);
    expect(api.temporaryChatReady()).toBe(true);
  });
  it('rejects a hidden filled incognito icon', () => {
    const control = incognitoToggle('codex-icon-incognito-fill', 'Turn off temporary chat');
    control.querySelectorAll('span').forEach(span => { span.style.display = 'none'; });
    expect(api.temporaryChatReady()).toBe(false);
  });
  it.each(['codex-icon-incognito', 'codex-icon-incognito-filled-off', 'codex-icon-chevron-down-lg'])('rejects the %s icon', icon => {
    incognitoToggle(icon, 'Turn off temporary chat');
    expect(api.temporaryChatReady()).toBe(false);
  });
  it('does not mistake a hidden checked glyph, English wording or URL intent for active mode', () => {
    dom.reconfigure({ url: 'https://chatgpt.com/?temporary-chat=true' });
    toggle('Turn off temporary chat', false);
    expect(api.temporaryChatReady()).toBe(false);
  });
  it('rejects a hidden toolbar or a glyph quoted in assistant content', () => {
    const control = toggle('arbitrary', true);
    control.hidden = true;
    expect(api.temporaryChatReady()).toBe(false);
    control.hidden = false;
    const authored = document.createElement('div'); authored.setAttribute('data-message-author-role', 'assistant');
    document.body.append(authored); authored.append(control);
    expect(api.temporaryChatReady()).toBe(false);
  });
});


describe('locale-independent provider composer evidence', () => {
  it.each([['en', 'Send', 'Stop response'], ['ar', 'إرسال', 'إيقاف الإجابة']])('uses provider Send and Stop identities in %s', (language, sendLabel, stopLabel) => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
    button.setAttribute('aria-label', sendLabel);
    button.textContent = sendLabel;
    expect(api.sendButton()).toBe(button);
    expect(api.generating()).toBe(false);
    button.dataset.testid = 'stop-button';
    button.id = 'composer-submit-button';
    button.setAttribute('aria-label', stopLabel);
    expect(api.sendButton()).toBeNull();
    expect(api.generating()).toBe(true);
    expect(api.stopGeneration(() => true)).toBe(true);
  });

  it.each([['en', 'Voice input'], ['ar', 'إملاء']])('anchors to the provider microphone glyph in %s', (language, label) => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
    button.removeAttribute('data-testid'); button.setAttribute('aria-label', label);
    button.id = 'composer-submit-button';
    button.innerHTML = '<svg><use href="#microphone-regular-24"></use></svg>';
    const trailing = button.parentElement!;
    // The observed grid area survives even when no test id names its action row.
    trailing.removeAttribute('data-testid'); trailing.className = '[grid-area:trailing]';
    expect(api.composerActions()).toEqual({ host: trailing, before: button });
    expect(api.sendButton()).toBeNull();
    expect(api.generating()).toBe(false);
    expect(api.stopGeneration(() => true)).toBe(false);
  });

  it('does not anchor to a microphone glyph in prose or an unrelated composer control', () => {
    button.parentElement!.removeAttribute('data-testid');
    button.removeAttribute('data-testid'); button.removeAttribute('aria-label');
    button.innerHTML = '<svg><use href="#microphone-regular-24"></use></svg>';
    const quote = document.createElement('section'); quote.setAttribute('data-testid', 'conversation-turn-1');
    quote.innerHTML = '<button><svg><use href="#microphone-regular-24"></use></svg></button>';
    document.body.prepend(quote);
    expect(api.composerActions()).toBeNull();
    expect(api.sendButton()).toBeNull();
    expect(api.generating()).toBe(false);
  });

  it.each(['image.webp', 'صورة.webp'])('recognizes the provider attachment group independently of translated removal labels (%s)', name => {
    const group = document.createElement('div'); group.setAttribute('role', 'group'); group.setAttribute('aria-label', name);
    group.innerHTML = '<div data-default-action="true"><button type="button">Open</button></div><button aria-label="Remove" type="button">×</button>';
    document.querySelector('form')!.append(group);
    expect(api.hasComposerAttachments()).toBe(true);
    group.querySelector('[data-default-action]')!.removeAttribute('data-default-action');
    expect(api.hasComposerAttachments()).toBe(false);
    group.firstElementChild!.setAttribute('data-default-action', 'true');
    group.append(group.lastElementChild!.cloneNode(true));
    expect(api.hasComposerAttachments()).toBe(false);
  });
});
