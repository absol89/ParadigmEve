import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { z } from 'zod';

const ROUTE = '/v1/echo/plan';
const DRAFT_ROUTE = '/v1/echo/prime-draft';
const MAX_BODY_BYTES = 6 * 1024 * 1024;
const MAX_IMAGE_CHARS = 2_600_000;
const MAX_IN_FLIGHT = 3;
const MAX_LINE_CHARS = 2000;
const MAX_CONTENT_LINE_CHARS = 14_000;
const MAX_LINES = 40;
const INPUT_LINE = /^(?:open|type|press|click|double|drag|scroll|move|select|note\.show|note\.update|note\.hide|echo\.update)(?:\s|$)/;
const STEP_LINE = /^(?:next click @"|wait (?:for|gone) "|media (?:pause|play|next|back) *$|sound (?:\d{1,3}|up|down|mute|unmute) *$|pc\.info *$|file\.undo *$)/;
const NOTE_LINE = /^(?:read(?: +"(?:[^"\\]|\\.)+")?|read each(?: +"(?:[^"\\]|\\.)+")+|check \d{1,2}|(?:menu|remember|plan) +"(?:[^"\\]|\\.)+") *$/;
const FILE_LINE = /^(?:web\.read|file\.(?:mkdir|copy|move|rename|list|read|find|zip|unzip)) +"/;
const CONTENT_LINE = /^(?:file\.write|premiere\.timeline|paste|fill(?: each)?|screen\.draw|(?:blender|photoshop|aftereffects|python)\.run) +"/;

const oneLine = (max: number) => z.string().max(max).refine(value => !/[\r\n\0]/.test(value), 'must be a single line');
const planLine = z.string()
  .transform(value => CONTENT_LINE.test(value) ? value.trimEnd().replace(/\r\n?|\n/g, '\\n') : value)
  .pipe(oneLine(MAX_CONTENT_LINE_CHARS)
    .refine(value => [INPUT_LINE, STEP_LINE, NOTE_LINE, FILE_LINE, CONTENT_LINE].some(line => line.test(value)), 'must be an allowed command in its exact form')
    .refine(value => value.length <= MAX_LINE_CHARS || CONTENT_LINE.test(value), `must be at most ${MAX_LINE_CHARS} characters`));

const answers = {
  plan: z.object({
    lines: z.array(planLine).max(MAX_LINES),
    end: z.enum(['done', 'fail', 'ask', 'wait']).nullable(),
    text: oneLine(1000)
  }).strict().superRefine((value, context) => {
    if (!value.lines.length && value.end === null) context.addIssue({ code: 'custom', message: 'lines and end cannot both be empty' });
    if (value.end !== null && value.end !== 'wait' && !value.text.trim()) context.addIssue({ code: 'custom', message: 'text is required with this end' });
  }),
  interpret: z.object({
    do: z.enum(['continue', 'stop', 'new', 'add', 'approve', 'deny', 'answer', 'reply']),
    goal: z.string().max(4000), add: z.string().max(2000), say: z.string().max(400), fits: z.boolean().optional()
  }).strict(),
  answer: z.object({ answer: z.string().trim().min(1).max(2000) }).strict(),
  check: z.object({ probability: z.number().min(0).max(1) }).strict()
};
export type EchoPlannerKind = keyof typeof answers;

const formats: Record<EchoPlannerKind, string> = {
  plan: '{"lines": ["open \\"Notepad\\""], "end": null, "text": ""}\n' +
    '"lines" holds the command lines in order, at most ' + MAX_LINES + ', one command each. Leave done, fail, ask and wait out of "lines". ' +
    'Escape every backslash and double quote inside a command for JSON. ' +
    '"end" is "done", "fail", "ask", "wait" or null when you need to see the screen again. "text" is the text for done, fail or ask, otherwise "".',
  interpret: '{"do": "continue", "goal": "", "add": "", "say": "", "fits": false}\nAlways include all five keys.',
  answer: '{"answer": "the short answer"}',
  check: '{"probability": 0.0}\n"probability" is a number from 0 (no) to 1 (yes).'
};

const requestSchema = z.object({
  kind: z.enum(['plan', 'interpret', 'answer', 'check']),
  system: z.string().max(60_000),
  text: z.string().trim().min(1).max(60_000),
  images: z.array(z.string().max(MAX_IMAGE_CHARS).regex(/^[A-Za-z0-9+/]+={0,2}$/)).max(2)
}).strict();

