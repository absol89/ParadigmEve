/**
 * The desktop window's layout contract.
 *
 * The window has a preferred size and a fixed set of controls, so a control going missing
 * at that size or after a supported resize is a layout failure rather than a styling opinion. On the installed build
 * the session card's header held the title, a three-way view switcher and three buttons in
 * one flex row, and at the window's own default width "Compact & resume" — the primary
 * action of the whole app — was pushed entirely off the right edge. Not clipped: absent.
 *
 * jsdom does no layout, so this cannot measure pixels. What it can do is hold the
 * structural rules that made the overflow possible in the first place: the actions cluster
 * must not be allowed to shrink, the title must be the thing that yields, navigation must
 * not compete with actions for the same row, and nothing anywhere may scroll sideways.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, it } from 'vitest';
import { filterSettingsSections } from '../src/renderer/dom.js';

let document: Document;
let css = '';
let chatSource = '';
/** The chat-activity rule the list shares with the desktop pets. */
let activitySource = '';
let mainSource = '';
let browserPreferencesSource = '';
let transcriptionSource = '';
let sidebarResizeSource = '';

beforeAll(async () => {
  browserPreferencesSource = await fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'browser-preferences.ts'), 'utf8');
  transcriptionSource = await fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'transcription-settings.ts'), 'utf8');
  activitySource = await fs.readFile(path.join(process.cwd(), 'src', 'shared', 'session-activity.ts'), 'utf8');
  const [html, styles, chat, main, sidebarResize] = await Promise.all([
    fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'index.html'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'styles.css'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'chat.ts'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'main.ts'), 'utf8'),
    fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'sidebar-resize.ts'), 'utf8')
  ]);
  document = new JSDOM(html).window.document;
  css = styles;
  chatSource = chat;
  mainSource = main;
  sidebarResizeSource = sidebarResize;
});

it('searches whole settings sections without empty headings, orphaned controls or lost conditional visibility', () => {
  const view = document.querySelector<HTMLElement>('[data-view="settings"]')!;
  const sections = [...view.querySelectorAll<HTMLElement>('.settings-section-title')];
  const conditional = document.getElementById('goalModels')!;
  expect(conditional.hidden).toBe(true);
  filterSettingsSections(view, '  SESSION FINISH  ');
  expect(sections.filter(section => !section.hidden).map(section => section.textContent)).toEqual(['Keep the turn open']);
  for (const section of sections) expect((section.nextElementSibling as HTMLElement).hidden).toBe(section.hidden);
  expect(document.getElementById('finishAction')!.closest('.pane')!.hasAttribute('hidden')).toBe(false);
  expect(document.getElementById('goalKey')!.closest('.pane')!.hasAttribute('hidden')).toBe(true);
  filterSettingsSections(view, 'no-such-setting-123');
  expect(sections.every(section => section.hidden)).toBe(true);
  expect(document.getElementById('settingsSearchEmpty')!.hidden).toBe(false);
  filterSettingsSections(view, '');
  expect(sections.every(section => !section.hidden && !(section.nextElementSibling as HTMLElement).hidden)).toBe(true);
  expect(conditional.hidden).toBe(true);
  expect(document.getElementById('settingsSearchEmpty')!.hidden).toBe(true);
});

it('refreshes the open chat when the durable Plan projection changes', () => {
  expect(chatSource).toContain('api.onSessionChanged(scheduleReload);');
  expect(chatSource).toContain('api.onPlansChanged(scheduleReload);');
});

it('exposes Goal tool context as an opt-in setting wired into the existing form', () => {
  const toggle = document.getElementById('goalIncludeToolCalls') as HTMLInputElement;
  expect(toggle.type).toBe('checkbox');
  expect(toggle.checked).toBe(false);
  expect(toggle.closest('label')?.textContent).toContain('recorded tool arguments and results');
  expect(chatSource).toContain("includeToolCalls: $<HTMLInputElement>('goalIncludeToolCalls').checked");
  expect(chatSource).toContain("applyChatChecked($<HTMLInputElement>('goalIncludeToolCalls')");
});

it('keeps the context circle in the gear group rather than an auto-placed composer grid cell', () => {
  const group = document.getElementById('composerSettings')!.parentElement!;
  expect(group.classList.contains('composer-options')).toBe(true);
  expect(document.getElementById('contextMeter')!.parentElement).toBe(group);
  expect(document.getElementById('contextMeterInfo')!.parentElement?.id).toBe('contextMeter');
});

it('does not expose a periodic Astra continuation outside session_finish', () => {
  expect(document.getElementById('goalImpulseMinutes')).toBeNull();
  expect(chatSource).not.toContain("number('goalImpulseMinutes'");
});

