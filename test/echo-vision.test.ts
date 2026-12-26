import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  ECHO_VISION_MANIFEST, ECHO_VISION_VARIANT, chooseEchoVisionDevice, createEchoVision, downloadPinnedFile,
  echoVisionModelFiles, echoVisionOffer, echoVisionRuntimeFile, echoVisionServerArgs, parseEchoVisionDevices, parseEchoVisionPoint, parseEchoVisionReply
} from '../src/main/echo-vision.js';

const folders: string[] = [];
afterEach(async () => { await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true }))); });
const temp = async (): Promise<string> => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'eve-echo-vision-'));
  folders.push(folder);
  return folder;
};
const body = Buffer.from('pinned model bytes for the test'.repeat(50));
const pinned = { name: 'model.gguf', size: body.length, sha256: createHash('sha256').update(body).digest('hex'),
  url: 'https://huggingface.co/deegoo/echo-vision-1/resolve/abc/model.gguf', hosts: /^huggingface\.co$/ };
const signal = new AbortController().signal;

describe('Echo Vision 1 pins', () => {
  it('pins every download to an exact revision, size and SHA-256, never to a moving branch', () => {
    const revision = ECHO_VISION_MANIFEST.huggingFace.revision;
    expect(revision).toMatch(/^[a-f0-9]{40}$/);
    expect(ECHO_VISION_MANIFEST.driverReference.commit).toMatch(/^[a-f0-9]{40}$/);
    expect(ECHO_VISION_VARIANT.id).toBe('Q4_K_M');
    const runtimes = [['win32', 'x64'], ['linux', 'x64'], ['darwin', 'arm64']].map(([os, arch]) => echoVisionRuntimeFile(os!, arch!)!);
    for (const file of [...echoVisionModelFiles(), ...runtimes, ...ECHO_VISION_MANIFEST.huggingFace.variants]) {
      expect(file.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(file.size).toBeGreaterThan(1_000_000);
    }
    for (const file of echoVisionModelFiles()) expect(file.url).toContain(`/resolve/${revision}/`);
    for (const file of runtimes) expect(file.url).toContain(`/releases/download/${ECHO_VISION_MANIFEST.llamaCpp.release}/`);
    expect(JSON.stringify([...echoVisionModelFiles(), ...runtimes])).not.toMatch(/\/main\/|\/latest\//);
  });
});

describe('Echo Vision 1 verified download', () => {
  it('deletes a file that does not match its SHA-256', async () => {
    const target = path.join(await temp(), pinned.name);
    const wrong = Buffer.alloc(body.length, 1);
    await expect(downloadPinnedFile(target, pinned, { signal, fetchImpl: vi.fn(async () => new Response(wrong)) as unknown as typeof fetch }))
      .rejects.toThrow('ECHO_VISION_DOWNLOAD_HASH_MISMATCH');
    expect(await readdir(path.dirname(target))).toEqual([]);
  });

  it('keeps an interrupted part and continues from it', async () => {
    const target = path.join(await temp(), pinned.name);
    await expect(downloadPinnedFile(target, pinned, { signal, fetchImpl: vi.fn(async () => new Response(body.subarray(0, 400))) as unknown as typeof fetch }))
      .rejects.toThrow('ECHO_VISION_DOWNLOAD_INCOMPLETE');
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>).Range).toBe('bytes=400-');
      return new Response(body.subarray(400), { status: 206, headers: { 'content-range': `bytes 400-${body.length - 1}/${body.length}` } });
    });
    await downloadPinnedFile(target, pinned, { signal, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(await readFile(target)).toEqual(body);
    expect(await readdir(path.dirname(target))).toEqual([pinned.name]);
  });

  it('starts over when the server ignores the resume request', async () => {
    const target = path.join(await temp(), pinned.name);
    await writeFile(`${target}.part`, Buffer.alloc(300, 7));
    await downloadPinnedFile(target, pinned, { signal, fetchImpl: vi.fn(async () => new Response(body)) as unknown as typeof fetch });
    expect(await readFile(target)).toEqual(body);
  });

  it('refuses a redirect to any other host', async () => {
    const target = path.join(await temp(), pinned.name);
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://example.com/model.gguf' } }));
    await expect(downloadPinnedFile(target, pinned, { signal, fetchImpl: fetchImpl as unknown as typeof fetch }))
      .rejects.toThrow('ECHO_VISION_DOWNLOAD_HOST_REFUSED');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('Echo Vision 1 consent and platforms', () => {
  it('downloads nothing before the notice for this exact revision is accepted', async () => {
    const root = path.join(await temp(), 'echo');
    const fetchImpl = vi.fn();
    const echo = createEchoVision({ root, platform: 'win32', arch: 'x64', fetchImpl: fetchImpl as unknown as typeof fetch });
    const revision = ECHO_VISION_MANIFEST.huggingFace.revision;
    await expect(echo.download({ noticeAccepted: false, revision, lowVramAccepted: true })).rejects.toThrow('ECHO_VISION_NOTICE_REQUIRED');
    await expect(echo.download({ noticeAccepted: true, revision: 'older', lowVramAccepted: true })).rejects.toThrow('ECHO_VISION_NOTICE_REQUIRED');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await echo.status()).toMatchObject({ model: 'missing', runtime: 'missing', server: 'stopped', vram: 'unknown' });
    await expect(echo.start({ lowVramAccepted: true })).rejects.toThrow('ECHO_VISION_NOT_DOWNLOADED');
  });

  it('is offered only where a pinned runtime exists', async () => {
    for (const [platform, arch, supported] of [
      ['win32', 'x64', true], ['linux', 'x64', true], ['darwin', 'arm64', true],
      ['darwin', 'x64', false], ['win32', 'arm64', false], ['linux', 'arm64', false]
    ] as const) {
      expect(echoVisionOffer(platform, arch).supported).toBe(supported);
      expect(echoVisionRuntimeFile(platform, arch) !== null).toBe(supported);
    }
    expect(echoVisionOffer('linux', 'x64').requirement).toContain('mesa-vulkan-drivers');
    const fetchImpl = vi.fn();
    const intelMac = createEchoVision({ root: path.join(await temp(), 'echo'), platform: 'darwin', arch: 'x64', fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(intelMac.download({ noticeAccepted: true, revision: ECHO_VISION_MANIFEST.huggingFace.revision, lowVramAccepted: true }))
      .rejects.toThrow('ECHO_VISION_PLATFORM_UNSUPPORTED');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not count shared system memory as graphics memory', () => {
    const laptop = parseEchoVisionDevices('Available devices:\n  Vulkan0: Quadro P600 (4222 MiB, 3620 MiB free)\n  Vulkan1: Intel(R) UHD Graphics 630 (8248 MiB, 7458 MiB free)\n');
    expect(laptop).toHaveLength(2);
    expect(chooseEchoVisionDevice(laptop, 'win32')).toMatchObject({ device: { id: 'Vulkan0' }, vram: 'low' });
    const pick = (name: string, totalMiB: number) => chooseEchoVisionDevice([{ id: 'Vulkan0', name, totalMiB, freeMiB: totalMiB }], 'linux');
    expect(pick('NVIDIA GeForce RTX 3070', 8192).vram).toBe('enough');
    expect(pick('AMD Radeon RX 7800 XT (RADV NAVI32)', 16368).vram).toBe('enough');
    expect(pick('Intel(R) Arc(TM) A770 Graphics', 16000).vram).toBe('enough');
    expect(pick('AMD Radeon 780M Graphics (RADV PHOENIX)', 16000).device).toBeNull();
    expect(pick('AMD Radeon(TM) Graphics', 16000).device).toBeNull();
    expect(pick('llvmpipe (LLVM 19)', 16000).device).toBeNull();
    expect(chooseEchoVisionDevice([], 'win32')).toEqual({ device: null, vram: 'low' });
  });

  it('hides other graphics cards only when that leaves exactly the chosen one', async () => {
    const root = path.join(await temp(), 'echo');
    const bin = path.join(root, 'runtime', ECHO_VISION_MANIFEST.llamaCpp.release, 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(path.join(bin, 'llama-server.exe'), 'server');
    const intel = { id: 'Vulkan0', name: 'Intel(R) UHD Graphics 630', totalMiB: 8248, freeMiB: 7458 };
    const nvidia = { id: 'Vulkan1', name: 'NVIDIA GeForce RTX 3070', totalMiB: 8192, freeMiB: 7000 };
    const visible = async (all: typeof intel[], only: typeof intel[] | Error) => createEchoVision({ root, platform: 'win32', arch: 'x64',
      devices: async (_executable, extra) => {
        if (!extra) return all;
        expect(extra).toEqual({ GGML_VK_VISIBLE_DEVICES: '1' });
        if (only instanceof Error) throw only;
        return only;
      } }).echoCard();
    expect(await visible([intel, nvidia], [{ ...nvidia, id: 'Vulkan0' }])).toEqual({ visible: '1', totalMiB: 8192 });
    const unhidden = { visible: null, totalMiB: 8192 };
    expect(await visible([intel, nvidia], [intel])).toEqual(unhidden);
    expect(await visible([intel, nvidia], [])).toEqual(unhidden);
    expect(await visible([intel, nvidia], new Error('driver'))).toEqual(unhidden);
    expect(await visible([{ ...nvidia, id: 'Vulkan0' }, { ...intel, id: 'Vulkan1' }], [])).toEqual(unhidden);
    expect(await visible([intel], [])).toEqual({ visible: null, totalMiB: null });
  });
});

describe('Echo Vision 1 driving', () => {
  it.each(['length', null, undefined])('does not present an incomplete description as a complete answer (%s)', finish_reason => {
    expect(() => parseEchoVisionReply(JSON.stringify({ choices: [{ finish_reason, message: { content: 'partial answer' } }] })))
      .toThrow('ECHO_VISION_REPLY_INCOMPLETE');
    expect(parseEchoVisionReply(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'complete description' } }] })))
      .toBe('complete description');
  });
  it('listens only on this computer and leaves layers to llama.cpp when memory is short', () => {
    const args = (vram: 'enough' | 'low') => echoVisionServerArgs({ model: 'm', projector: 'p', port: 5000, device: 'Vulkan0', vram });
    expect(args('enough').join(' ')).toContain('--host 127.0.0.1 --port 5000');
    expect(args('enough')).toEqual(expect.arrayContaining(['--offline', '--no-ui', '-ngl']));
    expect(args('low')).not.toContain('-ngl');
  });

  it('turns the model grid answer into pixels of the original image', () => {
    expect(parseEchoVisionPoint('500 250', 1920, 1080)).toEqual({ x: 961, y: 271 });
    expect(parseEchoVisionPoint('999 999', 1920, 1080)).toEqual({ x: 1919, y: 1079 });
    expect(parseEchoVisionPoint('none', 1920, 1080)).toBeNull();
  });
});
