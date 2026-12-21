import type { MessageBoxOptions } from 'electron';
import { TEMPORARY_OUTSIDE_GRANT, type CommandApprovalOwner, type CommandApprovalRequest } from './command-approval.js';
import { logInfo } from '../logger.js';

export type NativeApprovalRequest = CommandApprovalRequest & {
  readonly network: 'denied' | 'allowed';
  readonly unsandboxed?: true;
  readonly outputRecipient?: string;
  readonly providerRun?: {
    readonly label: string;
    readonly promptCharacters: number;
    readonly promptSha256: string;
    readonly promptStart: string;
  };
};
type NativeAnswer = 'allow_once' | 'deny';

interface NativeApprovalDependencies<Window> {
  resolveWindow(owner: CommandApprovalOwner): Window | null;
  isWindowLive(window: Window): boolean;
  showMessageBox(window: Window, options: MessageBoxOptions, isCurrent: () => boolean): Promise<{ response: number }>;
  report?(event: 'no-window' | 'invalid-details' | 'requested' | 'dismissed' | 'cancelled' | 'dialog-error'): void;
  now?: () => number;
}

const MAX_DETAIL = 1400;
const MAX_ROWS = 18;

function escapeArgument(input: string): string {
  return JSON.stringify(input).replace(/[^\x20-\x7e]/g, character =>
    '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function nativeCommandDetail(request: NativeApprovalRequest, inputFiles?: readonly string[]): string | null {
  const { argv, cwd, initialInput, root, policy } = request.binding;
  if (request.network !== 'denied' && request.network !== 'allowed') return null;
  if (request.unsandboxed && (request.network !== 'allowed' || inputFiles !== undefined)) return null;
  if (inputFiles !== undefined && (request.network !== 'denied' || !Array.isArray(inputFiles) ||
      inputFiles.length > MAX_ROWS || inputFiles.some(name => typeof name !== 'string' || !name || name.length > MAX_DETAIL))) return null;
  const temporary = root.grantId === TEMPORARY_OUTSIDE_GRANT;
  if (temporary && (!request.unsandboxed || root.canonicalPath !== cwd)) return null;
  const run = request.providerRun;
  if (run !== undefined && (request.unsandboxed || inputFiles !== undefined || request.outputRecipient !== undefined ||
      request.network !== 'allowed' || initialInput !== null || !run.label || run.label.length > 40 ||
      !Number.isSafeInteger(run.promptCharacters) || run.promptCharacters < 1 ||
      !/^[a-f0-9]{64}$/.test(run.promptSha256) || typeof run.promptStart !== 'string' || run.promptStart.length > 240)) return null;
  if (request.outputRecipient !== undefined && (inputFiles === undefined || request.unsandboxed ||
      typeof request.outputRecipient !== 'string' || !request.outputRecipient.trim() ||
      request.outputRecipient.length > MAX_DETAIL)) return null;
  const lines = [
    ...(request.outputRecipient === undefined ? [] :
      [`Program output will be sent to ${escapeArgument(request.outputRecipient)}.`]),
    'Executable and arguments (JSON strings):',
    ...argv.map((argument, index) => `  argv[${index}] = ${escapeArgument(argument)}`),
    `Working folder: ${escapeArgument(cwd)}`,
    temporary ? 'Outside approved folders. Run once does not add a folder grant.'
      : `Approved folder: ${escapeArgument(root.canonicalPath)}`,
    `Containment backend: ${escapeArgument(policy.backend)}`,
    `Network: ${request.network === 'denied' ? 'Blocked' : 'Allowed for this run'}`
  ];
  if (request.unsandboxed) {
    lines.push('Unsandboxed: runs as your Windows user and can read or change files outside approved folders.',
      'Local build scripts and hooks are not OS-confined.');
  }
  if (run) {
    lines.push(`Prompt on standard input: ${run.promptCharacters} characters, SHA-256 ${run.promptSha256.slice(0, 16)}`,
      `Prompt begins: ${escapeArgument(run.promptStart)}`,
      `${run.label} cannot change files in this run, but it can read files your account can read and it sends the prompt and what it reads to its provider.`);
  }
  if (initialInput !== null) lines.push(`Initial terminal input: ${escapeArgument(initialInput)}`);
  if (inputFiles !== undefined) {
    lines.push('Runs offline against a snapshot. Original files stay unchanged.');
    if (inputFiles.length === 0) lines.push('Selected snapshot inputs: none');
    else lines.push('Selected snapshot inputs (JSON strings):',
      ...inputFiles.map((name, index) => '  input[' + index + '] = ' + escapeArgument(name)));
  }
  const detail = lines.join('\n');
  const maxRows = run ? 30 : request.unsandboxed ? 22 : MAX_ROWS;
  return lines.length <= maxRows && detail.length <= (run ? 2600 : MAX_DETAIL) ? detail : null;
}

export function createNativeCommandApprovalPresenter<Window>(deps: NativeApprovalDependencies<Window>) {
  const now = deps.now ?? (() => performance.now());
  return async (request: NativeApprovalRequest, signal: AbortSignal, inputFiles?: readonly string[]): Promise<NativeAnswer> => {
    try {
      const remaining = request.expiresAt - now();
      if (signal.aborted || !Number.isFinite(remaining) || remaining <= 0) return 'deny';
      const owner = request.binding.owner;
      const window = deps.resolveWindow(owner);
      if (window === null || !deps.isWindowLive(window)) {
        deps.report?.('no-window');
        return 'deny';
      }
      const detail = nativeCommandDetail(request, inputFiles);
      if (detail === null) {
        deps.report?.('invalid-details');
        return 'deny';
      }
      const dialogSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.ceil(Math.min(remaining, 120_000)))]);
      const isCurrent = () => !dialogSignal.aborted && now() < request.expiresAt &&
        deps.isWindowLive(window) && deps.resolveWindow(owner) === window;
      const answer = await new Promise<NativeAnswer>(resolve => {
        const deny = () => { deps.report?.('cancelled'); resolve('deny'); };
        if (dialogSignal.aborted) {
          deny();
          return;
        }
        dialogSignal.addEventListener('abort', deny, { once: true });
        void Promise.resolve().then(async () => {
          if (!isCurrent()) return 'deny';
          deps.report?.('requested');
          const { response } = await deps.showMessageBox(window, {
            title: request.providerRun ? `ParadigmEve ${request.providerRun.label} approval`
              : request.unsandboxed ? 'ParadigmEve unsandboxed command approval' : 'ParadigmEve command approval',
            message: request.providerRun ? `Allow this exact ${request.providerRun.label} run once?`
              : request.unsandboxed ? 'Allow this exact unsandboxed command once?' : 'Allow this exact command once?',
            type: request.unsandboxed ? 'warning' : 'question',
            buttons: ['Deny', 'Run once'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
            normalizeAccessKeys: false,
            detail,
            signal: dialogSignal
          }, isCurrent);
          if (!isCurrent()) return 'deny';
          if (response === 1) return 'allow_once';
          deps.report?.('dismissed');
          return 'deny';
        }).then(resolve, () => { deps.report?.('dialog-error'); resolve('deny'); })
          .finally(() => dialogSignal.removeEventListener('abort', deny));
      });
      return answer;
    } catch {
      return 'deny';
    }
  };
}

