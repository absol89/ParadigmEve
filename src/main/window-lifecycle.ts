/** Minimal app-event shape kept separate so macOS activation behavior is unit-testable. */
export interface ActivateEventSource {
  on(event: 'activate', listener: () => void): unknown;
}

/** Only the process that owns Electron's single-instance lock owns app runtime state/teardown. */
export function ownsAppRuntime(hasSingleInstanceLock: boolean): boolean {
  return hasSingleInstanceLock;
}

/**
 * Whether this process is allowed to touch the shared userData bootstrap at all.
 *
 * A losing single-instance process still evaluates this module and its `whenReady()` callback
 * can race `app.quit()`. Likewise the primary can receive an OS/application quit before ready.
 * Both are terminal: config/secrets/session/durable initialization belongs only to the live lock
 * owner, never to a process already leaving.
 */
export function shouldBeginAppBootstrap(hasSingleInstanceLock: boolean, quitting: boolean): boolean {
  return ownsAppRuntime(hasSingleInstanceLock) && !quitting;
}

/**
 * `second-instance` is only guaranteed to happen after Electron's `ready` event. Our own startup
 * continues well past that while config/durable state is restored and, critically, before the
 * renderer CSP/permission handlers and IPC surface are installed. Keep an early re-launch from
 * constructing a BrowserWindow across that gap. The normal startup path opens the initial window
 * once the gate is enabled, so dropping an earlier focus request loses nothing; later requests
 * focus/recreate the window immediately.
 */
export function createWindowActivationGate(showWindow: () => void): {
  request: () => void;
  enable: () => void;
  disable: () => void;
  isDisabled: () => boolean;
} {
  let enabled = false;
  // Shutdown is a terminal lifetime boundary, not a temporary pause. A startup continuation
  // can resume after `before-quit` because the main bootstrap contains several awaits; letting
  // that stale continuation call enable() again would reopen native activation during teardown.
  let disabled = false;
  return {
    request: () => {
      if (enabled && !disabled) showWindow();
    },
    enable: () => {
      if (!disabled) enabled = true;
    },
    disable: () => {
      disabled = true;
      enabled = false;
    },
    isDisabled: () => disabled
  };
}

/**
 * Closing the last ordinary window is not an application quit on macOS. The app stays in the
 * Dock/menu bar until the user explicitly quits (Cmd+Q / application menu / tray menu), and a
 * later `activate` recreates the window. Windows/Linux retain the existing preference semantics:
 * when close-to-tray is off, closing the last window exits the app.
 */
export function shouldQuitOnWindowAllClosed(
  platform: NodeJS.Platform,
  minimizeToTray: boolean
): boolean {
  return platform !== 'darwin' && !minimizeToTray;
}

export type CloseAction = 'close' | 'hide' | 'minimize';

export function closeActionForWindow(options: {
  platform: NodeJS.Platform; minimizeToTray: boolean; quitting: boolean; trayReachable: boolean | null;
}): CloseAction {
  if (options.quitting || !options.minimizeToTray) return 'close';
  return options.platform === 'linux' && options.trayReachable === false ? 'minimize' : 'hide';
}

export function recoverAfterTrayCheck(options: {
  reachable: boolean | null; hiddenWhileUnknown: boolean; windowAlive: boolean; quitting: boolean;
}): 'minimize' | 'none' {
  return options.reachable === false && options.hiddenWhileUnknown && options.windowAlive && !options.quitting ? 'minimize' : 'none';
}

export function createTrayRecovery(): {
  hiddenBeforeAnswer(): void; shown(): void;
  answered(options: { reachable: boolean | null; windowAlive: boolean; quitting: boolean }): 'minimize' | 'none';
} {
  let hidden = false;
  return {
    hiddenBeforeAnswer() { hidden = true; },
    shown() { hidden = false; },
    answered(options) {
      const action = recoverAfterTrayCheck({ ...options, hiddenWhileUnknown: hidden });
      hidden = false;
      return action;
    }
  };
}

/**
 * macOS users return to a hidden app through the Dock, which Electron reports as `activate`.
 * Windows/Linux use the tray/second-instance paths and should not gain a synthetic handler.
 */
export function registerNativeWindowActivation(
  source: ActivateEventSource,
  showWindow: () => void,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform === 'darwin') source.on('activate', showWindow);
}

/** Login launch is distinct from tunnel auto-connect and ordinary app activation. */
export function isBackgroundLaunch(argv: readonly string[]): boolean {
  return argv.includes('--background');
}

/**
 * One-shot recovery flag used by the local reinstall harness.
 *
 * It deliberately does not change the user's persistent Auto connect preference. The explicit
 * local self-reinstall harness can therefore ask a replacement build to reconnect once, while
 * normal installer launches and later ordinary launches still follow the saved preference.
 */
export function isForcedConnectLaunch(argv: readonly string[]): boolean {
  return argv.includes('--connect-on-start');
}

/**
 * One-shot self-recovery flag for ParadigmEve's dedicated Companion Chrome profile.
 *
 * This is intentionally separate from the user's persistent Start at login and Auto connect
 * preferences. The local self-reinstall harness may reopen the owned browser once after an
 * update without silently opting ordinary users into browser or Windows startup behavior.
 */
export function isCompanionBrowserRecoveryLaunch(argv: readonly string[]): boolean {
  return argv.includes('--recover-companion-browser');
}

/**
 * A configured ChatGPT installation may restore its owned Companion browser at foreground launch.
 *
 * An unconfigured or Copilot-first installation must stay quiet until the human
 * explicitly starts the GPT setup guide; merely opening Eve or its picker is not consent.
 * Login/background startup stays quiet. The explicit reinstall recovery flag is handled by its
 * stronger one-shot path in index.ts, which is allowed to open the browser even in background.
 */
export function shouldOpenCompanionBrowserOnLaunch(
  argv: readonly string[],
  extensionRequired: boolean,
  chatGptSetupComplete: boolean
): boolean {
  // Upgrade/install may replace Electron while Chrome is holding human drafts or Voice.
  // The live Companion can update its extension generation after idle checks in place;
  // neither a profile restart nor an eager duplicate browser opening is justified then.
  return chatGptSetupComplete && extensionRequired && !isBackgroundLaunch(argv) && !argv.includes('--preserve-chatgpt-tabs');
}

export function supportsLoginStartup(platform: NodeJS.Platform, packaged: boolean): boolean {
  return platform === 'win32' && packaged;
}

export function applyLoginStartup(
  app: { isPackaged: boolean; setLoginItemSettings(settings: { openAtLogin: boolean; path: string; args: string[] }): void },
  enabled: boolean,
  platform: NodeJS.Platform = process.platform,
  executable = process.execPath
): void {
  if (!supportsLoginStartup(platform, app.isPackaged)) return;
  app.setLoginItemSettings({ openAtLogin: enabled, path: executable, args: ['--background'] });
}
