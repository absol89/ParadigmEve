import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { expect, it, vi } from 'vitest';

const source = readFileSync('extension/background.js', 'utf8');
const code = source.slice(source.indexOf('let backgroundWindowFlight = null;'), source.indexOf('\nasync function deliverDesktopInputs'));
type Tab = { id: number; windowId: number; url: string; pinned?: boolean };
function harness(initial: Tab[], cached?: number, mirrored?: number) {
  const tabs = new Map(initial.map(tab => [tab.id, { ...tab }]));
  const windows = new Map([...new Set(initial.map(tab => tab.windowId))].map(id => [id, { id }]));
  const tabDocuments: Record<string, string> = Object.fromEntries(initial.map(tab => [String(tab.id), 'document-' + tab.id]));
  const tabEpochs: Record<string, number> = Object.fromEntries(initial.map(tab => [String(tab.id), 1]));
  const stored: Record<string, unknown> = cached === undefined ? {} : { chatBackgroundWindow: cached };
  const local: Record<string, unknown> = mirrored === undefined ? {} : { chatBackgroundWindowMirror: mirrored };
  let next = 100;
  const create = vi.fn(async (options: { url: string; windowId: number }) => {
    const tab = { id: next++, windowId: options.windowId, url: options.url };
    tabs.set(tab.id, tab); tabDocuments[String(tab.id)] = 'document-' + tab.id; tabEpochs[String(tab.id)] = 1; return tab;
  });
  const move = vi.fn(async (id: number, options: { windowId: number }) => {
    const tab = tabs.get(id)!; tab.windowId = options.windowId; return { ...tab };
  });
  const get = vi.fn(async (id: number) => ({ ...tabs.get(id)! }));
  const windowCreate = vi.fn(async (options: { url: string }) => {
    const id = next++; windows.set(id, { id });
    return { id, tabs: [await create({ url: options.url, windowId: id })] };
  });
  const windowUpdate = vi.fn(async (id: number) => ({ id }));
  const sendMessage = vi.fn(async (id: number, message: { conversationId: string | null }) => ({
    safe: true, conversationId: message.conversationId, navigationEpoch: tabEpochs[String(id)]
  }));
  const ownsDocument = vi.fn((source: { tab: number; documentId: string; navigationEpoch: number }) =>
    tabDocuments[String(source.tab)] === source.documentId && tabEpochs[String(source.tab)] === source.navigationEpoch);
  const api = vm.runInNewContext(`${code}\n({ createChatTab, reconcileBackgroundWindow })`, {
    URL, URLSearchParams, Promise, setTimeout, clearTimeout, isChatGptUrl: (value: string) => /^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(value), cleanConversationId: (value: unknown) => typeof value === 'string' ? value : null,
    conversationForTab: (tab: Tab) => new URL(tab.url).pathname.match(/^\/c\/(.+)$/)?.[1] ?? null,
    CHATGPT_TAB_URLS: ['https://chatgpt.com/*'],
    tabDocuments, tabEpochs,
    ownsDocument,
    chrome: {
      storage: {
        session: {
          get: async () => ({ ...stored }),
          set: async (values: object) => { Object.assign(stored, values); },
          remove: async (key: string) => { delete stored[key]; }
        },
        local: {
          get: async () => ({ ...local }),
          set: async (values: object) => { Object.assign(local, values); },
          remove: async (key: string) => { delete local[key]; }
        }
      },
      tabs: { query: async () => [...tabs.values()].map(tab => ({ ...tab })), create, move, get, sendMessage },
      windows: { create: windowCreate, update: windowUpdate,
        getAll: async () => [...windows.values()].map(value => ({ ...value, type: 'normal' })),
        get: async (id: number, options?: { populate?: boolean }) => {
        if (!windows.has(id)) throw new Error('Window closed');
        return { ...windows.get(id), type: 'normal', ...(options?.populate ? { tabs: [...tabs.values()].filter(tab => tab.windowId === id) } : {}) };
      } }
    }
  }) as { createChatTab(url: string, background: boolean, active?: boolean): Promise<Tab>; reconcileBackgroundWindow(policy: object): Promise<boolean> };
  return { ...api, tabs, stored, local, create, move, get, windowCreate, windowUpdate, sendMessage, ownsDocument, tabDocuments, tabEpochs };
}
const policy = { background: true, managedConversations: ['main', 'worker'] };

it('selects a recovery tab inside the owned window without focusing or restoring the window', async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'https://chatgpt.com/c/main' }], 9);
  await app.createChatTab('https://chatgpt.com/c/recovered', true, true);
  expect(app.create).toHaveBeenCalledWith({ url: 'https://chatgpt.com/c/recovered', windowId: 9, active: true });
  expect(app.windowCreate).not.toHaveBeenCalled();
  expect(app.windowUpdate).not.toHaveBeenCalled();
});

