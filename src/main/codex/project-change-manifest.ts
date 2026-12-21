import { createHash } from 'node:crypto';
import { z } from 'zod';

export const PROJECT_CHANGE_LIMITS = Object.freeze({
  maxFiles: 128,
  maxFileBytes: 12_000_000,
  maxContentBytes: 1_200_000_000
});

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const token = z.string().min(1).max(256).regex(/^[ -~]+$/);
const bindingSchema = z.object({
  proposalId: token,
  sessionId: token,
  runId: token.nullable(),
  workerId: token.nullable(),
  rootIdentity: token,
  projectIdentity: token,
  grantRevision: token,
  policyFingerprint: digest,
  baselineSha256: digest
}).strict();
const fileVersion = z.object({
  bytes: z.number().int().min(0).max(PROJECT_CHANGE_LIMITS.maxFileBytes),
  sha256: digest
}).strict();
const original = fileVersion.extend({ identity: token }).strict();
const proposed = fileVersion.extend({ contentId: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const pathField = z.string().min(1).max(768);
const changesSchema = z.array(z.discriminatedUnion('operation', [
  z.object({ path: pathField, operation: z.literal('add'), before: z.null(), after: proposed }).strict(),
  z.object({ path: pathField, operation: z.literal('modify'), before: original, after: proposed }).strict(),
  z.object({ path: pathField, operation: z.literal('delete'), before: original, after: z.null() }).strict()
])).min(1).max(PROJECT_CHANGE_LIMITS.maxFiles);

export function projectChangePathKey(file: string): string {
  if (!file || file.length > 768 || file !== file.normalize('NFC') || /[\p{Cc}\p{Cf}<>:"\\|?*]/u.test(file)) {
    throw new Error('PROJECT_CHANGE_INVALID_PATH');
  }
  const parts = file.split('/');
  for (const part of parts) {
    if (!part || part.length > 255 || /^[ ]|[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(part) ||
        /^(?:\.git|\.env(?:\..*)?|\.git-credentials|node_modules)$/iu.test(part)) {
      throw new Error('PROJECT_CHANGE_INVALID_PATH');
    }
  }
  return parts.map(part => part.toUpperCase().normalize('NFC')).join('/');
}

export function createProjectChangeManifest(rawBinding: unknown, rawChanges: unknown) {
  const binding = Object.freeze(bindingSchema.parse(rawBinding));
  const parsed = changesSchema.parse(rawChanges);
  const seen = new Set<string>();
  let contentBytes = 0;
  let added = 0, modified = 0, deleted = 0;
  const changes = parsed.map(change => {
    const key = projectChangePathKey(change.path);
    if (seen.has(key)) throw new Error('PROJECT_CHANGE_DUPLICATE_PATH');
    seen.add(key);
    contentBytes += Math.max(change.before?.bytes ?? 0, change.after?.bytes ?? 0);
    if (contentBytes > PROJECT_CHANGE_LIMITS.maxContentBytes) throw new Error('PROJECT_CHANGE_BUDGET_EXCEEDED');
    if (change.operation === 'add') added++;
    else if (change.operation === 'modify') {
      if (change.before.sha256 === change.after.sha256) throw new Error('PROJECT_CHANGE_UNCHANGED_FILE');
      modified++;
    } else deleted++;
    if (change.before) Object.freeze(change.before);
    if (change.after) Object.freeze(change.after);
    return Object.freeze(change);
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  for (const key of seen) {
    let slash = key.lastIndexOf('/');
    while (slash !== -1) {
      if (seen.has(key.slice(0, slash))) throw new Error('PROJECT_CHANGE_OVERLAPPING_PATHS');
      slash = key.lastIndexOf('/', slash - 1);
    }
  }
  Object.freeze(changes);
  const stats = Object.freeze({ added, modified, deleted, contentBytes });
  const sha256 = createHash('sha256')
    .update(JSON.stringify(['paradigmeve-project-changes-v1', binding, changes])).digest('hex');
  return Object.freeze({ binding, changes, stats, sha256 });
}
