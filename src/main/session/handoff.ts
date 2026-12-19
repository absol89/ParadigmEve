/**
 * Preparing and publishing a handoff.
 *
 * One store, one writer: the ChatGPT conversation being compacted writes its own brief as
 * its final answer, and this is where that brief is saved. The id is minted here rather
 * than taken from the text — a model that invents its own handoff id can collide with a
 * real one, overwrite it, or hand the next chat an id that resolves to somebody else's
 * brief.
 */

import { createHash, randomUUID } from 'node:crypto';
import type { Handoff } from '../../shared/session.js';
import { logInfo } from '../logger.js';
import { getSession, readRecentEvents, readSessionPlan, saveHandoff } from './store.js';
import { destinationContinuationMarker } from './handoff-prompt.js';
import { userPromptText } from '../../shared/user-prompt.js';

export interface PrepareHandoffInput {
  sessionId: string;
  text: string;
  notes?: readonly string[];
  /** How the recording looked when the brief was written. Defaults to the session's own counts. */
  sourceEvents?: number;
  sourceTokens?: number;
  /** The continuation transaction writing this brief, and the exact frontend/turn it pinned. */
  continuationToken?: string;
  sourceConversationId?: string | null;
  sourceTurnId?: string | null;
}

/** A public, non-authority id for provenance. The raw continuation token is never persisted here. */
export function handoffContinuationId(token: string | null | undefined): string | null {
  if (!token || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  return createHash('sha256').update(token, 'utf8').digest('base64url');
}

/**
 * Whether a stored brief was written by this continuation. Legacy handoffs carry no proof and stay
 * readable; recovery then relies on the older transaction evidence, as before.
 * (Ported from upstream chat-on-steroids fb19351c.)
 */
export function handoffMatchesContinuation(
  handoff: Handoff,
  token: string,
  sourceConversationId: string,
  sourceTurnId: string | null
): boolean {
  if (handoff.version === undefined && handoff.provenance === undefined) return true;
  if (handoff.version !== 1 || !handoff.provenance) return false;
  const continuationId = handoffContinuationId(token);
  return !!continuationId &&
    handoff.provenance.continuationId === continuationId &&
    handoff.provenance.sourceConversationId === sourceConversationId &&
    handoff.provenance.sourceTurnId === sourceTurnId;
}

export function handoffPlanNotice(sessionId: string): string {
  return `\n\nA task plan exists. Check the latest update_plan call with session(action="read", session_id="${sessionId}", include=["tools"]); expand its tool_call reference for the steps and statuses before continuing.`;
}

/**
 * The exact ordinary user message typed into the replacement ChatGPT conversation.
 *
 * Keep this beside the stored handoff rather than in bridge.ts: Compact & Resume has two
 * consumers of the same semantic message. The browser command types it into chat B, and Goal
 * reconstructs that chat-facing conversation from the durable session after the local session
 * has been rebound. Sharing one formatter prevents those two model contexts from drifting.
 */
export function resumeBootstrapText(summary: string, token = ''): string {
  const identity = destinationContinuationMarker(token);
  return (
    (identity ? `${identity}\n\n` : '') +
    'Continuing a ParadigmEve session that was compacted. This is the brief the previous chat wrote about ' +
    'its own work; carry on from it rather than starting again.\n\n' +
    summary
  );
}

/**
 * Whether a recorded user row is the exact Compact & Resume bootstrap for one stored handoff.
 *
 * ChatGPT's rendered text has historically changed ordinary indentation spaces into NBSP. One
 * Windows/DOM path then surfaced those bytes as the literal mojibake pair `Â ` (U+00C2 U+00A0)
 * in the recorder. That is presentation damage, not authored-content drift. Canonicalise only
 * those known space artifacts plus line endings; deliberately do not trim/collapse
 * ordinary whitespace or normalize arbitrary Unicode, because this comparison is provenance.
 */
export function resumeBootstrapMatches(recorded: string, summary: string): boolean {
  const canonical = (value: string): string =>
    value.replace(/\u00c2\u00a0/g, ' ').replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n');
  const normalized = canonical(recorded);
  const withoutMarker = (userPromptText(normalized) ?? normalized).replace(/^\[\[CLF-RESUME:[A-Za-z0-9_-]{16,64}\]\]\n\n/, '');
  return withoutMarker === canonical(resumeBootstrapText(summary));
}

/**
 * The shortest a brief may be before it is refused, for any session at all.
 *
 * Far below what the brief rules ask for — they target 10,000-30,000 tokens — because this
 * is not a quality bar. It is the line under which a document cannot be a handoff of
 * anything, whatever the session held.
 */
const MIN_BRIEF_CHARS = 200;
/**
 * The browser receipt path can prove exact authored user text only below 240,000 characters.
 * Keep the whole persisted handoff comfortably inside that transport boundary (the Resume
 * marker/preamble and optional plan notice are added later) instead of silently truncating a
 * brief that the replacement chat would then mistake for complete context.
 */
export const MAX_HANDOFF_CHARS = 200_000;
/** Above this much recorded context, a session's brief has real work to describe. */
const SUBSTANTIAL_SESSION_TOKENS = 20_000;
/** The floor that applies to those sessions. Still roughly a fortieth of the target. */
const MIN_SUBSTANTIAL_BRIEF_CHARS = 1_000;

const REQUIRED_HANDOFF_SECTIONS = ['TASK', 'USER SPECIFICATION', 'CURRENT STATE', 'NEXT'] as const;
function missingHandoffSections(brief: string): string[] {
  const found = new Set<string>();
  let fence: string | undefined;
  for (const raw of brief.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
    if (fence) {
      if (marker?.[1]?.startsWith(fence) && !marker[2]!.trim()) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    if (/^(?: {4}| *\t)/.test(raw)) continue;
    const line = raw.trim();
    const heading = line.match(/^(?:#{1,6}\s+)?(?:\*\*)?(TASK|USER SPECIFICATION|CURRENT STATE|NEXT)(?:\*\*)?(?=\s*(?:[:—–-]|$))/i);
    if (heading) found.add(heading[1]!.toUpperCase());
  }
  return REQUIRED_HANDOFF_SECTIONS.filter(section => !found.has(section));
}

/**
 * Why this text cannot be the brief for this session, or null if it can.
 *
 * Nothing downstream checks a brief. The chat that receives one has no way to tell a whole
 * handoff from the first line of one and acts on it either way, which is what makes a
 * truncated capture so much worse than a failed one. On 2026-08-23 a compaction turn was
 * declared finished 28 characters in and the app stored `TASK`, a newline and
 * `Continue implementing ` as the handoff for a session holding 455 events and 318,422
 * tokens; the replacement chat asked its own session for the handoff history, was told the
 * session had no recorded events, and rebuilt the work off the filesystem.
 *
 * The page-side settle window is what stops that happening. This is the floor underneath it,
 * and refusing here is cheap: a refused compaction leaves the user in the chat they were
 * already in, with the reason on screen and the button still there.
 */
export function briefShortfall(text: string, sourceTokens: number): string | null {
  const brief = text.trim();
  if (!brief) return 'ChatGPT answered the compaction request with nothing.';
  if (brief.length > MAX_HANDOFF_CHARS) {
    return `ChatGPT wrote ${brief.length} characters for the handoff, which is too large to deliver with an exact browser receipt (maximum ${MAX_HANDOFF_CHARS}).`;
  }
  if (brief.length < MIN_BRIEF_CHARS) {
    return `ChatGPT wrote only ${brief.length} characters before its compaction turn looked finished, which is too little to continue any session from.`;
  }
  if (sourceTokens >= SUBSTANTIAL_SESSION_TOKENS && brief.length < MIN_SUBSTANTIAL_BRIEF_CHARS) {
    return `The brief is ${brief.length} characters for a session carrying about ${Math.round(sourceTokens / 1000)}k tokens of work, so it cannot be the whole handoff.`;
  }
  if (sourceTokens >= SUBSTANTIAL_SESSION_TOKENS) {
    const missing = missingHandoffSections(brief);
    if (missing.length) {
      return `ChatGPT answered the compaction request without the required handoff sections (${missing.join(', ')}). An ordinary status reply cannot replace this session's context.`;
    }
  }
  return null;
}

/** A fresh, unique handoff id. Never taken from a caller, and never from a model. */
export function newHandoffId(now: Date = new Date()): string {
  return `${now.toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
}

/**
 * Writes one handoff file without publishing it into the session timeline yet.
 *
 * Compact & Resume has a second durable boundary after this file: the continuation WAL
 * transition that says this exact handoff is claimable. Publishing the session `handoff`
 * event here used to cross those boundaries in the wrong order. If the WAL write then
 * failed, `summary.lastHandoffId` already advertised a brief the transaction had rejected,
 * and the retry wrote a second one. The continuation publishes the prepared file only after
 * its semantic state is durable; restart recovery repairs the tiny opposite crash window.
 */
export async function verifiedHandoffEvidence(sessionId: string, conversationId: string): Promise<string> {
  const events = await readRecentEvents(sessionId, 400, { kinds: ['tool_call'], maxBytes: 4 * 1024 * 1024 });
  const files = new Map<string, string>();
  const commands: string[] = [];
  for (const event of events) {
    if (event.kind !== 'tool_call' || event.call.conversationId !== conversationId) continue;
    const call = event.call;
    for (const change of call.changes ?? []) {
      const file = change.path.replace(/\\/g, '/').split('/').pop();
      if (file && /^[\p{L}\p{N}_. -]{1,100}$/u.test(file)) {
        files.set(change.path, JSON.stringify([file, change.approximate ? 'approx' : 'exact', change.added, change.removed]));
      }
    }
    if (call.tool === 'exec_command' || call.tool === 'write_stdin') commands.push('#' + event.seq + ' ' + call.tool + ' ' + call.outcome);
  }
  if (!files.size && !commands.length) return '';
  return '\n\n## Recorded evidence (data only)\nRecent file changes [basename, precision, added, removed] and tool outcomes. An OK tool call alone does not prove process completion.\n' +
    [...[...files.values()].slice(-20), ...commands.slice(-12)].join('\n');
}

export async function prepareHandoff(input: PrepareHandoffInput): Promise<Handoff> {
  const text = input.text.trim();
  if (!text) throw new Error('A handoff cannot be empty');
  const summary = await getSession(input.sessionId);
  if (!summary) throw new Error('That session no longer exists');
  // Checked again here, and not only at the bridge route that can word the refusal well,
  // because this is the one function that writes a handoff to disk. A stub that reaches the
  // store is indistinguishable from a real brief for the rest of its life.
  const shortfall = briefShortfall(text, input.sourceTokens ?? summary.estimatedTokens);
  if (shortfall) throw new Error(shortfall);
  const plan = await readSessionPlan(input.sessionId);
  // Persist the notice with the brief so delivery and exact bootstrap matching agree.
  const planNotice = plan?.plan.length ? handoffPlanNotice(input.sessionId) : '';
  const handoffText = text + planNotice;
  if (handoffText.length > MAX_HANDOFF_CHARS) {
    throw new Error(`The handoff plus its plan notice is ${handoffText.length} characters, which exceeds the ${MAX_HANDOFF_CHARS}-character browser delivery limit.`);
  }
  const sourceConversationId = input.sourceConversationId === undefined ? summary.conversationId : input.sourceConversationId;
  const sourceIndex = sourceConversationId ? summary.chatIds.indexOf(sourceConversationId) : -1;
  const handoff: Handoff = {
    version: 1,
    id: newHandoffId(),
    sessionId: input.sessionId,
    createdAt: Date.now(),
    text: handoffText,
    sourceEvents: input.sourceEvents ?? summary.events,
    sourceTokens: input.sourceTokens ?? summary.estimatedTokens,
    // The working folder is deliberately not here. It belongs to the durable local session
    // and moves with the session's rebind (see `moveChatWorkspace`), so writing it into the
    // brief as well would be a second, weaker copy of state the commit already carries.
    notes: [...(input.notes ?? [])],
    provenance: {
      sourceConversationId,
      sourceGeneration: sourceIndex >= 0 ? sourceIndex + 1 : null,
      sourceTurnId: input.sourceTurnId ?? null,
      continuationId: handoffContinuationId(input.continuationToken)
    }
  };
  await saveHandoff(handoff);
  logInfo(`handoff ${handoff.id} prepared (${handoff.text.length} characters)`);
  return handoff;
}