export interface EchoPlannerPrompt { system: string; text: string; images: Buffer[] }
export interface EchoPlannerRoute {
  provider: string;
  label: string;
  images: boolean;
  timeoutMs: number;
  ask: (prompt: EchoPlannerPrompt, signal: AbortSignal) => Promise<string>;
}
export interface EchoPlannerSession { url: string; token: string; draftUrl?:string; close: () => void }

export class EchoPlannerError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export function parseEchoPlannerAnswer(kind: EchoPlannerKind, raw: string): { ok: true; value: unknown } | { ok: false; reason: string } {
  const trimmed = raw.trim();
  const fenced = /^```[^\s`]*[ \t]*\r?\n([\s\S]*?)\n?```$/i.exec(trimmed);
  let parsed: unknown;
  try { parsed = JSON.parse(fenced ? fenced[1]! : trimmed); } catch { return { ok: false, reason: 'it was not one JSON object' }; }
  const checked = answers[kind].safeParse(parsed);
  if (checked.success) return { ok: true, value: checked.data };
  const issue = checked.error.issues[0]!;
  return { ok: false, reason: `${issue.path.join('.') || 'the object'}: ${issue.message}`.slice(0, 200) };
}

export async function echoPlannerImage(source: Buffer, format: 'webp' | 'jpeg'): Promise<string> {
  for (const quality of [80, 60, 40]) {
    const image = sharp(source, { limitInputPixels: 20_000_000, animated: false })
      .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true });
    const data = await (format === 'webp' ? image.webp({ quality }) : image.jpeg({ quality })).toBuffer();
    const url = `data:image/${format};base64,${data.toString('base64')}`;
    if (url.length <= 512_000) return url;
  }
  throw new EchoPlannerError(400, 'bad_request', 'The screenshot is too large to send.');
}

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += (chunk as Buffer).length;
    if (bytes > MAX_BODY_BYTES) throw new EchoPlannerError(413, 'too_large', 'The request is too large.');
    chunks.push(chunk as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new EchoPlannerError(400, 'bad_request', 'The request is not JSON.'); }
}

function orAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

type DraftReceiver = (raw:unknown)=>Promise<unknown>;
export function createEchoPlanner(options: { route: (signal: AbortSignal) => Promise<EchoPlannerRoute>; log?: (line: string) => void; ended?: () => void;
  bindDraft?:(signal:AbortSignal)=>Promise<DraftReceiver> }) {
  type Launch = { digest:Buffer; ended:AbortController; draft?:DraftReceiver };
  const tokens = new Map<string, Launch>();
  let server: Server | null = null;
  let opening: Promise<number> | null = null;
  let inFlight = 0;

  const session = (header: string | undefined): Launch | null => {
    const given = digest(header?.startsWith('Bearer ') ? header.slice(7) : '');
    let match: Launch | null = null;
    for (const entry of tokens.values()) if (timingSafeEqual(entry.digest, given)) match = entry;
    return match;
  };

  const plan = async (body: unknown, cancelled: AbortSignal) => {
    const request = requestSchema.safeParse(body);
    if (!request.success) throw new EchoPlannerError(400, 'bad_request', 'The request does not match the planner format.');
    const { kind, system, text } = request.data;
    const images = request.data.images.map(image => Buffer.from(image, 'base64'));
    for (const image of images) {
      const metadata = await sharp(image, { limitInputPixels: 20_000_000 }).metadata().catch(() => null);
      if (metadata?.format !== 'jpeg') throw new EchoPlannerError(400, 'bad_request', 'The screenshot is not a JPEG image.');
    }
    const started = Date.now();
    const route = await orAbort(options.route(cancelled), AbortSignal.any([cancelled, AbortSignal.timeout(150_000)]));
    if (images.length && !route.images) {
      throw new EchoPlannerError(409, 'text_mode_required', `${route.label} gets a text description of the screen, not a screenshot.`);
    }
    const signal = AbortSignal.any([cancelled, AbortSignal.timeout(route.timeoutMs)]);
    const mode = images.length ? 'image' : 'text';
    const instructions = `${system}\n\nHow to answer (this replaces any other answer format above): Echo, a program, reads your answer. ` +
      'Do not use tools and do not do the task yourself. Reply with exactly one ```json code block that holds one JSON object like this, and nothing else:\n' +
      formats[kind];
    let prompt = text;
    try {
      for (const attempt of [1, 2]) {
        const raw = await orAbort(route.ask({ system: instructions, text: prompt, images }, signal), signal);
        const answer = parseEchoPlannerAnswer(kind, raw);
        const ms = Date.now() - started;
        if (answer.ok) {
          options.log?.(`echo planner: ${kind} by ${route.label} mode=${mode} attempts=${attempt} ms=${ms}`);
          return { provider: route.provider, label: route.label, mode, images: route.images, ms, result: answer.value };
        }
        options.log?.(`echo planner: ${kind} by ${route.label} mode=${mode} rejected answer ${attempt}: ${answer.reason}`);
        prompt = `${text}\n\nYour previous answer was rejected because ${answer.reason}. Previous answer:\n${raw.slice(0, 4000)}\n\nAnswer again in the required JSON format.`;
      }
    } catch (error) {
      if (cancelled.aborted) throw new EchoPlannerError(499, 'cancelled', 'The request was cancelled.');
      if (signal.aborted) {
        throw new EchoPlannerError(504, 'timeout', `${route.label} did not answer within ${Math.round(route.timeoutMs / 1000)} seconds.`);
      }
      throw error;
    }
    throw new EchoPlannerError(502, 'invalid_answer', `${route.label} answered twice in a form Echo cannot use, so Echo stopped.`);
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const reply = (status: number, body: unknown): void => {
      if (response.destroyed || response.writableEnded) return;
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' });
      response.end(JSON.stringify(body));
    };
    const port = (server?.address() as AddressInfo | null)?.port;
    if (request.headers.host !== `127.0.0.1:${port}` || request.headers.origin !== undefined) return reply(403, { error: 'forbidden', message: 'Forbidden.' });
    const owner = session(request.headers.authorization);
    if (!owner) return reply(401, { error: 'unauthorized', message: 'Start Echo from Eve again.' });
    const draft = request.url===DRAFT_ROUTE ? owner.draft : undefined;
    if (request.url !== ROUTE && !draft) return reply(404, { error: 'not_found', message: 'Not found.' });
    if (request.method !== 'POST' || !request.headers['content-type']?.startsWith('application/json')) {
      return reply(405, { error: 'bad_request', message: 'Send a JSON POST request.' });
    }
    if (inFlight >= MAX_IN_FLIGHT) return reply(429, { error: 'busy', message: 'Eve is still working on earlier Echo requests.' });
    const gone = new AbortController();
    response.once('close', () => gone.abort());
    inFlight += 1;
    try {
      const body=await readBody(request);
      if(draft){
        if(gone.signal.aborted || owner.ended.signal.aborted)return reply(409,{error:'session_closed'});
        try {reply(202,await draft(body));} catch {reply(409,{error:'draft_not_accepted'});}
      }else reply(200, await plan(body, AbortSignal.any([gone.signal, owner.ended.signal])));
    } catch (error) {
      const known = error instanceof EchoPlannerError ? error : new EchoPlannerError(502, 'provider_failed', 'The AI provider could not be used for this step.');
      options.log?.(`echo planner: ${known.code}: ${known.message}${known === error ? '' : ` (${String((error as Error)?.message ?? error).slice(0, 200)})`}`);
      reply(known.status, { error: known.code, message: known.message });
    } finally { inFlight -= 1; }
  };

  const listen = (): Promise<number> => opening ??= new Promise<number>((resolve, reject) => {
    const next = createServer((request, response) => void handle(request, response));
    next.once('error', error => { opening = null; reject(error); });
    next.listen(0, '127.0.0.1', () => {
      server = next;
      next.unref();
      resolve((next.address() as AddressInfo).port);
    });
  });

  const open = async (): Promise<EchoPlannerSession> => {
    const token = randomBytes(32).toString('base64url');
    const ended = new AbortController();
    const launch:Launch={digest:digest(token),ended};
    tokens.set(token,launch);
    const close = (): void => {
      if (!tokens.delete(token)) return;
      ended.abort();
      if (tokens.size) return;
      options.ended?.();
      server?.close();
      server = null;
      opening = null;
    };
    try {
      if(options.bindDraft) launch.draft=await options.bindDraft(ended.signal);
      const url = `http://127.0.0.1:${await listen()}${ROUTE}`;
      options.log?.('echo planner: session opened');
      return { url, token,...(launch.draft?{draftUrl:new URL(DRAFT_ROUTE,url).href}:{}), close };
    }
    catch (error) { close(); throw error; }
  };

  return { open };
}
