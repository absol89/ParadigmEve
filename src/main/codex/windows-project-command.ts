import path from 'node:path';

export const gitExe = String.raw`C:\Program Files\Git\mingw64\bin\git.exe`;
export const gitSha = 'D1B62B94AA15E5C3BBCDD6440D5F716F78DAA2736A951B0F1FAD11D38C5F16DA';
export const npmCli = String.raw`C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js`;
export const npmSha = '3CE7CBA6F5128DD5F54C98B6A5036B0F850496878CC2E21044B675FE3C594E3E';

export const bashExe = String.raw`C:\Program Files\Git\usr\bin\bash.exe`;
const windowsSystem = path.win32.join(process.env.SystemRoot || String.raw`C:\Windows`, 'System32');
export const powershellExe = path.win32.join(windowsSystem, String.raw`WindowsPowerShell\v1.0\powershell.exe`);
export const cmdExe = path.win32.join(windowsSystem, 'cmd.exe');

export const projectPrograms = ['git', 'npm', 'bash', 'powershell', 'cmd'] as const;
export type ProjectProgram = typeof projectPrograms[number];
export type ProjectShell = Extract<ProjectProgram, 'bash' | 'powershell' | 'cmd'>;

export function isProjectShell(program: ProjectProgram | 'node' | undefined): program is ProjectShell {
  return program === 'bash' || program === 'powershell' || program === 'cmd';
}

export function shellExecutable(program: ProjectShell): string {
  switch (program) {
    case 'bash': return bashExe;
    case 'powershell': return powershellExe;
    case 'cmd': return cmdExe;
    default: throw new Error('Unsupported project shell');
  }
}

export function projectInput(program: Exclude<ProjectProgram, ProjectShell>): string {
  return program === 'git' ? '.git/config' : 'package.json';
}

function literalFile(name: string): boolean {
  return name.length <= 180 && name.split('/').every(part =>
    /^[a-z0-9_][a-z0-9_. -]*$/i.test(part) && !/[. ]$/.test(part) &&
    !/^(?:aux|prn|con|nul|com\d|lpt\d)(?:\.|$)/i.test(part));
}

export function projectArguments(program: ProjectProgram, args: readonly string[]): string[] {
  if (isProjectShell(program)) {
    const line = args[0];
    if (args.length !== 1 || typeof line !== 'string' || !line.trim() ||
        line.length > 2048 || /[\x00-\x1f\x7f-\x9f]/.test(line)) {
      throw new Error('Unsupported project shell command');
    }
    switch (program) {
      case 'bash': return ['--noprofile', '--norc', '-c', line];
      case 'powershell': return ['-NoProfile', '-NonInteractive', '-Command', line];
      case 'cmd': return ['/d', '/s', '/c', line];
    }
  }
  const [op, option, value, ...rest] = args;
  if (program === 'npm' && op === 'run' && (
    (args.length === 2 && ['build', 'test', 'typecheck', 'verify:privacy'].includes(option!)) ||
    (option === 'candidate' && value === '--' && rest.length === 1 && /^c[1-9]\d{0,3}$/.test(rest[0]!))
  )) return [npmCli, ...args];
  if (program === 'git' && (
    (op === 'status' && (args.length === 1 || (args.length === 2 && option === '--short'))) ||
    (op === 'diff' && (args.length === 1 || (args.length === 2 && (option === '--cached' || option === '--stat')) ||
      (args.length === 3 && option === '--cached' && value === '--stat'))) ||
    (op === 'add' && option === '--' && args.length >= 3 && args.length <= 10 && args.slice(2).every(literalFile)) ||
    (op === 'commit' && args.length === 3 && option === '-m' && !!value?.trim() && /^[^\x00-\x1f\x7f]{1,240}$/u.test(value))
  )) return ['--no-pager', '--literal-pathspecs', '--git-dir=.git', '--work-tree=.', ...args];
  throw new Error('Unsupported project command');
}
