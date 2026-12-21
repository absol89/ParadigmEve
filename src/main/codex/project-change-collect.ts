import { createHash } from 'node:crypto';
import { createProjectChangeManifest, projectChangePathKey, PROJECT_CHANGE_LIMITS } from './project-change-manifest.js';
import type { createProjectContentStore } from './project-content-store.js';

type Binding = ReturnType<typeof createProjectChangeManifest>['binding'];
type Store = Awaited<ReturnType<typeof createProjectContentStore>>;
type Version = Readonly<{ path: string; bytes: number; sha256: string }>;
type Original = Version & Readonly<{ identity: string }>;
type Snapshot = Version & Readonly<{ open: () => AsyncIterable<Uint8Array> }>;

export function projectBaselineDigest(original: readonly Original[]): string {
  return createHash('sha256').update(JSON.stringify(['paradigmeve-project-baseline-v1',
    [...original].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
      .map(entry => [entry.path, entry.bytes, entry.sha256, entry.identity])
  ])).digest('hex');
}

type PathNames = Map<string, { spelling: string; directory: boolean }>;

function index<T extends Version>(entries: readonly T[], names: PathNames): ReadonlyMap<string, T> {
  const values = new Map<string, T>();
  for (const entry of entries) {
    const key = projectChangePathKey(entry.path);
    if (values.has(entry.path) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 ||
        !/^[a-f0-9]{64}$/.test(entry.sha256)) throw new Error('PROJECT_CHANGE_INVALID_INVENTORY');
    const keys = key.split('/'), segments = entry.path.split('/');
    let prefix = '', spelling = '';
    for (let i = 0; i < keys.length; i++) {
      prefix += '/' + keys[i];
      spelling += '/' + segments[i];
      const directory = i < keys.length - 1;
      const previous = names.get(prefix);
      if (previous && (previous.spelling !== spelling || previous.directory !== directory)) {
        throw new Error('PROJECT_CHANGE_AMBIGUOUS_INVENTORY_PATH');
      }
      if (!previous) names.set(prefix, { spelling, directory });
    }
    values.set(entry.path, entry);
  }
  return values;
}

export async function collectProjectChangeProposal(
  binding: Binding, original: readonly Original[], result: readonly Snapshot[], store: Store, signal?: AbortSignal
) {
  try {
    signal?.throwIfAborted();
    if (binding.baselineSha256 !== projectBaselineDigest(original)) throw new Error('PROJECT_CHANGE_WRONG_BASELINE');
    const names: PathNames = new Map();
    const before = index(original, names);
    const after = index(result, names);
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(file => {
      const left = before.get(file), right = after.get(file);
      if (left?.sha256 === right?.sha256 && left?.bytes !== right?.bytes) throw new Error('PROJECT_CHANGE_INVALID_INVENTORY');
      return left?.sha256 !== right?.sha256;
    });
    if (changed.length === 0) {
      await store.dispose();
      return null;
    }
    if (changed.length > PROJECT_CHANGE_LIMITS.maxFiles) throw new Error('PROJECT_CHANGE_FILE_COUNT');
    const proposed = changed.map(file => {
      const left = before.get(file), right = after.get(file);
      return {
        path: file, operation: left ? right ? 'modify' : 'delete' : 'add',
        before: left ? { identity: left.identity, bytes: left.bytes, sha256: left.sha256 } : null,
        after: right ? { bytes: right.bytes, sha256: right.sha256, contentId: '0'.repeat(64) } : null
      };
    });
    const admitted = createProjectChangeManifest(binding, proposed);
    const filled = [];
    for (const change of admitted.changes) {
      signal?.throwIfAborted();
      if (!change.after) {
        filled.push(change);
        continue;
      }
      const snapshot = after.get(change.path)!;
      const receipt = await store.stage(snapshot.open(), signal);
      if (receipt.sha256 !== change.after.sha256 || receipt.bytes !== change.after.bytes) {
        throw new Error('PROJECT_CHANGE_SNAPSHOT_CHANGED');
      }
      filled.push({ ...change, after: receipt });
    }
    signal?.throwIfAborted();
    const manifest = createProjectChangeManifest(binding, filled);
    return Object.freeze({ manifest, withVerifiedContent: store.withVerifiedContent, dispose: store.dispose });
  } catch (error) {
    try {
      await store.dispose();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'PROJECT_CHANGE_STAGING_CLEANUP_FAILED');
    }
    throw error;
  }
}