let closingApprovalOwner = false;
export function isClosingNativeApprovalOwner(): boolean {
  return closingApprovalOwner;
}

export async function showApprovalMessageBox(options: MessageBoxOptions, isCurrent: () => boolean = () => true): Promise<{ response: number }> {
  const { BaseWindow, dialog } = await import('electron');
  if (!isCurrent()) return { response: 0 };
  const ownerWindow = new BaseWindow({
    width: 1, height: 1, show: false, frame: false, skipTaskbar: true,
    alwaysOnTop: true, opacity: 0, resizable: false
  });
  try {
    ownerWindow.showInactive();
    if (!isCurrent()) return { response: 0 };
    return await dialog.showMessageBox(ownerWindow, options);
  } finally {
    if (!ownerWindow.isDestroyed()) {
      closingApprovalOwner = true;
      try { ownerWindow.destroy(); }
      finally { closingApprovalOwner = false; }
    }
  }
}

export function createElectronCommandApprovalPresenter(
  isOwnerCurrent: (owner: CommandApprovalOwner) => boolean
) {
  return createNativeCommandApprovalPresenter({
    resolveWindow: owner => isOwnerCurrent(owner) ? owner : null,
    isWindowLive: isOwnerCurrent,
    report: event => logInfo('program approval dialog: ' + event),
    showMessageBox: (_owner, options, isCurrent) => showApprovalMessageBox(options, isCurrent)
  });
}
