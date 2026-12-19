import path from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { z } from 'zod';
import type { Root } from '../../shared/types.js';
import { RESERVED_ROOT_NAMES, resolvePath, resolveRoot } from '../sandbox.js';
import type { CommandApprovalOwner } from '../codex/command-approval.js';
import { fail, ok, type SurfaceRegistrar, type ToolResult } from './kernel.js';

const relativeName = /^[a-z0-9_][a-z0-9_. -]{0,119}(?:\/[a-z0-9_][a-z0-9_. -]{0,119})*$/i;
const validName = (name: string) => relativeName.test(name) && name.split('/').every(part => !/[. ]$/.test(part));
const snapshotFile = z.string().min(1).max(400).refine(validName);
const inputSchema = z.object({
  workdir: z.string().min(2).max(500).refine(path => path.startsWith('/') && validName(path.slice(1))),
  script: snapshotFile.refine(file => /\.(?:[cm]?js)$/i.test(file)),
  inputs: z.array(snapshotFile).min(1).max(48),
  args: z.array(z.string().max(512).regex(/^[^\x00-\x1f\x7f]*$/u)).max(12)
}).strict();

type ProgramInput = z.output<typeof inputSchema>;

export interface ContainedProgramAuthority {
  generation: object;
  owner: CommandApprovalOwner;
  roots: readonly Root[];
  managedRoots?: readonly Root[];
}

export interface ContainedProgramRequest {
  readonly approvedRoot: string;
  readonly cwd: string;
  readonly cwdIdentity: string;
  readonly rootIdentity: string;
  readonly virtualWorkdir: string;
  readonly grantName: string;
  readonly files: readonly string[];
  readonly argv: readonly [script: string, ...args: string[]];
  readonly owner: CommandApprovalOwner;
}

export type ContainedProgramResult =
  | { status: 'finished'; exitCode: number; stdout: string; stderr: string; originalWrites: false }
  | { status: 'denied' | 'changed-or-expired' | 'unavailable' };

export interface ContainedProgramToolRuntime {
  authority: () => ContainedProgramAuthority | null;
  execute: (request: ContainedProgramRequest, stillAuthorized: () => Promise<boolean>) => Promise<ContainedProgramResult>;
}



function sameOwner(a: CommandApprovalOwner, b: CommandApprovalOwner): boolean {
  return a.sessionId === b.sessionId && a.runId === b.runId && a.workerId === b.workerId;
}

async function resolveScope({ roots, managedRoots = [] }: ContainedProgramAuthority, workdir: string) {
  const name = workdir.slice(1).split('/', 1)[0]!;
  if (RESERVED_ROOT_NAMES.has(name.toLowerCase()) || workdir === '/' + name) return null;
  try {
    const target = await resolvePath(roots, workdir);
    for (const managedRoot of managedRoots) {
      const managed = await realpath(managedRoot.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return path.resolve(managedRoot.path);
      });
      const outside = (relative: string) => path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep);
      if (!outside(path.relative(managed, target.real)) || !outside(path.relative(target.real, managed))) return null;
    }
    const childStat = await stat(target.real, { bigint: true });
    if (target.virtual !== workdir || !childStat.isDirectory() || childStat.ino === 0n) return null;
    const grant = await resolveRoot(roots, target.root.name);
    if (grant.root !== target.root) return null;
    const rootStat = await stat(grant.real, { bigint: true });
    if (!rootStat.isDirectory() || rootStat.ino === 0n) return null;
    return { approvedRoot: grant.real, cwd: target.real, grantName: target.root.name, configuredPath: target.root.path,
      cwdIdentity: [childStat.dev, childStat.ino].join(':'), rootIdentity: [rootStat.dev, rootStat.ino].join(':') };
  } catch {
    return null;
  }
}

export async function runContainedProgramTool(runtime: ContainedProgramToolRuntime | null, raw: unknown): Promise<ToolResult> {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return fail('INVALID_CONTAINED_PROGRAM: provide an approved virtual workdir, one Node script, explicit relative inputs and literal args.');
  const input: ProgramInput = parsed.data;
  if (!input.inputs.includes(input.script) || new Set(input.inputs.map(file => file.toLowerCase())).size !== input.inputs.length) {
    return fail('INVALID_CONTAINED_INPUTS: list the script itself and each requested input exactly once.');
  }
  const start = runtime?.authority();
  if (!runtime || !start || !start.owner.sessionId) {
    return fail('CONTAINED_PROGRAMS_UNAVAILABLE: no live qualified runner, enabled permission or proven caller.');
  }
  const scope = await resolveScope(start, input.workdir);
  if (!scope) return fail('UNAPPROVED_PROGRAM_DIRECTORY: select a child of an ordinary approved folder.');

  const currentAuthority = () => {
    const live = runtime.authority();
    return live && live.generation === start.generation && sameOwner(live.owner, start.owner) ? live : null;
  };
  const stillAuthorized = async () => {
    const live = currentAuthority();
    if (!live) return false;
    const currentScope = await resolveScope(live, input.workdir);
    return Boolean(currentAuthority() && currentScope && currentScope.approvedRoot === scope.approvedRoot &&
      currentScope.cwd === scope.cwd && currentScope.grantName === scope.grantName &&
      currentScope.configuredPath === scope.configuredPath && currentScope.cwdIdentity === scope.cwdIdentity &&
      currentScope.rootIdentity === scope.rootIdentity);
  };

  if (!await stillAuthorized()) return fail('CONTAINED_PROGRAM_AUTHORITY_CHANGED: nothing was launched.');
  try {
    const result = await runtime.execute(Object.freeze({
      approvedRoot: scope.approvedRoot,
      cwd: scope.cwd,
      cwdIdentity: scope.cwdIdentity,
      rootIdentity: scope.rootIdentity,
      grantName: scope.grantName,
      virtualWorkdir: input.workdir,
      files: Object.freeze([...input.inputs]),
      argv: Object.freeze([input.script, ...input.args]) as ContainedProgramRequest['argv'],
      owner: Object.freeze({ ...start.owner })
    }), stillAuthorized);
    if (result.status !== 'finished') {
      return fail('CONTAINED_PROGRAM_NOT_RUN: ' + result.status);
    }
    return ok(JSON.stringify({
      staging: 'copy',
      workdir: input.workdir,
      exitCode: result.exitCode,
      stdout: result.stdout.slice(0, 32000),
      stderr: result.stderr.slice(0, 32000),
      originalWrites: false
    }));
  } catch {
    return fail('CONTAINED_PROGRAM_FAILED: the qualified runner did not complete successfully. No host fallback was attempted.');
  }
}

export function registerContainedProgramTool(reg: SurfaceRegistrar, live: () => ContainedProgramToolRuntime | null): void {
  reg.register('run_program', {
    description: 'Run one Node script in an isolated offline copy of explicitly listed files in a child of an approved folder. Supply a virtual workdir, a relative .js/.cjs/.mjs script, the exact relative input files (including the script), and literal args. A native approval may be required. Original files are never modified. No shell text, interactive terminal, package installs or implicit network.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  }, async input => runContainedProgramTool(live(), input));
}
