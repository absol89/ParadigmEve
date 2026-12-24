import path from 'node:path';
import {
  isProjectShell, projectArguments, projectInput, projectPrograms, type ProjectProgram
} from '../codex/windows-project-command.js';
import { constants as fsConstants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { z } from 'zod';
import type { ProgramApprovalDecision } from '../codex/command-approval-coordinator.js';
import type { Root } from '../../shared/types.js';
import { RESERVED_ROOT_NAMES, resolvePath, resolveRoot } from '../sandbox.js';
import { TEMPORARY_OUTSIDE_GRANT, type CommandApprovalOwner } from '../codex/command-approval.js';
import { joinDeferred } from './deferred-call.js';
import { fail, ok, type SurfaceRegistrar, type ToolResult } from './kernel.js';

export const MAX_KEPT_FILES = 4;
export const MAX_KEPT_FILE_BYTES = 2_000_000;
export const MAX_KEPT_TOTAL_BYTES = 4_000_000;

const relativeName = /^[a-z0-9_][a-z0-9_. -]{0,119}(?:\/[a-z0-9_][a-z0-9_. -]{0,119})*$/i;
const validName = (name: string) => relativeName.test(name) && name.split('/').every(part => !/[. ]$/.test(part));
const snapshotFile = z.string().min(1).max(400).refine(validName);
const keptFile = z.string().min(1).max(100).refine(name => validName(name) && !name.includes('/') &&
  /\.(?:mjs|cjs|js|json|ts|txt|md)$/i.test(name) && !/^(?:aux|prn|con|nul|com\d|lpt\d|credentials|secrets?|tokens?|package|tsconfig)\./i.test(name));
const inputSchema = z.object({
  workdir: z.string().min(2).max(500).refine(path => path.startsWith('/') && validName(path.slice(1))),
  script: snapshotFile.refine(file => /\.(?:[cm]?js)$/i.test(file)),
  inputs: z.array(snapshotFile).min(1).max(48),
  keep: z.array(keptFile).min(1).max(MAX_KEPT_FILES).optional(),
  teamwork: z.object({ id: z.string().uuid(), revision: z.number().int().nonnegative() }).strict().optional(),
  args: z.array(z.string().max(512).regex(/^[^\x00-\x1f\x7f]*$/u)).max(12)
}).strict();

const projectSchema = z.object({
  workdir: inputSchema.shape.workdir.optional(),
  outsideWorkdir: z.string().min(2).max(500).optional(),
  program: z.enum(projectPrograms),
  args: z.array(z.string().min(1).max(2048)).min(1).max(10)
}).strict().refine(value => (value.workdir === undefined) !== (value.outsideWorkdir === undefined));

export interface ContainedProgramAppTurn {
  readonly signal: AbortSignal;
  readonly outputRecipient: string;
  readonly revalidate: () => Promise<boolean>;
}

export interface ContainedProgramAuthority {
  generation: object;
  owner: CommandApprovalOwner;
  roots: readonly Root[];
  managedRoots?: readonly Root[];
  appTurn?: ContainedProgramAppTurn;
  create?: boolean;
}

export interface ContainedProgramRequest {
  readonly project?: ProjectProgram;
  readonly approvedRoot: string;
  readonly cwd: string;
  readonly cwdIdentity: string;
  readonly rootIdentity: string;
  readonly virtualWorkdir: string;
  readonly grantName: string;
  readonly files: readonly string[];
  readonly expectedPacketDigest?: string;
  readonly keep?: readonly string[];
  readonly argv: readonly [script: string, ...args: string[]];
  readonly owner: CommandApprovalOwner;
}

export type ContainedProgramResult =
  | { status: 'finished'; staging?: 'copy'; verifiedPacket?: { id: string; digest: string }; approval?: ProgramApprovalDecision; exitCode: number; stdout: string; stderr: string; originalWrites: false; kept?: readonly KeptOutput[]; notKept?: readonly NotKeptOutput[] }
  | { status: 'finished'; staging: 'direct'; approval?: ProgramApprovalDecision; exitCode: number; stdout: string; stderr: string; originalWrites: true }
  | { status: 'result-withheld' }
  | { status: 'denied' | 'changed-or-expired' | 'unavailable' | 'approval-details-too-long' };

export interface KeptOutput { readonly name: string; readonly bytes: Uint8Array; readonly sha256: string }
export interface NotKeptOutput { readonly name: string; readonly reason: 'missing' | 'not-a-file' | 'too-large' | 'program-failed' | 'exists' | 'write-failed' }

export interface ContainedProgramToolRuntime {
  mode?: () => 'contained' | 'unsandboxed';
  authority: () => ContainedProgramAuthority | null;
  execute: (request: ContainedProgramRequest, stillAuthorized: () => Promise<boolean>,
    appTurn?: ContainedProgramAppTurn) => Promise<ContainedProgramResult>;
}



function sameOwner(a: CommandApprovalOwner, b: CommandApprovalOwner): boolean {
  return a.sessionId === b.sessionId && a.runId === b.runId && a.workerId === b.workerId;
}

async function resolveScope({ roots, managedRoots = [] }: ContainedProgramAuthority, workdir: string, project?: ProjectProgram) {
  const name = workdir.slice(1).split('/', 1)[0]!;
  if (RESERVED_ROOT_NAMES.has(name.toLowerCase()) || (!project && workdir === '/' + name)) return null;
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

async function resolveOutsideProjectScope({ roots, managedRoots = [], owner, appTurn }: ContainedProgramAuthority,
  value: string) {
  if (owner.workerId !== null || owner.runId !== null || appTurn || /[\p{Cc}\p{Cf}]/u.test(value) ||
      !path.isAbsolute(value) || path.normalize(value) !== value || value === path.parse(value).root ||
      value.endsWith(path.sep) || (process.platform === 'win32' && !/^[a-z]:\\/i.test(value))) return null;
  try {
    const canonical = await realpath(value);
    if (canonical !== value) return null;
    const contains = (parent: string, child: string) => {
      const relative = path.relative(parent, child);
      return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
    };
    for (const root of [...roots, ...managedRoots]) {
      const directory = await realpath(root.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return path.resolve(root.path);
      });
      if (contains(directory, canonical) || contains(canonical, directory)) return null;
    }
    const selected = await stat(canonical, { bigint: true });
    if (!selected.isDirectory() || selected.ino === 0n) return null;
    const identity = [selected.dev, selected.ino].join(':');
    return { approvedRoot: canonical, cwd: canonical, grantName: TEMPORARY_OUTSIDE_GRANT,
      configuredPath: value, cwdIdentity: identity, rootIdentity: identity };
  } catch {
    return null;
  }
}

async function adoptKeptOutputs(cwd: string, workdir: string, keep: readonly string[], kept: readonly KeptOutput[],
  notKept: readonly NotKeptOutput[], stillAuthorized: () => Promise<boolean>) {
  const done: { file: string; bytes: number; sha256: string }[] = [];
  const refused: { file: string; reason: NotKeptOutput['reason'] }[] = notKept
    .filter(item => keep.includes(item.name)).map(item => ({ file: workdir + '/' + item.name, reason: item.reason }));
  for (const output of kept) {
    if (!keep.includes(output.name) || done.some(item => item.file.endsWith('/' + output.name))) continue;
    const file = workdir + '/' + output.name;
    if (!await stillAuthorized()) { refused.push({ file, reason: 'write-failed' }); continue; }
    try {
      const handle = await open(path.join(cwd, output.name),
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0), 0o644);
      try { await handle.writeFile(output.bytes); } finally { await handle.close(); }
      done.push({ file, bytes: output.bytes.byteLength, sha256: output.sha256 });
    } catch (error) {
      refused.push({ file, reason: (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'exists' : 'write-failed' });
    }
  }
  for (const name of keep) {
    const file = workdir + '/' + name;
    if (!done.some(item => item.file === file) && !refused.some(item => item.file === file)) refused.push({ file, reason: 'missing' });
  }
  return { kept: done, notKept: refused };
}

export async function runContainedProgramTool(runtime: ContainedProgramToolRuntime | null, raw: unknown): Promise<ToolResult> {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return fail('INVALID_CONTAINED_PROGRAM: provide an approved virtual workdir, one Node script, explicit relative inputs and literal args.');
  const input = parsed.data;
  if (!input.inputs.includes(input.script) || new Set(input.inputs.map(file => file.toLowerCase())).size !== input.inputs.length) {
    return fail('INVALID_CONTAINED_INPUTS: list the script itself and each requested input exactly once.');
  }
  return runScoped(runtime, input);
}

const RESULT_KEEP_MS = 10 * 60_000;

export async function joinContainedProgramTool(runtime: ContainedProgramToolRuntime | null, raw: unknown): Promise<ToolResult> {
  const authority = runtime?.authority();
  const key = authority?.owner.sessionId && !authority.appTurn
    ? JSON.stringify([authority.owner.sessionId, authority.owner.runId, authority.owner.workerId, 'run_program', raw]) : null;
  const joined = await joinDeferred(key, () => runContainedProgramTool(runtime, raw), { keepMs: RESULT_KEEP_MS });
  return joined.state === 'ready' ? joined.value : ok(JSON.stringify({
    status: 'pending',
    next: 'Still working or waiting for the user\'s approval. Call run_program again with exactly the same arguments to get the result. It does not start again.'
  }));
}

export async function runProjectCommand(runtime: ContainedProgramToolRuntime | null, raw: unknown): Promise<ToolResult> {
  const parsed = projectSchema.safeParse(raw);
  if (!parsed.success) return fail('INVALID_PROJECT_COMMAND');
  const { workdir, outsideWorkdir, program, args } = parsed.data;
  if (outsideWorkdir !== undefined && !isProjectShell(program)) return fail('OUTSIDE_PROJECT_REQUIRES_SHELL');
  if (!isProjectShell(program) && args.some(arg => arg.length > 240)) return fail('INVALID_PROJECT_COMMAND');
  try { projectArguments(program, args); } catch { return fail('UNSUPPORTED_PROJECT_COMMAND'); }
  return runScoped(runtime, { workdir: workdir ?? outsideWorkdir!, outside: outsideWorkdir !== undefined,
    inputs: isProjectShell(program) ? [] : [projectInput(program)], args, project: program });
}

async function runScoped(runtime: ContainedProgramToolRuntime | null, input: {
  workdir: string; inputs: string[]; args: string[]; keep?: string[]; outside?: boolean;
  teamwork?: { id: string; revision: number };
} & ({ script: string; project?: never } | { project: ProjectProgram; script?: never })): Promise<ToolResult> {
  const unsandboxed = runtime?.mode?.() === 'unsandboxed';
  if (input.project && !unsandboxed) return fail('UNSANDBOXED_PROGRAMS_UNAVAILABLE');
  const initial = runtime?.authority();
  if (!runtime || !initial || !initial.owner.sessionId) {
    return fail(unsandboxed
      ? 'UNSANDBOXED_PROGRAMS_UNAVAILABLE: unsandboxed program execution is off, read-only, has no approved folder, or lacks a proven caller.'
      : 'CONTAINED_PROGRAMS_UNAVAILABLE: no live qualified runner, enabled permission or proven caller.');
  }
  const start = { ...initial, owner: Object.freeze({ ...initial.owner }) };
  if (start.appTurn && runtime.mode?.() !== 'contained') {
    return fail('CONTAINED_PROGRAMS_UNAVAILABLE: app chat requires a verified contained backend.');
  }
  const keep = input.keep;
  if (input.teamwork && (runtime.mode?.() !== 'contained' || start.appTurn || start.owner.workerId !== null ||
      start.owner.runId !== null || keep || input.project || input.args.length !== 0)) {
    return fail('TEAMWORK_TEST_REQUIRES_PRIME_SNAPSHOT: use the exact Prime, contained mode, the pinned script and inputs, empty args and no keep.');
  }
  if (keep) {
    if (unsandboxed || start.appTurn || start.create !== true) {
      return fail('KEEP_UNAVAILABLE: keeping new files needs the Eve sandbox, a Prime caller and the Create permission.');
    }
    const names = [...input.inputs, ...keep].map(name => name.toLowerCase());
    if (new Set(names).size !== names.length) return fail('INVALID_KEEP: name each new file once, and not as an input.');
  }
  const getScope = (auth: ContainedProgramAuthority) => input.outside
    ? resolveOutsideProjectScope(auth, input.workdir) : resolveScope(auth, input.workdir, input.project);
  const scope = await getScope(start);
  if (input.outside && !scope) return fail('OUTSIDE_PROJECT_DIRECTORY_UNAVAILABLE: use an exact local folder outside existing approved or managed folders.');
  if (input.project && !scope) return fail('UNAPPROVED_PROGRAM_DIRECTORY: select an approved project.');
  if (!scope) return fail('UNAPPROVED_PROGRAM_DIRECTORY: select a child of an ordinary approved folder.');
  if (keep) {
    for (const name of keep) {
      if (await lstat(path.join(scope.cwd, name)).then(() => true, () => false)) {
        return fail(`KEEP_TARGET_EXISTS: ${input.workdir}/${name} already exists. Nothing was launched.`);
      }
    }
  }

  let gate: Awaited<ReturnType<typeof import('./teamwork-program.js')['openTeamworkProgramGate']>> | null = null;
  const currentAuthority = () => {
    const live = runtime.authority();
    return live && (!gate || gate.current()) && live.generation === start.generation && sameOwner(live.owner, start.owner) &&
      live.appTurn === start.appTurn && !live.appTurn?.signal.aborted ? live : null;
  };
  const stillAuthorized = async () => {
    const live = currentAuthority();
    if (!live) return false;
    const currentScope = await getScope(live);
    if (live.appTurn && (!currentScope || !await live.appTurn.revalidate().catch(() => false))) return false;
    return Boolean(currentAuthority() && currentScope && currentScope.approvedRoot === scope.approvedRoot &&
      currentScope.cwd === scope.cwd && currentScope.grantName === scope.grantName &&
      currentScope.configuredPath === scope.configuredPath && currentScope.cwdIdentity === scope.cwdIdentity &&
      currentScope.rootIdentity === scope.rootIdentity);
  };

  if (!await stillAuthorized()) return fail('CONTAINED_PROGRAM_AUTHORITY_CHANGED: nothing was launched.');
  try {
    if (input.teamwork && !input.project && input.script) {
      const { openTeamworkProgramGate } = await import('./teamwork-program.js');
      gate = await openTeamworkProgramGate(input.teamwork, { ...scope, workdir: input.workdir,
        script: input.script, inputs: input.inputs, sessionId: start.owner.sessionId! });
      if (!gate) return fail('TEAMWORK_PACKET_NOT_CURRENT: the Prime, revision, project, script or ordered input list no longer matches. No test was launched.');
    }
    const result = await runtime.execute(Object.freeze({
      ...(gate ? { expectedPacketDigest: gate.digest } : {}),
      approvedRoot: scope.approvedRoot,
      cwd: scope.cwd,
      cwdIdentity: scope.cwdIdentity,
      rootIdentity: scope.rootIdentity,
      grantName: scope.grantName,
      virtualWorkdir: input.workdir,
      files: Object.freeze([...input.inputs]),
      ...(keep ? { keep: Object.freeze([...keep]) } : {}),
      ...(input.project ? { project: input.project } : {}),
      argv: Object.freeze(input.project ? input.args : [input.script, ...input.args]) as ContainedProgramRequest['argv'],
      owner: start.owner
    }), stillAuthorized, start.appTurn);
    if (gate) {
      if (result.status === 'finished' && result.originalWrites === false && result.staging === 'copy' &&
          result.verifiedPacket?.digest === gate.digest && result.approval && await stillAuthorized()) {
        await gate.record(result.verifiedPacket.id, result.exitCode, result.approval);
        gate = null;
      } else {
        await gate.block(result.status === 'denied' ? 'denied' : 'unknown');
        return fail('TEAMWORK_TEST_NOT_VERIFIED: ' + result.status + '. Do not repeat this execution to repair the receipt.');
      }
    }
    if (result.status === 'approval-details-too-long') {
      return fail('PROGRAM_APPROVAL_DETAILS_TOO_LONG: shorten the arguments or use a shorter project path so the complete approval can be displayed.');
    }
    if (result.status === 'result-withheld' ||
        (result.status === 'finished' && (result.originalWrites !== unsandboxed || !await stillAuthorized()))) {
      return fail('CONTAINED_PROGRAM_RESULT_WITHHELD: completion or authority could not be verified. Do not repeat the operation.');
    }
    if (result.status !== 'finished') {
      return fail('CONTAINED_PROGRAM_NOT_RUN: ' + result.status);
    }
    if (result.originalWrites === true) {
      const tail = input.project === 'npm' || isProjectShell(input.project);
      return ok(JSON.stringify({
        mode: 'unsandboxed',
        staging: 'direct',
        ...(result.approval ? { approval: result.approval } : {}),
        workdir: input.workdir,
        ...(input.outside ? { scope: 'temporary-outside-approved-folders' } : {}),
        exitCode: result.exitCode,
        stdout: tail ? result.stdout.slice(-32000) : result.stdout.slice(0, 32000),
        stderr: tail ? result.stderr.slice(-32000) : result.stderr.slice(0, 32000),
        originalWrites: true
      }));
    }
    const adopted = keep ? await adoptKeptOutputs(scope.cwd, input.workdir, keep, result.kept ?? [], result.notKept ?? [], stillAuthorized) : null;
    return ok(JSON.stringify({
      staging: 'copy',
      ...(result.approval ? { approval: result.approval } : {}),
      workdir: input.workdir,
      exitCode: result.exitCode,
      stdout: result.stdout.slice(0, 32000),
      stderr: result.stderr.slice(0, 32000),
      originalWrites: Boolean(adopted?.kept.length),
      ...(adopted ?? {})
    }));
  } catch {
    if (gate) {
      await gate.block('unknown').catch(() => undefined);
      return fail('TEAMWORK_TEST_OUTCOME_UNKNOWN: no verified receipt. Do not retry the operation.');
    }
    return fail(unsandboxed
      ? 'UNSANDBOXED_PROGRAM_FAILED: the unsandboxed runner did not complete successfully.'
      : 'CONTAINED_PROGRAM_FAILED: the qualified runner did not complete successfully. No host fallback was attempted.');
  }
}

export function registerProjectCommand(reg: SurfaceRegistrar, live: () => ContainedProgramToolRuntime | null): void {
  reg.register('run_project_command', {
    description: 'Exact Prime only, requires explicit Run unsandboxed consent. Use workdir for an approved virtual project folder. To request one shell run elsewhere, use outsideWorkdir with an exact native directory instead of workdir; this always requires native Run once and never adds a folder grant. Git: status [--short], diff [--cached] [--stat], add -- file..., commit -m message. npm: run build, test, typecheck, verify:privacy or ["run","candidate","--","c1"]. bash, powershell and cmd each take exactly one complete command string in args[0]. PowerShell supports commands and .ps1 invocation with & and parameters. Supply cmd text without an extra enclosing quote pair. Every shell command requires native Run once, even with auto-approval. One hour maximum. Never retry a timeout. Commands run as the Windows user and can access files outside approved folders and the network.',
    inputSchema: projectSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  }, input => runProjectCommand(live(), input));
}

export function registerContainedProgramTool(reg: SurfaceRegistrar, live: () => ContainedProgramToolRuntime | null): void {
  const unsandboxed = live()?.mode?.() === 'unsandboxed';
  reg.register('run_program', {
    description: unsandboxed
      ? 'Run one Node script directly in a child of an approved folder in Windows unsandboxed mode, only after the user explicitly enables it. Runs as the Windows user and can read or change files outside approved folders and access the network. Supply a virtual workdir, a relative .js/.cjs/.mjs script, the exact relative input files (including the script), and literal args. A native exact-command approval may be required. No shell text or interactive terminal.'
      : 'Run one Node script in an isolated offline copy of explicitly listed files in a child of an approved folder. Supply a virtual workdir, a relative .js/.cjs/.mjs script, the exact relative input files (including the script), and literal args. A native approval may be required. For an admitted Teamwork integration test only, exact Prime may supply the active teamwork id and revision with its pinned inputs, empty args and no keep. This records Prime execution separately from model review. Original files are never modified, except that `keep` (1-4 new flat file names) copies those files from process.env.EVE_PROGRAM_SCRATCH into workdir after a successful run; existing files are never replaced. No shell text, interactive terminal, package installs or implicit network. status "pending" means repeat the same call for the result.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: unsandboxed, idempotentHint: false, openWorldHint: unsandboxed }
  }, async input => {
    const runtime = live();
    if ((runtime?.mode?.() === 'unsandboxed') !== unsandboxed) {
      return fail('PROGRAM_EXECUTION_MODE_CHANGED: request the current tool catalog before retrying.');
    }
    return joinContainedProgramTool(runtime, input);
  });
}
