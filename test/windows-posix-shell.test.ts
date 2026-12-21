import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { deriveExecArgs, getShellByModelProvidedPath, gitForWindowsShellCandidates, isWslLauncher } from '../src/main/codex/shell.js';

describe('POSIX shells on Windows', () => {
  it('derives Git for Windows shells from git on PATH and the standard install folders', () => {
    expect(gitForWindowsShellCandidates('bash', 'D:\\Tools\\Git\\cmd\\git.exe', {
      ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'D:\\Profile\\Local'
    })).toEqual([
      'D:\\Tools\\Git\\bin\\bash.exe', 'D:\\Tools\\bin\\bash.exe', 'C:\\Program Files\\Git\\bin\\bash.exe',
      'D:\\Profile\\Local\\Programs\\Git\\bin\\bash.exe'
    ]);
    expect(gitForWindowsShellCandidates('sh', 'C:\\Program Files\\Git\\mingw64\\bin\\git.exe', {}))
      .toContain('C:\\Program Files\\Git\\bin\\sh.exe');
    expect(gitForWindowsShellCandidates('bash', null, {})).toEqual([]);
  });

  it('recognises the WSL launchers without mistaking Git Bash for one', () => {
    expect(isWslLauncher('C:\\Windows\\System32\\bash.exe')).toBe(true);
    expect(isWslLauncher('D:\\Profile\\Local\\Microsoft\\WindowsApps\\bash.exe')).toBe(true);
    expect(isWslLauncher('C:\\Program Files\\Git\\bin\\bash.exe')).toBe(false);
  });

  it.skipIf(process.platform !== 'win32')('runs a bare bash request in Git Bash from the requested folder', ({ skip }) => {
    const shell = getShellByModelProvidedPath('bash');
    if (!shell || isWslLauncher(shell.shellPath)) skip();
    const cwd = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'eve bash ')));
    try {
      const [file, ...args] = deriveExecArgs(shell!, 'export QA=green; for i in 1 2; do echo $QA-$i; done; pwd -W', true);
      const lines = execFileSync(file!, args, { cwd, encoding: 'utf8' }).trim().split(/\r?\n/);
      expect(lines.slice(0, 2)).toEqual(['green-1', 'green-2']);
      expect(path.resolve(lines[2]!).toLowerCase()).toBe(cwd.toLowerCase());
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  }, 20_000);
});
