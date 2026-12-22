import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../extension/content.js', import.meta.url), 'utf8');
const section = source.slice(source.indexOf('  let pluginRefreshBusy = false;'), source.indexOf('  function catalogPageReady('));
const background = readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
// The background slices below close tabs through the logged-close helper; an unpaired harness never reports.
const tabLog = `let token = null; let disconnected = false;
${background.slice(background.indexOf('function tabMarkers('), background.indexOf('/** Bound waiting for a page'))}`;
const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const tools = [{ name: 'read', description: 'Read current.', inputSchema: { type: 'object' } }];
function workflow(options: { unchanged?: boolean; deny?: boolean; navigateDuringClaim?: boolean; refreshAvailable?: boolean; verifyOnly?: boolean } = {}) {
  let refreshed = false;
  const click = vi.fn(() => { refreshed = true; });
  const context = vm.createContext({ URL, alive: true, generating: false, epoch: 1,
    location: { pathname: '/', href: `https://chatgpt.com/?eve-plugin-refresh=${id}#settings/Plugins/plugin_asdk_app_synthetic` },
    CLF_DOM: { generating: () => false, pluginManagementIdle: () => true,
      pluginRefreshView: () => ({ appId: 'asdk_app_synthetic', refresh: options.refreshAvailable === false ? null : { click }, tools: options.unchanged || refreshed ? tools : [{ ...tools[0], description: 'Old description.' }] }) }
  });
  const ask = vi.fn(async (message: { action: string }) => {
    if (message.action === 'claim' && options.navigateDuringClaim) context.epoch = 2;
    return { data: { ok: !(message.action === 'claim' && options.deny) } };
  });
  context.ask = ask;
  vm.runInContext(`${section}\nwaitPageView = async (read, current) => current() ? read() : null; globalThis.run = refreshManagedPlugin;`, context);
  return { click, ask, run: () => (context.run as Function)({ id, appId: 'asdk_app_synthetic', connectorName: 'ParadigmEve', tools, verifyOnly: options.verifyOnly === true }) };
}
it('claims before exactly one click and completes only a newly observed matching schema', async () => {
  const h = workflow();
  expect(await h.run()).toBe(true);
  expect(h.click).toHaveBeenCalledTimes(1);
  expect(h.ask.mock.calls.map(([message]) => message.action)).toEqual(['claim', 'complete']);
  expect(h.ask.mock.invocationCallOrder[0]).toBeLessThan(h.click.mock.invocationCallOrder[0]!);
});
it.each([false, true])('waits for readable tool schemas before claim (navigation=%s)', async navigate => {
  const dom = new JSDOM('<html><body></body></html>');
  let ready = false, refreshed = false;
  const click = vi.fn(() => { refreshed = true; });
  const ask = vi.fn(async () => ({ data: { ok: true } }));
  const context = vm.createContext({ URL, setTimeout, clearTimeout, setInterval, clearInterval, pageViewChecks: new Set(), MutationObserver: dom.window.MutationObserver,
    document: dom.window.document, alive: true, generating: false, epoch: 1, ask,
    location: { pathname: '/', href: `https://chatgpt.com/?eve-plugin-refresh=${id}#settings/Plugins/plugin_asdk_app_synthetic` },
    CLF_DOM: { generating: () => false, pluginManagementIdle: () => true,
      pluginRefreshView: () => ({ appId: 'asdk_app_synthetic', refresh: { click },
        tools: ready ? (refreshed ? tools : [{ ...tools[0], description: 'Old' }]) : null }) }
  });
  vm.runInContext(`${section}\nglobalThis.run = refreshManagedPlugin;`, context);
  const pending = (context.run as Function)({ id, appId: null, connectorName: 'ParadigmEve', tools });
  expect(ask).not.toHaveBeenCalled(); expect(click).not.toHaveBeenCalled();
  ready = true;
  if (navigate) context.epoch = 2;
  dom.window.document.body.setAttribute('data-hydrated', 'true');
  expect(await pending).toBe(!navigate);
  expect(click).toHaveBeenCalledTimes(navigate ? 0 : 1);
  expect(context.pageViewChecks.size).toBe(0);
  expect(ask.mock.calls.length).toBe(navigate ? 0 : 2);
  dom.window.close();
});

