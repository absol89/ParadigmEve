import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { getConfig } from './config.js';
import { cancelTranscriptionJob, getTranscriptionJob, probeTranscriptionGpu, startTranscriptionJob, waitForTranscriptionJobCompletion } from './transcription-runner.js';

const DEFAULT_OLLAMA = 'http://127.0.0.1:11434/v1';
const LLAMA = 'http://127.0.0.1:8080';
const SUPERTONIC = 'http://127.0.0.1:7788';
const PLATOS_KEY = 'http://127.0.0.1:7791';
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const pending = new Map<string, { abort: AbortController; job?: string }>();

export function voiceOllamaBase(raw: string): string {
  const input = raw.trim() || DEFAULT_OLLAMA;
  let endpoint: URL;
  try { endpoint = new URL(input); } catch { throw new Error('VOICE_OLLAMA_ENDPOINT_INVALID'); }
  if (endpoint.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname) ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
    !['/', '/v1', '/v1/'].includes(endpoint.pathname)) {
    throw new Error('VOICE_REQUIRES_LOCAL_OLLAMA_ENDPOINT');
  }
  return endpoint.origin;
}

function voiceBase(provider: 'ollama' | 'llamacpp'): string {
  return provider === 'ollama' ? voiceOllamaBase(getConfig().agentRuntime.ollama.endpoint) : LLAMA;
}

export interface LocalVoiceSetup {
  endpoint: string;
  configuredModel: string;
  transcription: 'ready' | 'missing' | 'assets-missing';
  speech: 'ready' | 'unavailable';
  speechModel: string | null;
  plato: 'ready' | 'unavailable';
  platoModel: string | null;
}

export async function voiceSetup(engineRoot: string, fetchImpl: typeof fetch = fetch): Promise<LocalVoiceSetup> {
  let endpoint = 'Local Ollama endpoint not configured';
  try { endpoint = voiceBase('ollama'); } catch { endpoint = 'Configured Ollama endpoint is not local'; }
  const python = path.join(engineRoot, 'runtime', process.platform === 'win32' ? 'python.exe' : 'bin/python');
  let transcription: LocalVoiceSetup['transcription'] = 'missing';
  try {
    await Promise.all([stat(python), stat(path.join(engineRoot, 'ldw', '__main__.py'))]);
    const lock = JSON.parse(await readFile(path.join(engineRoot, 'lock', 'components.json'), 'utf8')) as {
      default_whisper_model: string;
      whisper_models: Record<string, { size: number }>;
      downloads: Record<string, { dest: string; size: number }>;
    };
    const cacheRoot = path.join(app.getPath('userData'), 'transcriptions', 'runtime');
    const required = Object.values(lock.downloads).map(file => ({ location: file.dest, size: file.size }));
    required.push({ location: `.models/ggml-${lock.default_whisper_model}.bin`,
      size: lock.whisper_models[lock.default_whisper_model]!.size });
    const present = await Promise.all(required.map(async file => {
      const location = path.resolve(cacheRoot, file.location);
      if (!location.startsWith(path.resolve(cacheRoot) + path.sep)) return false;
      return stat(location).then(stats => stats.isFile() && stats.size === file.size).catch(() => false);
    }));
    transcription = present.every(Boolean) ? 'ready' : 'assets-missing';
  } catch { transcription = 'missing'; }
  let speech: LocalVoiceSetup['speech'] = 'unavailable';
  let speechModel: string | null = null;
  try {
    const response = await fetchImpl(`${SUPERTONIC}/v1/health`, { redirect: 'error', signal: AbortSignal.timeout(3500) });
    const result = JSON.parse(new TextDecoder().decode(await boundedResponse(response, 16_384))) as {
      status?: string; model?: string;
    };
    if (result.status === 'ok' && typeof result.model === 'string') {
      speech = 'ready'; speechModel = result.model.slice(0, 80);
    }
  } catch { speech = 'unavailable'; }
  let plato: LocalVoiceSetup['plato'] = 'unavailable';
  let platoModel: string | null = null;
  try {
    const response = await fetchImpl(`${PLATOS_KEY}/v1/health`, { redirect: 'error', signal: AbortSignal.timeout(2000) });
    const result = JSON.parse(new TextDecoder().decode(await boundedResponse(response, 16_384))) as {
      status?: unknown; calibrated?: unknown; model?: unknown;
    };
    if (result.status === 'ok' && result.calibrated === true) {
      plato = 'ready';
      platoModel = typeof result.model === 'string' ? result.model.slice(0, 120) : 'calibrated local bridge';
    }
  } catch { plato = 'unavailable'; }
  return { endpoint, configuredModel: getConfig().agentRuntime.ollama.model,
    transcription, speech, speechModel, plato, platoModel };
}

