import { expect, it, vi } from 'vitest';
import { closeActionForWindow, createTrayRecovery, recoverAfterTrayCheck } from '../src/main/window-lifecycle.js';
import { parseNameHasOwner, linuxTrayReachable } from '../src/main/linux-tray.js';

const base = { platform: 'linux' as NodeJS.Platform, minimizeToTray: true, quitting: false, trayReachable: true as boolean | null };
it('hides to the tray when one is reachable, and when that cannot be told', () => {
  expect(closeActionForWindow(base)).toBe('hide');
  expect(closeActionForWindow({ ...base, trayReachable: null })).toBe('hide');
});
it('minimizes instead of hiding on Linux when no tray is reachable', () => {
  expect(closeActionForWindow({ ...base, trayReachable: false })).toBe('minimize');
});
it('still closes when quitting or when close-to-tray is off, and never changes Windows or macOS', () => {
  expect(closeActionForWindow({ ...base, quitting: true, trayReachable: false })).toBe('close');
  expect(closeActionForWindow({ ...base, minimizeToTray: false, trayReachable: false })).toBe('close');
  expect(closeActionForWindow({ ...base, platform: 'win32', trayReachable: false })).toBe('hide');
  expect(closeActionForWindow({ ...base, platform: 'darwin', trayReachable: false })).toBe('hide');
});
it('reads dbus-send replies for NameHasOwner', () => {
  expect(parseNameHasOwner('method return time=1 sender=:1.1 -> destination=:1.2 serial=3 reply_serial=2\n   boolean true\n')).toBe(true);
  expect(parseNameHasOwner('method return time=1\n   boolean false\n')).toBe(false);
  expect(parseNameHasOwner('')).toBeNull();
  expect(parseNameHasOwner('Error org.freedesktop.DBus.Error.NoServer')).toBeNull();
});
it('finds a tray when either watcher name has an owner, and none when both are free', async () => {
  const answer = (owned: string[]) => vi.fn(async (name: string) => `   boolean ${owned.includes(name)}`);
  expect(await linuxTrayReachable(answer(['org.kde.StatusNotifierWatcher']))).toBe(true);
  expect(await linuxTrayReachable(answer(['org.freedesktop.StatusNotifierWatcher']))).toBe(true);
  expect(await linuxTrayReachable(answer([]))).toBe(false);
});
it('says it cannot tell when the bus tool fails or answers nonsense', async () => {
  expect(await linuxTrayReachable(async () => { throw new Error('ENOENT'); })).toBeNull();
  expect(await linuxTrayReachable(async () => 'garbage')).toBeNull();
  expect(await linuxTrayReachable(async name => { if (name.startsWith('org.kde')) return 'boolean false'; throw new Error('x'); })).toBeNull();
});

it('minimizes a window that was hidden before the tray check finished, once it says there is no tray', () => {
  const hidden = { hiddenWhileUnknown: true, windowAlive: true, quitting: false };
  expect(recoverAfterTrayCheck({ ...hidden, reachable: false })).toBe('minimize');
  expect(recoverAfterTrayCheck({ ...hidden, reachable: true })).toBe('none');
  expect(recoverAfterTrayCheck({ ...hidden, reachable: null })).toBe('none');
  expect(recoverAfterTrayCheck({ ...hidden, reachable: false, hiddenWhileUnknown: false })).toBe('none');
  expect(recoverAfterTrayCheck({ ...hidden, reachable: false, windowAlive: false })).toBe('none');
  expect(recoverAfterTrayCheck({ ...hidden, reachable: false, quitting: true })).toBe('none');
});

it('forgets a pending recovery once the window is shown again', () => {
  const recovery = createTrayRecovery();
  recovery.hiddenBeforeAnswer(); recovery.shown();
  expect(recovery.answered({ reachable: false, windowAlive: true, quitting: false })).toBe('none');
  recovery.hiddenBeforeAnswer();
  expect(recovery.answered({ reachable: false, windowAlive: true, quitting: false })).toBe('minimize');
  expect(recovery.answered({ reachable: false, windowAlive: true, quitting: false }), 'one answer, one recovery').toBe('none');
});
