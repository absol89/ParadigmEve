import { createHash } from 'node:crypto';
import { BUILD_FLAVOR } from '../shared/build-flavor.js';
import { logInfo } from './logger.js';

const stages = new Set(['helper-timeout', 'helper-version', 'helper-scan-failed', 'scan', 'publish', 'journal-accepted', 'journal-refused', 'bridge-received', 'bridge-recorded', 'canonical-write']);
const fields = ['sections', 'groups', 'fiberMissing', 'typedCandidates', 'typedAccepted', 'typedKeyRefused', 'typedOwnerRefused',
  'typedConversationRefused', 'typedTooLarge', 'typedAssistant', 'typedComplete',
  'answerNoId', 'answerOtherId', 'answerOtherSource', 'answerTemporaryChat', 'answerForeignChat', 'answerNoText', 'answerPhase', 'turnErrors', 'sourceAssistant', 'renderedAssistant', 'terminal',
  'rawTurns', 'rawAssistant', 'parsedTurns', 'parsedAssistant', 'keptTurns', 'keptAssistant', 'emittedAssistant',
  'emittedFinal', 'visibleAssistant', 'activeOwner', 'generation', 'queuedAssistant', 'batchAssistant',
  'batchFinal', 'stored', 'recording', 'canonicalAssistant', 'changedAssistant', 'helperSchema', 'helperVersion', 'recorderVersion', 'bound'] as const;

export function logRecorderDebug(id: string, value: unknown, flavor = BUILD_FLAVOR): boolean {
  if (flavor !== 'debug' || !value || typeof value !== 'object' || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  if (typeof data.stage !== 'string' || !stages.has(data.stage)) return false;
  const counts = fields.flatMap(key => {
    const n = data[key];
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 100_000 ? [`${key}=${n}`] : [];
  });
  const ref = createHash('sha256').update(id).digest('hex').slice(0, 12);
  logInfo(`RECORDER DEBUG ref=${ref} stage=${data.stage} ${counts.join(' ')}`);
  return true;
}
