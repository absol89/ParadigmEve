import { describe, expect, it } from 'vitest';
import { createProjectChangeManifest, PROJECT_CHANGE_LIMITS } from '../src/main/codex/project-change-manifest.js';

const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
const binding = { proposalId: 'private-proposal', sessionId: 'session', runId: 'run', workerId: 'worker',
  rootIdentity: '12:13', projectIdentity: '12:14', grantRevision: 'grant-1', policyFingerprint: a, baselineSha256: b };
const before = { bytes: 12_000_000, sha256: a, identity: '12:15' };
const after = { bytes: 12_000_000, sha256: b, contentId: c };
const add = (path: string) => ({ path, operation: 'add', before: null, after });
const modify = (path: string) => ({ path, operation: 'modify', before, after });
const remove = (path: string) => ({ path, operation: 'delete', before, after: null });

describe('project change manifest', () => {
  it('admits metadata for 100 mixed files at 12 MB each, including binary artifacts', () => {
    const changes = Array.from({ length: 100 }, (_, i) =>
      (i < 35 ? add : i < 90 ? modify : remove)(`assets/nested/${i}.png`));
    const plan = createProjectChangeManifest(binding, changes);
    expect(plan.changes).toHaveLength(100);
    expect(plan.stats).toEqual({ added: 35, modified: 55, deleted: 10, contentBytes: 1_200_000_000 });
    expect(Object.isFrozen(plan.changes[40]?.before)).toBe(true);
    expect(Object.isFrozen(plan.changes)).toBe(true);
  });

  it('charges neither baseline and result twice nor exceeds the aggregate budget', () => {
    const changes = Array.from({ length: 100 }, (_, i) => modify(`src/${i}.ts`));
    expect(createProjectChangeManifest(binding, changes).stats.contentBytes).toBe(PROJECT_CHANGE_LIMITS.maxContentBytes);
    expect(() => createProjectChangeManifest(binding, [...changes, add('extra.ts')])).toThrow('PROJECT_CHANGE_BUDGET_EXCEEDED');
    expect(() => createProjectChangeManifest(binding, [{ ...add('one.ts'), after: { ...after, bytes: 12_000_001 } }])).toThrow();
  });

  it('uses stable ordering and binds paths, content, identity, caller and scope', () => {
    const left = add('src/a.ts'), right = modify('docs/b.md');
    const hash = createProjectChangeManifest(binding, [left, right]).sha256;
    expect(createProjectChangeManifest(binding, [right, left]).sha256).toBe(hash);
    for (const change of [{ ...right, path: 'docs/c.md' },
        { ...right, before: { ...before, identity: '12:22' } },
        { ...right, after: { ...after, sha256: c } }]) {
      expect(createProjectChangeManifest(binding, [left, change]).sha256).not.toBe(hash);
    }
    for (const change of [{ workerId: 'other' }, { projectIdentity: '12:22' }, { grantRevision: 'grant-2' }]) {
      expect(createProjectChangeManifest({ ...binding, ...change }, [left, right]).sha256).not.toBe(hash);
    }
  });

  it('refuses traversal, absolute paths, streams, private names, overlaps and case collisions', () => {
    for (const path of ['../file', 'src/../file', '/file', 'C:/file', 'src/file:stream', 'src\\file',
      'src/./file', 'src//file', 'src/CON.txt', 'src/.env', '.git/config', 'src/file.', 'src/ x', 'src/\u202Efile']) {
      expect(() => createProjectChangeManifest(binding, [add(path)])).toThrow('PROJECT_CHANGE_INVALID_PATH');
    }
    expect(() => createProjectChangeManifest(binding, [add('src/A'), add('SRC/a')])).toThrow('PROJECT_CHANGE_DUPLICATE_PATH');
    expect(() => createProjectChangeManifest(binding, [add('src/A'), add('SRC/a/nested')])).toThrow('PROJECT_CHANGE_OVERLAPPING_PATHS');
  });

  it('never accepts raw content or a mutation without the original identity', () => {
    expect(() => createProjectChangeManifest(binding, [{ ...add('x'), data: 'body' }])).toThrow();
    expect(() => createProjectChangeManifest(binding, [{ ...modify('x'), before: { ...before, identity: undefined } }])).toThrow();
    expect(() => createProjectChangeManifest(binding, [{ ...modify('x'), after: { ...after, sha256: a } }])).toThrow('PROJECT_CHANGE_UNCHANGED_FILE');
  });
});
