import { createHash } from 'node:crypto';
import { BUILD_FLAVOR } from '../shared/build-flavor.js';
import { logInfo, logWarn } from './logger.js';

const row = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const token = (value: unknown): string =>
  typeof value === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(value) ? value : '-';
const steps = new Set(['picker-open', 'version-list', 'version-click', 'version-confirmed',
  'effort-click', 'effort-reselect-step', 'effort-confirmed', 'picker-closed', 'closed-confirmed']);

export function logModelPickerDebug(scope: 'input' | 'worker' | 'revive' | 'resume', id: string, value: unknown,
  flavor = BUILD_FLAVOR): void {
  if (flavor !== 'debug') return;
  const data = row(value);
  const stage = token(data.stage);
  if (!['selection-refused', 'pre-send-refused', 'send-authorization', 'chat-surface-refused'].includes(stage)) return;
  const proof = row(data.proof);
  const trace = Array.isArray(data.steps) ? data.steps : Array.isArray(proof.steps) ? proof.steps : [];
  const ordered = trace.slice(0, 64).map(row).filter(s => steps.has(token(s.step)))
    .map(s => [s.step, s.version, s.model, s.effort, s.target].map(token).join('/')).join(' ');
  const detail = typeof data.detail === 'string' && /^[a-zA-Z0-9._=;\/,-]{1,600}$/.test(data.detail) ? data.detail : '-';
  const correlation = createHash('sha256').update(id).digest('hex').slice(0, 12);
  const nativeAuthorization = stage === 'send-authorization' && (data.selectionMode === 'native-inherit' || data.selectionMode === 'unknown');
  const prefix = nativeAuthorization ? 'SEND AUTHORIZATION DEBUG' : 'MODEL PICKER DEBUG';
  const requested = data.selectionMode === 'native-inherit' ? 'native-inherit' : `${token(data.model)}/${token(data.effort)}`;
  const message = `${prefix} scope=${scope} ref=${correlation} stage=${stage} reason=${token(data.reason)}` +
    ` requested=${requested} observed=${token(proof.visibleModel)}/${token(proof.visibleEffort)}` +
    ` version=${token(proof.version)} path=${token(proof.path)} matches=${proof.matches === true} detail=${detail} steps=${ordered || '-'}`;
  (stage === 'send-authorization' && (data.allowed === true || data.reason === 'restart-already-working') ? logInfo : logWarn)(message);
}
