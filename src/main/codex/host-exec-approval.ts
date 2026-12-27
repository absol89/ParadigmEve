import type { HumanProjectReview } from './project-review-dialog.js';
import type { Config } from '../../shared/types.js';
import { showApprovalMessageBox } from './command-approval-native.js';

export type HostExecApprovalKind = 'auto-approved' | 'native-allow-once' | 'capability-grant';

export interface HostExecLaunchRequest {
  readonly requester: string;
  readonly shell: string;
  readonly commands: readonly string[];
  readonly workdir: string;
  readonly nativeWorkdir: string;
  readonly outside: boolean;
  readonly tty: boolean;
}

export interface HostExecInputRequest {
  readonly requester: string;
  readonly sessionId: number;
  readonly command: string;
  readonly nativeWorkdir: string;
  readonly chars: string;
}

export type HostExecDecision =
  | { readonly ok: true; readonly approval: HostExecApprovalKind }
  | { readonly ok: false; readonly reason: 'denied' | 'unavailable' | 'details-too-long' };

export interface HostExecPrompt {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly allowLabel?: string;
  readonly projectReview?: HumanProjectReview;
}

export type HostExecPresenter = (prompt: HostExecPrompt, signal: AbortSignal) => Promise<boolean>;

export const HOST_EXEC_APPROVAL_TTL_MS = 120_000;
const MAX_COMMAND_DETAIL = 6_000;
const MAX_INPUT_DETAIL = 2_000;

type GrantRecord = { approval: HostExecApprovalKind; outside: boolean; command: string; nativeWorkdir: string };

let presenter: HostExecPresenter | null = null;
let queue: Promise<unknown> = Promise.resolve();
const grants = new Map<number, GrantRecord>();

export function installHostExecPresenter(next: HostExecPresenter | null): void {
  presenter = next;
}

export function visibleText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,
    character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function hostExecLaunchPrompt(request: HostExecLaunchRequest): HostExecPrompt | null {
  const commandText = request.commands.length === 1
    ? visibleText(request.commands[0]!)
    : request.commands.map((command, index) => `${index + 1}. ${visibleText(command)}`).join('\n');
  if (!commandText.trim() || commandText.length > MAX_COMMAND_DETAIL) return null;
  const lines = [
    `Requested by: ${visibleText(request.requester)}`,
    `Shell: ${visibleText(request.shell)}`,
    `Working folder: ${visibleText(request.nativeWorkdir)}`,
    request.outside
      ? 'Outside approved folders. Run once does not add a folder grant.'
      : `Approved folder path: ${visibleText(request.workdir)}`,
    'Unsandboxed: runs as your user account with network access. Scripts, hooks and child programs can reach files outside the working folder.',
    ...(request.tty ? ['Interactive terminal: later input from Eve to this terminal asks again.'] : []),
    '',
    request.commands.length === 1 ? 'Command:' : `Commands (${request.commands.length}, one shell, in order):`,
    commandText
  ];
  return {
    title: request.outside ? 'ParadigmEve command outside approved folders' : 'ParadigmEve unsandboxed command approval',
    message: request.outside ? 'Allow Eve to run this command outside your approved folders once?' : 'Allow Eve to run this command once?',
    detail: lines.join('\n')
  };
}

export function hostExecInputPrompt(request: HostExecInputRequest): HostExecPrompt | null {
  const chars = visibleText(request.chars);
  if (!chars || chars.length > MAX_INPUT_DETAIL) return null;
  return {
    title: 'ParadigmEve terminal input approval',
    message: 'Allow Eve to send this input to the running terminal once?',
    detail: [
      `Requested by: ${visibleText(request.requester)}`,
      `Terminal session: ${request.sessionId}`,
      `Started as: ${visibleText(request.command).slice(0, 600)}`,
      `Working folder: ${visibleText(request.nativeWorkdir)}`,
      '',
      'Input:',
      chars
    ].join('\n')
  };
}