it('keeps slow provider settings hydration pending beyond the old eight-second window', async () => {
  vi.useFakeTimers();
  const dom = new JSDOM('<html><body></body></html>');
  const ask = vi.fn(async () => ({ data: { ok: true } }));
  let ready = false;
  const context = vm.createContext({ URL, Date, setTimeout, clearTimeout, setInterval, clearInterval,
    pageViewChecks: new Set(), MutationObserver: dom.window.MutationObserver,
    document: dom.window.document, alive: true, generating: false, epoch: 1, ask,
    location: { pathname: '/settings/plugins-settings/plugin_asdk_app_synthetic', hash: '',
      href: `https://chatgpt.com/settings/plugins-settings/plugin_asdk_app_synthetic?eve-plugin-refresh=${id}` },
    CLF_DOM: { generating: () => false, pluginManagementIdle: () => true,
      pluginRefreshView: () => ready ? { appId: 'asdk_app_synthetic', refresh: null, tools } : null }
  });
  try {
    vm.runInContext(`${section}\nglobalThis.run = refreshManagedPlugin;`, context);
    const pending = (context.run as Function)({ id, appId: 'asdk_app_synthetic', connectorName: 'ParadigmEve', tools });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ask).not.toHaveBeenCalled();
    ready = true;
    dom.window.document.body.setAttribute('data-hydrated', 'true');
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBe(true);
    expect(ask.mock.calls.map(([message]: any) => message.action)).toEqual(['current']);
    expect(context.pageViewChecks.size).toBe(0);
  } finally { dom.window.close(); vi.useRealTimers(); }
});
it('keeps a loading settings index pending and restores custody after its installed button drops the marker', async () => {
  const replace = vi.fn(), ask = vi.fn();
  let buttons: Array<{ click: () => void }> | null = null;
  const location = { pathname: '/', href: `https://chatgpt.com/?eve-plugin-refresh=${id}#settings/Plugins`, replace };
  const context = vm.createContext({ URL, alive: true, generating: false, epoch: 1, ask,
    location, history: { replaceState: replace },
    CLF_DOM: { generating: () => false, pluginManagementIdle: () => true, pluginInstalledButtons: () => buttons,
      pluginRefreshView: () => ({ appId: 'asdk_app_synthetic' }) }
  });
  vm.runInContext(`${section}\nwaitPageView = async (read, current) => current() ? read() : null; globalThis.run = refreshManagedPlugin;`, context);
  const run = () => (context.run as Function)({ id, appId: null, connectorName: 'ParadigmEve', tools });
  expect(await run()).toBe(false);
  expect(ask).not.toHaveBeenCalled(); // no durable missing-plugin verdict while loading
  buttons = [{ click: () => { location.href = 'https://chatgpt.com/#settings/Plugins/plugin_asdk_app_synthetic'; } }];
  expect(await run()).toBe(true);
  expect(replace).toHaveBeenCalledExactlyOnceWith(undefined, '', `https://chatgpt.com/?eve-plugin-refresh=${id}#settings/Plugins/plugin_asdk_app_synthetic`);
  expect(ask).not.toHaveBeenCalled();
});
it('records an already current schema without clicking Refresh and invalidating old chats', async () => {
  const h = workflow({ unchanged: true });
  expect(await h.run()).toBe(true);
  expect(h.click).not.toHaveBeenCalled();
  expect(h.ask.mock.calls.map(([message]) => message.action)).toEqual(['current']);
});
it('records an already current schema when the workspace exposes no Refresh control', async () => {
  const h = workflow({ unchanged: true, refreshAvailable: false });
  expect(await h.run()).toBe(true);
  expect(h.click).not.toHaveBeenCalled();
  expect(h.ask.mock.calls.map(([message]) => message.action)).toEqual(['current']);
});
it('completes an already-claimed matching schema without authorizing another Refresh click', async () => {
  const h = workflow({ unchanged: true, verifyOnly: true });
  expect(await h.run()).toBe(true);
  expect(h.click).not.toHaveBeenCalled();
  expect(h.ask.mock.calls.map(([message]) => message.action)).toEqual(['complete']);
});
it('never clicks again while an already-claimed schema still looks stale', async () => {
  const h = workflow({ verifyOnly: true });
  expect(await h.run()).toBe(false);
  expect(h.click).not.toHaveBeenCalled();
  expect(h.ask).not.toHaveBeenCalled();
});
it('stops automatic retry when a changed schema has no Refresh control', async () => {
  const h = workflow({ refreshAvailable: false });
  expect(await h.run()).toBe(true);
  expect(h.click).not.toHaveBeenCalled();
  expect(h.ask.mock.calls.map(([message]) => message.action)).toEqual(['manual']);
  expect(h.ask.mock.calls[0]?.[0]).toMatchObject({
    appId: 'asdk_app_synthetic',
    connectorName: 'ParadigmEve',
    tools: [{ name: 'read', description: 'Old description.' }]
  });
});
it('opens an enrolled exact App Id directly on its own marked plugin page without name discovery', async () => {
  const code = background.slice(background.indexOf('let pluginRefreshFlight = null;'), background.indexOf('async function catalogProbe('));
  const create = vi.fn(async () => ({ id: 9 }));
  const context = vm.createContext({ URL, setTimeout, clearTimeout, CHATGPT_TAB_URLS: ['https://chatgpt.com/*'],
    call: async () => ({ ok: true, data: { requests: [{ id, appId: 'asdk_app_synthetic', surface: 'core' }] } }), createChatTab: create,
    chrome: { storage: { session: { get: async () => ({}), set: async () => {} } }, tabs: { query: async () => [] } }
  });
  vm.runInContext(`${tabLog}\n${code}\nglobalThis.run = inspectRequestedPluginRefresh;`, context);
  await (context.run as Function)([{ surface: 'core' }], true);
  expect(create).toHaveBeenCalledExactlyOnceWith(`https://chatgpt.com/settings/plugins-settings/plugin_asdk_app_synthetic?eve-plugin-refresh=${id}`, true, false);
});
it.each([
  { label: 'retained verify-only owner', retainedOwner: true, verifyOnly: true },
  { label: 'missing owner after Companion restart', retainedOwner: false, verifyOnly: false }
])('retargets a generic settings helper to the exact installed Eve plugin ($label)', async ({ retainedOwner, verifyOnly }) => {
  const code = background.slice(background.indexOf('let pluginRefreshFlight = null;'), background.indexOf('async function catalogProbe('));
  const tab = { id: 7, url: `https://chatgpt.com/settings/plugins-settings?eve-plugin-refresh=${id}`, pinned: false };
  const update = vi.fn(async (_id: number, patch: { url: string }) => { tab.url = patch.url; return tab; });
  const saved: Record<string, any> = retainedOwner ? { pluginRefreshOwner: { id, tab: 7 } } : {};
  const sendMessage = vi.fn();
  const create = vi.fn();
  const context = vm.createContext({ URL, setTimeout, clearTimeout, CHATGPT_TAB_URLS: ['https://chatgpt.com/*'],
    call: async () => ({ ok: true, data: { requests: [{ id, appId: 'asdk_app_synthetic', verifyOnly }] } }),
    createChatTab: create,
    chrome: { storage: { session: { get: async (key: string) => ({ [key]: saved[key] }), set: async (next: object) => Object.assign(saved, next) } },
      tabs: { query: async () => [tab], get: async () => tab, update, sendMessage } }
  });
  vm.runInContext(`${tabLog}\n${code}\nglobalThis.run = inspectRequestedPluginRefresh;`, context);
  await (context.run as Function)([{ surface: 'core' }], false);
  expect(update).toHaveBeenCalledExactlyOnceWith(7, { url: `https://chatgpt.com/settings/plugins-settings/plugin_asdk_app_synthetic?eve-plugin-refresh=${id}` });
  expect(create).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  expect(saved.pluginRefreshOwner).toEqual({ id, tab: 7, ...(verifyOnly ? { verifyOnly: true } : {}) });
});
// 2026-10-12: the helper was forced onto the settings view instead of the plugin and never refreshed.
it.each([
  'https://chatgpt.com/plugins/plugin_asdk_app_synthetic',
  'https://chatgpt.com/settings/plugins-settings/plugin_asdk_app_synthetic'
])('hands the refresh to a marked helper already on the exact plugin page (%s)', async page => {
  const code = background.slice(background.indexOf('let pluginRefreshFlight = null;'), background.indexOf('async function catalogProbe('));
  const tab = { id: 7, url: `${page}?eve-plugin-refresh=${id}`, pinned: false };
  const update = vi.fn();
  const sendMessage = vi.fn(async () => true);
  const saved: Record<string, any> = { pluginRefreshOwner: { id, tab: 7 } };
  const context = vm.createContext({ URL, setTimeout, clearTimeout, CHATGPT_TAB_URLS: ['https://chatgpt.com/*'],
    call: async () => ({ ok: true, data: { requests: [{ id, appId: 'asdk_app_synthetic' }] } }),
    createChatTab: vi.fn(),
    chrome: { storage: { session: { get: async (key: string) => ({ [key]: saved[key] }), set: async (next: object) => Object.assign(saved, next) } },
      tabs: { query: async () => [tab], get: async () => tab, update, sendMessage } }
  });
  vm.runInContext(`${tabLog}
${code}
globalThis.run = inspectRequestedPluginRefresh;`, context);
  await (context.run as Function)([{ surface: 'core' }], false);
  expect(update).not.toHaveBeenCalled();
  expect(sendMessage).toHaveBeenCalledWith(7, { type: 'clf-plugin-refresh', request: { id, appId: 'asdk_app_synthetic' } });
});
it('restores the known plugin route and verify-only fence together after the refresh marker was stripped', async () => {
  const code = background.slice(background.indexOf('let pluginRefreshFlight = null;'), background.indexOf('async function catalogProbe('));
  const tab = { id: 7, url: 'https://chatgpt.com/settings/plugins-settings', pinned: false };
  const update = vi.fn();
  const sendMessage = vi.fn();
  const saved: Record<string, any> = { pluginRefreshOwner: { id, tab: 7 } };
  const context = vm.createContext({ URL, setTimeout, clearTimeout, CHATGPT_TAB_URLS: ['https://chatgpt.com/*'],
    call: async () => ({ ok: true, data: { requests: [{ id, appId: 'asdk_app_synthetic', verifyOnly: true }] } }),
    createChatTab: vi.fn(),
    chrome: { storage: { session: { get: async (key: string) => ({ [key]: saved[key] }), set: async (next: object) => Object.assign(saved, next) } },
      tabs: { query: async () => [tab], get: async () => tab, update, sendMessage } }
  });
  vm.runInContext(`${tabLog}\n${code}\nglobalThis.run = inspectRequestedPluginRefresh;`, context);
  await (context.run as Function)([{ surface: 'core' }], false);
  expect(update).toHaveBeenCalledExactlyOnceWith(7, { url: `https://chatgpt.com/settings/plugins-settings/plugin_asdk_app_synthetic?eve-plugin-refresh=${id}` });
  expect(sendMessage).not.toHaveBeenCalled();
  expect(saved.pluginRefreshOwner).toEqual({ id, tab: 7, verifyOnly: true });
});
it('migrates an active legacy refresh owner to the Eve marker before reusing its tab', async () => {
  const code = background.slice(background.indexOf('let pluginRefreshFlight = null;'), background.indexOf('async function catalogProbe('));
  const tab = { id: 7, url: `https://chatgpt.com/?cos-plugin-refresh=${id}#settings/Plugins`, pinned: false };
  const update = vi.fn(async (_id: number, patch: { url: string }) => { tab.url = patch.url; return tab; });
  const sendMessage = vi.fn();
  const saved: Record<string, unknown> = {};
  const context = vm.createContext({ URL, setTimeout, clearTimeout, CHATGPT_TAB_URLS: ['https://chatgpt.com/*'],
    call: async () => ({ ok: true, data: { requests: [{ id, appId: null, surface: 'core' }] } }), createChatTab: vi.fn(),
    chrome: { storage: { session: { get: async (key: string) => ({ [key]: saved[key] }), set: async (next: object) => Object.assign(saved, next) } },
      tabs: { query: async () => [tab], get: async () => tab, update, sendMessage, remove: vi.fn() } }
  });
  vm.runInContext(`${tabLog}\n${code}\nglobalThis.run = inspectRequestedPluginRefresh;`, context);
  await (context.run as Function)([{ surface: 'core' }], true);
  expect(update).toHaveBeenCalledExactlyOnceWith(7, { url: `https://chatgpt.com/?eve-plugin-refresh=${id}#settings/Plugins` });
  expect(sendMessage).not.toHaveBeenCalled();
  expect(saved.pluginRefreshOwner).toEqual({ id, tab: 7 });
});
it.each([{ deny: true }, { navigateDuringClaim: true }])('never clicks after denied claim or changed navigation: %j', async options => {
  const h = workflow(options);
  expect(await h.run()).toBe(false);
  expect(h.click).not.toHaveBeenCalled();
  // Once the page navigates, the old helper loses custody: it must not send a
  // failure on behalf of the replacement page either.
  expect(h.ask.mock.calls.map(([message]) => message.action)).toEqual(
    options.navigateDuringClaim ? ['claim'] : ['claim', 'fail']);
});
it.each(['unpinned', 'pinned', 'pinned-during-proof'])('reuses management tabs and respects pinning (%s)', async mode => {
  const code = background.slice(background.indexOf('let pluginRefreshFlight = null;'), background.indexOf('async function catalogProbe('));
  let requests: object[] = [{ id }];
  const tabs = [{ id: 7, url: `https://chatgpt.com/?eve-plugin-refresh=${id}#settings/Plugins`, pinned: false }, { id: 8, url: 'https://chatgpt.com/c/user-conversation', pinned: false }];
  const create = vi.fn(async () => ({ id: 9 }));
  const remove = vi.fn();
  const sendMessage = vi.fn(async (): Promise<object> => ({ ok: true }));
  const context = vm.createContext({ URL, setTimeout, clearTimeout, CHATGPT_TAB_URLS: ['https://chatgpt.com/*'],
    call: async () => ({ ok: true, data: { requests } }), createChatTab: create,
    chrome: { storage: { session: { get: async () => ({}), set: async () => {} } }, tabs: { query: async () => tabs, get: async (id: number) => tabs.find(tab => tab.id === id), remove, sendMessage } }
  });
  vm.runInContext(`${tabLog}\n${code}\nglobalThis.run = inspectRequestedPluginRefresh;`, context);
  const run = () => (context.run as Function)([{ surface: 'core' }], true);
  await Promise.all([run(), run()]);
  expect(create).not.toHaveBeenCalled();
  expect(sendMessage).toHaveBeenCalledTimes(1);
  requests = [{ id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff' }];
  sendMessage.mockRejectedValueOnce(new Error('old document unavailable'));
  await run();
  expect(create).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  requests = [];
  tabs[0]!.pinned = mode === 'pinned';
  sendMessage.mockImplementation(async () => {
    if (mode === 'pinned-during-proof') tabs[0]!.pinned = true;
    return { safe: true };
  });
  await run();
  if (mode === 'unpinned') expect(remove).toHaveBeenCalledExactlyOnceWith(7);
  else expect(remove).not.toHaveBeenCalled();
});

// The newer shell redirects `/#settings/Plugins/plugin_<app>` to a real path and keeps our query.
// Unrecognised there, every Companion reload opened another helper window for the same request and
// none was ever reused or closed (ParadigmEve 2026-09-29; upstream chat-on-steroids 534d3ae).
const pathRouted = `https://chatgpt.com/settings/plugins-settings/plugin_asdk_app_synthetic?eve-plugin-refresh=${id}`;
it('reuses and retires helper tabs on the path-routed settings page too', async () => {
  const code = background.slice(background.indexOf('let pluginRefreshFlight = null;'), background.indexOf('async function catalogProbe('));
  let requests: object[] = [{ id }];
  const tabs = [{ id: 7, url: pathRouted, pinned: false }];
  const create = vi.fn(async () => ({ id: 9 }));
  const remove = vi.fn();
  const sendMessage = vi.fn(async (): Promise<object> => ({ ok: true }));
  const context = vm.createContext({ URL, setTimeout, clearTimeout, CHATGPT_TAB_URLS: ['https://chatgpt.com/*'],
    call: async () => ({ ok: true, data: { requests } }), createChatTab: create,
    chrome: { storage: { session: { get: async () => ({}), set: async () => {} } }, tabs: { query: async () => tabs, get: async (tabId: number) => tabs.find(tab => tab.id === tabId), remove, sendMessage, update: vi.fn() } }
  });
  vm.runInContext(`${tabLog}\n${code}\nglobalThis.run = inspectRequestedPluginRefresh;`, context);
  const run = () => (context.run as Function)([{ surface: 'core' }], true);
  // No session owner record (a reloaded Companion): the existing helper is found by its marker, not reopened.
  await run();
  expect(create).not.toHaveBeenCalled();
  expect(sendMessage).toHaveBeenCalledWith(7, expect.objectContaining({ type: 'clf-plugin-refresh' }));
  requests = [];
  sendMessage.mockImplementation(async () => ({ safe: true }));
  await run();
  expect(remove).toHaveBeenCalledExactlyOnceWith(7);
});

it('owns the path-routed settings page, so an unreadable card is reported rather than silent', async () => {
  const ask = vi.fn(async (_message: { action: string; error?: string }) => ({ data: { ok: true } }));
  const context = vm.createContext({ URL, alive: true, generating: false, epoch: 1, ask,
    PLUGIN_REFRESH_MARKER: 'eve-plugin-refresh', LEGACY_PLUGIN_REFRESH_MARKER: 'cos-plugin-refresh',
    location: { pathname: '/settings/plugins-settings/plugin_asdk_app_synthetic', hash: '', href: pathRouted },
    CLF_DOM: { generating: () => false, pluginManagementIdle: () => true, pluginRefreshView: () => null }
  });
  vm.runInContext(`${section}\nwaitPageView = async (read, current) => current() ? read() : null; globalThis.run = refreshManagedPlugin;`, context);
  expect(await (context.run as Function)({ id, appId: 'asdk_app_synthetic', connectorName: 'Eve', tools })).toBe(false);
});
