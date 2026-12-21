import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createProjectContentStore } from '../src/main/codex/project-content-store.js';

async function fixture(fn: (store: Awaited<ReturnType<typeof createProjectContentStore>>, root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'eve-content-test-'));
  const store = await createProjectContentStore(root);
  try {
    await fn(store, root);
  } finally {
    await store.dispose();
    await rmdir(root);
  }
}

async function* repeat(chunk: Uint8Array, count: number) {
  for (let i = 0; i < count; i++) yield chunk;
}

it('writes and hashes a real 12 MB binary incrementally to disk', async () => {
  await fixture(async (store, root) => {
    const chunk = Buffer.alloc(60_000, 0xab);
    const digest = createHash('sha256');
    for (let i = 0; i < 200; i++) digest.update(chunk);
    const receipt = await store.stage(repeat(chunk, 200));
    expect(receipt.bytes).toBe(12_000_000);
    expect(receipt.sha256).toBe(digest.digest('hex'));
    const [directory] = await readdir(root);
    const staged = join(root, directory!);
    expect(await readdir(staged)).toEqual([receipt.contentId]);
    const written = await readFile(join(staged, receipt.contentId));
    expect(written.byteLength).toBe(receipt.bytes);
    expect(createHash('sha256').update(written).digest('hex')).toBe(receipt.sha256);
  });
});

it('never publishes over-budget, aborted, or failed sources and permits a fresh attempt', async () => {
  await fixture(async (store, root) => {
    const chunk = Buffer.alloc(60_000);
    await expect(store.stage(repeat(chunk, 201))).rejects.toThrow('PROJECT_CONTENT_FILE_BUDGET');
    const controller = new AbortController();
    async function* abort() {
      yield chunk;
      controller.abort(new Error('fixture cancelled'));
      yield chunk;
    }
    await expect(store.stage(abort(), controller.signal)).rejects.toThrow('fixture cancelled');
    async function* broken() {
      yield chunk;
      throw new Error('fixture source error');
    }
    await expect(store.stage(broken())).rejects.toThrow('fixture source error');
    const [directory] = await readdir(root);
    expect(await readdir(join(root, directory!))).toEqual([]);
    const receipt = await store.stage(repeat(chunk, 1));
    expect(receipt.bytes).toBe(60_000);
  });
});

it('permits only one publisher at a time', async () => {
  await fixture(async store => {
    const first = store.stage(repeat(new Uint8Array([0x42]), 1));
    await expect(store.stage(repeat(new Uint8Array([0x23]), 1))).rejects.toThrow('PROJECT_CONTENT_STORE_UNAVAILABLE');
    await expect(store.dispose()).rejects.toThrow('PROJECT_CONTENT_STORE_BUSY');
    await expect(first).resolves.toMatchObject({ bytes: 1 });
  });
});

it('reopens the same verified bytes and rejects mismatched or modified content', async () => {
  await fixture(async (store, root) => {
    const marker = Buffer.from('safe test contents');
    const receipt = await store.stage(repeat(marker, 1));
    expect(await store.withVerifiedContent(receipt, file => file.readFile())).toEqual(marker);
    const use = async () => { throw new Error('unexpected consumer'); };
    await expect(store.withVerifiedContent({ ...receipt, bytes: 42 }, use)).rejects.toThrow('PROJECT_CONTENT_RECEIPT_MISMATCH');
    const [directory] = await readdir(root);
    await writeFile(join(root, directory!, receipt.contentId), Buffer.alloc(marker.length, 0xaa));
    await expect(store.withVerifiedContent(receipt, use)).rejects.toThrow('PROJECT_CONTENT_CHANGED');
  });
});
