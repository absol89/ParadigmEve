import { afterEach, describe, expect, it, vi } from 'vitest';
import { request as httpRequest } from 'node:http';
import { randomUUID } from 'node:crypto';
import {createEchoPrimeHandoff} from '../src/main/echo-prime-handoff.js';
import sharp from 'sharp';
import { createEchoPlanner, EchoPlannerError, echoPlannerImage, parseEchoPlannerAnswer, type EchoPlannerPrompt, type EchoPlannerRoute, type EchoPlannerSession } from '../src/main/echo-planner.js';

const sessions: EchoPlannerSession[] = [];
afterEach(() => { for (const session of sessions.splice(0)) session.close(); });

const PLAN = '```json\n{"lines":["open \\"Notepad\\"","type \\"hi\\""],"end":"done","text":"Done."}\n```';
const jpeg = (): Promise<Buffer> => sharp({ create: { width: 64, height: 40, channels: 3, background: '#336699' } }).jpeg().toBuffer();

async function planner(ask: (prompt: EchoPlannerPrompt, signal: AbortSignal) => Promise<string>, options: Partial<EchoPlannerRoute> = {}) {
  const log = vi.fn((_line: string) => {});
  const service = createEchoPlanner({ log, route: async () => ({ provider: 'test', label: 'Test', images: true, timeoutMs: 5000, ask, ...options }) });
  const session = await service.open();
  sessions.push(session);
  const post = async (body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) => {
    const response = await fetch(session.url, { method: 'POST', signal,
      headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  return { service, session, post, log };
}
const plan = { kind: 'plan', system: 'Plan.', text: 'Request: open Notepad', images: [] as string[] };

describe('Echo planner endpoint', () => {
  it('authenticated draft endpoint proposes only a final transcript; no planner work or send authority',async()=>{
    const route=vi.fn(), notify=vi.fn(),reserve=vi.fn(async()=>true);
    const owner={sessionId:'session-x',conversationId:'prime-chat',target:'Prime',providerStamp:'chatgpt',consentStamp:'on'};
    const handoff=createEchoPrimeHandoff({owner:async()=>owner,notify,reserve});
    const service=createEchoPlanner({route,bindDraft:handoff.bind}), session=await service.open();
    sessions.push(session);
    const send=(body:unknown,headers:Record<string,string>={})=>fetch(session.draftUrl!,{method:'POST',
      headers:{authorization:'Bearer '+session.token,'content-type':'application/json',...headers},body:JSON.stringify(body)});
    const proposal={kind:'final-user-transcript',text:'My actual instruction',inputId:randomUUID()};
    expect((await send(proposal,{authorization:'Bearer wrong'})).status).toBe(401);
    expect((await send(proposal,{origin:'https://example.test'})).status).toBe(403);
    for(const bad of [{...proposal,kind:'partial'},{...proposal,images:['forbidden']},{kind:'interpret',do:'approve'}])
      expect((await send(bad)).status).toBe(409);
    const response=await send(proposal);
    expect(response.status).toBe(202);expect(await response.json()).toEqual({status:'pending_human_review'});
    expect(await handoff.peek('session-x')).toMatchObject({text:proposal.text,inputId:proposal.inputId,conversationId:'prime-chat'});
    expect(await handoff.peek('foreign-session')).toBeNull();expect(route).not.toHaveBeenCalled();expect(reserve).not.toHaveBeenCalled();
    session.close();expect(await handoff.peek('session-x')).toBeNull();
  });
  it.each(['swift', '', 'JSON', 'c++'])('accepts one block labelled "%s", and still only checked JSON', label => {
    expect(parseEchoPlannerAnswer('plan', PLAN.replace('json', label))).toMatchObject({ ok: true, value: { end: 'done' } });
    expect(parseEchoPlannerAnswer('plan', '```' + label + '\nlet x = 1\n```').ok).toBe(false);
  });

  it('listens only on loopback and answers with the checked plan', async () => {
    const ask = vi.fn(async (_prompt: EchoPlannerPrompt) => PLAN);
    const { session, post, log } = await planner(ask);
    expect(session.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\/echo\/plan$/);
    const image = await jpeg();
    const reply = await post({ ...plan, images: [image.toString('base64')] });
    expect(reply).toMatchObject({ status: 200, body: { label: 'Test', mode: 'image', images: true,
      result: { lines: ['open "Notepad"', 'type "hi"'], end: 'done', text: 'Done.' } } });
    expect(ask.mock.calls[0]![0].images[0]!.equals(image)).toBe(true);
    expect(log.mock.calls.join('\n')).toMatch(/plan by Test mode=image attempts=1 ms=\d+/);
    expect(log.mock.calls.join('\n')).not.toContain('Notepad');
  });

  it('passes a long request with earlier requests on whole, and logs none of it', async () => {
    const ask = vi.fn(async (_prompt: EchoPlannerPrompt) => ask.mock.calls.length === 1 ? 'SECRET WORDS, not JSON' : PLAN);
    const { post, log } = await planner(ask);
    const text = `Earlier requests: open SECRET LETTER\n${'x'.repeat(59_900)}\nRequest: write this END`;
    const system = 's'.repeat(40_000);
    expect((await post({ ...plan, system, text })).status).toBe(200);
    expect(ask.mock.calls[0]![0].text).toBe(text);
    expect(ask.mock.calls[0]![0].system.startsWith(system)).toBe(true);
    expect(ask.mock.calls[1]![0].text.startsWith(text)).toBe(true);
    expect((await post({ ...plan, text: 'SECRET'.repeat(10_001) })).status).toBe(400);
    expect(log.mock.calls.join('\n')).not.toMatch(/SECRET|LETTER|write this/);
  });

  it('says once that the last session has closed', async () => {
    const ended = vi.fn();
    const service = createEchoPlanner({ ended, route: async () => ({ provider: 'test', label: 'Test', images: true, timeoutMs: 5000, ask: async () => PLAN }) });
    const [first, second] = [await service.open(), await service.open()];
    first.close();
    expect(ended).not.toHaveBeenCalled();
    second.close();
    second.close();
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('refuses a wrong token, another host name and web pages', async () => {
    const ask = vi.fn(async () => PLAN);
    const { session, post } = await planner(ask);
    expect((await post(plan, { authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await post(plan, { authorization: '' })).status).toBe(401);
    expect((await post(plan, { origin: 'https://example.com' })).status).toBe(403);
    const { port, pathname } = new URL(session.url);
    const status = await new Promise<number>((resolve, reject) => {
      httpRequest({ host: '127.0.0.1', port, path: pathname, method: 'POST',
        headers: { host: `localhost:${port}`, authorization: `Bearer ${session.token}`, 'content-type': 'application/json' } },
      response => { response.resume(); resolve(response.statusCode!); }).once('error', reject).end('{}');
    });
    expect(status).toBe(403);
    expect(ask).not.toHaveBeenCalled();
  });

  it('gives each start its own token and ends only that one', async () => {
    const { service, session, post } = await planner(async () => PLAN);
    const second = await service.open();
    sessions.push(second);
    expect(second.token).not.toBe(session.token);
    second.close();
    expect((await post(plan, { authorization: `Bearer ${second.token}` })).status).toBe(401);
    expect((await post(plan)).status).toBe(200);
    session.close();
    await expect(post(plan)).rejects.toThrow();
  });

  it('refuses requests outside the format', async () => {
    const ask = vi.fn(async () => PLAN);
    const { post } = await planner(ask);
    for (const body of [{ ...plan, extra: 1 }, { ...plan, kind: 'run' }, { ...plan, text: '' }, { ...plan, text: 'x'.repeat(60_001) }, { ...plan, images: ['aGVsbG8='] }]) {
      expect(await post(body)).toMatchObject({ status: 400, body: { error: 'bad_request' } });
    }
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks for a text description when the provider cannot see', async () => {
    const ask = vi.fn(async () => PLAN);
    const { post } = await planner(ask, { images: false });
    expect(await post({ ...plan, images: [(await jpeg()).toString('base64')] })).toMatchObject({ status: 409, body: { error: 'text_mode_required' } });
    expect(ask).not.toHaveBeenCalled();
    expect(await post(plan)).toMatchObject({ status: 200, body: { mode: 'text', images: false } });
  });

  it('asks once more after a malformed answer and then stops', async () => {
    const repaired = vi.fn(async (_prompt: EchoPlannerPrompt) => PLAN).mockResolvedValueOnce('open "Notepad"');
    expect((await (await planner(repaired)).post(plan)).status).toBe(200);
    expect(repaired.mock.calls[1]![0].text).toContain('rejected because it was not one JSON object');
    const broken = vi.fn(async () => '{"lines":["run cmd"],"end":null,"text":""}');
    expect(await (await planner(broken)).post(plan)).toMatchObject({ status: 502, body: { error: 'invalid_answer' } });
    expect(broken).toHaveBeenCalledTimes(2);
  });

  it('uses one deadline for both tries', async () => {
    const ask = vi.fn(() => new Promise<string>(() => {})).mockResolvedValueOnce('nope');
    const { post } = await planner(ask, { timeoutMs: 150 });
    expect(await post(plan)).toMatchObject({ status: 504, body: { error: 'timeout' } });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('cancels the provider when Echo stops waiting', async () => {
    let cancelled = false;
    let begin = (): void => {};
    const started = new Promise<void>(resolve => { begin = resolve; });
    const { post } = await planner((_prompt, signal) => new Promise<string>((_resolve, reject) => {
      signal.addEventListener('abort', () => { cancelled = true; reject(signal.reason); });
      begin();
    }));
    const stop = new AbortController();
    const reply = post(plan, {}, stop.signal).catch(() => 'stopped');
    await started;
    stop.abort();
    expect(await reply).toBe('stopped');
    await vi.waitFor(() => expect(cancelled).toBe(true));
  });

  it('passes on a clear reason but not an unexpected error', async () => {
    const limited = await planner(async () => { throw new EchoPlannerError(502, 'provider_failed', 'You have reached your limit.'); });
    expect(await limited.post(plan)).toMatchObject({ status: 502, body: { message: 'You have reached your limit.' } });
    const crashed = await planner(async () => { throw new Error('secret path'); });
    expect(JSON.stringify((await crashed.post(plan)).body)).not.toContain('secret path');
  });
});

describe('Echo planner answers', () => {
  const plans = (value: unknown) => parseEchoPlannerAnswer('plan', JSON.stringify(value)).ok;
  it('accepts only known commands on single lines', () => {
    expect(plans({ lines: ['click @"Save"'], end: null, text: '' })).toBe(true);
    expect(plans({ lines: [], end: 'wait', text: '' })).toBe(true);
    for (const value of [
      { lines: ['done "ok"'], end: null, text: '' }, { lines: ['press enter\ntype "x"'], end: null, text: '' },
      { lines: [], end: null, text: '' }, { lines: [], end: 'ask', text: '' }, { lines: ['press enter'], end: null },
      { lines: ['press enter'], end: null, text: '', note: 'x' }, { lines: Array(41).fill('press enter'), end: null, text: '' }
    ]) expect(plans(value)).toBe(false);
  });
  const line = (value: string) => plans({ lines: [value], end: null, text: '' });
  it('accepts the file, script, menu, reading and note commands in their exact form', () => {
    for (const value of ['file.mkdir "Desktop\\\\A"', 'file.write "Desktop\\\\a.txt" "hi"', 'file.copy "a" "b"', 'file.move "a" "b"', 'file.rename "a" "b"',
      'file.list "Desktop"', 'blender.run "new" "a.blend" "import bpy"', 'photoshop.run "undo()"', 'aftereffects.run "new" "a.aep" "x"',
      'premiere.timeline "a.xml" "b.mp4 | 2 | 10"', 'menu "File > Save"', 'read', 'read "weight | price"', 'remember "a: 1"', 'plan "a | b"', 'check 2',
      'python.run "print(1)"', 'web.read "https://example.org" "price"', 'file.read "a.pdf"', 'file.find "a"', 'file.zip "a.zip" "b"', 'file.undo', 'pc.info',
      'paste "a\\tb"', 'fill "Name" "Ana"', 'fill each "Save" "Name" "Ana"', 'screen.draw "cat" "<path/>"', 'select "a" to "b"', 'next click @"Reply"',
      'click @"+" until "3"', 'wait for "Save As" 10', 'wait gone "Loading"', 'read each "A" "B"', 'media pause', 'sound 30']) {
      expect(line(value), value).toBe(true);
    }
    for (const value of ['file.delete "a"', 'file.run "a"', 'file "a"', 'FILE.MOVE "a" "b"', ' file.move "a" "b"', 'file.move', 'file.moves "a"', 'word.run "x"',
      'blender.run', 'photoshop.runs "x"', 'premiere.export "a"', 'powershell "x"', 'readfile "a"', 'read secrets', 'read "a" file.move "b" "c"',
      'menu File', 'menu "a" press enter', 'check all', 'check 1; press enter', 'plan a', 'remember', 'wait', 'python.exec "x"', 'web.post "a"', 'pc.info now', 'media eject', 'next press enter', 'shell.run "x"']) {
      expect(line(value), value).toBe(false);
    }
  });
  it('gives only commands with content the longer limit', () => {
    const code = (length: number) => `blender.run "new" "a.blend" "${'x'.repeat(length)}"`;
    expect(line(code(12_000))).toBe(true);
    expect(line(code(14_000))).toBe(false);
    for (const start of ['type', 'open', 'file.move', 'remember', 'menu']) expect(line(`${start} "${'x'.repeat(2000)}"`), start).toBe(false);
  });
  it('keeps the code of a script on one line, so no second command can hide in it', () => {
    const answer = parseEchoPlannerAnswer('plan', JSON.stringify({ lines: ['photoshop.run "undo();\r\nfile.move"\npress enter'], end: null, text: '' }));
    expect(answer).toMatchObject({ ok: true, value: { lines: ['photoshop.run "undo();\\nfile.move"\\npress enter'] } });
    expect(line('file.move "a" "b"\npress enter')).toBe(false);
  });
  it('checks the other kinds and refuses text around the JSON', () => {
    expect(parseEchoPlannerAnswer('interpret', '{"do":"approve","goal":"","add":"","say":""}').ok).toBe(true);
    expect(parseEchoPlannerAnswer('interpret', '{"do":"add","goal":"","add":"in blue","say":"","fits":true}')).toMatchObject({ ok: true, value: { fits: true } });
    expect(parseEchoPlannerAnswer('interpret', '{"do":"add","goal":"","add":"in blue","say":"","fits":"yes"}').ok).toBe(false);
    expect(parseEchoPlannerAnswer('interpret', '{"do":"approve"}').ok).toBe(false);
    expect(parseEchoPlannerAnswer('check', '{"probability":1.2}').ok).toBe(false);
    expect(parseEchoPlannerAnswer('answer', 'Sure: {"answer":"4"}').ok).toBe(false);
  });
  it('sends screenshots within the browser limits', async () => {
    const large = await sharp({ create: { width: 2560, height: 1440, channels: 3, background: '#fff', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).jpeg().toBuffer();
    const url = await echoPlannerImage(large, 'webp');
    expect(url.length).toBeLessThanOrEqual(512_000);
    expect((await sharp(Buffer.from(url.split(',')[1]!, 'base64')).metadata()).width).toBe(1280);
  });
});
