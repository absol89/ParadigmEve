import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parse } from '@babel/parser';
import { expect, it, vi } from 'vitest';

const source = readFileSync('extension/background.js', 'utf8');
const parsed = parse(source, { sourceType: 'script' });
function functionSource(name: string): string {
  const node = parsed.program.body.find(row => row.type === 'FunctionDeclaration' && row.id?.name === name);
  if (!node) throw new Error('Missing Companion function: ' + name);
  return source.slice(node.start!, node.end!);
}

it('keeps an input-only LAN wake separate from general browser maintenance', async () => {
  const includeAuxiliary: boolean[] = [];
  const scope = vm.runInNewContext(`${functionSource('maintain')}\nmaintain`, {
    maintenanceFlight: null,
    maintenanceAgain: false,
    maintenanceAuxiliaryDue: false,
    maintainOnce: async (auxiliary: boolean) => { includeAuxiliary.push(auxiliary); }
  }) as (woken?: boolean, inputOnly?: boolean) => Promise<void>;
  await scope(true, true);
  await scope(true, false);
  expect(includeAuxiliary).toEqual([false, true]);
  expect(source).toContain("event.data === 'wake-input') void maintain(true, true)");
});

it('offers peer-woken inputs only to an existing exact Prime, without refreshing a connector or touching other tabs', async () => {
  const prime = '11111111-2222-4333-8444-555555555555';
  const other = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const inputs = [
    { id: 'bbbbbbbb-2222-4333-8444-555555555555', conversationId: prime },
    { id: 'cccccccc-2222-4333-8444-555555555555', conversationId: other },
    { id: 'dddddddd-2222-4333-8444-555555555555', conversationId: prime, restartWake: true },
    { id: 'eeeeeeee-2222-4333-8444-555555555555', conversationId: prime, close: true }
  ];
  const offer = vi.fn(async (_inputs: typeof inputs, _background: boolean, _reusable: unknown, _active: unknown) => false);
  const connector = vi.fn();
  const repair = vi.fn();
  const reload = vi.fn();
  const windows = vi.fn();
  const connect = vi.fn();
  const tabs = [{ id: 8, url: `https://chatgpt.com/c/${prime}` },
    { id: 9, url: `https://chatgpt.com/c/${other}` }];
  const chrome = { tabs: { query: vi.fn(async () => tabs) }, windows: { create: windows } };
  const env = {
    token: 'paired', disconnected: false, port: 18765, CHATGPT_TAB_URLS: ['https://chatgpt.com/*'],
    chrome,
    currentWorkerDocuments: new Map<number, string>(),
    tabDocuments: {}, terminalDocuments: {}, retiredDocuments: {},
    conversationForTab: (tab: { url: string }) => tab.url.split('/c/')[1] ?? null,
    call: vi.fn(async () => ({ ok: true, data: { primeConversationId: prime, inputs, background: true,
      reusableConversations: [], inputOpeningIds: [] } })),
    cleanConversationId: (id: unknown) => typeof id === 'string' && id.length > 0 ? id : null,
    chatHostPrimeConversationId: null,
    connectWakeSocket: connect,
    deliverDesktopInputs: offer,
    inspectRequestedPluginRefresh: connector,
    performBrowserRepairs: repair,
    reloadForCompanionBuild: reload
  };
  const maintainOnce = vm.runInNewContext(`${functionSource('maintainOnce')}\nmaintainOnce`, env) as
    (auxiliary: boolean) => Promise<void>;
  await maintainOnce(false);
  expect(connect).toHaveBeenCalledOnce();
  expect(offer).toHaveBeenCalledOnce();
  expect(offer.mock.calls[0]?.[0]).toEqual([inputs[0]]);
  expect(offer.mock.calls[0]?.[1]).toBe(true);
  expect(connector).not.toHaveBeenCalled();
  expect(repair).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  expect(windows).not.toHaveBeenCalled();

  // A missing Prime must not grant another tab/window opening merely to deliver peer text.
  tabs.splice(0, 1);
  offer.mockClear();
  await maintainOnce(false);
  expect(offer).not.toHaveBeenCalled();
});
