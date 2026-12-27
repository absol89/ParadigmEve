import type { MorningBriefState, BriefRow, MorningBriefSnapshot } from '../shared/morning-brief.js';
import { currentLanguage, t } from './i18n.js';
import { el, run, toast } from './dom.js';
import { navigateWorkspace } from './workspace-navigation.js';

function control(label: string, action: () => void) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'btn btn-quiet'; button.textContent = label;
  button.addEventListener('click', action);
  return button;
}
function clock(at: number, zone: string) {
  return new Intl.DateTimeFormat(currentLanguage(), { dateStyle: 'short', timeStyle: 'short', timeZone: zone }).format(at);
}
function report(snapshot: MorningBriefSnapshot) {
  const root = el('article', 'schedule-day');
  root.append(el('small', 'sub', `${clock(snapshot.from, snapshot.zone)} → ${clock(snapshot.through, snapshot.zone)} · ${snapshot.zone}`));
  const groups = [
    [t('Schedule') + ' · ' + t('Completed'), snapshot.completed],
    [t('Latest completed turn per chat'), snapshot.chats],
    [t('Delivered worker reports'), snapshot.reported],
    [t('Schedule') + ' · ' + t('Failed'), snapshot.failed],
    [t('Plans marked complete'), snapshot.archivedPlans],
    [t('Plans'), snapshot.plans]
  ] as const;
  const labels: Partial<Record<BriefRow['status'], string>> = { pending: t('Pending'), waiting: t('Needs you'), active: t('In progress'), ready: t('Ready to archive') };
  for (const [label, group] of groups) {
    root.append(el('h4', '', label + ' (' + group.total + ')'));
    if (!group.total) { root.append(el('p', 'sub', t('None'))); continue; }
    const ul = el('ul');
    for (const row of group.rows) {
      const li = el('li');
      const info = [row.title, labels[row.status], row.revision ? 'v' + row.revision : null, row.owner, row.at != null ? clock(row.at, snapshot.zone) : null, row.next].filter(Boolean).join(' · ');
      li.append(el('span', '', info));
      if (row.sessionId) li.append(control(t('Source'), () => navigateWorkspace({screen: 'chat', sessionId: row.sessionId})));
      else if (row.revision) li.append(control(t('Plans'), () => navigateWorkspace({screen: 'plans'})));
      const source = el('small', 'sub', row.id + (row.evidenceId ? ' · ' + row.evidenceId : ''));
      const references = document.createElement('details');
      references.append(el('summary', '', t('Source')), source);
      li.append(references);
      ul.append(li);
    }
    root.append(ul);
    if (group.total > group.rows.length) root.append(el('small', 'sub', group.rows.length + ' / ' + group.total));
  }
  return root;
}

export function paintMorningBrief(host: HTMLElement, state: MorningBriefState, zone: string, refresh: () => Promise<void>) {
  const old = host.querySelector<HTMLDetailsElement>('[data-morning-brief]');
  const key = [state.revision, state.history.at(-1)?.through, zone, currentLanguage()].join('|');
  if (old?.dataset.morningBrief === key) return;
  const panel = document.createElement('details');
  panel.className = 'schedule-day'; panel.dataset.morningBrief = key;
  panel.open = old?.open ?? false;
  const title = t('Morning brief');
  panel.append(el('summary', 'schedule-day-title', title + ' · ' + (state.state === 'enabled' ? state.time + ' ' + zone : state.state === 'paused' ? t('Paused') : t('Restore'))));
  const save = async (mode: MorningBriefState['state'], time = state.time) => {
    const changed = await run(window.api.editMorningBrief({state: mode, time, expectedRevision: state.revision}));
    if (changed !== null) await refresh();
    if (changed === 'conflict') toast(t('This schedule changed somewhere else. Refresh before saving again.'));
  };
  if (state.state === 'removed') panel.append(control(t('Restore'), () => void save('enabled')));
  else {
    const field = document.createElement('input'); field.type = 'time'; field.value = state.time; field.required = true;
    const label = document.createElement('label'); label.append(t('Time') + ' ', field);
    panel.append(label, control(t('Save'), () => { if (field.reportValidity()) void save(state.state, field.value); }),
      control(t(state.state === 'paused' ? 'Resume' : 'Pause'), () => void save(state.state === 'paused' ? 'enabled' : 'paused')),
      control(t('Remove'), () => void save('removed')));
  }
  const snapshots = [...state.history].reverse();
  if (snapshots.length) {
    panel.append(report(snapshots[0]!));
    if (snapshots.length > 1) {
      const history = document.createElement('details'); history.append(el('summary', '', t('History')));
      for (const snapshot of snapshots.slice(1)) {
        const day = document.createElement('details'); day.append(el('summary', '', snapshot.date), report(snapshot)); history.append(day);
      }
      panel.append(history);
    }
  }
  if (old) old.replaceWith(panel); else host.prepend(panel);
}
