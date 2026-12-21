import type { getConfig } from './config.js';

type Config = ReturnType<typeof getConfig>;

export function runProgramsEnabled(config: Config): boolean {
  return !config.readOnly && (config.containedProgramsEnabled === true || config.unsandboxedProgramsEnabled === true);
}

export function runProgramsAutoApprove(config: Config): boolean {
  const host = config.unsandboxedProgramsEnabled === true;
  const containedAuto = config.containedProgramsEnabled === true && config.containedProgramsAutoApprove === true;
  return !config.readOnly && ((host && config.unsandboxedProgramsAutoApprove === true) ||
    (containedAuto && (!host || process.platform !== 'win32')));
}

export async function confirmDelegateCommand(request: { worker: string; command: string; project: string; sandboxed: boolean }): Promise<boolean> {
  const { dialog } = await import('electron');
  const detail = [
    `Command: ${request.command}`,
    `Project: ${request.project}`,
    request.sandboxed
      ? 'It runs inside the project sandbox.'
      : 'Windows runs it without a sandbox, with your account, like Run programs.'
  ].join('\n');
  const { response } = await dialog.showMessageBox({
    type: 'question',
    title: `ParadigmEve ${request.worker} command`,
    message: `Allow this ${request.worker} command once?`,
    detail,
    buttons: ['Deny', 'Allow once'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });
  return response === 1;
}
