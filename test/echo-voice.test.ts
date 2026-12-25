import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RUNTIME_HOSTS } from '../src/main/echo-vision.js';
import { createEchoVoice, ECHO_VOICE, ECHO_VOICE_BYTES, echoVoiceFiles } from '../src/main/echo-voice.js';

const folders: string[] = [];
afterEach(async () => { await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true }))); });

const file = (name: string, target: string, body: string) => ({ name, path: target, size: body.length, hosts: RUNTIME_HOSTS,
  sha256: createHash('sha256').update(body).digest('hex'), url: `https://github.com/x/${name}` });
const bodies: Record<string, string> = { 'a.onnx': 'weights', 'L.txt': 'licence' };
const files = [file('a.onnx', 'onnx/a.onnx', 'weights'), file('L.txt', 'LICENSE', 'licence')];
const consent = { licenseAccepted: true, revision: ECHO_VOICE.revision };

async function fixture(serve = (name: string) => bodies[name]!) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'eve-echo-voice-'));
  folders.push(base);
  const root = path.join(base, 'echo-voice');
  const fetchImpl = vi.fn(async (url: string) => new Response(serve(url.split('/').at(-1)!)));
  return { root, base, fetchImpl, voice: createEchoVoice({ root, files, fetchImpl: fetchImpl as unknown as typeof fetch }) };
}

describe("Echo's voice", () => {
  it('is pinned file by file and brings its licence and notice', () => {
    expect(ECHO_VOICE.revision).toMatch(/^[a-f0-9]{40}$/);
    expect(ECHO_VOICE_BYTES).toBeGreaterThan(398_000_000);
    expect(ECHO_VOICE_BYTES).toBeLessThan(400_000_000);
    const targets = echoVoiceFiles().map(row => row.path);
    expect(targets).toEqual(expect.arrayContaining(['onnx/vocoder.onnx', 'voice_styles/F1.json', 'LICENSE', 'NOTICE.txt']));
    for (const row of echoVoiceFiles()) {
      expect(row.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(row.path).not.toMatch(/\.\.|^\/|\\/);
      expect(row.url).toBe(`https://github.com/absol89/echo/releases/download/voice-supertonic-3/${row.name}`);
    }
  });

  it('downloads nothing before the licence of this revision is accepted', async () => {
    const { voice, fetchImpl } = await fixture();
    await expect(voice.download({ ...consent, licenseAccepted: false })).rejects.toThrow('ECHO_VISION_NOTICE_REQUIRED');
    await expect(voice.download({ ...consent, revision: 'older' })).rejects.toThrow('ECHO_VISION_NOTICE_REQUIRED');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('counts as installed only with every file, and is removed whole', async () => {
    const { voice, root, base } = await fixture();
    expect(await voice.installed()).toBeNull();
    await voice.download(consent);
    const folder = await voice.installed();
    expect(folder).toBe(path.join(root, ECHO_VOICE.revision));
    expect(await readFile(path.join(folder!, 'onnx', 'a.onnx'), 'utf8')).toBe('weights');
    expect(voice.progress()).toBeNull();
    await rm(path.join(folder!, 'LICENSE'));
    expect(await voice.installed()).toBeNull();
    await voice.remove();
    expect(await readdir(base)).toEqual([]);
  });

  it('keeps out a file that does not match, and can be tried again', async () => {
    let bad = true;
    const { voice } = await fixture(name => bad && name === 'L.txt' ? 'LICENCE' : bodies[name]!);
    await expect(voice.download(consent)).rejects.toThrow('ECHO_VISION_DOWNLOAD_HASH_MISMATCH');
    expect(await voice.installed()).toBeNull();
    bad = false;
    await voice.download(consent);
    expect(await voice.installed()).not.toBeNull();
  });
});