/** The declarations of one selector, whitespace-normalised. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  return match ? match[1]!.replace(/\s+/g, ' ').trim() : '';
}

describe('the session card header', () => {
  it('indents rendered project tasks once and gives worker children their additional depth', () => {
    expect(rule('.project-group > .sess, .project-group > .worker-group, .project-show-more')).toContain('margin-left: 20px');
    expect(rule('.worker-group')).toContain('padding-left: 16px');
    expect(css).not.toContain('.project-group .session-row');
  });
  /**
   * A gear, and nothing that starts work. Compact & resume is pressed in the ChatGPT tab,
   * because the chat is what writes the brief — a button here would be a second way to
   * start the one thing that must happen exactly once.
   */
  it('keeps the title beside connection status and chat controls in the composer', () => {
    const header = document.querySelector('#chatTitle')!.closest('header')!;
    expect(header.contains(document.getElementById('live'))).toBe(true);
    expect(document.getElementById('sessionControls')!.closest('#composerSettings')).not.toBeNull();
    expect(header.querySelector('.session-controls')).toBeNull();
  });

  /**
   * Settings is not a view of the session the way the timeline and the compaction are;
   * it is app configuration reached from the session. It belongs on the gear.
   */
  it('reaches settings from the gear rather than from the view switcher', () => {
    const views = [...document.getElementById('chatView')!.querySelectorAll('[data-view]')].map(
      (button) => (button as HTMLElement).dataset.view
    );
    expect(views).toEqual(['timeline', 'compact']);
    // The view itself still exists — only its entry point moved.
    expect(document.querySelector('#chatBody > .view[data-view="settings"]')).not.toBeNull();
  });

  /**
   * The switcher is navigation, not an action. Sharing the row with three buttons is what
   * made the row wider than the window; giving it its own is what makes the fit provable
   * rather than a matter of how long the session title happens to be.
   */
  it('keeps legacy view navigation hidden outside the header', () => {
    const header = document.querySelector('#chatTitle')!.closest('header')!;
    const view = document.getElementById('chatView')!;
    expect(header.contains(view)).toBe(false);
    expect(view.hidden).toBe(true);
  });

  it('lets the title shrink and never the actions', () => {
    expect(rule('.acts')).toContain('flex: none');
    const title = rule('#chatTitle');
    expect(title).toContain('min-width: 0');
    expect(title).toContain('text-overflow: ellipsis');
    // The title is the first child of the header, which is what that selector relies on.
    expect(document.querySelector('#chatTitle')!.closest('header')!.firstElementChild!.id).toBe('chatTitle');
  });

  it('has a place to say what is happening without opening the Activity log', () => {
    const note = document.getElementById('chatState')!;
    expect(note.closest('.subhead')).not.toBeNull();
    expect(rule('.subhead-note')).toContain('text-overflow: ellipsis');
  });
});

/**
 * The session list is the one surface where rows are near-identical by construction: a
 * resume and its workers are all opened within a minute of each other. Which run a row
 * belongs to, and whether its tab ever opened, are carried by chips — so the chips are
 * the part that must survive a narrow row, and the counts are the part that yields.
 */
