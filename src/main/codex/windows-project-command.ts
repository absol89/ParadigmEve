export const gitExe = String.raw`C:\Program Files\Git\mingw64\bin\git.exe`;
export const gitSha = 'D1B62B94AA15E5C3BBCDD6440D5F716F78DAA2736A951B0F1FAD11D38C5F16DA';
export const npmCli = String.raw`C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js`;
export const npmSha = '3CE7CBA6F5128DD5F54C98B6A5036B0F850496878CC2E21044B675FE3C594E3E';

export const bashExe = String.raw`C:\Program Files\Git\usr\bin\bash.exe`;

export type ProjectProgram = 'git' | 'npm' | 'bash';

export function projectInput(program: Exclude<ProjectProgram, 'bash'>): string {
  return program === 'git' ? '.git/config' : 'package.json';
}

function literalFile(name: string): boolean {
  return name.length <= 180 && name.split('/').every(part =>
    /^[a-z0-9_][a-z0-9_. -]*$/i.test(part) && !/[. ]$/.test(part) &&
    !/^(?:aux|prn|con|nul|com\d|lpt\d)(?:\.|$)/i.test(part));
}

export function projectArguments(program: ProjectProgram, args: readonly string[]): string[] {
  if (program === 'bash' && args.length === 1 && args[0]?.trim() && args[0].length <= 2048 &&
      !/[\x00-\x1f\x7f]/.test(args[0])) return ['--noprofile', '--norc', '-c', args[0]];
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
