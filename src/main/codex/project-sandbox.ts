import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Root } from '../../shared/types.js';
import { requestHostApproval, visibleText } from './host-exec-approval.js';
import { applyProjectChanges, type ProjectApplyReceipt, type ProjectChangeProposal } from './project-change-apply.js';
import { collectProjectChangeProposal, projectBaselineDigest } from './project-change-collect.js';
import { previewProjectChange } from './project-change-preview.js';
import type { HumanProjectReview } from './project-review-dialog.js';
import { projectChangePathKey } from './project-change-manifest.js';
import { createProjectContentStore } from './project-content-store.js';
import { hashFile, PROJECT_LIMITS, projectName, type ProjectSnapshotBackend } from './windows-program-snapshot.mjs';

export interface ProjectSandboxCaller { readonly sessionId: string; readonly workerId: string | null }
export interface ProjectSandboxScope { readonly root: Root; readonly rootReal: string; readonly cwd: string; readonly workdir: string }
export interface ProjectSandboxRun extends ProjectSandboxScope {
  readonly caller: ProjectSandboxCaller;
  readonly script: string;
  readonly inputs: readonly string[];
  readonly args: readonly string[];
}

const SKIPPED = /^(?:\.git|\.git-credentials|\.env(?:\..*)?|node_modules)$/i;
const MAX_STAGED = 4;
const PROMPT_ROWS = 40;
const BACKUP_DAYS = 14;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export async function expandProjectInputs(cwd: string, inputs: readonly string[]): Promise<string[]> {
  const names = new Map<string, string>();
  const add = (name: string) => {
    projectName(name);
    names.set(name.toLowerCase(), name);
    if (names.size > PROJECT_LIMITS.files) throw new Error('SANDBOX_TOO_MANY_INPUTS');
  };
  const walk = async (name: string): Promise<void> => {
    for (const entry of await readdir(path.join(cwd, ...name.split('/').filter(Boolean)), { withFileTypes: true })) {
      if (SKIPPED.test(entry.name) || entry.isSymbolicLink()) continue;
      const child = name ? name + '/' + entry.name : entry.name;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) add(child);
    }
  };
  for (const input of inputs) {
    if (input === '.') { await walk(''); continue; }
    const name = projectName(input.replace(/\/$/, ''));
    const target = path.join(cwd, ...name.split('/'));
    if (await realpath(target) !== target) throw new Error('SANDBOX_INPUT_IS_LINKED');
    const found = await lstat(target);
    if (found.isDirectory()) await walk(name);
    else if (found.isFile()) add(name);
    else throw new Error('SANDBOX_INPUT_NOT_A_FILE');
  }
  return [...names.values()].sort();
}

export async function inventoryProjectOutput(directory: string) {
  const files: { path: string; bytes: number; sha256: string; open: () => AsyncIterable<Uint8Array> }[] = [];
  const ignored: string[] = [];
  const walk = async (name: string): Promise<void> => {
    for (const entry of await readdir(path.join(directory, name), { withFileTypes: true })) {
      const child = name ? name + '/' + entry.name : entry.name;
      if (SKIPPED.test(entry.name)) { ignored.push(child); continue; }
      const file = path.join(directory, child);
      const found = await lstat(file);
      if (found.isSymbolicLink()) throw new Error('SANDBOX_OUTPUT_IS_LINKED: ' + child);
      if (found.isDirectory()) { await walk(child); continue; }
      if (!found.isFile() || found.nlink !== 1) throw new Error('SANDBOX_OUTPUT_NOT_A_FILE: ' + child);
      projectChangePathKey(child);
      if (files.length >= PROJECT_LIMITS.files * 2) throw new Error('SANDBOX_TOO_MANY_OUTPUTS');
      files.push({ path: child, ...await hashFile(file), open: () => createReadStream(file) });
    }
  };
  await walk('');
  return { files, ignored };
}

interface Staged {
  readonly id: string;
  readonly caller: ProjectSandboxCaller;
  readonly scope: ProjectSandboxScope;
  readonly proposal: ProjectChangeProposal;
  readonly review: string;
  busy: boolean;
}

