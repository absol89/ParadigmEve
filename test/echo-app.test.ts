import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createEchoApp, ECHO_APP_BUILD, echoAppDownload, echoAppEnvironment, echoStartsWithWindows, endEchoProcesses, launchDetached, listEchoProcesses, verifyEchoArchive } from '../src/main/echo-app.js';
import { ECHO_VISION_MANIFEST } from '../src/main/echo-vision.js';

const folders: string[] = [];
afterEach(async () => { await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true }))); });
const temp = async (): Promise<string> => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'eve-echo-app-'));
  folders.push(folder);
  return folder;
};
const body = Buffer.from('echo build');
const build = { name: 'echo.zip', release: 'eve-test', size: body.length, sha256: createHash('sha256').update(body).digest('hex'),
  programs: { 'app/Echo.exe': createHash('sha256').update('exe').digest('hex'), 'bin/freefall-windows.exe': createHash('sha256').update('helper').digest('hex') } };

async function fixture(options: { vision?: boolean; speech?: boolean; voice?: string; platform?: string } = {}) {
  const base = await temp();
  const root = path.join(base, 'echo-app');
  const app = path.join(root, build.sha256.slice(0, 16));
  await mkdir(path.join(app, 'app'), { recursive: true });
  await writeFile(path.join(app, 'app', 'Echo.exe'), 'exe');
  await mkdir(path.join(app, 'bin'), { recursive: true });
  await writeFile(path.join(app, 'bin', 'freefall-windows.exe'), 'helper');
  await writeFile(path.join(base, 'model.gguf'), 'weights');
  await mkdir(path.join(base, 'runtime'));
  await writeFile(path.join(base, 'runtime', 'llama-server.exe'), 'server');
  const launch = vi.fn(async (_executable: string, _env: NodeJS.ProcessEnv) => {});
  const echo = createEchoApp({ root, build, launch, platform: options.platform ?? 'win32', arch: 'x64', processes: async () => [], parts: {
    visionFiles: async () => options.vision === false ? null : [path.join(base, 'model.gguf')],
    runtimeFolder: async () => path.join(base, 'runtime'),
    speechReady: async () => options.speech !== false,
    voiceFolder: async () => options.voice ?? null,
    language: () => 'sv-SE'
  } });
  return { root, app, launch, echo };
}