async function ask(prompt: HostExecPrompt, signal?: AbortSignal): Promise<boolean> {
  const show = presenter;
  if (!show) return false;
  const turn = queue.then(async () => {
    if (signal?.aborted) return false;
    const deadline = AbortSignal.timeout(HOST_EXEC_APPROVAL_TTL_MS);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try { return (await show(prompt, combined)) === true && !combined.aborted; }
    catch { return false; }
  });
  queue = turn.catch(() => false);
  return turn;
}

export function requestHostApproval(prompt: HostExecPrompt, allowLabel: string, signal?: AbortSignal): Promise<boolean> {
  return ask({ ...prompt, allowLabel }, signal);
}

export async function approveHostExecLaunch(
  request: HostExecLaunchRequest, config: Config, signal?: AbortSignal
): Promise<HostExecDecision> {
  if (config.readOnly) return { ok: false, reason: 'unavailable' };
  if (config.unsandboxedProgramsEnabled !== true) {
    return request.outside ? { ok: false, reason: 'unavailable' } : { ok: true, approval: 'capability-grant' };
  }
  if (!request.outside && config.unsandboxedProgramsAutoApprove === true) return { ok: true, approval: 'auto-approved' };
  const prompt = hostExecLaunchPrompt(request);
  if (!prompt) return { ok: false, reason: 'details-too-long' };
  if (!presenter) return { ok: false, reason: 'unavailable' };
  return await ask(prompt, signal) ? { ok: true, approval: 'native-allow-once' } : { ok: false, reason: 'denied' };
}

export function recordHostExecGrant(processId: number, record: GrantRecord): void {
  grants.set(processId, Object.freeze({ ...record }));
}

export function forgetHostExecGrant(processId: number): void {
  grants.delete(processId);
}

export function hostExecGrant(processId: number): GrantRecord | null {
  return grants.get(processId) ?? null;
}

export async function approveHostExecInput(
  request: HostExecInputRequest, config: Config, signal?: AbortSignal
): Promise<HostExecDecision> {
  if (request.chars === '') return { ok: true, approval: 'capability-grant' };
  if (config.readOnly) return { ok: false, reason: 'unavailable' };
  const grant = grants.get(request.sessionId);
  if (config.unsandboxedProgramsEnabled !== true) return { ok: true, approval: grant?.approval ?? 'capability-grant' };
  if (grant && !grant.outside && grant.approval === 'auto-approved' && config.unsandboxedProgramsAutoApprove === true) {
    return { ok: true, approval: 'auto-approved' };
  }
  const prompt = hostExecInputPrompt({
    ...request,
    command: grant?.command ?? request.command,
    nativeWorkdir: grant?.nativeWorkdir ?? request.nativeWorkdir
  });
  if (!prompt) return { ok: false, reason: 'details-too-long' };
  if (!presenter) return { ok: false, reason: 'unavailable' };
  return await ask(prompt, signal) ? { ok: true, approval: 'native-allow-once' } : { ok: false, reason: 'denied' };
}

export function createElectronHostExecPresenter(): HostExecPresenter {
  return async (prompt, signal) => {
    if (signal.aborted) return false;
    if (prompt.projectReview) {
      const [{ app }, { readUiLanguage }, { projectReviewLabels }, { presentProjectReview }] = await Promise.all([
        import('electron'), import('../ui-language.js'), import('./project-review-labels.js'), import('./project-review-dialog.js')
      ]);
      const language=readUiLanguage(app.getPath('userData'));
      const {reviewAgentLabels}=await import('./project-agent-review-labels.js');
      return presentProjectReview(prompt, prompt.projectReview, projectReviewLabels(language), signal, showApprovalMessageBox, reviewAgentLabels(language)[0],reviewAgentLabels(language)[1]);
    }
    const { response } = await showApprovalMessageBox({
      title: prompt.title,
      message: prompt.message,
      detail: prompt.detail,
      type: 'warning',
      buttons: ['Deny', prompt.allowLabel ?? 'Run once'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      normalizeAccessKeys: false,
      signal
    }, () => !signal.aborted);
    return response === 1 && !signal.aborted;
  };
}
