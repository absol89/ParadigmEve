import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, realpath, lstat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const EXPECTED_SIGNERS = new Set(['google llc', 'google inc', 'google inc.']);

export interface AntigravitySignatureInspection {
  status: string;
  subject: string;
}

function certificateField(subject: string, name: string): string | null {
  const field = subject.split(/,\s*/).find(part => part.toLowerCase().startsWith(name.toLowerCase() + '='));
  return field ? field.slice(name.length + 1).trim().toLowerCase() : null;
}

export function assertOfficialAntigravitySignature(inspection: AntigravitySignatureInspection): void {
  if (inspection.status !== 'Valid' ||
      !EXPECTED_SIGNERS.has(certificateField(inspection.subject, 'CN') ?? '') ||
      !EXPECTED_SIGNERS.has(certificateField(inspection.subject, 'O') ?? '')) {
    throw new Error('ANTIGRAVITY_GOOGLE_SIGNATURE_NOT_VERIFIED');
  }
}

async function inspectWindowsSignature(executable: string): Promise<AntigravitySignatureInspection> {
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!systemRoot || !path.win32.isAbsolute(systemRoot)) {
    throw new Error('ANTIGRAVITY_WINDOWS_TRUST_CHECK_UNAVAILABLE');
  }
  const powershell = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = [
    "$ErrorActionPreference='Stop'",
    '$signature=Get-AuthenticodeSignature -LiteralPath $env:EVE_CLI_SIGNATURE_TARGET',
    '$subject=if($signature.SignerCertificate){$signature.SignerCertificate.Subject}else{""}',
    '@{status=[string]$signature.Status;subject=$subject}|ConvertTo-Json -Compress'
  ].join(';');
  try {
    const { stdout } = await execFileAsync(powershell,
      ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true, timeout: 15_000, maxBuffer: 8_192,
        env: {
          SystemRoot: systemRoot,
          WINDIR: systemRoot,
          EVE_CLI_SIGNATURE_TARGET: executable
        }
      });
    const parsed: unknown = JSON.parse(stdout.trim());
    if (!parsed || typeof parsed !== 'object' ||
        !('status' in parsed) || typeof parsed.status !== 'string' ||
        !('subject' in parsed) || typeof parsed.subject !== 'string') {
      throw new Error('ANTIGRAVITY_SIGNATURE_RESULT_INVALID');
    }
    return { status: parsed.status, subject: parsed.subject };
  } catch {
    throw new Error('ANTIGRAVITY_WINDOWS_TRUST_CHECK_FAILED');
  }
}

/** Google LLC's Apple Developer ID team; the same team signs Chrome and Google's macOS tools. */
const GOOGLE_APPLE_TEAM_ID = 'EQHXZ8M8AV';

export function assertOfficialMacSignature(codesignDetails: string): void {
  const team = /^TeamIdentifier=(\S+)$/m.exec(codesignDetails)?.[1];
  const authority = /^Authority=Developer ID Application: Google LLC \(([A-Z0-9]+)\)$/m.exec(codesignDetails)?.[1];
  if (team !== GOOGLE_APPLE_TEAM_ID || authority !== GOOGLE_APPLE_TEAM_ID) {
    throw new Error('ANTIGRAVITY_GOOGLE_SIGNATURE_NOT_VERIFIED');
  }
}

async function inspectMacSignature(executable: string): Promise<void> {
  const codesign = '/usr/bin/codesign';
  try {
    await execFileAsync(codesign, ['--verify', '--strict', executable], { timeout: 15_000, maxBuffer: 16_384 });
    // codesign prints its details on stderr.
    const { stderr } = await execFileAsync(codesign, ['-dv', '--verbose=2', executable], { timeout: 15_000, maxBuffer: 65_536 });
    assertOfficialMacSignature(stderr);
  } catch (error) {
    if (error instanceof Error && error.message === 'ANTIGRAVITY_GOOGLE_SIGNATURE_NOT_VERIFIED') throw error;
    throw new Error('ANTIGRAVITY_MACOS_TRUST_CHECK_FAILED');
  }
}

/**
 * Linux binaries carry no vendor signature Eve can check. The guard is ownership: the file
 * must belong to root or the signed-in user and be writable by nobody else, so another local
 * account cannot swap it. The staged copy's hash is still compared before launch.
 */
export function assertLinuxFileTrust(info: { uid: number; mode: number }, currentUid: number): void {
  if ((info.uid !== 0 && info.uid !== currentUid) || (info.mode & 0o022) !== 0 || (info.mode & 0o111) === 0) {
    throw new Error('ANTIGRAVITY_LINUX_FILE_TRUST_FAILED');
  }
}

/** The CLI file name each platform's official installer ships. */
export function antigravityExecutableName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'agy.exe' : 'agy';
}

export async function verifyOfficialAntigravityExecutable(executable: string): Promise<string> {
  const platform = process.platform;
  if (platform !== 'win32' && platform !== 'darwin' && platform !== 'linux') throw new Error('ANTIGRAVITY_PLATFORM_UNSUPPORTED');
  const name = path.basename(executable);
  if (!path.isAbsolute(executable) ||
      (platform === 'win32' ? name.toLowerCase() : name) !== antigravityExecutableName(platform)) {
    throw new Error('ANTIGRAVITY_OFFICIAL_CLI_PATH_REQUIRED');
  }
  const info = await lstat(executable).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink() || info.size === 0) {
    throw new Error('ANTIGRAVITY_CLI_NOT_INSTALLED');
  }
  const canonical = await realpath(executable).catch(() => null);
  const same = (a: string, b: string) => platform === 'win32'
    ? path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase()
    : path.normalize(a) === path.normalize(b);
  if (!canonical || !same(canonical, executable)) {
    throw new Error('ANTIGRAVITY_CLI_REPARSE_PATH_UNTRUSTED');
  }
  if (platform === 'win32') assertOfficialAntigravitySignature(await inspectWindowsSignature(executable));
  else if (platform === 'darwin') await inspectMacSignature(executable);
  else assertLinuxFileTrust(info, process.getuid?.() ?? -1);
  return createHash('sha256').update(await readFile(executable)).digest('hex');
}