describe('a session row', () => {
  it('uses the measured desktop width while preserving saved widths, reset, and the narrow-screen fallback', () => {
    expect(rule('.app')).toContain('var(--sidebar-default, 188px)');
    expect(css).toContain('--sidebar-default: 205px');
    expect(sidebarResizeSource).toContain("localStorage.getItem(key)");
    expect(sidebarResizeSource).toContain("localStorage.setItem(key, String(preferred))");
    expect(sidebarResizeSource).toContain("if (preferred === null) localStorage.removeItem(key)");
    expect(sidebarResizeSource).toContain("handle.addEventListener('dblclick', () => { preferred = null; render(); save(); });");
  });

  it('keeps the quick chat row vertically aligned and gives the conversation list the reclaimed height', () => {
    expect(rule('.sidebar-brand')).toContain('padding: 0 8px 4px');
    expect(rule('.sidebar-new-chat-row')).toContain('margin-bottom: 2px');
    expect(rule('.sidebar-sessions')).toContain('margin-top: 0');
  });

  it('keeps Project readable and gives the narrow refresh glyph an accessible label', () => {
    const service = document.querySelector('.sidebar-service-label')!;
    const add = document.getElementById('addProject')!;
    const refresh = document.getElementById('chatRefresh')!;
    expect(service.textContent?.trim()).toBe('Chatgpt.com');
    expect(add.textContent?.trim()).toBe('Project');
    expect(add.getAttribute('title')).toBe('Add a project folder');
    expect(refresh.textContent?.trim()).toBe('');
    expect(refresh.getAttribute('title')).toBe('Refresh conversations');
    expect(refresh.getAttribute('aria-label')).toBe('Refresh conversations');
    expect(refresh.querySelector('use')?.getAttribute('href')).toBe('#i-refresh');
    expect(rule('.sidebar-sessions h2 .acts')).toContain('gap: 0');
    expect(rule('.sidebar-sessions h2 .btn')).toContain('gap: 6px');
    expect(rule('.sidebar-sessions h2 .btn')).toContain('padding: 4px 3px');
    expect(mainSource).toContain("chatVisible(workspace || name === 'settings')");
  });

  it('keeps the brand and static chat archive as purpose-bound sidebar/View actions', () => {
    const brand = document.getElementById('sidebarBrandLink') as HTMLButtonElement;
    const archive = document.getElementById('openStaticArchiveMenu') as HTMLButtonElement;
    expect(brand.tagName).toBe('BUTTON');
    expect(brand.dataset.link).toBe('https://github.com/absol89/ParadigmEve');
    expect(brand.textContent).toBe('ParadigmEve');
    expect(archive.closest('#viewMenu')).not.toBeNull();
    expect(archive.textContent?.trim()).toBeTruthy();
    expect(mainSource).toContain("await run(api.archiveOpenStatic())");
    expect(mainSource).toContain("void run(api.openLink(link.dataset.link))");
  });

  it('uses the same refresh symbol in the model picker', () => {
    const refresh = document.getElementById('refreshComposerModels')!;
    expect(refresh.querySelector('use')?.getAttribute('href')).toBe('#i-refresh');
    expect(refresh.getAttribute('title')).toBe('Reload ChatGPT models');
    expect(refresh.getAttribute('aria-label')).toBe('Reload ChatGPT models');
  });

  it('keeps status visible and lets the title truncate', () => {
    expect(rule('.sess-top')).toContain('display: flex');
    expect(rule('.session-status')).toContain('flex: none');
    const bits = rule('.sess-top b');
    expect(bits).toContain('min-width: 0');
    expect(bits).toContain('text-overflow: ellipsis');
  });

  it('never borrows live worker status from a different run that reused worker-1/worker-2', () => {
    // Worker ids are slot names and repeat every run. The conversation is the durable chat
    // identity, so both have to match before an old recorded session can show the current
    // swarm's `active` / `finished` badge. This pins the screenshot regression where several
    // old worker-2 rows all suddenly said `active` when one new worker-2 was active.
    expect(chatSource).toMatch(/entry\.id === origin\.agentId[\s\S]{0,220}entry\.conversationId === summary\.conversationId/);
  });

  it('does not call an idle prime active merely because it still owns the run', () => {
    expect(chatSource).toMatch(/else if \(agent && agent\.role !== 'prime'\)/);
    // Idle means idle: generic recording traffic cannot renew the exact tool clock.
    expect(activitySource).toMatch(/Math\.max\(summary\.lastAssistantFinalAt \?\? 0, summary\.lastTurnEndAt \?\? 0\)/);
    expect(activitySource).toMatch(/lastActivityAt > finishedAt/);
  });

  /**
   * A page that lost its answer stream has no open turn while the model behind it goes on
   * calling tools for minutes. Keying the badge on the open turn alone showed that chat - the
   * one a user most wants to see is still going - as idle.
   */
  it('uses session start and exact calls rather than reload-generated turn boundaries for visible activity', () => {
    expect(activitySource).toMatch(/Math\.max\(summary\.startedAt, summary\.lastToolCallAt \?\? 0\)/);
    expect(activitySource).toMatch(/return summary\.endedAt === null && !workerReportedFinish\(summary\) && recentChatActivity\(summary, now\)/);
    expect(chatSource).toMatch(/if \(workerReportedFinish\(summary\)\) return 'sleeping'/);
    expect(chatSource).toMatch(/if \(sessionWorking\(summary\)\) badges\.push\(AGENT_BADGE\.active\)/);
    expect(chatSource).toMatch(/scheduleToolActivityExpiry/);
  });

  it('lets a worker finish report override its still-recent finish tool call', () => {
    expect(chatSource).toMatch(/if \(agent\?\.state === 'sleeping'\) return 'sleeping'/);
    expect(chatSource).toMatch(/if \(agent\?\.state === 'finished' \|\| agent\?\.state === 'failed'\) return 'terminal'/);
    expect(chatSource).toMatch(/else if \(lifecycle === 'sleeping'\) badges\.push\(AGENT_BADGE\.sleeping\)/);
    expect(chatSource).toMatch(/else if \(agent\?\.state === 'failed'\) badges\.push\(AGENT_BADGE\.failed\)/);
  });
});

describe('timeline Pin placement', () => {
  it('puts user-message Pins on the right and Eve-message Pins on the left', () => {
    // The Pin has a fit-content width, so it must participate as a block-level flex box for an
    // auto side margin to move it across the timeline row. `inline-flex` would leave auto margins
    // at zero, which is why the user-message Pin stayed on the left in the live UI.
    expect(rule('.timeline-pin-action')).toContain('display: flex');
    expect(rule('.ev-user_message .timeline-pin-action')).toContain('margin-left: auto');
    expect(rule('.ev-assistant_message .timeline-pin-action')).toContain('margin-right: auto');
  });

  it('orders same-send attachments, Pin, then text instead of putting Pin below the message', () => {
    const placementStart = chatSource.indexOf('function placeMessagePinAction(');
    const rowStart = chatSource.indexOf('function eventRow(', placementStart);
    const placement = chatSource.slice(placementStart, rowStart);

    expect(placement).toContain("child.classList.contains('message-attachments')");
    expect(placement).toContain('attachments.after(action);');
    expect(placement).toContain("child.classList.contains('msg')");
    expect(placement).toContain('messageBody.insertBefore(action, messageText);');
    expect(chatSource).toContain("event.kind === 'user_message' || event.kind === 'assistant_message'");
    expect(chatSource).toContain('placeMessagePinAction(content, pinAction);');
    expect(chatSource).toContain("event.kind !== 'user_message' && event.kind !== 'assistant_message'");
    // User message Pins already carry the exact same-send image locator into the one Pin draft.
    expect(chatSource).toContain('const image = pinImageRefForMessage(event);');
    expect(chatSource).toContain('...(image ? { image } : {})');
  });
});

