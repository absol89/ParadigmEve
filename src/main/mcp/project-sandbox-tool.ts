import path from 'node:path';
import { z } from 'zod';
import { getConfig } from '../config.js';
import { exactProgramCaller } from '../codex/contained-program-app.js';
import type { ProjectSandbox, ProjectSandboxScope } from '../codex/project-sandbox.js';
import { isContained, resolvePath, resolveRoot } from '../sandbox.js';
import { selfMaintenanceRoots } from '../self-maintenance.js';
import { joinDeferred } from './deferred-call.js';
import { fail, ok, type SurfaceRegistrar, type ToolResult } from './kernel.js';

const inputSchema = z.object({
  action: z.enum(['run', 'status', 'apply', 'discard']),
  workdir: z.string().min(2).max(500).optional(),
  script: z.string().min(1).max(400).optional(),
  inputs: z.array(z.string().min(1).max(400)).min(1).max(1000).optional(),
  args: z.array(z.string().max(2048)).max(32).optional(),
  proposal_id: z.string().uuid().optional()
}).strict().superRefine((value, context) => {
  const complete = value.action === 'run'
    ? value.workdir && value.script && value.inputs && !value.proposal_id
    : value.proposal_id && !value.workdir && !value.script && !value.inputs && !value.args;
  if (!complete) context.addIssue({ code: 'custom', message: 'run needs workdir, script and inputs; other actions need only proposal_id' });
});

const RESULT_KEEP_MS = 10 * 60_000;
const PENDING = JSON.stringify({
  status: 'pending',
  next: 'Still working or waiting for the user\'s approval. Call sandbox_project again with exactly the same arguments to get the result. It does not start again.'
});

function sandboxLive(): boolean {
  const config = getConfig();
  return !config.readOnly && config.containedProgramsEnabled === true && config.unsandboxedProgramsEnabled !== true;
}

function changesAllowed(): boolean {
  const { create, edit, deleteFile } = getConfig().capabilities;
  return create && edit && deleteFile;
}

async function resolveScope(workdir: string): Promise<ProjectSandboxScope> {
  const { roots } = getConfig();
  const target = await resolvePath(roots, workdir);
  const grant = await resolveRoot(roots, target.root.name);
  for (const managed of selfMaintenanceRoots()) {
    const real = path.resolve(managed.path);
    if (isContained(real, target.real) || isContained(target.real, real)) throw new Error('SANDBOX_MANAGED_FOLDER');
  }
  return { root: grant.root, rootReal: grant.real, cwd: target.real, workdir: target.virtual };
}

async function sameScope(scope: ProjectSandboxScope): Promise<boolean> {
  if (!sandboxLive()) return false;
  try {
    const now = await resolveScope(scope.workdir);
    return now.cwd === scope.cwd && now.rootReal === scope.rootReal && now.root.name === scope.root.name;
  } catch { return false; }
}

export function registerProjectSandboxTool(reg: SurfaceRegistrar, live: () => ProjectSandbox | null): void {
  reg.register('sandbox_project', {
    description: 'Edit or generate project files with a Node script in an offline copy, then bring reviewed changes back. ' +
      'action=run copies inputs (files, folders, or "." for the whole workdir; .git, .env and node_modules are skipped) into a writable sandbox and runs script there with cwd at the copy. ' +
      'No network, no other programs, 10 minutes. status "pending" means repeat the same call for the result. Files are at most 12 MB each and 1.5 GB together; up to 128 files and 1.2 GB may change. ' +
      'It returns a proposal_id and the added, modified and deleted files; the project is still unchanged. action=apply lets the user inspect local text differences and writes changes only after they choose Apply changes. ' +
      'If a file changed in the project meanwhile, nothing is written and the proposal is kept. Use status or discard with proposal_id. Proposals last until Eve restarts.',
    inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
  }, async (input): Promise<ToolResult> => {
    const sandbox = live();
    const caller = exactProgramCaller();
    if (!sandbox || !sandboxLive() || !caller) {
      return fail('SANDBOX_UNAVAILABLE: needs Run programs on, Run unsandboxed off, a working Windows sandbox and a proven caller.');
    }
    const callerCurrent = () => {
      const now = exactProgramCaller();
      return now !== null && now.sessionId === caller.sessionId && now.workerId === caller.workerId;
    };
    const key = JSON.stringify([caller.sessionId, caller.workerId, 'sandbox_project', input]);
    try {
      if (input.action === 'run') {
        const scope = await resolveScope(input.workdir!);
        const joined = await joinDeferred(key, () => sandbox.run({ ...scope, caller, script: input.script!, inputs: input.inputs!, args: input.args ?? [] },
          async () => callerCurrent() && await sameScope(scope)), {
          keepMs: RESULT_KEEP_MS,
          onDrop: dropped => {
            if (dropped.status === 'finished' && dropped.proposalId) void sandbox.discard(dropped.proposalId, caller).catch(() => undefined);
          }
        });
        if (joined.state === 'pending') return ok(PENDING);
        const result = joined.value;
        if (result.status === 'denied') return fail('SANDBOX_RUN_DENIED: the user did not approve this run. Nothing was run.');
        return ok(JSON.stringify({ ...result, stdout: result.stdout.slice(-32_000), stderr: result.stderr.slice(-32_000), projectChanged: false }));
      }
      if (input.action === 'status') return ok(JSON.stringify({ changes: sandbox.status(input.proposal_id!, caller) }));
      if (input.action === 'discard') {
        await sandbox.discard(input.proposal_id!, caller);
        return ok(JSON.stringify({ status: 'discarded' }));
      }
      if (!changesAllowed()) return fail('SANDBOX_APPLY_DISABLED: applying needs the create, edit and delete file permissions. The proposal is kept.');
      const joined = await joinDeferred(key, () => sandbox.apply(input.proposal_id!, caller,
        async scope => callerCurrent() && changesAllowed() && await sameScope(scope)), { keepMs: RESULT_KEEP_MS });
      if (joined.state === 'pending') return ok(PENDING);
      const receipt = joined.value;
      const text = JSON.stringify(receipt);
      return receipt.status === 'applied' ? ok(text) : fail('SANDBOX_CHANGES_NOT_APPLIED: the proposal is kept. ' + text);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown';
      return fail(`SANDBOX_FAILED: ${message}. Changes are written only by a successful apply.`);
    }
  });
}