function begin(id: string): AbortController {
  if (pending.has(id) || pending.size >= 4) throw new Error('VOICE_BUSY');
  const abort = new AbortController();
  pending.set(id, { abort });
  return abort;
}

function finish(id: string): void { pending.delete(id); }

export function cancelLocalVoiceRequest(id: string): boolean {
  const current = pending.get(id);
  if (!current) return false;
  current.abort.abort();
  if (current.job) cancelTranscriptionJob(current.job);
  return true;
}

async function boundedResponse(response: Response, limit: number): Promise<Uint8Array> {
  if (!response.ok) throw new Error(`LOCAL_VOICE_ENDPOINT_HTTP_${response.status}`);
  const size = Number(response.headers.get('content-length'));
  if (Number.isFinite(size) && size > limit) throw new Error('LOCAL_VOICE_RESPONSE_TOO_LARGE');
  const result = new Uint8Array(await response.arrayBuffer());
  if (result.byteLength > limit) throw new Error('LOCAL_VOICE_RESPONSE_TOO_LARGE');
  return result;
}

function textFromTranscript(document: unknown): string {
  const segments = (document as { segments?: Array<{ text?: unknown; suppressed?: boolean }> } | null)?.segments;
  if (!Array.isArray(segments)) throw new Error('VOICE_TRANSCRIPT_INVALID');
  return segments.filter(segment => !segment?.suppressed && typeof segment?.text === 'string')
    .map(segment => (segment.text as string).trim()).filter(Boolean).join(' ').slice(0, 10000);
}

export async function voiceModels(providerValue: unknown, fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<string[]> {
  const provider = z.enum(['ollama', 'llamacpp']).parse(providerValue);
  const base = voiceBase(provider);
  const discovery = await fetchImpl(provider === 'ollama' ? `${base}/api/tags` : `${base}/v1/models`, {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000), redirect: 'error'
  });
  const data = JSON.parse(new TextDecoder().decode(await boundedResponse(discovery, 512_000))) as {
    models?: Array<{ name?: unknown; remote_host?: unknown }>; data?: Array<{ id?: unknown }>;
  };
  const names = provider === 'ollama'
    ? (data.models ?? []).filter(item => typeof item.name === 'string' && !item.remote_host &&
      !(item as { remote_model?: unknown }).remote_model &&
      !/(?:^|[:-])cloud$/i.test(item.name as string)).map(item => item.name as string)
    : (data.data ?? []).map(item => item.id).filter((value): value is string => typeof value === 'string');
  return [...new Set(names.filter(name => name.length > 0 && name.length <= 160))].slice(0, 100);
}