describe('the session-row chat actions', () => {
  it('keeps current-chat pressure in the conversation detail', () => {
    expect(chatSource).toContain('compactNumber(summary.contextTokens)');
    expect(chatSource).toContain('rough current-chat context tokens');
  });

  it('reserves all three top-right hit targets instead of laying the timestamp underneath them', () => {
    expect(rule('.sess-action')).not.toContain('position: absolute');
    expect(rule('.sess-actions')).toContain('flex: none');
  });

  it('opens and blocks only recorded conversations, and never selects or deletes the adjacent row', () => {
    expect(chatSource).toMatch(/if \(summary\.conversationId\)[\s\S]{0,2000}openSessionChat\(summary\.id\)/);
    expect(chatSource).toMatch(/if \(summary\.conversationId\)[\s\S]{0,2000}toggleSessionBlock\(summary\.id/);
    expect(chatSource).toMatch(/open\.addEventListener\('click',[\s\S]{0,120}event\.stopPropagation\(\)/);
    expect(chatSource).toMatch(/block\.addEventListener\('click',[\s\S]{0,120}event\.stopPropagation\(\)/);
  });

  it('keeps a block visible without hovering, because it is state and not just an action', () => {
    expect(rule('.session-status.is-failed')).toContain('background: var(--red)');
    expect(chatSource).toContain("ui(indicator, 'aria-label', () => t(status.text))");
  });

  /**
   * The Unattributed row is the one row with no chat to block, and it was the one row with no
   * way to stop what it was showing. The switch that governs it is app-wide by necessity — the
   * whole point of the row is that the app cannot say which chat these calls came from — so the
   * button presses the settings checkbox rather than writing a second copy of that state.
   */
  it('blocks the Unattributed row through the one switch that can answer for it', () => {
    expect(chatSource).toMatch(
      /if \(summary\.conversationId === null\)[\s\S]{0,1200}toggleUnattributedBlock\(!blocked\)/
    );
    expect(chatSource).toMatch(
      /toggleUnattributedBlock[\s\S]{0,400}\$<HTMLInputElement>\('allowUnattributedCalls'\)\.checked = !blocked/
    );
    expect(chatSource).toMatch(/unattributedBlocked\(\)[\s\S]{0,200}allowUnattributedCalls === false/);
    // Same word and same tone as a blocked chat: one state, read the same way down the list.
    expect(chatSource).toMatch(/unattributedBlocked\(\)[\s\S]{0,120}text: 'blocked', tone: 'is-failed'/);
    // And the row says what it is, on its own line, because no other row needs explaining.
    expect(rule('.session-diagnostics > summary')).toContain('cursor: pointer');
  });
});

describe('the live worker list', () => {
  it('shows the configured agent name for the owner and exact broker ids only for named workers', () => {
    expect(chatSource).toMatch(/const label = agent\.role === 'prime' \? configuredAgentName\(\) : \(agent\.label \|\| agent\.id\)/);
    expect(chatSource).toMatch(/if \(agent\.role !== 'prime' && label !== agent\.id\)[^\n]*agent\.id/);
    expect(chatSource).not.toContain("el('span', 'chip', agent.role)");
  });
});

/**
 * Every card in this app is a grid with an explicit row for each of its children. The
 * Sessions card has three children; the session card has four, because it also carries a
 * navigation row. They shared one three-track template, so on the session card the tracks
 * landed on the wrong children: `.subhead` took the flexible `1fr` track and floated the
 * view switcher into the vertical middle of an empty card, while `.scroll` fell into an
 * implicit `auto` row sized to its whole content and painted the timeline over the header.
 *
 * jsdom does no layout, so this counts tracks against children instead of pixels. That is
 * the invariant that was actually violated, and it is checkable.
 */
describe('the chat panel cards', () => {
  /** The track list a card's own rule declares, as an array. */
  function tracks(selector: string): string[] {
    const declarations = rule(selector);
    const match = /grid-template-rows:([^;]*)/.exec(declarations);
    expect(match, `${selector} declares no grid-template-rows`).not.toBeNull();
    // minmax(0, 1fr) is one track despite its comma.
    return match![1]!.trim().replace(/minmax\([^)]*\)/g, 'minmax').split(/\s+/);
  }

  it('keeps conversations in the persistent sidebar outside the chat canvas', () => {
    const list = document.getElementById('sessionList')!;
    expect(list.closest('.sidebar')).not.toBeNull();
    expect(list.closest('[data-panel]')).toBeNull();
  });

  it('gives the session card one row per child, including its navigation row', () => {
    const card = document.getElementById('chatBody')!.closest('.card')!;
    // Subhead, scrolling conversation, shared plan/queue dock, composer and footer.
    const layoutChildren = [...card.children].filter(child => child.id !== 'chatSettingsBtn');
    expect(layoutChildren.length).toBe(5);
    expect(document.getElementById('composerDock')!.firstElementChild?.id).toBe('agentPlan');
    expect(document.getElementById('inputQueue')!.closest('#chatBody')).not.toBeNull();
    expect(card.classList.contains('is-session')).toBe(true);
    expect(tracks("[data-panel='chat'] .card.is-session")).toHaveLength(layoutChildren.length);
  });

  /**
   * The flexible track must be the scrolling body and nothing else. When it landed on
   * `.subhead`, an empty Compaction view pushed the switcher into the middle of the card.
   */
  it('gives the flexible track to the body, not to the navigation row', () => {
    const card = document.getElementById('chatBody')!.closest('.card')!;
    const bodyIndex = [...card.children].filter(child => child.id !== 'chatSettingsBtn').indexOf(document.getElementById('chatBody')!);
    expect(bodyIndex).toBeGreaterThan(-1);
    const list = tracks("[data-panel='chat'] .card.is-session");
    expect(list[bodyIndex]).toBe('minmax');
    expect(list.filter((track) => track === 'minmax')).toHaveLength(1);
  });
});

describe('the chat composer', () => {
  it('owns its textarea height independently from settings editors', () => {
    const composer = rule('.composer textarea');
    expect(composer).toContain('field-sizing: content');
    expect(composer).toContain('min-height: 24px');
    expect(composer).toContain('max-height: 220px');
    expect(rule('.field > textarea')).toContain('min-height: 230px');
    expect(rule('textarea')).not.toContain('min-height');
  });

  it('keeps non-chat shell styling separate from the actual chat Settings view', () => {
    expect(rule(".app:not([data-screen='chat']) > header")).toContain('display: none');
    expect(rule(".app[data-screen='settings'] [data-panel='chat'] .is-session")).toContain('display: flex');
    expect(css).not.toContain(".app[data-screen='setup'] [data-panel='chat'] .is-session");
  });
});

/**
 * A recorded tool call is a `<details>`. A `<details>` whose `display` is changed stops
 * stacking its summary above its body and lays the two out as siblings — which is how the
 * arguments/result panel came to sit beside the row, pinned to the right edge of the card
 * and clipped. A bare `.tool` rule for the permission checkboxes was matching it.
 */
describe('an expanded tool call', () => {
  it('opens underneath its row rather than beside it', () => {
    expect(rule('.tool')).toContain('display: block');
  });

  it('does not share a selector with the permission checkboxes', () => {
    // The permission row is a `<label class="tool">` laid out in two columns, a checkbox
    // and its text. Scoping that to its container is what keeps the row's own `display`
    // off the timeline's `<details class="tool">`, whichever layout the row uses.
    expect(css).toMatch(/\n\.tools \.tool \{[^}]*display: grid/);
    expect(rule('.tool')).toContain('display: block');
  });
});

/**
 * Every recorded event kind has a row.
 *
 * `eventBody` ends in a `default` arm that renders the words "Unknown event", so a kind
 * added to the recorder and not to the renderer does not fail a build or a type check —
 * it ships, and shows the user grey placeholder rows in their own timeline. That is how
 * `agent_message` came to be unrendered: it was added to the union, written by the
 * recorder, and read by nothing in the renderer.
 *
 * Checked against the union in the shared types rather than a hand-kept list here, so the
 * next kind is covered the moment it is declared.
 */
describe('the settings sheet', () => {
  /**
   * Three rows, and each one is a label, a number, a unit and — where it has one — a
   * switch, side by side. The sheet shipped broken once: `.num` sets the field's width,
   * but the shared `input[type='number']` rule sets `width: 100%`, and a bare class loses
   * that specificity tie. The field stretched across the whole row, squeezed the label to
   * a couple of characters, and pushed the unit and the switch out of the window.
   */
  it('gives the number field a width the shared input rule cannot beat', () => {
    expect(rule('input.num')).toContain('width: 92px');
    expect(rule('.num')).toBe('');
    expect(css.indexOf('input.num {')).toBeGreaterThan(css.indexOf("input[type='number'],"));
  });

  it('keeps Concept preview row steppers compact', () => {
    expect(rule('.settings-route-panel input.concept-number')).toContain('width: 64px');
  });

  /**
   * The pane's column is capped, not content-sized. A grid with no explicit column gets an
   * implicit `auto` track, and an `auto` track is floored by the widest child's min-content
   * width — which for these rows is the whole of a `white-space: nowrap` hint. Measured in
   * Electron at the window's own 1080px: the track came out 724px inside a 674px content
   * box, so every row overhung by 50px and the card, which clips rather than scrolls
   * sideways, simply ate the switches, the units and the end of "Select model".
   */
  it('caps the settings column instead of letting the widest row size it', () => {
    const pane = rule('.pane');
    expect(pane).toContain('display: grid');
    expect(pane).toContain('grid-template-columns: minmax(0, 1fr)');
  });

  /**
   * A dropdown in a settings row is as wide as its longest option, not as wide as the row.
   * `select` shares the `width: 100%` rule written for the stacked fields in `.field`, and
   * inherited into a flex row that made a five-word menu a 708px control with "Reasoning"
   * squeezed to nothing beside it.
   */
  it('keeps a settings row dropdown at its own width', () => {
    const select = rule('.setting select');
    expect(select).toContain('width: auto');
    expect(select).toContain('flex: 0 0 auto');
    // Same specificity trap as input.num: the shared rule has to come first to lose.
    expect(css.indexOf('.setting select {')).toBeGreaterThan(css.indexOf("input[type='number'],"));
  });

  it('keeps worker model text fields from collapsing their setting descriptions', () => {
    for (const id of ['ollamaWorkerModel', 'openrouterWorkerModel']) {
      const input = document.getElementById(id)!;
      expect(input.getAttribute('type')).toBe('text');
      expect(input.closest('.setting')?.querySelector('.setting-text')).not.toBeNull();
    }
    expect(css).toMatch(/\.setting > input\[type='text'\],\s*\.setting > input\[type='url'\]\s*\{\s*flex: 0 1 46%;\s*width: 46%;/);
  });

  /** The row's action never shrinks; its explanation is the thing that ellipsizes. */
  it('never shrinks the button in a settings row', () => {
    expect(rule('.setting .btn')).toContain('flex: 0 0 auto');
    expect(rule('.setting-text em')).toContain('white-space: normal');
  });

  it('is settings rows and nothing else to read', () => {
    const pane = document.querySelector('.view[data-view="settings"]')!;
    expect(pane.querySelectorAll('h3')).toHaveLength(0);
    // One explanation per row, one clause long.
    for (const row of pane.querySelectorAll('.setting')) {
      expect(row.querySelectorAll('.setting-text em')).toHaveLength(1);
    }
    // Prose is allowed only where a credential or a list needs to report its own state,
    // and only inside that field. A hint loose among the switches is the wall of text this
    // sheet was rebuilt to get rid of.
    for (const hint of pane.querySelectorAll('p.hint')) {
      expect(hint.closest('.field'), 'a hint is loose among the settings rows').not.toBeNull();
    }
  });

  /**
   * The goal loop controls belong together: the switch, key, model, reasoning and editable
   * continuation instruction. The key comes
   * before the picker, because a picker that cannot reach OpenRouter without one is not the
   * first thing to meet.
   */
  it('puts the goal key above the model picker', () => {
    const pane = document.querySelector('.view[data-view="settings"]')!;
    const order = [...pane.querySelectorAll('[id^="goal"]')].map((node) => node.id);
    expect(document.getElementById('goalEnabled')).toBeNull();
    expect(document.getElementById('chatAutomation')!.closest('#composerSettings')).not.toBeNull();
    expect(order.indexOf('goalKey')).toBeLessThan(order.indexOf('goalPick'));
    expect(order.indexOf('goalPick')).toBeLessThan(order.indexOf('goalReasoning'));
    expect(order.indexOf('goalReasoning')).toBeLessThan(order.indexOf('goalPromptEdit'));
    // Closed until asked for: the catalogue is several hundred long and costs a round trip.
    expect(document.getElementById('goalModels')!.hasAttribute('hidden')).toBe(true);
    expect(document.getElementById('goalPromptPanel')!.hasAttribute('hidden')).toBe(true);
    expect(document.getElementById('goalPrompt')?.tagName).toBe('TEXTAREA');
  });

  /** One threshold. Three inputs for the same number is three ways to disagree. */
  it('asks for a single compaction threshold', () => {
    const pane = document.querySelector('.view[data-view="settings"]')!;
    const numbers = [...pane.querySelectorAll('input[type="number"]')].map((input) => input.id);
    expect(numbers).toEqual([
      'maGptWorkers', 'maOllamaLocalWorkers', 'maOllamaCloudWorkers',
      'transcriptionGpuPriority', 'transcriptionLocalPriority', 'transcriptionCloudPriority',
      'sessRetain', 'autoCompactTokens'
    ]);
    for (const id of ['sessAdvisory', 'sessLimit']) {
      expect(document.getElementById(id), `#${id} is back`).toBeNull();
    }
  });

  it('gives every settings form control a programmatic label', () => {
    const pane = document.querySelector('.view[data-view="settings"]')!;
    for (const control of pane.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')) {
      if (control.type === 'hidden') continue;
      const explicit = control.id ? pane.querySelector(`label[for="${control.id}"]`) : null;
      const wrapped = control.closest('label');
      const aria = control.getAttribute('aria-label') || control.getAttribute('aria-labelledby');
      expect(Boolean(explicit || wrapped || aria), `#${control.id || control.tagName.toLowerCase()} has no accessible label`).toBe(true);
    }
  });

  /**
   * Every input on the sheet has to be in the change-listener list or it silently does not
   * save. `autoCompactTokens` was missing from it, so the one number the automatic trigger
   * fires on kept whatever was typed until the pane was repainted, and then dropped it.
   */
  it('saves every field it shows', () => {
    const pane = document.querySelector('.view[data-view="settings"]')!;
    const listened = /const CHAT_INPUTS[^=]*=\s*\[([^\]]*)\]/.exec(chatSource);
    expect(listened, 'CHAT_INPUTS is gone or renamed').not.toBeNull();
    // The settings listener also refreshes conditional worker-route help before saving.
    // Preserve the save assertion while allowing that local presentation update.
    const mainListened = /for \(const id of \[([\s\S]*?)\]\) \{\s*\$\(id\)\.addEventListener\('change', \(\) => \{[\s\S]*?void save\(\);\s*\}\);\s*\}/.exec(mainSource);
    expect(mainListened, 'main settings change-listener list is gone or renamed').not.toBeNull();
    const chatIds = listened?.[1] ?? '';
    const mainIds = mainListened?.[1] ?? '';
    const savesOnChange = (id: string): boolean =>
      chatIds.includes(`'${id}'`) ||
      mainIds.includes(`'${id}'`) ||
      chatSource.includes(`$('${id}').addEventListener('change'`);
    for (const input of pane.querySelectorAll<HTMLInputElement>('.pane input')) {
      if (input.id === 'browserOverwrite' || input.id === 'browserDurations') {
        const variable = input.id === 'browserOverwrite' ? 'overwrite' : 'durations';
        expect(browserPreferencesSource).toContain(`('${input.id}')`);
        expect(browserPreferencesSource).toContain(`${variable}.addEventListener('change'`);
        continue;
      }
      // Transcription owns its section and saves it through its own validated IPC call.
      if (input.id.startsWith('transcription')) {
        expect(transcriptionSource, `#${input.id} is never wired`).toContain(`'${input.id}'`);
        expect(transcriptionSource).toContain(input.type === 'password' ? "addEventListener('blur'" : "addEventListener('change'");
        continue;
      }
      // A credential is the one exception, and it is an exception on purpose: it is written
      // on blur through its own channel rather than saved with the settings snapshot, so
      // that a half-typed key never travels. It still has to be wired to something.
      if (input.type === 'password') {
        expect(chatSource.includes(`$('${input.id}').addEventListener('blur'`) ||
          mainSource.includes(`$('${input.id}').addEventListener('blur'`),
          `#${input.id} is never read`).toBe(true);
        continue;
      }
      expect(savesOnChange(input.id), `#${input.id} never saves`).toBe(true);
    }
    // Selects and textareas save through one of the two renderer-owned change lists.
    for (const field of pane.querySelectorAll('select, textarea')) {
      // Interface language persists in the renderer; the event/storage behavior is
      // covered by renderer-i18n, independently of the app configuration channel.
      if (field.id === 'uiLanguage') continue;
      // Transcription owns its provider selector and saves through its validated IPC call.
      if (field.id.startsWith('transcription')) {
        expect(transcriptionSource, `#${field.id} is never wired`).toContain(`'${field.id}'`);
        expect(transcriptionSource).toContain("addEventListener('change'");
        continue;
      }
      expect(savesOnChange(field.id), `#${field.id} never saves`).toBe(true);
    }
  });
});

describe('the session timeline', () => {
  it('renders every event kind the recorder can write', async () => {
    const [shared, chat] = await Promise.all([
      fs.readFile(path.join(process.cwd(), 'src', 'shared', 'session.ts'), 'utf8'),
      fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'chat.ts'), 'utf8')
    ]);
    const union = shared.slice(shared.indexOf('export type SessionEvent ='), shared.indexOf('export type SessionEventKind'));
    const declared = [...new Set([...union.matchAll(/\bkind: '([a-z_]+)'/g)].map((match) => match[1]!))];
    expect(declared.length).toBeGreaterThan(5);

    const body = chat.slice(chat.indexOf('function eventBody'));
    const handled = new Set([...body.slice(0, body.indexOf('\n}')).matchAll(/case '([a-z_]+)':/g)].map((m) => m[1]!));
    expect(declared.filter((kind) => !handled.has(kind))).toEqual([]);
  });
});

