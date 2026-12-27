import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { initDurableStore, readDurableStrict, resetDurableForTests, writeDurableNow } from '../src/main/durable.js';
import { initSessionStore, resetSessionStoreForTests } from '../src/main/session/store.js';
import { archivePlan, cancelPlan, createPlan, listPlans, resetPlansForTests } from '../src/main/plans.js';
import { completeEvecronRun } from '../src/main/evecron-runner.js';
import type { FrozenScheduleWork } from '../src/shared/schedule.js';
import { readScheduleProjection } from '../src/main/schedule-projection.js';
import { createEveCronEntry, eveCronWorkPayloadHash, completeEveCronOccurrence, markEveCronOccurrenceRunning, materializeEveCronOccurrences, readScheduleState, resetScheduleForTests } from '../src/main/schedule.js';
import { bindEvecronExecution, resetEvecronExecutionForTests, recordEvecronExecutionEvent } from '../src/main/evecron-execution.js';
import { runScheduleMaintenanceOnce } from '../src/main/schedule-maintenance.js';
import { runMorningBrief, editMorningBrief, summarizeMorningBrief } from '../src/main/morning-brief.js';
import { listInputs, resetInputForTests } from '../src/main/session/input.js';

let dir: string;
const at = (date: string) => Date.parse(date);
const create = at('2026-03-26T14:00:00Z'), first = at('2026-03-27T09:00:00Z');
const zone = 'Europe/Stockholm';
const legacy = () => writeDurableNow('schedule', { version: 1, defaultTimeZone: zone, entries: [], occurrences: [] });
const plan = () => createPlan({ title: 'Bell repair', items: [{ text: 'Replace the yoke', status: 'todo' }] });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'eve-morning-brief-'));
  resetScheduleForTests(); resetDurableForTests(); resetPlansForTests(); resetEvecronExecutionForTests(); resetInputForTests();
  initDurableStore(dir); initSessionStore(dir);
});
afterEach(async () => {
  vi.restoreAllMocks(); resetSessionStoreForTests(); resetDurableForTests(); resetInputForTests();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

it('shows 08:00 without creating pristine config or schedule and never launches a chat for a brief', async () => {
  expect((await readScheduleProjection({ now: first })).morningBrief).toEqual({ time: '08:00', state: 'enabled', revision: 0, history: [] });
  expect(await runMorningBrief(first)).toBe(false);
  expect(await readDurableStrict('schedule')).toBeNull();
  await expect(fs.stat(path.join(dir, 'config.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await listInputs()).toEqual([]);
});

it('keeps entered schedules, ignores claimed work without completion proof, and lists real open plans', async () => {
  await legacy(); const p = await plan();
  const executable = { target: { kind: 'installation-agent' as const }, text: 'private raw instructions', automation: 'off' as const };
  const work: FrozenScheduleWork = { ...executable, authority: { kind: 'ui-user', changeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', authorizedAt: create,
    payloadHash: eveCronWorkPayloadHash(executable) }, provenance: { planId: p.id } };
  const entry = await createEveCronEntry({ title: 'Check winch', state: 'enabled', work, exceptions: [],
    durationMinutes: 5, trigger: { kind: 'once', localDate: '2026-03-27', localTime: '07:00', timeZone: zone } }, create);
  const unboundEntry = await createEveCronEntry({ title: 'Unverified', state: 'enabled', work: { ...work, provenance: undefined }, exceptions: [],
    durationMinutes: 5, trigger: { kind: 'once', localDate: '2026-03-27', localTime: '07:01', timeZone: zone } }, create);
  const occurrences = await materializeEveCronOccurrences(create, first, create);
  const o = occurrences.find(row => row.entryId === entry.id)!;
  const unbound = occurrences.find(row => row.entryId === unboundEntry.id)!;
  const ids = { sessionId: 'schedule-session', conversationId: 'schedule-conversation' };
  const running = await markEveCronOccurrenceRunning(o!.id, o!.inputId, { ...ids, messageId: 'message-1', acceptedAt: first-200 });
  const e = await bindEvecronExecution(running);
  const period = { from: create, through: first, zone, date: '2026-03-27' };
  const l = await listPlans();
  const evidence = { kind: 'verified-result' as const, evidenceRef: 'tool:winch-proof' };
  const wait = await recordEvecronExecutionEvent(running.id, { kind: 'needs_user', binding: e.binding, eventId: 'needs-winch', at: first-180,
    requestRef: 'request:winch', need: 'information', summary: 'Waiting for information' });
  const waiting = summarizeMorningBrief(period, [running], [wait.state], l);
  expect(waiting.completed.total).toBe(0);
  expect(waiting.reported.total).toBe(0);
  expect(waiting.plans.rows[0]).toMatchObject({ status: 'waiting', next: 'Replace the yoke' });
  const wrongOwner = { ...e, status: 'needs_user' as const, planId: p.id, binding: { ...e.binding, inputId: p.id } };
  expect(summarizeMorningBrief(period,[running],[wrongOwner],l).plans.rows[0]?.status).toBe('pending');
  expect(summarizeMorningBrief(period,[{...running,work:{...running.work,provenance:undefined}}],[wait.state],l).plans.rows[0]?.status).toBe('pending');
  await recordEvecronExecutionEvent(running.id,{kind:'start',binding:e.binding,eventId:'resume-winch',at:first-120,
    evidence:{kind:'local-handler-entered',operationId:'winch-resumed',enteredAt:first-120,lane:'local-handler'}});
  const done = await completeEvecronRun(running.id,{requestId:'verify-winch',completedAt:first-100,evidence});
  expect(summarizeMorningBrief(period,[done.occurrence],[wait.state],l).plans.rows[0]?.status).toBe('pending');
  expect(summarizeMorningBrief(period,[done.occurrence],[],l).completed.total).toBe(0);
  expect(summarizeMorningBrief(period,[done.occurrence],[{...done.execution,verifiedCompletion:null}],l).completed.total).toBe(0);
  expect(summarizeMorningBrief(period,[done.occurrence],[{...done.execution,binding:{...done.execution.binding,entryId:p.id}}],l).completed.total).toBe(0);
  expect(summarizeMorningBrief(period,[done.occurrence],[{...done.execution,completionProof:{core:{...done.occurrence.completion!,requestId:'wrong-proof'},task:evidence}}],l).completed.total).toBe(0);
  await markEveCronOccurrenceRunning(unbound.id, unbound.inputId, {...ids,messageId:'message-2',acceptedAt:first-200});
  await completeEveCronOccurrence(unbound.id, { ...ids, key: unbound.receiptKey, requestId: 'core-only', completedAt: first-99, result: 'done' });
  const tick = await runScheduleMaintenanceOnce({ now: () => first });
  expect(tick.morningBriefCreated).toBe(true);
  expect(tick.admitted).toEqual([]);
  const s = await readScheduleState();
  expect(s.entries.map(x=>x.id)).toEqual([entry.id,unboundEntry.id]);
  expect(s.morningBrief!.history[0]).toMatchObject({ completed: { total: 1, rows: [{ id: o!.id, evidenceId: 'verify-winch' }] }, plans: { total: 1, rows: [{id:p.id, revision:1, status:'pending'}] } });
  expect(JSON.stringify(s.morningBrief)).not.toContain('private raw instructions');
  expect(await listInputs()).toEqual([]);
});

it('handles concurrent wakes, process restart, and same-day catch-up without replaying missed days', async () => {
  await legacy(); await plan();
  expect((await Promise.all([runMorningBrief(first),runMorningBrief(first)])).sort()).toEqual([false,true]);
  resetScheduleForTests();
  expect(await runMorningBrief(first+5000)).toBe(false);
  expect(await runMorningBrief(at('2026-04-04T20:00Z'))).toBe(true);
  const history = (await readScheduleState()).morningBrief!.history;
  expect(history.map(x=>x.date)).toEqual(['2026-03-27','2026-04-04']); expect(history[1]?.from).toBe(first);
});

it('does not count unacknowledged, duplicate or older worker reports as completed tasks',async()=>{
  await legacy(); await plan();
  const library = await listPlans(), p = library.live[0]!;
  const period = {from:create,through:first,zone,date:'2026-03-27'};
  const w = {...p,worker:{ id:'worker-1',reportedToPrime:true,reportMessageId:'report-1' }};
  const delivered = {id:'session-12345',title:'A chat',lastTurnOutcome:'completed' as const,lastTurnEndAt:first-5,deliveredAgentMessages:[{messageId:'report-1',deliveredAt:first-1}]};
  const r = summarizeMorningBrief(period,[],[],{live:[w,w],done:[]},[delivered]);
  expect(r.chats.total).toBe(1); expect(r.completed.total).toBe(0);
  expect(r.reported.total).toBe(1); expect(r.reported.rows[0]?.evidenceId).toBe('report-1');
  expect(summarizeMorningBrief(period,[],[],{live:[w],done:[]},[{...delivered,lastTurnOutcome:'failed',deliveredAgentMessages:[]}])).toMatchObject({chats:{total:0},reported:{total:0}});
  expect(summarizeMorningBrief({...period,from:first},[],[],{live:[w],done:[]},[delivered]).reported.total).toBe(0);
});

it('preserves pause, remove and changed time; stale edits fail; empty evidence stays zero',async()=>{
  await legacy();
  await editMorningBrief({state:'paused',time:'10:00',expectedRevision:0});
  expect(await runMorningBrief(first+86400000)).toBe(false);
  await editMorningBrief({state:'removed',time:'10:00',expectedRevision:1});
  resetScheduleForTests(); expect(await runMorningBrief(first+2*86400000)).toBe(false);
  expect((await readScheduleProjection({now:first})).morningBrief).toMatchObject({state:'removed',history:[]});
  expect(await editMorningBrief({state:'enabled',time:'08:00',expectedRevision:0})).toBe('conflict');
  expect((await readScheduleState()).morningBrief).toMatchObject({state:'removed',revision:2});
  await editMorningBrief({state:'enabled',time:'10:00',expectedRevision:2});
  expect(await runMorningBrief(first-60000)).toBe(false);
  expect(await runMorningBrief(first)).toBe(true);
  expect((await readScheduleState()).morningBrief!.history[0]).toMatchObject({completed:{total:0},reported:{total:0},failed:{total:0},plans:{total:0}});
});

it('includes archived completed checklists without equating them with verified executions',async()=>{
  await legacy();
  vi.spyOn(Date,'now').mockReturnValue(create-3600000);
  const old=await createPlan({title:'Previous morning',items:[{text:'Completed before window',status:'done'}]});
  await archivePlan(old.id);
  vi.spyOn(Date,'now').mockReturnValue(first-20000);
  const done=await createPlan({title:'Replaced winch',items:[{text:'Tightened bolts',status:'done'}]});
  const archived=await archivePlan(done.id);
  const cancelled=await createPlan({title:'Cancelled goal',items:[{text:'Never needed',status:'done'}]});
  await cancelPlan(cancelled.id); await plan();
  const result=summarizeMorningBrief({from:create,through:first,zone,date:'2026-03-27'},[],[],await listPlans());
  expect(result.completed.total).toBe(0);
  expect(result.archivedPlans).toEqual({total:1,rows:[expect.objectContaining({id:done.id,title:'Replaced winch',status:'done',at:archived.archivedAt,revision:1})]});
});

it('uses the first valid minute in the DST gap and does not repeat either fold',async()=>{
  await legacy();
  await editMorningBrief({state:'enabled',time:'02:30',expectedRevision:0});
  for (const [t,expected] of [
    ['2026-03-29T00:59Z',false],['2026-03-29T01:00Z',true],['2026-03-29T01:30Z',false],
    ['2026-10-25T00:29Z',false],['2026-10-25T00:30Z',true],['2026-10-25T01:30Z',false]
  ] as const) expect(await runMorningBrief(at(t))).toBe(expected);
});
