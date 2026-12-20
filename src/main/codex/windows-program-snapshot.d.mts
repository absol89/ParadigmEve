import type { QualifiedSnapshotBackend } from './contained-program-runtime.js';
import type { KeptOutput, NotKeptOutput } from '../mcp/contained-program-tool.js';

export function collectKept(scratch: string, names: readonly string[], exitCode: number): Promise<{ kept: readonly KeptOutput[]; notKept: readonly NotKeptOutput[] }>;

export function createWindowsSnapshotNode(input: {
  stageBase: string;
  trustedToolDirectory: string;
}): Promise<Pick<QualifiedSnapshotBackend, 'prepare' | 'dispatch' | 'discard'>>;