describe('Echo app build', () => {
  it('is pinned to the eve commit in the manifest', () => {
    expect(ECHO_APP_BUILD.name).toBe(`echo-eve-${ECHO_VISION_MANIFEST.driverReference.commit.slice(0, 12)}.zip`);
    for (const hash of [ECHO_APP_BUILD.sha256, ...Object.values(ECHO_APP_BUILD.programs)]) expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('downloads only the pinned release asset, never a latest release', async () => {
    const commit = ECHO_VISION_MANIFEST.driverReference.commit;
    expect(ECHO_APP_BUILD.release).toBe(`eve-${commit.slice(0, 7)}`);
    expect(echoAppDownload(ECHO_APP_BUILD).url)
      .toBe(`https://github.com/absol89/echo/releases/download/eve-${commit.slice(0, 7)}/echo-eve-${commit.slice(0, 12)}.zip`);
  });

  it('sets nothing up when the download does not match', async () => {
    const root = path.join(await temp(), 'echo-app');
    const fetchImpl = vi.fn(async () => new Response(Buffer.alloc(body.length, 1)));
    const echo = createEchoApp({ root, build, platform: 'win32', arch: 'x64', processes: async () => [], fetchImpl: fetchImpl as unknown as typeof fetch,
      parts: { visionFiles: async () => null, runtimeFolder: async () => null, speechReady: async () => true } });
    await expect(echo.setup(null)).rejects.toThrow('ECHO_VISION_DOWNLOAD_HASH_MISMATCH');
    expect(await readdir(root)).toEqual(['download']);
    expect(await readdir(path.join(root, 'download'))).toEqual([]);
    expect(await echo.status()).toMatchObject({ installed: false });
  });

  it('refuses any other archive', async () => {
    const file = path.join(await temp(), 'echo.zip');
    await writeFile(file, body);
    await expect(verifyEchoArchive(file, build)).resolves.toBeUndefined();
    await writeFile(file, Buffer.alloc(body.length, 1));
    await expect(verifyEchoArchive(file, build)).rejects.toThrow('ECHO_APP_ARCHIVE_MISMATCH');
  });

  it('does not fetch or replace a damaged cache when process custody cannot be verified', async () => {
    const { app, root } = await fixture();
    const launch = vi.fn(), fetchImpl = vi.fn();
    await rm(path.join(app, 'bin', 'freefall-windows.exe'));
    const echo = createEchoApp({ root, build, launch, platform: 'win32', arch: 'x64', fetchImpl,
      processes: async () => { throw new Error('process enumeration failed'); },
      parts: { visionFiles: async () => [], runtimeFolder: async () => null, speechReady: async () => true } });
    await expect(echo.setup(null)).rejects.toThrow('ECHO_APP_PROCESS_STATE_UNKNOWN');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(await readFile(path.join(app, 'app', 'Echo.exe'), 'utf8')).toBe('exe');
  });

  it.runIf(process.platform === 'win32')('imports a pinned repair archive only if Echo is still stopped before replacement', async () => {
    const base = await temp();
    const source = path.join(base, 'source'), root = path.join(base, 'echo');
    const archive = path.join(base, 'echo.zip');
    await mkdir(path.join(source, 'app'), { recursive: true });
    await mkdir(path.join(source, 'bin'), { recursive: true });
    await writeFile(path.join(source, 'app', 'Echo.exe'), 'exe');
    await writeFile(path.join(source, 'bin', 'freefall-windows.exe'), 'helper');
    execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-cf', archive, '-C', source, 'app', 'bin']);
    const bytes = await readFile(archive);
    const repairBuild = { ...build, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    const cached = path.join(root, repairBuild.sha256.slice(0, 16));
    await mkdir(path.join(cached, 'app'), { recursive: true });
    await writeFile(path.join(cached, 'app', 'Echo.exe'), 'old');
    const processes = vi.fn(async () => [] as { pid: number; name: string }[]);
    processes.mockResolvedValueOnce([]).mockResolvedValueOnce([{ pid: 7, name: 'Echo' }]);
    const echo = createEchoApp({ root, build: repairBuild, platform: 'win32', arch: 'x64', processes,
      parts: { visionFiles: async () => [], runtimeFolder: async () => null, speechReady: async () => true } });
    await expect(echo.setup(archive)).rejects.toThrow('ECHO_APP_ALREADY_RUNNING');
    expect(await readFile(path.join(cached, 'app', 'Echo.exe'), 'utf8')).toBe('old');
    expect(await echo.setup(archive)).toMatchObject({ installed: true, repairNeeded: false });
    expect(await readFile(path.join(cached, 'app', 'Echo.exe'), 'utf8')).toBe('exe');
    expect(await readFile(path.join(cached, 'bin', 'freefall-windows.exe'), 'utf8')).toBe('helper');
    expect(await readdir(root)).toEqual([path.basename(cached)]);
  });

  it('installs every Python package by exact version and hash', async () => {
    const lines = (await readFile('scripts/echo-app-python.lock', 'utf8')).trim().split('\n');
    expect(lines.length).toBeGreaterThan(40);
    for (const line of lines) expect(line).toMatch(/^[A-Za-z0-9_.-]+==[^ ]+ --hash=sha256:[a-f0-9]{64}$/);
  });
});

describe('Echo app start', () => {
  it.each(['missing', 'changed'])('reports a %s helper as needing repair and never issues a planner session', async damage => {
    const { app, root } = await fixture();
    const launch = vi.fn();
    const planner = vi.fn();
    const helper = path.join(app, 'bin', 'freefall-windows.exe');
    if (damage === 'missing') await rm(helper);
    else await writeFile(helper, 'unexpected helper');
    const echo = createEchoApp({ root, build, launch, planner, platform: 'win32', arch: 'x64', processes: async () => [],
      parts: { visionFiles: async () => [], runtimeFolder: async () => path.join(root, '..', 'runtime'), speechReady: async () => true } });
    expect(await echo.status()).toMatchObject({ installed: false, repairNeeded: true });
    await expect(echo.start({ controlAccepted: true })).rejects.toThrow('ECHO_APP_REPAIR_REQUIRED');
    expect(planner).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    await writeFile(helper, 'helper');
    expect(await echo.status()).toMatchObject({ installed: true, repairNeeded: false });
    await writeFile(path.join(app, 'app', 'Echo.exe'), 'different app');
    expect(await echo.status()).toMatchObject({ installed: false, repairNeeded: true });
  });
  it('starts only after mouse and keyboard control is accepted', async () => {
    const { echo, launch } = await fixture();
    await expect(echo.start({ controlAccepted: false })).rejects.toThrow('ECHO_APP_NOTICE_REQUIRED');
    expect(launch).not.toHaveBeenCalled();
  });

  it('reuses the model and runtime Eve already downloaded', async () => {
    const { echo, launch, app } = await fixture();
    await echo.start({ controlAccepted: true });
    await echo.start({ controlAccepted: true });
    expect(await readFile(path.join(app, 'local-ai/models/echo-vision-1/model.gguf'), 'utf8')).toBe('weights');
    expect(await readdir(path.join(app, 'local-ai/models/echo-vision-1'))).toEqual(['model.gguf']);
    expect(await readdir(path.join(app, 'local-ai/llama-vk2'))).toEqual(['llama-server.exe']);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(launch.mock.calls[0]![0]).toBe(path.join(app, 'app', 'Echo.exe'));
  });

  it('gives Echo its voice and the language of Eve, and starts without a voice too', async () => {
    const mute = await fixture();
    await mute.echo.start({ controlAccepted: true });
    expect(await mute.echo.status()).toMatchObject({ voice: false });
    expect(mute.launch.mock.calls[0]![1]).not.toHaveProperty('ECHO_VOICE_DIR');
    const { echo, launch } = await fixture({ voice: '/voices/x' });
    await echo.start({ controlAccepted: true });
    expect(await echo.status()).toMatchObject({ voice: true });
    expect(launch.mock.calls[0]![1]).toMatchObject({ ECHO_VOICE_DIR: '/voices/x', ECHO_VOICE_LANG: 'sv-SE' });
  });

  it('does not start without the vision or speech model', async () => {
    const blind = await fixture({ vision: false });
    await expect(blind.echo.start({ controlAccepted: true })).rejects.toThrow('ECHO_APP_MODEL_MISSING');
    const deaf = await fixture({ speech: false });
    await expect(deaf.echo.start({ controlAccepted: true })).rejects.toThrow('ECHO_APP_SPEECH_MISSING');
    expect(blind.launch).not.toHaveBeenCalled();
    expect(deaf.launch).not.toHaveBeenCalled();
  });

  it('is offered only on Windows x64', async () => {
    for (const platform of ['darwin', 'linux']) {
      const { echo, launch } = await fixture({ platform });
      expect(await echo.status()).toMatchObject({ supported: false, installed: false });
      await expect(echo.setup('x')).rejects.toThrow('ECHO_APP_PLATFORM_UNSUPPORTED');
      await expect(echo.start({ controlAccepted: true })).rejects.toThrow('ECHO_APP_PLATFORM_UNSUPPORTED');
      expect(launch).not.toHaveBeenCalled();
    }
  });

  it('gives Echo none of the keys or settings in Eve\'s environment', () => {
    expect(echoAppEnvironment({ Path: 'p', APPDATA: 'a', ANTHROPIC_API_KEY: '1', GITHUB_TOKEN: '2', ECHO_SERVICE_MODE: '3',
      ELECTRON_RUN_AS_NODE: '4', PYTHONPATH: '5' })).toEqual({ Path: 'p', APPDATA: 'a' });
  });

  it.each([undefined, '0'])('never lets Echo open the microphone by itself (inherited value %s)', async inherited => {
    vi.stubEnv('ECHO_BAR_NO_AUTO_LISTEN', inherited);
    try {
      const { echo, launch } = await fixture();
      await echo.start({ controlAccepted: true });
      expect(launch.mock.calls[0]![1].ECHO_BAR_NO_AUTO_LISTEN).toBe('1');
      expect(Object.keys(launch.mock.calls[0]![1]).filter(key => /^echo_bar_no_auto_listen$/i.test(key))).toHaveLength(1);
    } finally { vi.unstubAllEnvs(); }
  });

  it.each([['1', '1'], [null, undefined]])('frees the graphics card first and shows Echo only the chosen one (%s)', async (card, visible) => {
    const { app, root } = await fixture();
    const order: string[] = [];
    const launch = vi.fn(async (_executable: string, _env: NodeJS.ProcessEnv) => { order.push('launch'); });
    const echo = createEchoApp({ root, build, launch, platform: 'win32', arch: 'x64', processes: async () => [], parts: {
      visionFiles: async () => [], runtimeFolder: async () => path.join(root, '..', 'runtime'), speechReady: async () => true,
      releaseCard: async () => { order.push('release'); }, card: async () => { order.push('card'); return { visible: card, totalMiB: 16_368 }; }
    } });
    await echo.start({ controlAccepted: true });
    expect(launch.mock.calls[0]![0]).toBe(path.join(app, 'app', 'Echo.exe'));
    expect(order).toEqual(['release', 'card', 'launch']);
    expect(launch.mock.calls[0]![1].GGML_VK_VISIBLE_DEVICES).toBe(visible);
  });

  it.each([[8192, '0'], [6144, '0'], [12_282, undefined], [null, undefined]])('saves graphics memory and keeps Echo\'s on the card when it is small (%s MiB)', async (totalMiB, stream) => {
    const { root } = await fixture();
    const launch = vi.fn(async (_executable: string, _env: NodeJS.ProcessEnv) => undefined);
    const echo = createEchoApp({ root, build, launch, platform: 'win32', arch: 'x64', processes: async () => [], parts: {
      visionFiles: async () => [], runtimeFolder: async () => path.join(root, '..', 'runtime'), speechReady: async () => true,
      card: async () => ({ visible: null, totalMiB })
    } });
    await echo.start({ controlAccepted: true });
    expect(launch.mock.calls[0]![1].ECHO_LIVE_STREAM).toBe(stream);
    expect(launch.mock.calls[0]![1].GGML_VK_ENABLE_MEMORY_PRIORITY).toBe(stream && '1');
  });

  it('says when Echo was already running or closed at once, and waits only briefly otherwise', async () => {
    const folder = await temp();
    const script = async (name: string, code: string): Promise<NodeJS.ProcessEnv> => {
      await writeFile(path.join(folder, name), code);
      return { ...process.env, NODE_OPTIONS: `--require "${path.join(folder, name).replaceAll('\\', '/')}"` };
    };
    const exited = vi.fn();
    await expect(launchDetached(process.execPath, await script('zero.cjs', 'process.exit(0)'), exited, 20_000)).rejects.toThrow('ECHO_APP_ALREADY_RUNNING');
    await expect(launchDetached(process.execPath, await script('one.cjs', 'process.exit(1)'), exited, 20_000)).rejects.toThrow('ECHO_APP_STOPPED_AT_START');
    expect(exited).toHaveBeenCalledTimes(2);
    const later = new Promise<void>(resolve => {
      void script('stay.cjs', 'setTimeout(() => process.exit(0), 3000)').then(env => launchDetached(process.execPath, env, resolve, 100)).then(() => exited('started'));
    });
    await vi.waitFor(() => expect(exited).toHaveBeenLastCalledWith('started'), { timeout: 2500 });
    await later;
  }, 30_000);

  it('gives Echo its own planner address and ends it when Echo exits', async () => {
    const { app, root } = await fixture();
    const close = vi.fn();
    let exited = (): void => {};
    const launch = vi.fn(async (_executable: string, _env: NodeJS.ProcessEnv, onExit: () => void) => { exited = onExit; });
    const parts = { visionFiles: async () => [], runtimeFolder: async () => path.join(root, '..', 'runtime'), speechReady: async () => true };
    const planner = async () => ({ url: 'http://127.0.0.1:1/v1/echo/plan', token: 'secret', close });
    const echo = createEchoApp({ root, build, launch, planner, platform: 'win32', arch: 'x64', processes: async () => [], parts });
    await echo.start({ controlAccepted: true });
    expect(launch.mock.calls[0]![0]).toBe(path.join(app, 'app', 'Echo.exe'));
    expect(launch.mock.calls[0]![1]).toMatchObject({ ECHO_EVE_URL: 'http://127.0.0.1:1/v1/echo/plan', ECHO_EVE_TOKEN: 'secret' });
    expect(close).not.toHaveBeenCalled();
    exited();
    expect(close).toHaveBeenCalledOnce();
    launch.mockRejectedValueOnce(new Error('blocked'));
    await expect(echo.start({ controlAccepted: true })).rejects.toThrow('blocked');
    expect(close).toHaveBeenCalledTimes(2);
  });

  describe('an Echo from an earlier Eve', () => {
    const row = (pid: number, name: string) => ({ pid, name });
    async function stale(options: { stubborn?: boolean; immortal?: boolean } = {}) {
      const { root } = await fixture();
      const log: string[] = [];
      let alive = [row(1, 'Echo'), row(2, 'pythonw'), row(3, 'llama-server')];
      const end = vi.fn(async (rows: Array<{ pid: number }>, force: boolean) => {
        if (options.immortal || (options.stubborn && !force)) return;
        if (rows.length) alive = [];
      });
      let exited = (): void => {};
      let closing = false;
      const launch = vi.fn(async (_executable: string, _env: NodeJS.ProcessEnv, onExit: () => void) => { expect(alive).toEqual([]); alive = [row(9, 'Echo')]; exited = onExit; });
      const planner = async () => ({ url: 'http://127.0.0.1:2/v1/echo/plan', token: 'new', close: vi.fn() });
      const parts = { visionFiles: async () => [], runtimeFolder: async () => path.join(root, '..', 'runtime'), speechReady: async () => true };
      const changed = vi.fn();
      const echo = createEchoApp({ root, build, launch, planner, platform: 'win32', arch: 'x64', processes: async () => alive, parts, end, log: line => log.push(line), changed, closing: () => closing, closeMs: 5 });
      return { echo, changed, launch, end, log, exit: () => exited(), close: () => { closing = true; } };
    }

    it('is noticed, is not started twice, and gets a new address only when it is restarted', async () => {
      const { echo, launch, end, log, exit, changed } = await stale();
      expect(await echo.unconnected()).toBe(true);
      await expect(echo.start({ controlAccepted: true })).rejects.toThrow('ECHO_APP_ALREADY_RUNNING');
      expect(launch).not.toHaveBeenCalled();
      expect(end).not.toHaveBeenCalled();
      await echo.restart();
      expect(end.mock.calls).toEqual([[[row(1, 'Echo')], false]]);
      expect(launch.mock.calls[0]![1]).toMatchObject({ ECHO_EVE_URL: 'http://127.0.0.1:2/v1/echo/plan', ECHO_EVE_TOKEN: 'new' });
      expect(await echo.unconnected()).toBe(false);
      expect(log).toContain('echo: started with a planner session');
      expect((await echo.status()).running).toBe(true);
      expect(changed).toHaveBeenCalledOnce();
      exit();
      expect(changed).toHaveBeenCalledTimes(2);
      expect((await echo.status()).running).toBe(false);
      expect(await echo.unconnected()).toBe(true);
    });

    it('is ended with what it started when it does not close by itself, and never started over a live one', async () => {
      const stubborn = await stale({ stubborn: true });
      await stubborn.echo.restart();
      expect(stubborn.end.mock.calls[1]).toEqual([[row(1, 'Echo'), row(2, 'pythonw'), row(3, 'llama-server')], true]);
      expect(stubborn.launch).toHaveBeenCalledOnce();
      const immortal = await stale({ immortal: true });
      await expect(immortal.echo.restart()).rejects.toThrow('ECHO_APP_RUNNING');
      expect(immortal.launch).not.toHaveBeenCalled();
    });

    it('is neither closed nor started while Eve is closing', async () => {
      const { echo, launch, end, close } = await stale();
      close();
      await expect(echo.restart()).rejects.toThrow('ECHO_APP_EVE_CLOSING');
      await expect(echo.start({ controlAccepted: true })).rejects.toThrow('ECHO_APP_EVE_CLOSING');
      expect(end).not.toHaveBeenCalled();
      expect(launch).not.toHaveBeenCalled();
    });

    it.runIf(process.platform === 'win32')('is found by its folder alone and ended without touching other programs', async () => {
      const root = await temp();
      const beside = `${root}-other`;
      folders.push(beside);
      await mkdir(beside);
      const start = async (folder: string) => {
        await copyFile(process.execPath, path.join(folder, 'Echo.exe'));
        const child = spawn(path.join(folder, 'Echo.exe'), ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
        await once(child, 'spawn');
        return child;
      };
      const [mine, other] = await Promise.all([start(root), start(beside)]);
      try {
        const found = await listEchoProcesses(root);
        expect(found).toEqual([row(mine.pid!, 'Echo')]);
        const ended = once(mine, 'exit');
        await endEchoProcesses(found, true);
        await ended;
        expect(await listEchoProcesses(root)).toEqual([]);
        expect(other.exitCode).toBeNull();
      } finally {
        const closed = once(other, 'exit');
        mine.kill(); other.kill();
        await closed;
      }
    }, 30_000);
  });

  it('removes everything it set up', async () => {
    const { echo, root } = await fixture();
    expect(await echo.remove()).toMatchObject({ installed: false });
    expect(await readdir(root)).toEqual([]);
  });
});

describe('Echo starting together with Windows', () => {
  const run = (value: string) => `\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    Echo    REG_SZ    ${value}\r\n\r\n`;
  const reader = (value: string | null, approved: string | null = null) => async (key: string): Promise<string> => {
    const found = key.includes('StartupApproved') ? approved && `    Echo    REG_BINARY    ${approved}\r\n` : value && run(value);
    if (!found) throw new Error('not found');
    return found;
  };

  it('is noticed only for an Echo that exists and that Windows really starts', async () => {
    const root = path.join(await temp(), 'with space'), current = path.join(root, '0123456789abcdef');
    await mkdir(path.join(current, 'app'), { recursive: true });
    await writeFile(path.join(current, 'app', 'Echo.exe'), 'exe');
    const executable = path.win32.join(current, 'app', 'Echo.exe');
    const startup = (readValue: (key: string) => Promise<string>, folder = current) => echoStartsWithWindows(folder, readValue);
    const entry = `"${executable}" --autostart`;
    if (process.platform === 'win32') {
      expect(await startup(reader(entry))).toBe('current');
      expect(await startup(reader(entry), path.join(root, 'fedcba9876543210'))).toBe('older');
      expect(await startup(reader(entry, '020000000000000000000000'))).toBe('current');
      expect(await startup(reader(entry, '030000001122334455667788'))).toBeNull();
    }
    expect(await startup(reader('"C:\\Jos?\\Echo.exe" --autostart'))).toBe('older');
    expect(await startup(reader('"C:\\Jos?\\0123456789ABCDEF\\app\\Echo.exe" --autostart'))).toBe('current');
    expect(await startup(reader('"C:\\Jos?\\Echo.exe" --autostart', '03'))).toBeNull();
    expect(await startup(reader('"C:\\gone\\Echo.exe" --autostart'))).toBeNull();
    expect(await startup(reader('"C:\\Jos?\\OtherEcho.exe" --autostart'))).toBeNull();
    expect(await startup(reader('"C:\\Jos?\\Echo.exe"'))).toBeNull();
    expect(await startup(reader(null))).toBeNull();
  });

  it('never looks for it outside Windows', async () => {
    const readRunValue = vi.fn(async () => run('"C:\\Jos?\\Echo.exe" --autostart'));
    const parts = { visionFiles: async () => null, runtimeFolder: async () => null, speechReady: async () => false };
    const root = await temp();
    expect(await createEchoApp({ root, build, parts, readRunValue, platform: 'linux', arch: 'x64' }).startsWithWindows()).toBeNull();
    expect(readRunValue).not.toHaveBeenCalled();
    expect(await createEchoApp({ root, build, parts, readRunValue, platform: 'win32', arch: 'x64' }).startsWithWindows()).toBe('older');
  });
});
