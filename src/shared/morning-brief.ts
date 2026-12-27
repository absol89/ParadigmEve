import { z } from 'zod';

const at = z.number().int().nonnegative();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);
const state = z.enum(['enabled', 'paused', 'removed']);
const row = z.object({
  id: z.string().min(1).max(256), title: z.string().max(160),
  status: z.enum(['done', 'reported', 'failed', 'waiting', 'active', 'pending', 'ready']),
  sessionId: z.string().min(1).max(160).optional(),
  evidenceId: z.string().min(1).max(256).optional(), at: at.optional(),
  revision: z.number().int().positive().optional(), next: z.string().max(200).optional(),
  owner: z.string().max(120).optional()
}).strict();
const group = z.object({ total: z.number().int().nonnegative(), rows: z.array(row).max(24) }).strict();
export const morningBriefSnapshotSchema = z.object({
  date, zone: z.string().max(120), from: at, through: at, chats: group, completed: group, reported: group, failed: group, archivedPlans: group, plans: group
}).strict();
export const morningBriefStateSchema = z.object({
  state, time, revision: at, history: z.array(morningBriefSnapshotSchema).max(14)
}).strict();
export const morningBriefEditSchema = z.object({ state, time, expectedRevision: at }).strict();
export type MorningBriefEditResult = 'changed' | 'unchanged' | 'conflict';
export type MorningBriefEdit = z.infer<typeof morningBriefEditSchema>;
export type MorningBriefState = z.infer<typeof morningBriefStateSchema>;
export type MorningBriefSnapshot = z.infer<typeof morningBriefSnapshotSchema>;
export type BriefRow = z.infer<typeof row>;
export function defaultMorningBrief(): MorningBriefState {
  return { state: 'enabled', time: '08:00', revision: 0, history: [] };
}