export async function voiceTranscribe(input: unknown, engineRoot: string): Promise<{ text: string; backend: string }> {
  const { id, audio } = z.object({ id: z.string().uuid(), audio: z.instanceof(Uint8Array) }).strict().parse(input);
  if (audio.byteLength < 256 || audio.byteLength > MAX_AUDIO_BYTES) throw new Error('VOICE_AUDIO_SIZE_INVALID');
  if (Buffer.from(audio.subarray(0, 4)).toString('hex') !== '1a45dfa3') throw new Error('VOICE_AUDIO_FORMAT_INVALID');
  const abort = begin(id);
  const root = path.join(app.getPath('userData'), 'voice-lab');
  const inputFile = path.join(root, `voice-${randomUUID()}.webm`);
  let jobId: string | null = null;
  try {
    await mkdir(root, { recursive: true });
    if (abort.signal.aborted) throw new Error('VOICE_CANCELLED');
    await writeFile(inputFile, audio, { flag: 'wx', mode: 0o600 });
    await probeTranscriptionGpu(engineRoot);
    if (abort.signal.aborted) throw new Error('VOICE_CANCELLED');
    const job = await startTranscriptionJob({ audioPath: inputFile, engineRoot,
      outputRoot: path.join(root, 'transcripts'),
      cacheRoot: path.join(app.getPath('userData'), 'transcriptions', 'runtime'), localOnly: true });
    jobId = job.id;
    pending.get(id)!.job = job.id;
    for (;;) {
      if (abort.signal.aborted) { cancelTranscriptionJob(job.id); throw new Error('VOICE_CANCELLED'); }
      const current = getTranscriptionJob(job.id);
      if (!current) throw new Error('VOICE_TRANSCRIPTION_LOST');
      if (current.state === 'completed') return { text: textFromTranscript(current.transcript), backend: current.backend ?? 'unknown' };
      if (current.state !== 'running') throw new Error(current.error ?? 'VOICE_TRANSCRIPTION_FAILED');
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  } finally {
    finish(id);
    if (jobId) {
      if (abort.signal.aborted) cancelTranscriptionJob(jobId);
      await waitForTranscriptionJobCompletion(jobId);
      await rm(path.join(root, 'transcripts', jobId), { recursive: true, force: true }).catch(() => undefined);
    }
    await rm(inputFile, { force: true }).catch(() => undefined);
  }
}

export interface VoiceReplyResult {
  text: string;
  elapsedMs: number;
  loadMs: number | null;
  generationMs: number | null;
  tokens: number | null;
}

export interface VoicePlatoTurnResult {
  transcript: string;
  reply: string;
  audio: Uint8Array;
  bridge: string;
  elapsedMs: number;
}

export async function voicePlatoTurn(input: unknown, fetchImpl: typeof fetch = fetch): Promise<VoicePlatoTurnResult> {
  const parsed = z.object({
    id: z.string().uuid(),
    audio: z.instanceof(Uint8Array),
    provider: z.enum(['ollama', 'llamacpp']),
    model: z.string().trim().min(1).max(160),
    history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(600) }).strict()).max(8).default([]),
    language: z.enum(['en', 'sv', 'na']),
    voice: z.enum(['M1', 'M2', 'M3', 'M4', 'M5', 'F1', 'F2', 'F3', 'F4', 'F5'])
  }).strict().parse(input);
  if (parsed.audio.byteLength < 256 || parsed.audio.byteLength > MAX_AUDIO_BYTES) throw new Error('VOICE_AUDIO_SIZE_INVALID');
  if (Buffer.from(parsed.audio.subarray(0, 4)).toString('hex') !== '1a45dfa3') throw new Error('VOICE_AUDIO_FORMAT_INVALID');
  const abort = begin(parsed.id);
  const started = performance.now();
  try {
    const found = (await voiceModels(parsed.provider, fetchImpl, abort.signal)).includes(parsed.model);
    if (!found) throw new Error('VOICE_MODEL_NOT_INSTALLED_LOCALLY');
    const response = await fetchImpl(`${PLATOS_KEY}/v1/turn`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        audio_webm_base64: Buffer.from(parsed.audio).toString('base64'),
        provider: parsed.provider,
        model: parsed.model,
        history: parsed.history,
        language: parsed.language,
        voice: parsed.voice
      }),
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(120_000)])
    });
    const raw = JSON.parse(new TextDecoder().decode(await boundedResponse(response, 16 * 1024 * 1024)));
    const result = z.object({
      transcript: z.string().trim().min(1).max(10000),
      reply: z.string().trim().min(1).max(3000),
      wav_base64: z.string().min(8).max(14 * 1024 * 1024),
      bridge: z.string().trim().min(1).max(160).default('platos-key')
    }).strict().parse(raw);
    const audio = new Uint8Array(Buffer.from(result.wav_base64, 'base64'));
    if (audio.byteLength < 8 || audio.byteLength > 10 * 1024 * 1024 ||
      Buffer.from(audio.subarray(0, 4)).toString('ascii') !== 'RIFF') throw new Error('VOICE_TTS_NOT_WAV');
    return {
      transcript: result.transcript,
      reply: result.reply,
      audio,
      bridge: result.bridge,
      elapsedMs: Math.round(performance.now() - started)
    };
  } finally { finish(parsed.id); }
}