export function describeProjectChanges(proposal: ProjectChangeProposal) {
  return proposal.manifest.changes.map(change => ({
    path: change.path, operation: change.operation, bytes: change.after?.bytes ?? 0
  }));
}

export function createProjectSandbox(deps: {
  backend: Required<ProjectSnapshotBackend> & { discard(binding: object): Promise<void> };
  directory: string;
  autoRun(): boolean;
}) {
  const staged = new Map<string, Staged>();
  let running = false;

  async function identity(directory: string): Promise<string> {
    const found = await stat(directory, { bigint: true });
    return found.dev + ':' + found.ino;
  }

  async function run(request: ProjectSandboxRun, allowed: () => Promise<boolean>) {
    if (running) throw new Error('SANDBOX_BUSY');
    if (staged.size >= MAX_STAGED) throw new Error('SANDBOX_REVIEWS_WAITING');
    running = true;
    const abort = new AbortController();
    let checking = false;
    const guard = setInterval(() => {
      if (checking) return;
      checking = true;
      void allowed().then(ok => { if (!ok) abort.abort(); }, () => abort.abort()).finally(() => { checking = false; });
    }, 1000);
    guard.unref();
    let binding: object | null = null;
    try {
      const files = await expandProjectInputs(request.cwd, request.inputs);
      const lease = await deps.backend.prepareProject({
        approvedRoot: request.rootReal, cwd: request.cwd, files, script: request.script, args: request.args, signal: abort.signal
      });
      binding = lease.binding;
      if (!deps.autoRun()) {
        const approved = await requestHostApproval({
          title: 'ParadigmEve sandbox run',
          message: 'Run this program in Eve’s offline sandbox once?',
          detail: [
            `Requested by: ${request.caller.workerId ? 'Eve worker ' + request.caller.workerId : 'Eve'}`,
            `Project: ${visibleText(request.cwd)}`,
            `Program: node ${visibleText([request.script, ...request.args].join(' '))}`,
            `Files copied into the sandbox: ${files.length}`,
            'It has no network and cannot open your project. Changes come back for review before anything is written.'
          ].join('\n')
        }, 'Run once', abort.signal);
        if (!approved) return { status: 'denied' as const };
      }
      const proposalId = randomUUID();
      const rootIdentity = await identity(request.rootReal);
      const projectIdentity = await identity(request.cwd);
      binding = null;
      const result = await deps.backend.dispatchProject(lease.binding, {
        signal: abort.signal,
        beforeLaunch: allowed,
        collect: async directory => {
          const output = await inventoryProjectOutput(directory);
          await mkdir(deps.directory, { recursive: true });
          const store = await createProjectContentStore(deps.directory);
          const proposal = await collectProjectChangeProposal({
            proposalId, sessionId: request.caller.sessionId,
            runId: request.caller.workerId ? 'worker' : null, workerId: request.caller.workerId,
            rootIdentity, projectIdentity, grantRevision: digest([request.root.name, request.root.path]),
            policyFingerprint: digest('mxc-offline-project-v1'), baselineSha256: projectBaselineDigest(lease.staged)
          }, lease.staged, output.files, store, abort.signal);
          return { proposal, ignored: output.ignored };
        }
      });
      const { proposal, ignored } = result.outputs;
      const base = { status: 'finished' as const, exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, ignored };
      if (!proposal) return { ...base, proposalId: null, changes: [] };
      const review = path.join(deps.directory, `review-${proposalId}.txt`);
      await writeFile(review, describeProjectChanges(proposal)
        .map(change => `${change.operation}\t${change.bytes}\t${change.path}`).join('\n') + '\n', { flag: 'wx' });
      staged.set(proposalId, { id: proposalId, caller: request.caller, scope: request, proposal, review, busy: false });
      return { ...base, proposalId, changes: describeProjectChanges(proposal) };
    } finally {
      clearInterval(guard);
      abort.abort();
      try { if (binding) await deps.backend.discard(binding); }
      finally { running = false; }
    }
  }

  function owned(id: string, caller: ProjectSandboxCaller): Staged {
    const entry = staged.get(id);
    if (!entry || entry.caller.sessionId !== caller.sessionId || entry.caller.workerId !== caller.workerId) {
      throw new Error('SANDBOX_PROPOSAL_NOT_FOUND');
    }
    if (entry.busy) throw new Error('SANDBOX_PROPOSAL_BUSY');
    return entry;
  }

  async function dispose(entry: Staged): Promise<void> {
    staged.delete(entry.id);
    await entry.proposal.dispose();
    await rm(entry.review, { force: true });
  }

  async function apply(id: string, caller: ProjectSandboxCaller, allowed: (scope: ProjectSandboxScope) => Promise<boolean>):
  Promise<ProjectApplyReceipt | { status: 'denied' | 'permission-changed' }> {
    const entry = owned(id, caller);
    entry.busy = true;
    let activeReview = true;
    try {
      const { manifest } = entry.proposal;
      const current = async () => activeReview && staged.get(id) === entry && entry.busy && await allowed(entry.scope) &&
        await identity(entry.scope.rootReal).catch(() => '') === manifest.binding.rootIdentity &&
        await identity(entry.scope.cwd).catch(() => '') === manifest.binding.projectIdentity;
      if (!await current()) return { status: 'permission-changed' };
      const rows = describeProjectChanges(entry.proposal);
      const { added, modified, deleted, contentBytes } = manifest.stats;
      const request = Object.freeze({ proposalId: id, manifestSha256: manifest.sha256,
        baselineSha256: manifest.binding.baselineSha256, files: rows.length });
      const projectReview: HumanProjectReview = {
        request, current,
        async read(expected, index) {
          if (expected !== request || !await current()) throw new Error('SANDBOX_REVIEW_CHANGED');
          const file = await previewProjectChange(entry.proposal, entry.scope.cwd, index);
          if (!await current()) throw new Error('SANDBOX_REVIEW_CHANGED');
          return file;
        }
      };
      const approved = await requestHostApproval({
        projectReview,
        title: 'ParadigmEve sandbox changes',
        message: 'Write these sandbox changes into your project?',
        detail: [
          `Requested by: ${caller.workerId ? 'Eve worker ' + caller.workerId : 'Eve'}`,
          `Project: ${visibleText(entry.scope.cwd)}`,
          `${added} added, ${modified} changed, ${deleted} deleted, ${(contentBytes / 1_000_000).toFixed(1)} MB`,
          'Nothing is written if a file changed in your project meanwhile. Originals are backed up for 14 days.',
          '',
          ...rows.slice(0, PROMPT_ROWS).map(row => `${row.operation}: ${visibleText(row.path)} (${row.bytes} bytes)`),
          ...(rows.length > PROMPT_ROWS ? [`and ${rows.length - PROMPT_ROWS} more. Full list: ${visibleText(entry.review)}`] : [])
        ].join('\n')
      }, 'Apply changes');
      if (!approved) return { status: 'denied' };
      if (!await current()) return { status: 'permission-changed' };
      const receipt = await applyProjectChanges(entry.proposal, entry.scope.cwd, path.join(deps.directory, 'backups'), current);
      if (receipt.status === 'applied') await dispose(entry).catch(() => undefined);
      return receipt;
    } finally { activeReview = false; entry.busy = false; }
  }

  return {
    run, apply,
    status: (id: string, caller: ProjectSandboxCaller) => describeProjectChanges(owned(id, caller).proposal),
    discard: (id: string, caller: ProjectSandboxCaller) => dispose(owned(id, caller))
  };
}

export async function sweepProjectSandbox(directory: string, now = Date.now()): Promise<void> {
  for (const name of await readdir(directory).catch(() => [])) {
    if (/^(?:project-changes-|review-)/.test(name)) await rm(path.join(directory, name), { recursive: true, force: true });
  }
  const backups = path.join(directory, 'backups');
  for (const name of await readdir(backups).catch(() => [])) {
    const backup = path.join(backups, name);
    if (name.startsWith('apply-') && now - (await stat(backup)).mtimeMs > BACKUP_DAYS * 86_400_000) {
      await rm(backup, { recursive: true, force: true });
    }
  }
}

export type ProjectSandbox = ReturnType<typeof createProjectSandbox>;
