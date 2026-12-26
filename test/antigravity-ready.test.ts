import { afterEach, describe, expect, it, vi } from 'vitest';
import { createReadyRuns } from '../src/main/antigravity-ready.js';

const open = () => new AbortController().signal;

function program() {
  const runs: Array<{ signal: AbortSignal; prompt?: string; die: (error: Error) => void }> = [];
  const start = (task: Promise<string>, signal: AbortSignal, onPrompt: () => void) => new Promise<string>((resolve, reject) => {
    const run: (typeof runs)[number] = { signal, die: reject };
    runs.push(run);
    signal.addEventListener('abort', () => reject(new Error('ANTIGRAVITY_ABORTED')), { once: true });
    void task.then(prompt => { run.prompt = prompt; onPrompt(); resolve(`answer to ${prompt}`); });
  });
  return { runs, start };
}

afterEach(() => { vi.useRealTimers(); });

describe('an Antigravity program that waits for the next step', () => {
  it('starts the next program after an answer, and gives each one a single prompt', async () => {
    const { runs, start } = program();
    const ready = createReadyRuns();
    expect(await ready.ask('a', 'one', open(), start)).toBe('answer to one');
    expect(runs).toHaveLength(2);
    expect(runs[1]!.prompt).toBeUndefined();
    expect(await ready.ask('a', 'two', open(), start)).toBe('answer to two');
    expect(runs.map(run => run.prompt)).toEqual(['one', 'two', undefined]);
    ready.stop();
    expect(runs[2]!.signal.aborted).toBe(true);
  });

  it('never uses a program that was started with another model, account or key', async () => {
    const { runs, start } = program();
    const ready = createReadyRuns();
    await ready.ask('a', 'one', open(), start);
    await ready.ask('b', 'two', open(), start);
    expect(runs[1]!.signal.aborted).toBe(true);
    expect(runs[1]!.prompt).toBeUndefined();
    ready.stop();
  });

  it('starts a new one when the waiting program has ended', async () => {
    const { runs, start } = program();
    const ready = createReadyRuns();
    await ready.ask('a', 'one', open(), start);
    runs[1]!.die(new Error('ANTIGRAVITY_PROCESS_EXITED'));
    await Promise.resolve();
    expect(await ready.ask('a', 'two', open(), start)).toBe('answer to two');
    ready.stop();
  });

  it('does not ask again when a program fails after it got the prompt', async () => {
    let calls = 0;
    const ready = createReadyRuns();
    const start = async (task: Promise<string>, _signal: AbortSignal, onPrompt: () => void) => {
      const prompt = await task;
      onPrompt();
      calls += 1;
      if (prompt === 'two') throw new Error('ANTIGRAVITY_PROVIDER_QUOTA_EXHAUSTED');
      return prompt;
    };
    await ready.ask('a', 'one', open(), start);
    await expect(ready.ask('a', 'two', open(), start)).rejects.toThrow('QUOTA');
    expect(calls).toBe(2);
    ready.stop();
  });

  it('stops the running program when the step is cancelled, and starts no other', async () => {
    const starts: AbortSignal[] = [];
    const ready = createReadyRuns();
    const cancel = new AbortController();
    const asked = ready.ask('a', 'one', cancel.signal, (_task, signal) => new Promise((_resolve, reject) => {
      starts.push(signal);
      signal.addEventListener('abort', () => reject(new Error('ANTIGRAVITY_ABORTED')));
    }));
    cancel.abort();
    await expect(asked).rejects.toThrow('ABORTED');
    expect(starts).toHaveLength(1);
    expect(starts[0]!.aborted).toBe(true);
  });

  it('ends a program that nobody used, and starts none after Echo has closed', async () => {
    vi.useFakeTimers();
    const { runs, start } = program();
    const ready = createReadyRuns({ readyMs: 1000 });
    await ready.ask('a', 'one', open(), start);
    vi.advanceTimersByTime(1001);
    expect(runs[1]!.signal.aborted).toBe(true);
    const asked = ready.ask('a', 'two', open(), start);
    ready.stop();
    await asked;
    expect(runs).toHaveLength(3);
  });
});
