import { el, icon } from './dom.js';
import { t, ui } from './i18n.js';

export function findShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.key.toLowerCase() !== 'f' || event.shiftKey || event.altKey || event.repeat) return false;
  if ((event.target as Element | null)?.closest?.('.xterm, [role="dialog"], dialog')) return false;
  return /mac/i.test(navigator.platform || navigator.userAgent)
    ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

export function phrasePattern(query: string): RegExp {
  return new RegExp(query.trim().split(/\s+/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'giu');
}

export function textMatches(root: HTMLElement, pattern: RegExp, visibleOnly = false): Range[] {
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest('script, style, textarea, select, [hidden], [aria-hidden="true"], .xterm')) continue;
    if (visibleOnly && (!parent.getClientRects().length || window.getComputedStyle(parent).visibility === 'hidden')) continue;
    for (const match of (node.nodeValue ?? '').matchAll(pattern)) {
      if (!match[0]) continue;
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      ranges.push(range);
    }
  }
  return ranges;
}

type Hit = Range | HTMLElement;
export function createFindBar(label: () => string, change: () => void) {
  const bar = el('div', 'workspace-find');
  bar.setAttribute('role', 'search');
  const field = document.createElement('input');
  field.type = 'search';
  field.maxLength = 200;
  field.spellcheck = false;
  ui(field, 'placeholder', label);
  ui(field, 'aria-label', label);
  const count = el('span', 'workspace-find-count');
  count.setAttribute('role', 'status');
  bar.append(icon('i-search'), field, count);
  let hits: Hit[] = [];
  let index = -1;
  const button = (symbol: string, title: () => string, action: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = symbol;
    ui(b, 'title', title);
    ui(b, 'aria-label', title);
    b.addEventListener('click', action);
    bar.append(b);
    return b;
  };
  const prev = button('↑', () => t('Previous match'), () => step(-1));
  const next = button('↓', () => t('Next match'), () => step(1));
  const close = button('×', () => t('Close'), clear);
  function paint() {
    const current = hits[index];
    const registry = globalThis.CSS?.highlights;
    if (registry && typeof Highlight === 'function') {
      registry.delete('workspace-current');
      if (current && !(current instanceof HTMLElement)) registry.set('workspace-current', new Highlight(current));
    }
    bar.parentElement?.querySelector('.workspace-current')?.classList.remove('workspace-current');
    if (current instanceof HTMLElement) current.classList.add('workspace-current');
    prev.disabled = next.disabled = !hits.length;
    ui(count, 'textContent', () => !field.value.trim() ? '' : !hits.length ? t('No matches')
      : index < 0 ? String(hits.length) : t('{0} of {1}', [index + 1, hits.length]));
  }
  function step(direction: number) {
    if (!hits.length) return;
    index = index < 0 ? (direction > 0 ? 0 : hits.length - 1) : (index + direction + hits.length) % hits.length;
    paint();
    const hit = hits[index]!;
    const element = hit instanceof HTMLElement ? hit : hit.startContainer.parentElement;
    element?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    if (!(hit instanceof HTMLElement) && hit.getBoundingClientRect) {
      const rect = hit.getBoundingClientRect();
      if (rect.height && element && element.clientHeight > 200) {
        for (let scroll = element.parentElement; scroll; scroll = scroll.parentElement) {
          if (!/auto|scroll/.test(window.getComputedStyle(scroll).overflowY)) continue;
          scroll.scrollTop += rect.top - scroll.getBoundingClientRect().top - scroll.clientHeight / 2;
          break;
        }
      }
    }
  }
  function clear() {
    field.value = '';
    change();
  }
  function update(results: Hit[], reset = true) {
    hits = results;
    if (reset || index >= hits.length) index = -1;
    const registry = globalThis.CSS?.highlights;
    if (registry && typeof Highlight === 'function') {
      registry.delete('workspace-find');
      if (hits.length) {
        const marks = new Highlight();
        for (const hit of hits) if (!(hit instanceof HTMLElement)) marks.add(hit);
        registry.set('workspace-find', marks);
      }
    }
    paint();
  }
  field.addEventListener('input', change);
  bar.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); clear(); }
    if (event.key === 'Enter' && event.target === field) { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
  });
  update([]);
  return { bar, field, update, close, focus() { field.focus(); field.select(); } };
}

export function initWorkspaceFind() {
  let panel: HTMLElement | null = null;
  let previous: HTMLElement | null = null;
  const find = createFindBar(() => t('Find on page'), () => {
    if (!find.field.value && document.activeElement !== find.field) { dismiss(); return; }
    scan();
  });
  function scan() {
    const query = find.field.value.trim();
    find.update(panel && query ? textMatches(panel, phrasePattern(query), true) : []);
  }
  find.bar.addEventListener('keydown', event => { if (event.key === 'Escape') dismiss(); });
  find.close.addEventListener('click', () => dismiss());
  const observer = new window.MutationObserver(scan);
  function dismiss(restore = true) {
    if (!panel) return;
    observer.disconnect();
    panel = null;
    find.field.value = '';
    find.update([]);
    find.bar.remove();
    if (restore) previous?.focus({ preventScroll: true });
    previous = null;
  }
  document.addEventListener('keydown', event => {
    if (!findShortcut(event)) return;
    const screen = document.querySelector<HTMLElement>('.app')?.dataset.screen;
    if (!screen || screen === 'chat') return;
    const active = document.querySelector<HTMLElement>('.panel.is-active');
    if (!active) return;
    event.preventDefault();
    const field = active.querySelector<HTMLInputElement>('.plans-find input[type=search], #pluginsSearch, #petsSearch, #settingsSearch');
    if (field && !field.closest('[hidden]')) { field.focus(); field.select(); return; }
    if (!panel) {
      panel = active;
      previous = document.activeElement as HTMLElement;
      find.bar.classList.add('workspace-page-find');
      document.body.append(find.bar);
      observer.observe(panel, { childList: true, subtree: true, characterData: true });
    }
    find.focus();
  });
  return () => dismiss(false);
}
