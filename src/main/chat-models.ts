import { REASONING_EFFORTS } from '../shared/session.js';
import { randomUUID } from 'node:crypto';
import { wakeBrowserWork } from './browser-wake.js';
import { z } from 'zod';
import { logInfo } from './logger.js';
import type { ChatModelCatalog } from '../shared/chat-models.js';
import { readDurable, writeDurableSoon } from './durable.js';
const observation = z.object({
  nonce: z.string().uuid(),
  error: z.enum(['picker_unavailable', 'paid_picker_unreadable', 'model_unconfirmed', 'power_unknown', 'power_unconfirmed', 'power_changed', 'restore_failed', 'inspection_failed', 'versions_skipped']).optional(),
  nativeDefault: z.literal(true).optional(),
  models: z.array(z.object({
    id: z.string().min(1).max(80).regex(/^[a-zA-Z0-9._-]+$/),
    label: z.string().trim().min(1).max(80),
    efforts: z.array(z.enum(REASONING_EFFORTS)).max(REASONING_EFFORTS.length),
    aliases: z.array(z.string().min(1).max(80).regex(/^[a-zA-Z0-9._-]+$/)).max(20).optional()
  }).strict()).min(1).max(20).nullable()
}).strict();
let catalog: ChatModelCatalog = { state: 'unknown', requestedAt: null, observedAt: null, models: [] };
let request: { nonce: string; expiresAt: number; allowOpen: boolean } | null = null;
let deadline: ReturnType<typeof setTimeout> | null = null;
let launch: { nonce: string; allowOpen: boolean; work: Promise<void> } | null = null;
let changed = (): void => {};
let wake: ((nonce: string, allowOpen: boolean) => Promise<void>) | null = null;
export async function restoreChatModels(): Promise<void> {
  const saved = z.object({ observedAt: z.number().finite().positive(), models: observation.shape.models.unwrap() }).strict().safeParse(await readDurable('chat-models'));
  if (!saved.success || request || catalog.state !== 'unknown') return;
  const models = saved.data.models;
  if (new Set(models.map(model => model.id)).size !== models.length || models.some(model => new Set(model.efforts).size !== model.efforts.length)) return;
  catalog = { state: 'ready', requestedAt: null, observedAt: saved.data.observedAt, models };
}
function failed(error: string): void {
  catalog = { ...catalog, state: catalog.models.length || catalog.nativeDefault ? 'ready' : 'unavailable', error };
}
export function configureChatModelDiscovery(options: { changed: () => void; wake: (nonce: string, allowOpen: boolean) => Promise<void> }): void { changed = options.changed; wake = options.wake; }
function scheduleDeadline(at: number): void {
  if (deadline) clearTimeout(deadline);
  deadline = setTimeout(() => { deadline = null; expire(); changed(); wakeBrowserWork(); }, Math.max(0, at - Date.now()));
  deadline.unref?.();
}
function expire(): void {
  if (request && Date.now() >= request.expiresAt) { logInfo(`model discovery expired id=${request.nonce}`); request = null; failed('Model discovery timed out. Check ChatGPT is signed in, then retry.'); }
}
export function getChatModels(): ChatModelCatalog {
  expire(); return structuredClone(catalog);
}
export function requestChatModels(allowOpen = true): ChatModelCatalog {
  expire();
  if (!request) {
    const now = Date.now(); request = { nonce: randomUUID(), expiresAt: now + 120000, allowOpen };
    logInfo(`model discovery requested id=${request.nonce}`);
    catalog = { ...catalog, state: 'pending', requestedAt: now, error: undefined };
    scheduleDeadline(request.expiresAt);
    changed();
    wakeBrowserWork();
  } else if (allowOpen && !request.allowOpen) {
    request.allowOpen = true;
    wakeBrowserWork();
  }
  return getChatModels();
}
/** A passive settings refresh rechecks eligible existing browser pages, but never opens a
 * Chrome document. It is distinct from the one passive startup probe and from an explicit
 * user-selected Reload action that permits opening the dedicated browser profile. */
