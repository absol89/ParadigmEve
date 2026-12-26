import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { installerOutput, pluginEnvironment, pythonWheelOnly, runInstaller } from '../src/main/plugins/installer.js';
import { getLog, resetLoggerForTests } from '../src/main/logger.js';

describe('Windows plugin runtime discovery', () => {
  it('finds a standard per-user uv install after the app started, preserving inherited precedence', () => {
    const inherited = { PATH: 'C:\\tools;C:\\Windows', USERPROFILE: 'C:\\Users\\example' };
    const env = pluginEnvironment(inherited, 'win32');
    expect(env.PATH).toBe('C:\\tools;C:\\Windows;C:\\Users\\example\\.local\\bin');
    expect(inherited.PATH).toBe('C:\\tools;C:\\Windows');
    expect(pluginEnvironment(env, 'win32')).toEqual(env);
  });

  it('does not add a relative search directory when the user profile is unavailable', () => {
    expect(pluginEnvironment({ PATH: 'C:\\tools' }, 'win32')).toEqual({ PATH: 'C:\\tools' });
    expect(pluginEnvironment({ PATH: 'C:\\tools', USERPROFILE: 'relative' }, 'win32').PATH).toBe('C:\\tools');
  });

  it.skipIf(process.platform !== 'win32')('launches the newly installed executable through the real installer environment', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cos-plugin-path-'));
    try {
      const bin = path.join(root, '.local', 'bin');
      await fs.mkdir(bin, { recursive: true });
      // Stand in for uv without installing packages or relying on the host's uv.
      await fs.copyFile(process.execPath, path.join(bin, 'uv.exe'));
      vi.stubEnv('USERPROFILE', root);
      vi.stubEnv('PATH', path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'));
      await runInstaller('uv', ['-e', 'require("node:fs").writeFileSync("receipt.txt", "launched")'], root);
      expect(await fs.readFile(path.join(root, 'receipt.txt'), 'utf8')).toBe('launched');
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});

describe('plugin installer output', () => {
  it('asks for a ready-made cryptography package on Intel Macs only', () => {
    expect(pythonWheelOnly('darwin', 'x64')).toEqual(['--only-binary', 'cryptography']);
    for (const [platform, arch] of [['darwin', 'arm64'], ['win32', 'x64'], ['win32', 'arm64'], ['linux', 'x64'], ['linux', 'arm64']] as const) {
      expect(pythonWheelOnly(platform, arch)).toEqual([]);
    }
  });

  it('keeps the last lines without secrets, web queries or personal paths', () => {
    const text = installerOutput([
      'early line', ...Array.from({ length: 11 }, (_, i) => `step ${i}`),
      '\u001b[31merror\u001b[0m: Failed in C:\\Users\\example\\plugins\\one\\venv',
    ].join('\r\n'), [['c:/users/example/plugins/one', '<plugin folder>']]);
    expect(text).toContain('error: Failed in <plugin folder>\\venv');
    expect(text).toContain('step 0');
    expect(text).not.toContain('early line');
    const hidden = installerOutput([
      'GET https://example:hunter2@pypi.example/simple?sig=abc123',
      'npm error //registry.example/:_authToken=npm_plainvalue',
      'Building in /Users/example/Library/Caches/uv and /home/example/.cache',
    ].join('\n'), []);
    expect(hidden).toBe('GET https://***@pypi.example/simple?*** | npm error //registry.example/:_authToken=*** | Building in /Users/***/Library/Caches/uv and /home/***/.cache');
    expect(installerOutput(`${'x'.repeat(20)}secret-start${'y'.repeat(20_000)}\nlast line`, [])).toBe('last line');
  });

  it('logs why an installer failed and stays quiet when it worked', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cos-plugin-output-'));
    resetLoggerForTests();
    try {
      await runInstaller(process.execPath, ['-e', 'console.log("fine")'], root);
      expect(getLog()).toEqual([]);
      await expect(runInstaller(process.execPath, ['-e', 'console.log("resolving"); console.error("no wheel in " + process.cwd()); process.exitCode = 3'], root)).rejects.toThrow('Installation failed (exit 3)');
      expect(getLog().map(entry => entry.message)).toEqual([expect.stringMatching(/^plugin install: \S+ failed \(exit 3\)\. Last output: .+/)]);
      expect(getLog()[0]!.message).toContain('resolving');
      expect(getLog()[0]!.message).toContain('no wheel in ');
      expect(getLog()[0]!.message).not.toContain(path.basename(root));
    } finally {
      resetLoggerForTests();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