it('adopts an existing app main window after cache loss and puts planner and worker tabs beside it', async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'https://chatgpt.com/c/main' }]);
  await Promise.all([
    app.reconcileBackgroundWindow(policy),
    app.createChatTab('https://chatgpt.com/?eve-input=planner', true),
    app.createChatTab('https://chatgpt.com/?clf=worker', true)
  ]);
  expect(app.windowCreate).not.toHaveBeenCalled();
  expect(app.stored.chatBackgroundWindow).toBe(9);
  expect([...app.tabs.values()].every(tab => tab.windowId === 9)).toBe(true);
  expect(app.windowUpdate).not.toHaveBeenCalled();
});

it('consolidates app tabs into the existing owner without opening another window', async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'https://chatgpt.com/c/main' },
    { id: 2, windowId: 10, url: 'https://chatgpt.com/c/worker' }], 10);
  await app.reconcileBackgroundWindow(policy);
  expect(app.stored.chatBackgroundWindow).toBe(10);
  expect(app.sendMessage).toHaveBeenCalledTimes(1);
  expect(app.move).toHaveBeenCalledWith(1, { windowId: 10, index: -1 });
  expect(app.windowCreate).not.toHaveBeenCalled();
});

it('never moves a user-pinned managed tab into the background owner', async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'https://chatgpt.com/c/main', pinned: true },
    { id: 2, windowId: 10, url: 'https://chatgpt.com/c/worker' }], 10);
  await app.reconcileBackgroundWindow(policy);
  expect(app.tabs.get(1)?.windowId).toBe(9);
  expect(app.move).not.toHaveBeenCalled();
});

it('rechecks pin state immediately before moving a managed tab', async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'https://chatgpt.com/c/main' },
    { id: 2, windowId: 10, url: 'https://chatgpt.com/c/worker' }], 10);
  app.get.mockResolvedValueOnce({ id: 1, windowId: 9, url: 'https://chatgpt.com/c/main', pinned: true });
  await app.reconcileBackgroundWindow(policy);
  expect(app.move).not.toHaveBeenCalled();
});

it('serializes concurrent first tabs into one minimized unfocused window', async () => {
  const app = harness([]);
  const tabs = await Promise.all([app.createChatTab('https://chatgpt.com/?a', true), app.createChatTab('https://chatgpt.com/?b', true)]);
  expect(app.windowCreate).toHaveBeenCalledTimes(1);
  expect(app.windowCreate).toHaveBeenCalledWith(expect.objectContaining({ width: 800, height: 600, focused: false }));
  expect(app.windowUpdate).toHaveBeenCalledWith(tabs[0]?.windowId, { state: 'minimized', focused: false });
  expect(tabs[0]?.windowId).toBe(tabs[1]?.windowId);
});

it('recovers a closed cached owner from a live managed window', async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'https://chatgpt.com/c/main' }], 99);
  await app.reconcileBackgroundWindow(policy);
  await app.createChatTab('https://chatgpt.com/?worker', true);
  expect(app.stored.chatBackgroundWindow).toBe(9);
  expect(app.windowCreate).not.toHaveBeenCalled();
});

it('adds an inactive background tab to an existing mixed window without moving its personal tabs', async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'https://chatgpt.com/c/main' },
    { id: 2, windowId: 9, url: 'https://example.com/private' }]);
  expect(await app.reconcileBackgroundWindow(policy)).toBe(true);
  const worker = await app.createChatTab('https://chatgpt.com/?worker', true);
  expect(app.tabs.get(1)?.windowId).toBe(worker.windowId);
  expect(app.tabs.get(2)?.windowId).toBe(9);
  expect(app.move).not.toHaveBeenCalled();
  expect(app.windowCreate).not.toHaveBeenCalled();
});

it('elects the exact Prime window instead of a cached background helper window', async () => {
  const app = harness([
    { id: 1, windowId: 9, url: 'https://chatgpt.com/c/active-prime', active: true } as Tab,
    { id: 2, windowId: 10, url: 'https://chatgpt.com/c/worker', active: false } as Tab
  ], 10);
  await app.reconcileBackgroundWindow({ ...policy, managedConversations: ['active-prime', 'worker'],
    primeConversationId: 'active-prime' });
  const helper = await app.createChatTab('https://chatgpt.com/plugins/plugin_asdk_app_test?eve-plugin-refresh=abc', true, false);
  expect(helper.windowId).toBe(9);
  expect(app.stored.chatBackgroundWindow).toBe(9);
  expect(app.create).toHaveBeenCalledWith(expect.objectContaining({ windowId: 9, active: false }));
  expect(app.tabs.get(1)?.windowId).toBe(9);
  expect(app.windowCreate).not.toHaveBeenCalled();
});

