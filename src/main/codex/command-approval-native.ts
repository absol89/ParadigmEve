import type { BrowserWindow, MessageBoxOptions } from 'electron';
import type { CommandApprovalOwner, CommandApprovalRequest } from './command-approval.js';

export type NativeApprovalRequest = CommandApprovalRequest & {
  readonly network: 'denied' | 'allowed';
  readonly unsandboxed?: true;
  readonly outputRecipient?: string;
};
type NativeAnswer = 'allow_once' | 'deny';

interface NativeApprovalDependencies<Window> {
  resolveWindow(owner: CommandApprovalOwner): Window | null;
  isWindowLive(window: Window): boolean;
  showMessageBox(window: Window, options: MessageBoxOptions): Promise<{ response: number }>;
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
  if (request.outputRecipient !== undefined && (inputFiles === undefined || request.unsandboxed ||
      typeof request.outputRecipient !== 'string' || !request.outputRecipient.trim() ||
      request.outputRecipient.length > MAX_DETAIL)) return null;
  const lines = [
    ...(request.outputRecipient === undefined ? [] :
      [`Program output will be sent to ${escapeArgument(request.outputRecipient)}.`]),
    'Executable and arguments (JSON strings):',
    ...argv.map((argument, index) => `  argv[${index}] = ${escapeArgument(argument)}`),
    `Working folder: ${escapeArgument(cwd)}`,
    `Approved folder: ${escapeArgument(root.canonicalPath)}`,
    `Containment backend: ${escapeArgument(policy.backend)}`,
    `Network: ${request.network === 'denied' ? 'Blocked' : 'Allowed for this run'}`
  ];
  if (request.unsandboxed) {
    lines.push('Unsandboxed: runs as your Windows user and can read or change files outside approved folders.');
  }
  if (initialInput !== null) lines.push(`Initial terminal input: ${escapeArgument(initialInput)}`);
  if (inputFiles !== undefined) {
    lines.push('Runs offline against a snapshot. Original files stay unchanged.');
    if (inputFiles.length === 0) lines.push('Selected snapshot inputs: none');
    else lines.push('Selected snapshot inputs (JSON strings):',
      ...inputFiles.map((name, index) => '  input[' + index + '] = ' + escapeArgument(name)));
  }
  const detail = lines.join('\n');
  const maxRows = request.unsandboxed ? 22 : MAX_ROWS;
  return lines.length <= maxRows && detail.length <= MAX_DETAIL ? detail : null;
}

export function createNativeCommandApprovalPresenter<Window>(deps: NativeApprovalDependencies<Window>) {
  const now = deps.now ?? (() => performance.now());
  return async (request: NativeApprovalRequest, signal: AbortSignal, inputFiles?: readonly string[]): Promise<NativeAnswer> => {
    try {
      const remaining = request.expiresAt - now();
      if (signal.aborted || !Number.isFinite(remaining) || remaining <= 0) return 'deny';
      const owner = request.binding.owner;
      const window = deps.resolveWindow(owner);
      if (window === null || !deps.isWindowLive(window)) return 'deny';
      const detail = nativeCommandDetail(request, inputFiles);
      if (detail === null) return 'deny';
      const dialogSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.ceil(Math.min(remaining, 120_000)))]);
      const answer = await new Promise<NativeAnswer>(resolve => {
        const deny = () => resolve('deny');
        if (dialogSignal.aborted) {
          deny();
          return;
        }
        dialogSignal.addEventListener('abort', deny, { once: true });
        void Promise.resolve().then(async () => {
          if (dialogSignal.aborted || !deps.isWindowLive(window) || deps.resolveWindow(owner) !== window) return 'deny';
          const { response } = await deps.showMessageBox(window, {
            title: request.unsandboxed ? 'ParadigmEve unsandboxed command approval' : 'ParadigmEve command approval',
            message: request.unsandboxed ? 'Allow this exact unsandboxed command once?' : 'Allow this exact command once?',
            type: request.unsandboxed ? 'warning' : 'question',
            buttons: ['Deny', 'Run once'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
            normalizeAccessKeys: false,
            detail,
            signal: dialogSignal
          });
          return response === 1 && !dialogSignal.aborted && now() < request.expiresAt &&
            deps.isWindowLive(window) && deps.resolveWindow(owner) === window ? 'allow_once' : 'deny';
        }).then(resolve, deny).finally(() => dialogSignal.removeEventListener('abort', deny));
      });
      return answer;
    } catch {
      return 'deny';
    }
  };
}

export function createElectronCommandApprovalPresenter(
  resolveWindow: (owner: CommandApprovalOwner) => BrowserWindow | null
) {
  return createNativeCommandApprovalPresenter({
    resolveWindow,
    isWindowLive: window => !window.isDestroyed(),
    showMessageBox: async (window, options) => {
      const { dialog } = await import('electron');
      if (options.signal?.aborted || window.isDestroyed()) return { response: 0 };
      return dialog.showMessageBox(window, options);
    }
  });
}
