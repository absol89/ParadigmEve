import { isDeepStrictEqual } from 'node:util';
import { defaultMorningBrief, morningBriefEditSchema, type BriefRow, type MorningBriefEditResult, type MorningBriefSnapshot, type MorningBriefState } from '../shared/morning-brief.js';
import { addLocalDays, localDateAt, resolveZonedLocalTime, type EveCronOccurrence } from '../shared/schedule.js';
import type { SessionSummary } from '../shared/session.js';
import type { PlanLibrary } from '../shared/plans.js';
import { evecronExecutionBindingFromOccurrence, type EvecronExecutionState } from '../shared/evecron-execution.js';
import { changeLocalMorningBrief, readScheduleState } from './schedule.js';
import { readUserSchedule } from './user-schedule-store.js';
import { listPlans } from './plans.js';
import { listEvecronExecutions } from './evecron-execution.js';
import { indexedSessions } from './session/store.js';

export async function editMorningBrief(raw: unknown): Promise<MorningBriefEditResult> {
  const request = morningBriefEditSchema.parse(raw);
  let conflict = false;
  const changed = await changeLocalMorningBrief(saved => {
    const current = saved ?? defaultMorningBrief();
    if (request.expectedRevision !== current.revision) { conflict = true; return saved; }
    if (request.time === current.time && request.state === current.state) return saved;
    return { ...current, state: request.state, time: request.time, revision: current.revision + 1 };
  });
  return conflict ? 'conflict' : changed ? 'changed' : 'unchanged';
}

function due(current: MorningBriefState, now: number, zone: string) {
  const date = localDateAt(now, zone);
  const latest = current.history.at(-1);
  if (current.state !== 'enabled' || (latest && (latest.date >= date || latest.through >= now))) return null;
  if (resolveZonedLocalTime(date, current.time, zone).dueAt > now) return null;
  const from = latest?.through ?? resolveZonedLocalTime(addLocalDays(date, -1), current.time, zone).dueAt;
  return { date, zone, from, through: now };
}

