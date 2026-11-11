/**
 * Keeps an already-authorized Copilot gateway sign-in renewed while Eve is running.
 *
 * It calls only the gateway's health and sign-in renewal: never a chat, never the gateway launcher
 * and never the Edge sign-in window. Timers do not fire while the computer sleeps or is off; a
 * resume checks once, after the network has had time to return.
 */
import { copilotHealth, renewCopilotAuth, type CopilotHealth, type CopilotRenewal } from './copilot-client.js';
import { logInfo } from './logger.js';

const CHECK_MS = 5 * 60_000;
const RESUME_DELAY_MS = 20_000;
/** Renew this long before the access token expires, so a returning user's first send does not wait. */
const RENEW_BEFORE_SECONDS = 10 * 60;
/** Inside this window the gateway may try its private profile for a new 24-hour chain. */
const EXTEND_BEFORE_SECONDS = 4 * 60 * 60;
const MAX_BACKOFF_MS = 60 * 60_000;

export type CopilotKeepOutcome = CopilotRenewal | 'idle' | 'unavailable';

export interface CopilotAuthKeeperDeps {
  health: () => Promise<CopilotHealth>;
  renew: (extend: boolean) => Promise<{ state: CopilotRenewal }>;
  now: () => number;
  log: (line: string) => void;
}

export interface CopilotAuthKeeper {
  /** One bounded pass; concurrent callers share it. */
  check(): Promise<CopilotKeepOutcome>;
  /** The computer woke or was unlocked: forget any backoff and check soon. */
  resumed(): void;
  stop(): void;
}

export function createCopilotAuthKeeper(deps: CopilotAuthKeeperDeps): CopilotAuthKeeper {
  let failures = 0;
  let notBefore = 0;
  let running: Promise<CopilotKeepOutcome> | null = null;
  let reported: CopilotKeepOutcome | null = null;
  let resumeTimer: ReturnType<typeof setTimeout> | null = null;

  const report = (outcome: CopilotKeepOutcome): CopilotKeepOutcome => {
    if (outcome !== reported && outcome !== 'idle') deps.log('Copilot sign-in keeper: ' + outcome);
    reported = outcome;
    return outcome;
  };

  async function pass(): Promise<CopilotKeepOutcome> {
    if (deps.now() < notBefore) return 'idle';
    let health: CopilotHealth;
    try {
      health = await deps.health();
    } catch {
      return 'unavailable'; // Not running, or not this Eve's gateway. It is never started from here.
    }
    // Nothing a timer may do: nobody signed in, or Microsoft wants the human. No loop either way.
    if (health.authState === 'sign_in_required' || health.authState === 'reauth_required') return report(health.authState);
    const expiring = health.authState === 'refreshable' ||
      (health.accessExpiresIn !== null && health.accessExpiresIn < RENEW_BEFORE_SECONDS);
    const extend = health.renewableFor !== null && health.renewableFor < EXTEND_BEFORE_SECONDS;
    if (!expiring && !extend) {
      failures = 0;
      return report('idle');
    }
    let state: CopilotRenewal;
    try {
      state = (await deps.renew(extend)).state;
    } catch {
      state = 'offline'; // The gateway did not answer in time; treat it like any transient failure.
    }
    if (state === 'offline') {
      failures += 1;
      notBefore = deps.now() + Math.min(MAX_BACKOFF_MS, CHECK_MS * 2 ** failures);
    } else {
      failures = 0;
    }
    return report(state);
  }

  return {
    check() {
      running ??= pass().finally(() => { running = null; });
      return running;
    },
    resumed() {
      failures = 0;
      notBefore = 0;
      if (resumeTimer) clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => { resumeTimer = null; void this.check(); }, RESUME_DELAY_MS);
      resumeTimer.unref?.();
    },
    stop() {
      if (resumeTimer) clearTimeout(resumeTimer);
      resumeTimer = null;
    }
  };
}

/** Electron's powerMonitor, as far as the keeper needs it. */
interface PowerEvents { on(event: 'resume' | 'unlock-screen', listener: () => void): unknown }

export function startCopilotAuthKeeper(power: PowerEvents): CopilotAuthKeeper {
  const keeper = createCopilotAuthKeeper({
    health: () => copilotHealth(),
    renew: (extend) => renewCopilotAuth({ extend, profile: true }),
    now: Date.now,
    log: logInfo
  });
  setInterval(() => void keeper.check(), CHECK_MS).unref();
  power.on('resume', () => keeper.resumed());
  power.on('unlock-screen', () => keeper.resumed());
  void keeper.check();
  return keeper;
}
