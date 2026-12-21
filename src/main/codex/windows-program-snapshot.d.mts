import type { QualifiedSnapshotBackend } from './contained-program-runtime.js';
import type { KeptOutput, NotKeptOutput } from '../mcp/contained-program-tool.js';

export const PROJECT_LIMITS: Readonly<{ files: number; fileBytes: number; totalBytes: number; runMs: number; logBytes: number }>;

export function projectName(name: string): string;

export function hashFile(file: string): Promise<{ sha256: string; bytes: number }>;

export function collectKept(scratch: string, names: readonly string[], exitCode: number): Promise<{ kept: readonly KeptOutput[]; notKept: readonly NotKeptOutput[] }>;

export interface StagedProjectFile { readonly path: string; readonly bytes: number; readonly sha256: string; readonly identity: string }

export interface ProjectSnapshotBackend {
  prepareProject(input: {
    approvedRoot: string; cwd: string; files: readonly string[]; script: string; args: readonly string[]; signal?: AbortSignal;
  }): Promise<{ binding: object; staged: readonly StagedProjectFile[] }>;
  dispatchProject<T>(binding: object, options: {
    signal?: AbortSignal;
    beforeLaunch?: () => Promise<boolean>;
    collect: (projectDirectory: string, result: { exitCode: number; stdout: string; stderr: string }) => Promise<T>;
  }): Promise<{ exitCode: number; stdout: string; stderr: string; outputs: T }>;
}

export function createWindowsSnapshotNode(input: {
  stageBase: string;
  trustedToolDirectory: string;
}): Promise<Pick<QualifiedSnapshotBackend, 'prepare' | 'dispatch' | 'discard'> & Partial<ProjectSnapshotBackend>>;