export async function startChatModelDiscovery(allowOpen = true, refreshExisting = false): Promise<ChatModelCatalog> {
  // Showing an existing app window is neither a refresh nor permission to open Chrome.
  // Only the explicit settings-model surface opts into refreshExisting.
  if (!allowOpen && !refreshExisting && catalog.state !== 'unknown') return getChatModels();
  requestChatModels(allowOpen);
  // An earlier explicit refresh may still be waiting for browser observation.
  // A later passive settings read must not re-dispatch its browser-open authority.
  if (!allowOpen && request?.allowOpen) return getChatModels();
  const nonce = request!.nonce;
  if (!launch || launch.nonce !== nonce || (request!.allowOpen && !launch.allowOpen)) {
    const previous = launch?.work;
    const attempt = { nonce, allowOpen: request!.allowOpen, work: Promise.resolve() };
    const work = (async () => {
      try {
        if (previous) await previous;
        if (request?.nonce !== nonce) return;
        if (!wake) throw new Error('Model discovery is not ready');
        await wake(nonce, attempt.allowOpen);
        // Dispatch is not observation completion; model_catalog is the completion signal.
        logInfo(`model discovery browser wake dispatched id=${nonce}`);
      }
      catch (error) {
        if (request?.nonce !== nonce) return;
        request = null;
        if (deadline) clearTimeout(deadline); deadline = null;
        failed(`${(error as Error).message}. Retry model discovery.`.slice(0, 240));
        changed(); wakeBrowserWork();
      }
    })();
    attempt.work = work;
    launch = attempt;
  }
  const attempt = launch;
  await attempt.work;
  // A completed OS handoff is not browser lifetime. A later explicit opening
  // must reach the shared startup owner again if Chrome exited in the meantime.
  if (launch === attempt) launch = null;
  return getChatModels();
}
export function pendingChatModelRequest(): { nonce: string; expiresAt: number; allowOpen: boolean } | null {
  expire(); return request ? { ...request } : null;
}
export function observeChatModels(raw: unknown): boolean {
  expire(); const parsed = observation.safeParse(raw);
  if (!parsed.success || !request || parsed.data.nonce !== request.nonce) return false;
  const models = parsed.data.models;
  if (parsed.data.nativeDefault && (models !== null || parsed.data.error)) return false;
  if (models && (new Set(models.map(model => model.id)).size !== models.length ||
    models.some(model => new Set(model.efforts).size !== model.efforts.length))) return false;
  logInfo(`model discovery observed id=${request.nonce} models=${models?.length ?? 0} native_default=${parsed.data.nativeDefault === true} elapsed_ms=${Date.now() - (catalog.requestedAt ?? Date.now())} error=${parsed.data.error ?? 'none'}`);
  const error = parsed.data.error === 'paid_picker_unreadable'
    ? 'ChatGPT displays a paid reasoning level, but its model picker could not be read. The current model was not changed. Retry discovery after the picker loads.'
    : parsed.data.error === 'picker_unavailable'
    ? 'ChatGPT\'s native model picker could not be read. If your account shows only Think and no model picker, model discovery is not supported for that interface yet.'
    : 'ChatGPT model choices could not be read. Open ChatGPT in the selected browser and check its model picker, then retry.';
  if (models && parsed.data.error === 'versions_skipped') {
    catalog = { ...catalog, state: 'ready', models, nativeDefault: false, observedAt: Date.now(),
      error: 'Some ChatGPT model versions (for example under Older models) could not be read, so this list may be incomplete. A model missing here is not proven unavailable.' };
    writeDurableSoon('chat-models', { observedAt: catalog.observedAt, models });
  } else if (models) {
    catalog = { ...catalog, state: 'ready', models, nativeDefault: false, observedAt: Date.now(), error: undefined };
    writeDurableSoon('chat-models', { observedAt: catalog.observedAt, models });
  } else if (parsed.data.nativeDefault) {
    catalog = { ...catalog, state: 'ready', models: [], nativeDefault: true, observedAt: Date.now(), error: undefined };
  } else if (parsed.data.error === 'paid_picker_unreadable') {
    // Fresh provider evidence contradicts an earlier ambiguous native-default
    // classification. Preserve proven catalog rows, but never manufacture new ones.
    catalog = { ...catalog, nativeDefault: false, state: catalog.models.length ? 'ready' : 'unavailable', error };
  } else failed(error);
  request = null;
  if (deadline) clearTimeout(deadline); deadline = null;
  changed(); wakeBrowserWork(); return true;
}
export function resetChatModelsForTests(): void {
  if (deadline) clearTimeout(deadline); deadline = null; launch = null;
  request = null; catalog = { state: 'unknown', requestedAt: null, observedAt: null, models: [] };
}
