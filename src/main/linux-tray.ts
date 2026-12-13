import { execFile } from 'node:child_process';

const WATCHERS = ['org.kde.StatusNotifierWatcher', 'org.freedesktop.StatusNotifierWatcher'] as const;

export function parseNameHasOwner(reply: string): boolean | null {
  const match = /boolean (true|false)/.exec(reply);
  return match ? match[1] === 'true' : null;
}

type AskBus = (name: string) => Promise<string>;

const dbusSend: AskBus = name => new Promise((resolve, reject) => {
  execFile('dbus-send', ['--session', '--print-reply', '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus',
    'org.freedesktop.DBus.NameHasOwner', `string:${name}`], { timeout: 3000, windowsHide: true }, (error, stdout) => {
    if (error) reject(error); else resolve(stdout);
  });
});

export async function linuxTrayReachable(ask: AskBus = dbusSend): Promise<boolean | null> {
  const answers = await Promise.all(WATCHERS.map(name => ask(name).then(parseNameHasOwner, () => null)));
  if (answers.includes(true)) return true;
  return answers.every(answer => answer === false) ? false : null;
}