export async function voiceReply(input: unknown, fetchImpl: typeof fetch = fetch): Promise<VoiceReplyResult> {
  const { id, model, transcript, provider, history } = z.object({
    id: z.string().uuid(), model: z.string().trim().min(1).max(160), transcript: z.string().trim().min(1).max(10000),
    provider: z.enum(['ollama', 'llamacpp']),
    history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(600) }).strict()).max(8).default([])
  }).strict().parse(input);
  const abort = begin(id);
  try {
    const base = voiceBase(provider);
    if (abort.signal.aborted) throw new Error('VOICE_CANCELLED');
    const found = (await voiceModels(provider, fetchImpl, abort.signal)).includes(model);
    if (abort.signal.aborted) throw new Error('VOICE_CANCELLED');
    if (!found) throw new Error('VOICE_MODEL_NOT_INSTALLED_LOCALLY');
    const messages = [
      { role: 'system', content: 'You are Eve Voice, a brief, helpful local conversation companion. Respond naturally in the same language as the user. Do not claim tools were run or tasks completed. You do not have tools in this voice lab. Keep replies under three sentences.' },
      ...history,
      { role: 'user', content: transcript }
    ];
    const request = provider === 'ollama'
      ? { model, stream: false, think: false, keep_alive: '5m', options: { num_ctx: 2048, num_predict: 180 }, messages }
      : { model, stream: false, max_tokens: 180, messages };
    const started = performance.now();
    const response = await fetchImpl(provider === 'ollama' ? `${base}/api/chat` : `${base}/v1/chat/completions`, {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request), signal: AbortSignal.any([abort.signal, AbortSignal.timeout(90_000)])
    });
    const result = JSON.parse(new TextDecoder().decode(await boundedResponse(response, 1024 * 1024))) as {
      message?: { content?: unknown }; choices?: Array<{ message?: { content?: unknown } }>;
      load_duration?: unknown; eval_duration?: unknown; eval_count?: unknown;
    };
    const reply = provider === 'ollama' ? result.message?.content : result.choices?.[0]?.message?.content;
    if (typeof reply !== 'string' || !reply.trim()) throw new Error('VOICE_EMPTY_REPLY');
    const millis = (ns: unknown): number | null => typeof ns === 'number' && Number.isFinite(ns) && ns >= 0
      ? Math.round(ns / 1_000_000) : null;
    return { text: reply.trim().slice(0, 3000), elapsedMs: Math.round(performance.now() - started),
      loadMs: millis(result.load_duration), generationMs: millis(result.eval_duration),
      tokens: typeof result.eval_count === 'number' && Number.isFinite(result.eval_count) && result.eval_count >= 0
        ? Math.floor(result.eval_count) : null };
  } finally { finish(id); }
}

export async function voiceSynthesize(input: unknown, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  const { id, text, language, voice } = z.object({
    id: z.string().uuid(), text: z.string().trim().min(1).max(3000),
    language: z.enum(['en', 'sv', 'na']), voice: z.enum(['M1', 'M2', 'M3', 'M4', 'M5', 'F1', 'F2', 'F3', 'F4', 'F5'])
  }).strict().parse(input);
  const abort = begin(id);
  try {
    const response = await fetchImpl(`${SUPERTONIC}/v1/tts`, {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, lang: language, voice, response_format: 'wav' }),
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(90_000)])
    });
    const audio = await boundedResponse(response, 10 * 1024 * 1024);
    if (Buffer.from(audio.subarray(0, 4)).toString('ascii') !== 'RIFF') throw new Error('VOICE_TTS_NOT_WAV');
    return audio;
  } finally { finish(id); }
}

export { textFromTranscript, MAX_AUDIO_BYTES };
