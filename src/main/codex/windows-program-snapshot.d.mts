import type { QualifiedSnapshotBackend } from './contained-program-runtime.js';

export function createWindowsSnapshotNode(input: {
  stageBase: string;
  trustedToolDirectory: string;
}): Promise<Pick<QualifiedSnapshotBackend, 'prepare' | 'dispatch' | 'discard'>>;
