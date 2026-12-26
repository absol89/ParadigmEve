export const READY_MS = 150_000;

type Start = (task: Promise<string>, signal: AbortSignal, onPrompt: () => void) => Promise<string>;

interface Run {
  key: string;
  give: (prompt: string) => void;
  stop: AbortController;
  result: Promise<string>;
  sent: boolean;
  over: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

export function createReadyRuns(options: { log?: (line: string) => void; readyMs?: number } = {}) {
  let ready: Run | null = null;
  let era = 0;

  const begin = (key: string, start: Start): Run => {
    let give!: (prompt: string) => void;
    const task = new Promise<string>(resolve => { give = resolve; });
    const stop = new AbortController();
    const run: Run = { key, give, stop, sent: false, over: false, result: Promise.resolve('') };
    run.result = start(task, stop.signal, () => { run.sent = true; }).finally(() => { run.over = true; });
    run.result.catch(() => undefined);
    return run;
  };

  const drop = (): void => {
    const old = ready;
    ready = null;
    if (!old) return;
    clearTimeout(old.timer);
    old.stop.abort();
  };

  const prepare = (key: string, start: Start): void => {
    if (ready && !ready.over && ready.key === key) return;
    drop();
    const run = begin(key, start);
    run.timer = setTimeout(() => { if (ready === run) drop(); }, options.readyMs ?? READY_MS);
    run.timer.unref?.();
    ready = run;
  };

  const finish = async (run: Run, prompt: string, signal: AbortSignal): Promise<string> => {
    const abort = (): void => run.stop.abort();
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    run.give(prompt);
    try { return await run.result; } finally { signal.removeEventListener('abort', abort); }
  };

  const ask = async (key: string, prompt: string, signal: AbortSignal, start: Start): Promise<string> => {
    signal.throwIfAborted();
    const before = era;
    const waiting = ready && ready.key === key && !ready.over ? ready : null;
    if (waiting) {
      clearTimeout(waiting.timer);
      ready = null;
    } else drop();
    options.log?.(`echo planner: Antigravity was ${waiting ? 'already started' : 'started for this step'}`);
    let answer: string;
    try {
      answer = await finish(waiting ?? begin(key, start), prompt, signal);
    } catch (error) {
      if (!waiting || waiting.sent || signal.aborted) throw error;
      answer = await finish(begin(key, start), prompt, signal);
    }
    signal.throwIfAborted();
    if (before === era) prepare(key, start);
    return answer;
  };

  return { ask, stop: (): void => { era += 1; drop(); } };
}
