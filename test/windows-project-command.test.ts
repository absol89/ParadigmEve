import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createNativeCommandApprovalPresenter } from '../src/main/codex/command-approval-native.js';
import { createUnsandboxedProgramRuntime } from '../src/main/codex/contained-program-runtime.js';
import { createUnsandboxedNodeBackend } from '../src/main/codex/windows-unsandboxed-programs.js';
import {
  bashExe, cmdExe, gitExe, gitSha, npmCli, npmSha, powershellExe,
  projectArguments, shellExecutable
} from '../src/main/codex/windows-project-command.js';
import { runProjectCommand } from '../src/main/mcp/contained-program-tool.js';
import { makeTempDir, removeTempDir } from './helpers.js';

it('accepts only literal supported operations, including the candidate argument shape', async () => {
  for (const args of [['status'], ['diff', '--cached'], ['add', '--', 'src/main.ts'], ['commit', '-m', 'two words']]) {
    expect(projectArguments('git', args).slice(4)).toEqual(args);
  }
  expect(projectArguments('npm', ['run', 'candidate', '--', 'c1'])).toEqual([npmCli, 'run', 'candidate', '--', 'c1']);
  for (const args of [['-C', '..', 'status'], ['-c', 'x=y', 'diff'], ['--git-dir=..', 'status'],
    ['add', '--', '../file'], ['add', '--', ':!foo'], ['add', '--', 'con.txt'], ['add', '--', 'a\\b'],
    ['commit', '--amend'], ['diff', '--output=x'], ['diff', '--no-index'], ['push']]) {
    expect(() => projectArguments('git', args)).toThrow();
  }
  for (const args of [['exec', 'foo'], ['run', 'build', '--prefix=..'], ['run', 'candidate', '--', 'c1&whoami'],
    ['run', 'candidate', '--', '--skip-verify'], ['run', 'build', '--', 'x'], ['run', 'env']]) {
    expect(() => projectArguments('npm', args)).toThrow();
  }
  expect((await runProjectCommand(null, { workdir: '/repo', program: 'git', args: ['status'] })).isError).toBe(true);
});

it('preserves one exact shell command and fixes each interpreter and switch vector', () => {
  const ps = String.raw`& '.\fixture script.ps1' -Value 'two words & $cash'`;
  const cmd = 'echo "one & two" && echo "three four"';
  expect(shellExecutable('powershell')).toBe(powershellExe);
  expect(shellExecutable('cmd')).toBe(cmdExe);
  expect(projectArguments('powershell', [ps])).toEqual(['-NoProfile', '-NonInteractive', '-Command', ps]);
  expect(projectArguments('cmd', [cmd])).toEqual(['/d', '/s', '/c', cmd]);
  expect(projectArguments('bash', ['echo ok'])).toEqual(['--noprofile', '--norc', '-c', 'echo ok']);
  for (const program of ['bash', 'powershell', 'cmd'] as const) {
    const exact = '  echo "quoted"  ';
    expect(projectArguments(program, [exact])[3]).toBe(exact);
    expect(projectArguments(program, ['a'.repeat(2048)])[3]).toHaveLength(2048);
    for (const args of [
      [], [''], ['   '], ['echo a', 'echo b'], ['echo\na'], ['echo\ra'],
      ['echo\ta'], ['echo\0a'], ['echo\x7fa'], ['echo\x85a'], ['a'.repeat(2049)]
    ]) expect(() => projectArguments(program, args)).toThrow();
  }
});

