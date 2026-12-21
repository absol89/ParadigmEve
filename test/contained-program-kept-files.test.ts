import { link, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { collectKept } from '../src/main/codex/windows-program-snapshot.mjs';

const temp: string[] = [];
afterEach(async () => { for (const dir of temp.splice(0)) await rm(dir, { recursive: true, force: true }); });

it('collects only regular, single-link, bounded files the program wrote to its scratch folder', async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'eve-kept-'));
  temp.push(scratch);
  await writeFile(path.join(scratch, 'result.txt'), 'answer');
  await writeFile(path.join(scratch, 'big.json'), Buffer.alloc(2_000_001));
  await writeFile(path.join(scratch, 'shared.md'), 'linked');
  await link(path.join(scratch, 'shared.md'), path.join(scratch, 'copy-of-shared.md'));
  const { kept, notKept } = await collectKept(scratch, ['result.txt', 'missing.txt', 'big.json', 'shared.md'], 0);
  expect(kept.map(item => [item.name, Buffer.from(item.bytes).toString()])).toEqual([['result.txt', 'answer']]);
  expect(kept[0]!.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(notKept).toEqual([
    { name: 'missing.txt', reason: 'missing' },
    { name: 'big.json', reason: 'too-large' },
    { name: 'shared.md', reason: 'not-a-file' }
  ]);
  expect((await collectKept(scratch, ['result.txt'], 1)).notKept).toEqual([{ name: 'result.txt', reason: 'program-failed' }]);
});
