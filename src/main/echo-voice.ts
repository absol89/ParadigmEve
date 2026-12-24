import { lstat, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { downloadPinnedFile, RUNTIME_HOSTS, type PinnedFile } from './echo-vision.js';
import manifest from './echo-vision-manifest.json';

export const ECHO_VOICE = manifest.echoVoice;
export const ECHO_VOICE_BYTES = ECHO_VOICE.files.reduce((sum, file) => sum + file.size, 0);

export interface EchoVoiceProgress { received: number; total: number }

export function echoVoiceFiles(): Array<PinnedFile & { path: string }> {
  return ECHO_VOICE.files.map(({ asset, path: target, size, sha256 }) => ({ name: asset, path: target, size, sha256, hosts: RUNTIME_HOSTS,
    url: `https://github.com/${manifest.driverReference.repo}/releases/download/${ECHO_VOICE.release}/${asset}` }));
}

export function createEchoVoice(options: { root: string; files?: ReturnType<typeof echoVoiceFiles>; fetchImpl?: typeof fetch }) {
  const { root, files = echoVoiceFiles(), fetchImpl = fetch } = options;
  const folder = path.join(root, ECHO_VOICE.revision);
  const total = files.reduce((sum, file) => sum + file.size, 0);
  let received: number | null = null;

  const installed = async (): Promise<string | null> => {
    const there = await Promise.all(files.map(file => lstat(path.join(folder, file.path)).then(info => info.isFile() && info.size === file.size, () => false)));
    return there.every(Boolean) ? folder : null;
  };

  const download = async (consent: { licenseAccepted: boolean; revision: string }): Promise<void> => {
    if (consent.licenseAccepted !== true || consent.revision !== ECHO_VOICE.revision) throw new Error('ECHO_VISION_NOTICE_REQUIRED');
    if (received !== null) throw new Error('ECHO_VISION_DOWNLOAD_ALREADY_RUNNING');
    received = 0;
    try {
      let before = 0;
      for (const file of files) {
        const target = path.join(folder, file.path);
        await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        await downloadPinnedFile(target, file, { fetchImpl, signal: new AbortController().signal, onProgress: bytes => { received = before + bytes; } });
        before += file.size;
        received = before;
      }
    } finally { received = null; }
  };

  const remove = async (): Promise<void> => {
    if (received !== null) throw new Error('ECHO_VISION_DOWNLOAD_ALREADY_RUNNING');
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  return { installed, download, remove, progress: (): EchoVoiceProgress | null => received === null ? null : { received, total } };
}
