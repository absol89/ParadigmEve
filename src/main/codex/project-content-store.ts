import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, open, rename, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { PROJECT_CHANGE_LIMITS } from './project-change-manifest.js';

type StagedContent = Readonly<{ contentId: string; sha256: string; bytes: number }>;

export async function createProjectContentStore(eveOwnedParent: string) {
  const directory = await mkdtemp(join(eveOwnedParent, 'project-changes-'));
  const published = new Map<string, StagedContent>();
  let total = 0;
  let busy = false;
  let sealed = false;
  let pending: string | null = null;

  async function stage(source: AsyncIterable<Uint8Array>, signal?: AbortSignal): Promise<StagedContent> {
    if (busy || sealed) throw new Error('PROJECT_CONTENT_STORE_UNAVAILABLE');
    if (published.size >= PROJECT_CHANGE_LIMITS.maxFiles) throw new Error('PROJECT_CONTENT_FILE_COUNT');
    signal?.throwIfAborted();
    busy = true;
    try {
      const contentId = randomBytes(32).toString('hex');
      const partial = join(directory, contentId + '.partial');
      const file = await open(partial, 'wx', 0o600);
      pending = partial;
      const hash = createHash('sha256');
      let bytes = 0;
      try {
        for await (const chunk of source) {
          signal?.throwIfAborted();
          if (bytes + chunk.byteLength > PROJECT_CHANGE_LIMITS.maxFileBytes) {
            throw new Error('PROJECT_CONTENT_FILE_BUDGET');
          }
          if (total + bytes + chunk.byteLength > PROJECT_CHANGE_LIMITS.maxContentBytes) {
            throw new Error('PROJECT_CONTENT_TOTAL_BUDGET');
          }
          const data = Buffer.from(chunk);
          for (let offset = 0; offset < data.length;) {
            const written = await file.write(data, offset, data.length - offset);
            if (!written.bytesWritten) throw new Error('PROJECT_CONTENT_INCOMPLETE_WRITE');
            offset += written.bytesWritten;
          }
          hash.update(data);
          bytes += data.length;
        }
        signal?.throwIfAborted();
        await file.sync();
      } finally {
        await file.close();
      }
      signal?.throwIfAborted();
      await rename(partial, join(directory, contentId));
      pending = null;
      const receipt = Object.freeze({ contentId, sha256: hash.digest('hex'), bytes });
      published.set(contentId, receipt);
      total += bytes;
      return receipt;
    } catch (error) {
      if (pending) {
        try {
          await unlink(pending);
          pending = null;
        } catch {
          sealed = true;
          throw new Error('PROJECT_CONTENT_CLEANUP_PENDING', { cause: error });
        }
      }
      throw error;
    } finally {
      busy = false;
    }
  }

  async function withVerifiedContent<T>(receipt: StagedContent, use: (file: FileHandle) => Promise<T>): Promise<T> {
    if (busy || sealed) throw new Error('PROJECT_CONTENT_STORE_UNAVAILABLE');
    const stored = published.get(receipt.contentId);
    if (!stored || receipt.bytes !== stored.bytes || receipt.sha256 !== stored.sha256) {
      throw new Error('PROJECT_CONTENT_RECEIPT_MISMATCH');
    }
    busy = true;
    try {
      const file = await open(join(directory, stored.contentId), 'r');
      try {
        const before = await file.stat({ bigint: true });
        if (!before.isFile() || before.size !== BigInt(stored.bytes) || before.nlink !== 1n) {
          throw new Error('PROJECT_CONTENT_CHANGED');
        }
        const buffer = Buffer.allocUnsafe(64 * 1024);
        const hash = createHash('sha256');
        let offset = 0;
        while (offset < stored.bytes) {
          const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, stored.bytes - offset), offset);
          if (!bytesRead) throw new Error('PROJECT_CONTENT_CHANGED');
          hash.update(buffer.subarray(0, bytesRead));
          offset += bytesRead;
        }
        const after = await file.stat({ bigint: true });
        if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs ||
            hash.digest('hex') !== stored.sha256) throw new Error('PROJECT_CONTENT_CHANGED');
        return await use(file);
      } finally {
        await file.close();
      }
    } finally {
      busy = false;
    }
  }

  async function dispose(): Promise<void> {
    if (busy) throw new Error('PROJECT_CONTENT_STORE_BUSY');
    busy = true;
    sealed = true;
    try {
      if (pending) {
        await unlink(pending);
        pending = null;
      }
      for (const id of published.keys()) {
        await unlink(join(directory, id));
        published.delete(id);
      }
      await rmdir(directory);
    } finally {
      busy = false;
    }
  }

  return Object.freeze({ stage, withVerifiedContent, dispose });
}
