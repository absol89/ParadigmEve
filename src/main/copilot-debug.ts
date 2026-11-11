/** Debug-build-only Copilot boundary trace. Never record message text, account IDs or secrets. */
import { createHash } from 'node:crypto';
import { BUILD_FLAVOR } from '../shared/build-flavor.js';
import { logInfo } from './logger.js';

export function copilotTraceId(value: string | null | undefined): string | null {
  if (value === null) return null;
  if (value === undefined) return '[undefined]';
  if (value === '') return '[empty]';
  return 'sha256:' + createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 16);
}

export function copilotTraceSecret(value: string | null | undefined): string | null {
  if (value === null) return null;
  if (value === undefined) return '[undefined]';
  return value === '' ? '[empty]' : '[present: redacted]';
}

export function copilotTraceContent(value: string): { chars: number; sha256: string } {
  return { chars: value.length, sha256: createHash('sha256').update(value, 'utf8').digest('hex') };
}

/** Only pass allowlisted, non-sensitive metadata. This deliberately has no raw-payload mode. */
export function copilotDebug(event: string, fields: Record<string, unknown>): void {
  if (BUILD_FLAVOR !== 'debug') return;
  logInfo('COPILOT DEBUG ' + JSON.stringify({ event, ...fields }));
}
