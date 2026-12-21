export const DEFERRED_WAIT_MS = 20_000;
export const DEFERRED_KEEP_MS = 120_000;

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };
export type Deferred<T> = { state: 'pending' } | { state: 'ready'; value: T };

interface Entry {
  readonly outcome: Promise<Outcome<unknown>>;
  supersede: () => void;
}

const entries = new Map<string, Entry>();
let waitMs = DEFERRED_WAIT_MS;

export function setDeferredWaitForTests(ms: number | null): void {
  waitMs = ms ?? DEFERRED_WAIT_MS;
  if (ms === null) entries.clear();
}

export async function joinDeferred<T>(
  key: string | null,
  start: () => Promise<T>,
  options: { keepMs?: number; onDrop?: (value: T) => void } = {}
): Promise<Deferred<T>> {
  if (key === null) return { state: 'ready', value: await start() };
  let entry = entries.get(key);
  if (entry) entry.supersede();
  else {
    const created: Entry = {
      outcome: start().then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error })),
      supersede: () => undefined
    };
    entry = created;
    entries.set(key, created);
    void created.outcome.then(outcome => {
      setTimeout(() => {
        if (entries.get(key) !== created) return;
        entries.delete(key);
        if (outcome.ok) options.onDrop?.(outcome.value as T);
      }, options.keepMs ?? DEFERRED_KEEP_MS).unref();
    });
  }
  const current = entry;
  let timer: NodeJS.Timeout | undefined;
  const left = new Promise<null>(resolve => {
    current.supersede = () => resolve(null);
    timer = setTimeout(() => resolve(null), waitMs);
  });
  const outcome = await Promise.race([left, current.outcome]);
  clearTimeout(timer);
  if (!outcome || entries.get(key) !== current) return { state: 'pending' };
  entries.delete(key);
  if (!outcome.ok) throw outcome.error;
  return { state: 'ready', value: outcome.value as T };
}