function group(rows: BriefRow[]) {
  return { total: rows.length, rows: rows.slice(0, 24) };
}
export function summarizeMorningBrief(
  period: Pick<MorningBriefSnapshot, 'from' | 'through' | 'date' | 'zone'>,
  occurrences: EveCronOccurrence[], executions: EvecronExecutionState[], library: PlanLibrary,
  sessions: Pick<SessionSummary, 'id' | 'title' | 'lastTurnEndAt' | 'lastTurnOutcome' | 'deliveredAgentMessages'>[] = []
): MorningBriefSnapshot {
  const recent = (at?: number | null): at is number => at != null && at > period.from && at <= period.through;
  const completed: BriefRow[] = [], reported: BriefRow[] = [], failed: BriefRow[] = [], plans: BriefRow[] = [], archivedPlans: BriefRow[] = [];
  const chats: BriefRow[] = [];
  const delivered = new Map<string, number>();
  for (const s of sessions) {
    for (const ack of s.deliveredAgentMessages ?? []) delivered.set(ack.messageId, Math.max(delivered.get(ack.messageId) ?? 0, ack.deliveredAt));
    if (s.lastTurnOutcome === 'completed' && recent(s.lastTurnEndAt)) {
      chats.push({ id: s.id, title: s.title.slice(0,160), sessionId: s.id, at: s.lastTurnEndAt, status: 'done' });
    }
  }
  const seenReports = new Set<string>();
  const waiting = new Set<string>();
  const byOccurrence = new Map(executions.map(e => [e.binding.occurrenceId, e]));
  for (const o of occurrences) {
    const e = byOccurrence.get(o.id);
    const bound = e && isDeepStrictEqual(e.binding, evecronExecutionBindingFromOccurrence(o));
    if (bound && (o.state === 'running' || o.state === 'scheduled') && e.status === 'needs_user' &&
        e.planId && e.planId === o.work.provenance?.planId) waiting.add(e.planId);
    const c = o.completion, d = o.delivery;
    const matched = c && d && c.key === o.receiptKey && c.sessionId === d.sessionId && c.conversationId === d.conversationId;
    if (o.state === 'done' && matched && c.result === 'done' && recent(c.completedAt) &&
        bound && e.status === 'done' && e.completedAt === c.completedAt && e.verifiedCompletion &&
        e.completionProof && isDeepStrictEqual(e.completionProof.core, c) &&
        isDeepStrictEqual(e.completionProof.task, e.verifiedCompletion)) {
      completed.push({ id: o.id, title: o.entryTitle, status: 'done', at: c.completedAt, sessionId: c.sessionId, evidenceId: c.requestId });
    }
    const at = o.failure?.failedAt ?? (matched && c.result === 'failed' ? c.completedAt : undefined);
    if (o.state === 'failed' && recent(at)) failed.push({ id: o.id, title: o.entryTitle, status: 'failed', at, sessionId: d?.sessionId });
  }
  for (const p of [...library.live, ...library.done]) {
    const w = p.worker;
    const deliveredAt = w?.reportMessageId ? delivered.get(w.reportMessageId) : undefined;
    if (w?.reportedToPrime && w.reportMessageId && !seenReports.has(w.reportMessageId) && recent(deliveredAt)) {
      seenReports.add(w.reportMessageId);
      reported.push({ id: p.id, title: p.title, status: 'reported', at: deliveredAt, evidenceId: w.reportMessageId, owner: w.id, sessionId: p.provenance?.sessionId });
    }
  }
  for (const p of library.done) {
    if (p.cancelledAt === undefined && recent(p.archivedAt) && p.items.every(item => item.status === 'done')) {
      archivedPlans.push({ id: p.id, title: p.title, revision: p.revision ?? 1, status: 'done',
        at: p.archivedAt, sessionId: p.provenance?.sessionId });
    }
  }
  for (const p of library.live) {
    const item = p.items.find(s => s.id === p.currentItemId) ?? p.items.find(s => s.id === p.nextItemId) ?? p.items.find(s => s.status !== 'done');
    plans.push({ id: p.id, title: p.title, revision: p.revision ?? 1, status: waiting.has(p.id) ? 'waiting' : p.readyToArchive ? 'ready' : p.currentItemId ? 'active' : 'pending',
      owner: item?.claim?.by ?? p.worker?.id, sessionId: p.provenance?.sessionId, next: item?.text.slice(0, 200) });
  }
  const rank = { waiting: 0, active: 1, pending: 2, ready: 3, done: 4, reported: 5, failed: 6 };
  const timeOrder = (a: BriefRow, b: BriefRow) => (b.at ?? 0) - (a.at ?? 0) || a.id.localeCompare(b.id);
  return { ...period, chats: group(chats.sort(timeOrder)), completed: group(completed.sort(timeOrder)), reported: group(reported.sort(timeOrder)), failed: group(failed.sort(timeOrder)), archivedPlans: group(archivedPlans.sort(timeOrder)), plans: group(plans.sort((a,b) => rank[a.status] - rank[b.status])) };
}

export async function runMorningBrief(now: number): Promise<boolean> {
  const [core, schedule] = await Promise.all([readScheduleState(), readUserSchedule()]);
  const zone = schedule?.baseline.timeZone ?? core.defaultTimeZone;
  const expected = core.morningBrief ?? defaultMorningBrief();
  const period = due(expected, now, zone);
  if (!period) return false;
  const [plans, executions, sessions] = await Promise.all([listPlans(), listEvecronExecutions(), indexedSessions()]);
  if (!core.morningBrief && !schedule && !core.entries.length && !plans.live.length && !plans.done.length &&
      !sessions.some(s => s.userMessages > 0)) return false;
  const snapshot = summarizeMorningBrief(period, core.occurrences, executions, plans, sessions);
  return changeLocalMorningBrief(saved => {
    const current = saved ?? defaultMorningBrief();
    if (current.revision !== expected.revision || !due(current, now, zone)) return saved;
    return { ...current, history: [...current.history.slice(-13), snapshot] };
  });
}