it('preserves active, pinned or unproved tabs rather than consolidating them during maintenance', async () => {
  const app = harness([
    { id: 1, windowId: 9, url: 'https://chatgpt.com/c/main' },
    { id: 2, windowId: 10, url: 'https://chatgpt.com/c/worker', active: true } as Tab,
    { id: 3, windowId: 10, url: 'https://chatgpt.com/c/unknown' }
  ], 9);
  delete app.tabDocuments['3'];
  await app.reconcileBackgroundWindow({ background: true, managedConversations: ['main', 'worker', 'unknown'],
    primeConversationId: 'main' });
  expect(app.tabs.get(1)?.windowId).toBe(9);
  expect(app.tabs.get(2)?.windowId).toBe(10);
  expect(app.tabs.get(3)?.windowId).toBe(10);
  expect(app.move).not.toHaveBeenCalled();
});

it('uses a surviving normal Eve Browser window with no ChatGPT tabs before creating another window', async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'chrome://extensions/' }]);
  const helper = await app.createChatTab('https://chatgpt.com/plugins/plugin_asdk_app_test', true, false);
  expect(helper.windowId).toBe(9);
  expect(app.windowCreate).not.toHaveBeenCalled();
});

it('adopts an exact pending planner startup tab before it has a conversation', async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'https://chatgpt.com/?temporary-chat=true&eve-input=planner' }]);
  await app.reconcileBackgroundWindow({ background: true, inputs: [{ id: 'planner' }] });
  await app.createChatTab('https://chatgpt.com/?main', true);
  expect(app.windowCreate).not.toHaveBeenCalled();
  expect(app.stored.chatBackgroundWindow).toBe(9);
});

it('does not move a tab that navigated away after the policy snapshot', async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'https://chatgpt.com/c/main' },
    { id: 2, windowId: 10, url: 'https://chatgpt.com/c/worker' }], 10);
  app.get.mockResolvedValueOnce({ id: 1, windowId: 9, url: 'https://example.com/new-page' });
  await app.reconcileBackgroundWindow(policy);
  expect(app.move).not.toHaveBeenCalled();
});

it('reuses a surviving warm catalog helper after browser restart and a new discovery nonce', async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'https://chatgpt.com/?cos-model-catalog=11111111-1111-1111-1111-111111111111' }]);
  await app.reconcileBackgroundWindow({ background: true, modelCatalogRequest: { nonce: '22222222-2222-2222-2222-222222222222' } });
  await app.createChatTab('https://chatgpt.com/?eve-input=main', true);
  expect(app.windowCreate).not.toHaveBeenCalled();
  expect(app.stored.chatBackgroundWindow).toBe(9);
});

it('does not navigate or move a personal conversation carrying a catalog-looking query', async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'https://chatgpt.com/c/personal?cos-model-catalog=11111111-1111-1111-1111-111111111111' }]);
  expect(await app.reconcileBackgroundWindow({ background: true })).toBe(true);
  expect(app.tabs.get(1)?.url).toBe('https://chatgpt.com/c/personal?cos-model-catalog=11111111-1111-1111-1111-111111111111');
  expect(app.move).not.toHaveBeenCalled();
});

// Ported from Chat On Steroids 2.1.34 (d5211066): session storage is cleared on every extension
// reload (each self-update), so the window id is mirrored to local storage and adopted only while
// that window still holds nothing but ChatGPT tabs.
it('adopts its mirrored Background chats window after an extension reload', async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'https://chatgpt.com/c/main' }], undefined, 9);
  await app.createChatTab('https://chatgpt.com/c/recovered', true, false);
  expect(app.create).toHaveBeenCalledWith(expect.objectContaining({ windowId: 9 }));
  expect(app.windowCreate).not.toHaveBeenCalled();
  expect(app.stored.chatBackgroundWindow).toBe(9);
});

it("does not move a user's own tab when a mirrored mixed window is still the only live Eve Browser window", async () => {
  const app = harness([{ id: 1, windowId: 9, url: 'https://chatgpt.com/c/main' }, { id: 2, windowId: 9, url: 'https://example.com/' }], undefined, 9);
  await app.createChatTab('https://chatgpt.com/c/recovered', true, false);
  expect(app.windowCreate).not.toHaveBeenCalled();
  expect(app.create).toHaveBeenCalledWith(expect.objectContaining({ windowId: 9, active: false }));
  expect(app.tabs.get(2)!.windowId).toBe(9);
  expect(app.move).not.toHaveBeenCalled();
});

it('mirrors a newly created Background chats window to local storage', async () => {
  const app = harness([]);
  await app.createChatTab('https://chatgpt.com/c/first', true, false);
  const id = app.windowCreate.mock.results[0]!.value;
  expect(app.local.chatBackgroundWindowMirror).toBe((await id).id);
});