describe('provider adoption in the composer', () => {
  it('keeps provider switching visible and Ollama Local, Think and Context on one row without horizontal scrolling', async () => {
    const providerButtons = [...document.querySelectorAll<HTMLButtonElement>('#composerProvider [data-provider]')];
    expect(providerButtons.map(button => button.dataset.provider)).toEqual(['chatgpt', 'ollama', 'llamacpp', 'openrouter', 'copilot', 'gemini']);
    expect(document.querySelector('#composerProvider')?.parentElement?.classList.contains('composer-popover')).toBe(true);
    const controls = document.querySelector('.ollama-controls-row')!;
    expect([...controls.querySelectorAll('label')].map(label => label.textContent?.trim())).toEqual(['Local', 'Think', 'Context']);
    const context = document.getElementById('ollamaNumCtx') as HTMLInputElement;
    expect(context.type).toBe('number');
    expect(context.placeholder).toBe('Auto');
    expect(context.min).toBe('2048');
    expect(context.max).toBe('1048576');
    expect(rule('.model-menu .composer-popover')).toContain('width: min(600px, calc(100vw - 24px))');
    expect(rule('.model-menu .composer-popover')).toContain('position: fixed');
    expect(rule('.provider-switch')).toContain('grid-template-columns: repeat(5, minmax(0, 1fr))');
    expect(rule('#ollamaModelChoices')).toContain('overflow-x: hidden');
    expect(rule('#ollamaModelChoices')).toContain('overflow-y: auto');
    const provider = await fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'chat-provider.ts'), 'utf8');
    expect(provider).toContain('function positionModelPopover()');
    expect(provider).toContain("$('modelMenu').addEventListener('toggle', positionModelPopover)");
    expect(provider).toContain("$('ollamaContextRow').hidden = provider?.id !== 'ollama'");
    expect(provider).not.toContain('t("{0} models", [String(models.length)])');
  });

  it('stores Think and Context by exact Ollama model and keeps the picker open while choosing models', async () => {
    const toggle = document.getElementById('ollamaThink') as HTMLInputElement;
    expect(toggle?.type).toBe('checkbox');
    expect(toggle.closest('#ollamaModelPanel')).not.toBeNull();
    const provider = await fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'chat-provider.ts'), 'utf8');
    expect(provider).toContain("routeOfProvider(provider) !== 'ollama-local'");
    expect(provider).toContain('const modelPreferences = new Map<string, OllamaModelPreference>()');
    expect(provider).toContain('modelPreferences.set(model');
    expect(provider).toContain('setOllamaModelPreference(provider.model, { think })');
    expect(provider).toContain('setOllamaModelPreference(provider.model, { numCtx: value })');
    expect(provider).toContain('event.stopPropagation(); choose({ id: \'ollama\', model: choice.id })');
    expect(provider).not.toContain('const thinkChoices = new Map');
    expect(provider).not.toContain('const contextChoices = new Map');
    expect(provider).toContain('const previewProvider = provider ? { id: provider.id, model: provider.model,');
    expect(provider).toContain('...(provider.ollamaEndpoint ? { ollamaEndpoint: provider.ollamaEndpoint } : {}) } : null;');
    const chat = await fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'chat.ts'), 'utf8');
    expect(chat).toContain('{ ollamaThink: provider.think }');
    expect(chat).toContain('{ ollamaNumCtx: provider.numCtx }');
  });

  it('requires an explicit ChatGPT model for provider-born chats without discovering unrelated browser tabs', async () => {
    const chat = await fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'chat.ts'), 'utf8');
    const start = chat.indexOf('async function sendComposer');
    const end = chat.indexOf('// ------------------------------------------------------------------- wiring', start);
    const body = chat.slice(start, end);
    expect(body).toContain('isDirectProviderConversation(selectedSession?.conversationId)');
    expect(body).toContain('adoptingChatGpt ? confirmedHandoverChatModel()');
    expect(body).not.toContain('adoptingChatGpt\n    ? { model: null, reasoningEffort: null }');
    expect(body).toContain('No message was sent.');
    expect(body.indexOf('const adoptingChatGpt')).toBeLessThan(body.indexOf('await ensureComposerModel()'));
  });

  it('gates provider consent by privacy route rather than by Ollama model id', async () => {
    const provider = await fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'chat-provider.ts'), 'utf8');
    const start = provider.indexOf('export function providerSwitchPossible');
    const end = provider.indexOf('/**', start + 10);
    const body = provider.slice(start, end);
    // Routes come from the provider itself (OpenRouter is always remote), never from a model id alone.
    expect(body).toContain('const from = routeOfProvider(session.provider)');
    expect(body).toContain('const to = routeOfProvider(provider)');
    expect(body).not.toContain('session.provider?.model');
    expect(body).toContain('!session.providerAuthorizations?.includes(to)');
  });

  it('previews an explicit picker switch even when the cached session provider is stale', async () => {
    const provider = await fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'chat-provider.ts'), 'utf8');
    expect(provider).toContain('const explicitSwitchIntent = new Set<string | null>()');
    expect(provider).toContain('explicitSwitchIntent.add(scope)');
    expect(provider).not.toContain('if (changed) explicitSwitchIntent.add(scope)');
    const chat = await fs.readFile(path.join(process.cwd(), 'src', 'renderer', 'chat.ts'), 'utf8');
    expect(chat).toContain('providerSwitchExplicitlyRequested(sessionId) || providerSwitchPossible(selectedSession, provider)');
    expect(chat).toContain('markProviderSwitchAccepted(sessionId)');
  });
});

