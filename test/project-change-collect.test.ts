import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createProjectContentStore } from '../src/main/codex/project-content-store.js';
import { collectProjectChangeProposal, projectBaselineDigest } from '../src/main/codex/project-change-collect.js';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function entry(path: string, value: string) {
  const data = Buffer.from(value);
  return { path, sha256: sha(data), bytes: data.length, open: vi.fn(async function* () { yield data; }) };
}
const binding = { proposalId: 'proposed', sessionId: 'prime', runId: null, workerId: null,
  rootIdentity: 'root', projectIdentity: 'project', grantRevision: 'grant-1', policyFingerprint: 'a'.repeat(64) };
const initial = (path: string, value: string) => ({ ...entry(path, value), identity: 'fixture:' + path });

it('stages only changed content and binds adds, edits and removals to the baseline', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eve-collect-change-'));
  const original = [initial('original.txt', 'remove'), initial('src/edit.ts', 'before'), initial('no-change.txt', 'same')];
  const unchanged = entry('no-change.txt', 'same');
  const result = [entry('src/edit.ts', 'after'), entry('src/new.ts', 'add'), unchanged];
  const store = await createProjectContentStore(directory);
  const proposal = await collectProjectChangeProposal({ ...binding, baselineSha256: projectBaselineDigest(original) }, original, result, store);
  try {
    expect(proposal?.manifest.changes.map(change => change.operation)).toEqual(['delete', 'modify', 'add']);
    expect(unchanged.open).not.toHaveBeenCalled();
    const addition = proposal?.manifest.changes.find(change => change.operation === 'add');
    expect(await proposal!.withVerifiedContent(addition!.after!, file => file.readFile('utf8'))).toBe('add');
  } finally {
    await proposal?.dispose();
    await rmdir(directory);
  }
});

it('rejects invalid manifest metadata before opening any output and discards staging', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eve-collect-reject-'));
  try {
    const store = await createProjectContentStore(directory);
    const acceptable = entry('one.txt', 'data');
    const invalid = entry('../unapproved.txt', 'untouched');
    await expect(collectProjectChangeProposal({ ...binding, baselineSha256: projectBaselineDigest([]) },
      [], [acceptable, invalid], store)).rejects.toThrow('PROJECT_CHANGE_INVALID_PATH');
    expect(acceptable.open).not.toHaveBeenCalled();
    expect(invalid.open).not.toHaveBeenCalled();
    expect(await readdir(directory)).toEqual([]);
  } finally { await rmdir(directory); }
});

it.each([
  ['Src/keep.ts', 'src/new.ts'],
  ['src/keep.ts', 'src/KEEP.ts'],
  ['src/keep.ts', 'src/keep.ts/nested']
])('rejects a changed path aliasing an unchanged inventory path (%s, %s)', async (unchangedPath, alias) => {
  const directory = await mkdtemp(join(tmpdir(), 'eve-collect-alias-'));
  try {
    const original = [initial(unchangedPath, 'same')];
    const unchanged = entry(unchangedPath, 'same');
    const changed = entry(alias, 'new');
    await expect(collectProjectChangeProposal({ ...binding, baselineSha256: projectBaselineDigest(original) },
      original, [unchanged, changed], await createProjectContentStore(directory)))
      .rejects.toThrow('PROJECT_CHANGE_AMBIGUOUS_INVENTORY_PATH');
    expect(unchanged.open).not.toHaveBeenCalled();
    expect(changed.open).not.toHaveBeenCalled();
    expect(await readdir(directory)).toEqual([]);
  } finally { await rmdir(directory); }
});

it.each([
  ['Src/removed.ts', 'src/created.ts'],
  ['src/file.ts', 'src/FILE.ts'],
  ['src/item', 'src/item/child.ts']
])('rejects ambiguous cross-snapshot changes (%s, %s)', async (before, after) => {
  const directory = await mkdtemp(join(tmpdir(), 'eve-collect-cross-snapshot-'));
  try {
    const original = [initial(before, 'original')];
    const output = entry(after, 'result');
    await expect(collectProjectChangeProposal({ ...binding, baselineSha256: projectBaselineDigest(original) },
      original, [output], await createProjectContentStore(directory)))
      .rejects.toThrow('PROJECT_CHANGE_AMBIGUOUS_INVENTORY_PATH');
    expect(output.open).not.toHaveBeenCalled();
    expect(await readdir(directory)).toEqual([]);
  } finally { await rmdir(directory); }
});

it('rejects changed snapshot bytes and removes partially staged results', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eve-collect-changed-'));
  try {
    const store = await createProjectContentStore(directory);
    const data = entry('second.txt', 'expected');
    data.open.mockImplementation(async function* () { yield Buffer.from('replaced'); });
    await expect(collectProjectChangeProposal({ ...binding, baselineSha256: projectBaselineDigest([]) },
      [], [entry('first.txt', 'good'), data], store)).rejects.toThrow('PROJECT_CHANGE_SNAPSHOT_CHANGED');
    expect(await readdir(directory)).toEqual([]);
  } finally { await rmdir(directory); }
});
