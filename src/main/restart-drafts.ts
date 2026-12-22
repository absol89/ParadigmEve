import { appendFile, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { logInfo } from './logger.js';
import { sessionsRoot } from './session/store.js';

const startedAt = Math.round(Date.now() - process.uptime() * 1000);
const OFFER_MS = 10 * 60_000;
const MAX_COPY_BYTES = 1_000_000;
export const MAX_RESTART_DRAFT = 200_000;
const settled = new Set<string>();

export function restartDrafts(conversations: Iterable<string>, now = Date.now()): { since: number; conversations: string[] } | null {
  if (now - startedAt > OFFER_MS) return null;
  const pending = [...new Set(conversations)].filter(id => !settled.has(id));
  return pending.length ? { since: startedAt, conversations: pending } : null;
}

export async function keepRestartDraft(conversationId: string, text: string): Promise<void> {
  const file = path.join(path.dirname(sessionsRoot()), 'cleared-drafts.txt');
  const size = await stat(file).then(entry => entry.size, () => 0);
  if (size > MAX_COPY_BYTES) await rename(file, `${file}.old`);
  await appendFile(file, `=== ${new Date().toISOString()} https://chatgpt.com/c/${conversationId}\n${text}\n\n`, { encoding: 'utf8', mode: 0o600 });
}

export function settleRestartDraft(conversationId: string, cleared: number): void {
  settled.add(conversationId);
  if (cleared > 0) logInfo(`leftover draft cleared after restart: ${cleared} character(s) in ${conversationId}; copy kept in cleared-drafts.txt`);
}