describe('the window as a whole', () => {
  /**
   * 2.3.6: the provider-switch consent dialog sat inside the Pets panel. An inactive panel is
   * display:none, and showModal() inside one opens a dialog that is never rendered but still makes
   * the window modal: every provider switch looked like a frozen app with the draft in the composer.
   * A dialog opened from the chat must live outside every panel.
   */
  it('keeps the provider-switch consent dialog outside every panel', () => {
    const dialog = document.getElementById('providerSwitchDialog');
    expect(dialog).not.toBeNull();
    expect(dialog!.closest('.panel')).toBeNull();
  });

  it('keeps workspace settings in a scrollable column', () => {
    expect(rule("[data-panel='home']")).toContain('overflow-y: auto');
  });

  /**
   * Two panels each had a `#agentFilter`. `getElementById` only ever returns the first, so
   * the Activity panel's filter was unreachable and two modules bound handlers to the same
   * node. Ids are the app's only wiring between markup and script; duplicates are a bug.
   */
  it('has no duplicate element ids', () => {
    const seen = new Map<string, number>();
    for (const node of document.querySelectorAll('[id]')) {
      seen.set(node.id, (seen.get(node.id) ?? 0) + 1);
    }
    const duplicates = [...seen].filter(([, count]) => count > 1).map(([id]) => id);
    expect(duplicates).toEqual([]);
  });

  it('never scrolls sideways', () => {
    // Wide authored tables may scroll locally; the surrounding app must not.
    const horizontal = [...css.matchAll(/([^{}]+)\{[^{}]*overflow-x:\s*(?:auto|scroll)[^{}]*\}/g)];
    expect(horizontal.map(match => match[1]!.trim())).toEqual(['.msg.rich .markdown-table']);
    expect(css).not.toMatch(/overflow:\s*(auto|scroll)\s+/);
    // The one scrolling surface in the app is vertical only.
    expect(rule('.scroll')).toContain('overflow: hidden auto');
  });

  it('keeps setup and settings vertically reachable when the window is short', () => {
    // The page itself stays fixed so header/nav remain put; long forms own the vertical scroll.
    expect(rule("[data-panel='setup'].is-active")).toContain('overflow: hidden auto');

    const settings = document.querySelector('.view[data-view="settings"]')!;
    const settingsScroller = settings.closest('#chatBody.scroll');
    expect(settingsScroller, 'settings is not inside the bounded scrolling body').not.toBeNull();
    expect(rule('.scroll')).toContain('overflow: hidden auto');
  });
});
