/** One browser startup owner for explicit work and durable recovery. */
import { bridgeStatus, browserConversationOpen, browserWakeConnected } from './bridge.js';
import { isPreferredBrowserRunning } from './browser.js';
import { getConfig } from './config.js';
import { openParadigmEveChromeProfile, paradigmeEveBrowserWindowOpen, restoreMissingParadigmEveBrowserAfterInstall, restoreParadigmEveChromeSessionForRecovery } from './setup-assistant.js';

let waking: { lastSeenAt: number | null; selected: string; kind: 'forward' | 'cold' | 'recovery'; work: Promise<void>; failed: boolean; finished: boolean } | null = null;
const activeWakeProbes = new Set<Promise<void>>();
let preservedInstallStartup: Promise<'restored' | 'present' | 'unknown'> | null = null;
let preservedInstallSettled = false;

/** One quiet, restore-only attempt across the installer's repeated background signals. */
export function restorePreservedCompanionBrowserAfterInstall(): Promise<'restored' | 'present' | 'unknown'> {
  if (preservedInstallSettled) return Promise.resolve('present');
  if (preservedInstallStartup) return preservedInstallStartup;
  const task = (async () => {
    // A durable input/recovery may be probing browser absence before it has published `waking`.
    // Leave that episode to its authored owner; a later installer signal can retry if necessary.
    if (activeWakeProbes.size > 0) return 'unknown';
    return restoreMissingParadigmEveBrowserAfterInstall();
  })();
  preservedInstallStartup = task;
  void task.then((result) => { if (result !== 'unknown') preservedInstallSettled = true; }, () => {}).finally(() => {
    if (preservedInstallStartup === task) preservedInstallStartup = null;
  });
  return task;
}
/**
 * A second look after an install that found Eve's browser window already open.
 *
 * The installer's single startup census can see a dedicated window that Chrome is in the middle of
 * closing. On installed 2.4.7 c34/c35 (2026-11-12) that answered `present`, nothing was restored,
 * and the human had to open Chrome and the Prime chat by hand, which left Prime as the selected
 * tab. Once the Companion should have connected, a still-missing Companion with a twice-proved
 * absent window gets the same quiet restore-last-session; the exact Prime tab then follows from
 * the bridge's own two-pass census. A connected Companion or an unknown census changes nothing.
 */
export async function recheckCompanionBrowserAfterInstall(): Promise<'connected' | 'restored' | 'present' | 'unknown'> {
  if (browserWakeConnected()) return 'connected';
  if (preservedInstallStartup || activeWakeProbes.size > 0) return 'unknown';
  const result = await restoreMissingParadigmEveBrowserAfterInstall();
  return browserWakeConnected() && result === 'present' ? 'connected' : result;
}
/** One browser startup per absence episode, shared by authored sends, discovery and owed recovery. */
export function wakeBrowserUrl(url: string, retry = false, _backgroundStartup = false,
  authority?: { current(): boolean; exactPrime?: boolean }): Promise<void> {
  const work = runWakeBrowserUrl(url, retry, _backgroundStartup, authority);
  activeWakeProbes.add(work);
  void work.then(() => { activeWakeProbes.delete(work); }, () => { activeWakeProbes.delete(work); });
  return work;
}
async function runWakeBrowserUrl(url: string, retry = false, _backgroundStartup = false,
  authority?: { current(): boolean; exactPrime?: boolean }): Promise<void> {
  if (authority && !authority.current()) return;
  if (preservedInstallStartup) await preservedInstallStartup;
  if (authority && !authority.current()) return;
  const browser = await bridgeStatus();
  if (browserWakeConnected()) { waking = null; return; }
  const selected = getConfig().ui.chatBrowser ?? 'chrome';
  // The companion can be missing because its protocol is incompatible or MV3 is
  // suspended. Explicit authored/discovery work may hand its URL to a confirmed
  // running selected browser; durable recovery instead requires the absence of an
  // exact dedicated Eve window (on Windows), never forwarding into a restoring one.
  const prior = waking;
  // Restart/repair owns the dedicated profile, not every Chrome window on the machine.
  // The user's ordinary Chrome can be running while Eve's profile has no window; treating
  // that as browser presence leaves an exact queued Prime wake waiting indefinitely.
  // A missing/unknown dedicated-window census still fails closed rather than touching an
  // existing Eve tab with a live draft or an MV3-suspended Companion.
  const processState = authority && process.platform === 'win32'
    ? await paradigmeEveBrowserWindowOpen()
    : await isPreferredBrowserRunning();
  const absent = processState === false;
  const mayForwardToRunning = !authority && processState === true;
  // A settings change while the probe yielded revokes that browser's absence evidence.
  if (selected !== (getConfig().ui.chatBrowser ?? 'chrome')) return;
  // The process query yields. Off, a collected reply or a new navigation can revoke
  // the exact recovery meanwhile; a missing socket alone never proves Chrome exited.
  if (authority && !authority.current()) return;
  if (browserWakeConnected()) { waking = null; return; }
  if (!absent && !mayForwardToRunning) return;
  const kind: 'forward' | 'cold' | 'recovery' = authority ? 'recovery' : absent ? 'cold' : 'forward';
  if (retry && waking === prior && (waking?.failed || waking?.finished)) waking = null;
  // A restore-first Chrome recovery owns the cold-start episode. An authored send that
  // races it must wait for that same restored browser instead of starting a second Chrome
  // process/window just because its own intent would otherwise be an ordinary cold open.
  if (!authority && absent && waking?.lastSeenAt === browser.lastSeenAt && waking.selected === selected && waking.kind === 'recovery') {
    return waking.work;
  }
  // Until the extension registers, another explicit send belongs to the same startup.
  // A changed browser choice starts a distinct attempt without adopting the old family.
  if (waking?.lastSeenAt === browser.lastSeenAt && waking.selected === selected && waking.kind === kind) return waking.work;
  const work = (async () => {
    // Bridge-owned recovery work already has durable exact-chat authority. When Chrome itself is
    // absent, give its dedicated ParadigmEve profile the first chance to restore the previous
    // session (including human tabs) and invoke the native Restore-pages affordance. The Companion
    // service worker's normal maintenance pass then scans those restored tabs before opening an
    // exact missing conversation for stop/compaction/Goal/identity repair. Do not preempt that
    // arbitration by handing the owed URL to the OS. Explicit authored/discovery opens have no
    // recovery authority object and retain their existing selected-browser behavior.
    if (authority && process.platform === 'win32') {
      await restoreParadigmEveChromeSessionForRecovery(authority.exactPrime ? {
        exactRecoveryUrl: url,
        exactConversationOpen: browserConversationOpen,
        preferRestoredExact: true,
      } : undefined);
      return;
    }
    // Every app-owned launch belongs to ParadigmEve's selected dedicated profile, whether that
    // family is already running or cold. A normal Chrome/Edge/Brave profile must never receive Eve
    // work just because it was the browser's most recent window. Page-driven Compact & Resume does
    // not come through this fallback; bridge.ts keeps placement with the source page that owns A.
    await openParadigmEveChromeProfile(url, selected);
  })();
  const attempt = { lastSeenAt: browser.lastSeenAt, selected, kind, work, failed: false, finished: false };
  waking = attempt;
  try { await work; } catch (error) { attempt.failed = true; throw error; } finally { attempt.finished = true; }
}
export function resetBrowserStartupForTests(): void { waking = null; activeWakeProbes.clear(); preservedInstallStartup = null; preservedInstallSettled = false; }
