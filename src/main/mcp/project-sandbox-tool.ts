import path from 'node:path';
import { z } from 'zod';
import { getConfig } from '../config.js';
import { makeReviewFamily,reviewFamilyCurrent,reviewFamilyLive } from './project-review-family.js';
import { runProjectAgentReview } from '../codex/project-agent-review-flow.js';
import { showApprovalMessageBox } from '../codex/command-approval-native.js';
import { appProviderCliService } from '../provider-cli-app.js';
import { readUiLanguage } from '../ui-language.js';
import { exactProgramCaller } from '../codex/contained-program-app.js';
import type { ProjectSandbox, ProjectSandboxCaller, ProjectSandboxScope, ReviewFamily } from '../codex/project-sandbox.js';
import { isContained, resolvePath, resolveRoot } from '../sandbox.js';
import { selfMaintenanceRoots } from '../self-maintenance.js';
import { joinDeferred } from './deferred-call.js';
import { fail, ok, type SurfaceRegistrar, type ToolResult } from './kernel.js';

const inputSchema = z.object({
  action: z.enum(['run', 'status', 'apply', 'discard', 'request_review', 'review', 'cancel_review']),
  workdir: z.string().min(2).max(500).optional(),
  script: z.string().min(1).max(400).optional(),
  inputs: z.array(z.string().min(1).max(400)).min(1).max(1000).optional(),
  args: z.array(z.string().max(2048)).max(32).optional(),
  ticket_id:z.string().uuid().optional(),
  proposal_id: z.string().uuid().optional()
}).strict().superRefine((value, context) => {
  const complete = value.action === 'run'
    ? value.workdir && value.script && value.inputs && !value.proposal_id
    : value.proposal_id && !value.workdir && !value.script && !value.inputs && !value.args;
  if (!complete || (value.action==='review'||value.action==='cancel_review')!==Boolean(value.ticket_id)) context.addIssue({ code: 'custom', message: 'run needs workdir, script and inputs; other actions need only proposal_id' });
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
      'If a file changed in the project meanwhile, nothing is written and the proposal is kept. action=request_review opens local human review without any Apply option; the user may also select independent review instead of Apply. Relay only the proposal_id and ticket_id to the exact owning Prime; Prime calls action=review with both IDs for the separate human-selected read-only CLI review. Prime may cancel_review with the same IDs. Only included content is freshness-checked for partial review receipts; oversized excluded contents are not verified. This never approves writes. Use status or discard with proposal_id. Proposals last until Eve restarts.',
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
      if(input.action==='review'||input.action==='cancel_review'){
        if(caller.workerId || !reg.caps.read || reg.ctx.readOnly || !reg.registered().includes('provider_cli'))return fail('REVIEW_PRIME_OR_PROVIDER_UNAVAILABLE');
        const config=getConfig(), policy=()=>getConfig()===config && callerCurrent() && sandboxLive() && reg.caps.read && !reg.ctx.readOnly;
        const authorized=async(f:Readonly<ReviewFamily>,issuer:ProjectSandboxCaller,scope:ProjectSandboxScope)=>
          policy() && await sameScope(scope) && await reviewFamilyCurrent(f,issuer);
        const id=input.proposal_id!,ticket=input.ticket_id!;
        if(input.action==='cancel_review')return ok(JSON.stringify(await sandbox.cancelReview(id,ticket,caller,authorized)));
        const joined=await joinDeferred(key,()=>sandbox.review(id,ticket,caller,authorized,async(t,current,fresh)=>{
          const {app}=await import('electron');
          const review=await runProjectAgentReview(t,current,fresh,appProviderCliService(),readUiLanguage(app.getPath('userData')),
            showApprovalMessageBox,p=>!!getConfig().agentRuntime[p]?.model,()=>policy() && reviewFamilyLive(t.family,{sessionId:t.packet.binding.issuerSessionId,workerId:t.packet.binding.issuerWorkerId}));
          return {...review,config};
        }),{keepMs:RESULT_KEEP_MS});
        if(joined.state==='pending')return ok(PENDING);
        const {result,authCurrent,authStillCurrent}=joined.value,hasAnswer='answer' in result;
        if(!policy() || joined.value.config!==getConfig() || (hasAnswer&&!await authCurrent()) ||
           !await sandbox.reviewResultCurrent(id,ticket,caller,authorized,!hasAnswer)||
           !policy()||(hasAnswer&&!authStillCurrent())||!sandbox.reviewResultActive(id,ticket,caller,!hasAnswer))
          return fail('REVIEW_REVOKED_OR_STALE: no provider output delivered. Job: '+ticket);
        return ok(JSON.stringify(joined.value.result));
      }
      if (input.action === 'status') return ok(JSON.stringify({ changes: sandbox.status(input.proposal_id!, caller) }));
      if (input.action === 'discard') {
        await sandbox.discard(input.proposal_id!, caller);
        return ok(JSON.stringify({ status: 'discarded' }));
      }
      const reviewOnly=input.action==='request_review';
      if (!reviewOnly && !changesAllowed()) return fail('SANDBOX_APPLY_DISABLED: applying needs the create, edit and delete file permissions. The proposal is kept.');
      const family=reg.caps.read && !reg.ctx.readOnly && reg.registered().includes('provider_cli')?await makeReviewFamily(caller):null;
      if(reviewOnly && !family)return fail('REVIEW_IDENTITY_OR_PROVIDER_UNAVAILABLE');
      const joined = await joinDeferred(key, () => sandbox.apply(input.proposal_id!, caller,
        async scope => callerCurrent() && (reviewOnly || changesAllowed()) && await sameScope(scope),family,reviewOnly), { keepMs: RESULT_KEEP_MS });
      if (joined.state === 'pending') return ok(PENDING);
      const receipt = joined.value;
      const text = JSON.stringify(receipt);
      return receipt.status === 'applied' || receipt.status==='review-requested' ? ok(text) : fail('SANDBOX_CHANGES_NOT_APPLIED: the proposal is kept. ' + text);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown';
      return fail(`SANDBOX_FAILED: ${message}. Changes are written only by a successful apply.`);
    }
  });
}