const csc = path.join(process.env.SystemRoot ?? '', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
const node = 'C:\\Program Files\\nodejs\\node.exe';
const hash = async (file: string) => createHash('sha256').update(await readFile(file)).digest('hex');
it.skipIf(process.platform !== 'win32' || ![csc, node, gitExe, npmCli].every(file => existsSync(file)))(
  'runs pinned Git and npm fixtures through the Windows job guard with exact native decisions', async () => {
    const base = await realpath(await makeTempDir('eve-project-command-'));
    try {
      const guard = path.join(base, 'guard.exe');
      execFileSync(csc, ['/nologo', '/platform:x64', '/out:' + guard, path.resolve('native/windows-contained-program/host-job-guard.cs')],
        { windowsHide: true, stdio: 'inherit' });
      const repo = path.join(base, 'fixture');
      await mkdir(path.join(repo, '.git', 'objects'), { recursive: true });
      await mkdir(path.join(repo, '.git', 'refs'));
      await writeFile(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      await writeFile(path.join(repo, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n');
      const manifest = path.join(repo, 'package.json');
      await writeFile(manifest, JSON.stringify({ name: 'fixture', scripts: { build: 'node --version' } }));
      const nodeSha = await hash(node);
      const config = path.join(repo, '.git', 'config');
      const gitHeader = [gitExe, repo, '5000', gitSha, 'git-v1', config, await hash(config)];
      const npmHeader = [node, repo, '5000', nodeSha, 'npm-v1', manifest, await hash(manifest)];
      const psHeader = [powershellExe, repo, '5000', await hash(powershellExe), 'powershell-v1'];
      const cmdHeader = [cmdExe, repo, '5000', await hash(cmdExe), 'cmd-v1'];
      for (const args of [
        [...gitHeader, ...projectArguments('git', ['status']), '--git-dir=..'],
        [...npmHeader, npmSha, npmCli, 'run', 'build', '--prefix=..'],
        [...npmHeader, '0'.repeat(64), npmCli, 'run', 'build'],
        [...psHeader, '-NoProfile', '-NonInteractive', '-File', 'fixture.ps1'],
        [...psHeader, '-NoProfile', '-NonInteractive', '-Command', 'echo ok', 'extra'],
        [...psHeader, '-NoProfile', '-NonInteractive', '-Command', 'echo\nbad'],
        [...psHeader, '-NoProfile', '-NonInteractive', '-Command', 'x'.repeat(2049)],
        [...psHeader, '-NoProfile', '-NonInteractive', '-Command', '   '],
        [cmdExe, repo, '5000', await hash(cmdExe), 'powershell-v1',
          '-NoProfile', '-NonInteractive', '-Command', 'echo wrong'],
        [...cmdHeader, '/d', '/s', '/k', 'echo wrong'],
        [...cmdHeader, '/d', '/s', '/c', 'echo first', 'extra'],
        [...cmdHeader, '/d', '/s', '/c', 'echo\rbad'],
        [...cmdHeader, '/d', '/s', '/c', 'x'.repeat(2049)],
        [...cmdHeader, '/d', '/s', '/c', '  '],
        [powershellExe, repo, '5000', await hash(powershellExe), 'cmd-v1',
          '/d', '/s', '/c', 'echo wrong'],
        [cmdExe, repo, '5000', '0'.repeat(64), 'cmd-v1', '/d', '/s', '/c', 'echo wrong'],
        [node, repo, '5000', nodeSha, '1', manifest, await hash(manifest), npmCli]
      ]) {
        const refused = spawnSync(guard, args, { windowsHide: true, input: 'a'.repeat(32), encoding: 'utf8' });
        expect(refused.status).toBe(253);
        expect(refused.stderr).toContain('EVE_HOST_JOB_GUARD:');
        expect(refused.stderr).not.toContain('EVE_HOST_JOB_DONE');
      }
      const backend = await createUnsandboxedNodeBackend({
        executable: node, executableSha256: nodeSha, supervisor: { path: guard, sha256: await hash(guard) }
      });
      const authority = { generation: {}, roots: [{ name: 'repo', path: repo }],
        owner: { sessionId: 'fixture', runId: null, workerId: null } };
      let auto = false;
      const dialog = vi.fn(async (_window: object, _options: Electron.MessageBoxOptions) => ({ response: 1 }));
      const runtime = createUnsandboxedProgramRuntime({
        authority: () => authority, backend: () => backend, autoApprove: () => auto,
        decideNative: createNativeCommandApprovalPresenter({
          resolveWindow: () => authority.owner, isWindowLive: () => true, showMessageBox: dialog
        })
      });
      const git = { workdir: '/repo', program: 'git', args: ['status', '--short'] };
      const npm = { workdir: '/repo', program: 'npm', args: ['run', 'build'] };
      for (const input of [{ ...git, workdir: '/outside' }, { ...git, workdir: '/repo/..' },
        { ...git, shell: true }, { ...git, program: 'node' }, { ...git, args: ['add', '--', '../x'] }]) {
        expect((await runProjectCommand(runtime, input)).isError).toBe(true);
      }
      expect(dialog).not.toHaveBeenCalled();
      dialog.mockResolvedValueOnce({ response: 0 });
      expect(JSON.stringify(await runProjectCommand(runtime, git))).toContain('denied');
      const options = dialog.mock.calls[0]![1];
      expect(options).toMatchObject({ buttons: ['Deny', 'Run once'], defaultId: 0 });
      for (const arg of [gitExe, repo, '--git-dir=.git', '--work-tree=.', 'status', '--short']) {
        expect(options.detail).toContain(JSON.stringify(arg));
      }
      expect(JSON.stringify(await runProjectCommand(runtime, git))).toContain('?? package.json');
      const result = await runProjectCommand(runtime, npm);
      expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({
        exitCode: 0, stdout: expect.stringMatching(/v\d+\.\d+\.\d+/)
      });
      expect(dialog.mock.calls[2]![1].detail).toContain(JSON.stringify(npmCli));
      auto = true;
      expect(JSON.stringify(await runProjectCommand(runtime, git))).toContain('?? package.json');
      expect(dialog).toHaveBeenCalledTimes(3);
      if (existsSync(bashExe)) {
        const marker = path.join(repo, 'marker');
        const shell = (line: string) => runProjectCommand(runtime, { ...git, program: 'bash', args: [line] });
        dialog.mockResolvedValueOnce({ response: 0 });
        expect(JSON.stringify(await shell('touch marker'))).toContain('denied');
        expect(existsSync(marker)).toBe(false);
        auto = false;
        await writeFile(path.join(repo, 'setup.sh'), "export SAMPLE='two words & $cash'\n");
        const line = 'source setup.sh && git --version && node -p "process.env.SAMPLE" && printf "%s" \'a "quote" & b\'';
        const reply = await shell(line);
        expect(JSON.parse((reply.content[0] as { text: string }).text)).toMatchObject({
          exitCode: 0, stdout: expect.stringContaining('two words & $cash')
        });
        expect(JSON.parse((reply.content[0] as { text: string }).text).stdout).toContain('a "quote" & b');
        const detail = dialog.mock.calls[4]![1].detail;
        for (const arg of [bashExe, repo, line]) expect(detail).toContain(JSON.stringify(arg));
        expect(detail).toContain('Unsandboxed:');
      }
      auto = true;
      const shellRun = (program: 'powershell' | 'cmd', line: string) =>
        runProjectCommand(runtime, { workdir: '/repo', program, args: [line] });
      const assertApproval = (program: 'powershell' | 'cmd', line: string) => {
        const options = dialog.mock.calls[dialog.mock.calls.length - 1]![1];
        expect(options).toMatchObject({ buttons: ['Deny', 'Run once'], defaultId: 0 });
        for (const arg of [shellExecutable(program), ...projectArguments(program, [line])]) {
          expect(options.detail).toContain(JSON.stringify(arg));
        }
        expect(options.detail).toContain(`Working folder: ${JSON.stringify(repo)}`);
        expect(options.detail).toContain(`Windows unsandboxed / ${program}`);
        expect(options.detail).toContain('Unsandboxed:');
      };
      for (const program of ['powershell', 'cmd'] as const) {
        const marker = `${program}-denied.txt`;
        const line = program === 'powershell'
          ? `Set-Content -LiteralPath '${marker}' -Value 'must not run'`
          : `echo must-not-run>"${marker}"`;
        const before = dialog.mock.calls.length;
        dialog.mockResolvedValueOnce({ response: 0 });
        expect(JSON.stringify(await shellRun(program, line))).toContain('denied');
        expect(dialog).toHaveBeenCalledTimes(before + 1);
        assertApproval(program, line);
        expect(existsSync(path.join(repo, marker))).toBe(false);
        const invalid = { workdir: '/repo', program, args: [line, 'extra'] };
        expect((await runProjectCommand(runtime, invalid)).isError).toBe(true);
        expect((await runProjectCommand(runtime, { ...invalid, args: ['echo\nbad'] })).isError).toBe(true);
        expect((await runProjectCommand(runtime, {
          ...invalid, workdir: '/outside', args: [line]
        })).isError).toBe(true);
        const long = await shellRun(program, 'echo ' + 'x'.repeat(1800));
        expect(JSON.stringify(long)).toContain('PROGRAM_APPROVAL_DETAILS_TOO_LONG');
        expect(dialog).toHaveBeenCalledTimes(before + 1);
        expect(existsSync(path.join(repo, marker))).toBe(false);
      }

      await writeFile(path.join(repo, 'fixture script.ps1'), [
        'param([Parameter(Mandatory=$true)][string]$Value)',
        'Write-Output ("PS-SCRIPT=" + $Value)',
        'Write-Output ("PS-CWD=" + (Get-Location).Path)'
      ].join('\r\n'));
      const psScript = String.raw`& '.\fixture script.ps1' -Value 'two words & $cash'`;
      const psCommand = `Write-Output 'PS-FIRST'; Write-Output 'PS-SECOND "quoted"'`;
      const cmdCommand = 'echo "one & two" && echo "three four" && echo CMD-CWD=%CD%';
      for (const [program, line, expected] of [
        ['powershell', psScript, ['PS-SCRIPT=two words & $cash', `PS-CWD=${repo}`]],
        ['powershell', psCommand, ['PS-FIRST', 'PS-SECOND "quoted"']],
        ['cmd', cmdCommand, ['"one & two"', '"three four"', `CMD-CWD=${repo}`]]
      ] as const) {
        const before = dialog.mock.calls.length;
        const reply = await shellRun(program, line);
        expect(dialog).toHaveBeenCalledTimes(before + 1);
        assertApproval(program, line);
        const output = JSON.parse((reply.content[0] as { text: string }).text);
        if (line === psScript && /PSSecurityException|UnauthorizedAccess/.test(output.stderr)) {
          expect(output.exitCode).not.toBe(0);
          expect(output.stdout).not.toContain('PS-SCRIPT=');
          expect(output.stderr).toMatch(/PSSecurityException|UnauthorizedAccess/);
        } else {
          expect(output.exitCode).toBe(0);
          for (const value of expected) expect(output.stdout).toContain(value);
        }
        dialog.mockResolvedValueOnce({ response: 0 });
        expect(JSON.stringify(await shellRun(program, line))).toContain('denied');
        expect(dialog).toHaveBeenCalledTimes(before + 2);
        assertApproval(program, line);
      }
      auto = false;
      dialog.mockImplementationOnce(async () => {
        await writeFile(manifest, '{}');
        return { response: 1 };
      });
      expect((await runProjectCommand(runtime, npm)).isError).toBe(true);
      dialog.mockImplementationOnce(async () => {
        authority.generation = {};
        return { response: 1 };
      });
      expect((await runProjectCommand(runtime, git)).isError).toBe(true);
    } finally { await removeTempDir(base); }
  }, 30_000);
