import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('electron', () => ({ app: { getPath: () => 'C:/temporary-voice-tests' } }));
vi.mock('../src/main/config.js', () => ({ getConfig: () => ({
  agentRuntime: { ollama: { endpoint: '', model: 'eveal-lfm3:latest' } }
}) }));

const { voiceModels, voiceReply, voiceSynthesize, voiceTranscribe, voiceOllamaBase, voiceSetup, cancelLocalVoiceRequest,
  textFromTranscript } = await import('../src/main/local-voice-lab.js');

const reply = (data: unknown, status = 200): Response => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json' }
});

describe('local voice lab loopback boundary', () => {
  it('uses existing local endpoint format but refuses configured cloud and LAN endpoints', () => {
    expect(voiceOllamaBase('')).toBe('http://127.0.0.1:11434');
    expect(voiceOllamaBase('http://localhost:11435/v1')).toBe('http://localhost:11435');
    expect(() => voiceOllamaBase('https://ollama.com/v1')).toThrow('VOICE_REQUIRES_LOCAL_OLLAMA_ENDPOINT');
    expect(() => voiceOllamaBase('http://192.168.1.3:11434/v1')).toThrow('VOICE_REQUIRES_LOCAL_OLLAMA_ENDPOINT');
    expect(() => voiceOllamaBase('http://localhost:11434/other')).toThrow('VOICE_REQUIRES_LOCAL_OLLAMA_ENDPOINT');
  });
  it('checks optional local speech service without launching or downloading a model', async () => {
    const calls: string[] = [];
    const fake = vi.fn(async (url: RequestInfo | URL) => {
      calls.push(String(url));
      return reply({ status: 'ok', model: 'supertonic-3' });
    }) as unknown as typeof fetch;
    const setup = await voiceSetup('no-transcription-engine-in-this-test', fake);
    expect(setup).toMatchObject({ configuredModel: 'eveal-lfm3:latest',
      endpoint: 'http://127.0.0.1:11434', transcription: 'missing', speech: 'ready', speechModel: 'supertonic-3' });
    expect(calls).toEqual(['http://127.0.0.1:7788/v1/health']);
  });
  it('only lists installed local Ollama models and never asks the public catalog', async () => {
    const calls: string[] = [];
    const fake = vi.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return reply({ models: [
        { name: 'eveal-lfm3:latest' }, { name: 'gemma4:cloud', remote_host: 'https://example.com' },
        { name: 'remote:cloud' }, { name: 'remote', remote_host: 'https://another.example' }
      ] });
    }) as unknown as typeof fetch;
    expect(await voiceModels('ollama', fake)).toEqual(['eveal-lfm3:latest']);
    expect(calls).toEqual(['http://127.0.0.1:11434/api/tags']);
  });

  it('rejects a cloud model before posting any prompt', async () => {
    const fake = vi.fn(async () => reply({ models: [{ name: 'abc:cloud', remote_host: 'remote' }] })) as unknown as typeof fetch;
    await expect(voiceReply({ id: randomUUID(), provider: 'ollama', model: 'abc:cloud', transcript: 'secret' }, fake))
      .rejects.toThrow('VOICE_MODEL_NOT_INSTALLED_LOCALLY');
    expect(fake).toHaveBeenCalledTimes(1);
  });

  it('generates a bounded local response with no tools and limited history', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fake = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return String(url).endsWith('/api/tags')
        ? reply({ models: [{ name: 'eveal-lfm3:latest' }] })
        : reply({ message: { content: 'Hej! Welcome back.' }, load_duration: 1234000000,
          eval_duration: 2100000000, eval_count: 18 });
    }) as unknown as typeof fetch;
    const result = await voiceReply({ id: randomUUID(), provider: 'ollama', model: 'eveal-lfm3:latest',
      transcript: 'Hej', history: [{ role: 'assistant', content: 'Previous turn' }] }, fake);
    expect(result).toMatchObject({ text: 'Hej! Welcome back.', loadMs: 1234, generationMs: 2100, tokens: 18 });
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(calls.map(item => item.url)).toEqual([
      'http://127.0.0.1:11434/api/tags', 'http://127.0.0.1:11434/api/chat'
    ]);
    const body = JSON.parse(calls[1]!.init!.body as string);
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(['system', 'assistant', 'user']);
    expect(body.tools).toBeUndefined();
    expect(body.stream).toBe(false);
  });

  it('makes only local Swedish Supertonic requests and returns verified WAV', async () => {
    let sent: Record<string, unknown> | null = null;
    const fake = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toBe('http://127.0.0.1:7788/v1/tts');
      sent = JSON.parse(init!.body as string);
      return new Response(new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]), { status: 200 });
    }) as unknown as typeof fetch;
    const audio = await voiceSynthesize({ id: randomUUID(), text: 'Hej från Eve', language: 'sv', voice: 'F1' }, fake);
    expect(audio.slice(0, 4)).toEqual(new Uint8Array([82, 73, 70, 70]));
    expect(sent).toMatchObject({ lang: 'sv', response_format: 'wav', voice: 'F1' });
  });

  it('rejects invalid audio before writing to disk and omits suppressed text', async () => {
    await expect(voiceTranscribe({ id: randomUUID(), audio: new Uint8Array(400) }, '.')).rejects.toThrow('VOICE_AUDIO_FORMAT_INVALID');
    expect(textFromTranscript({ segments: [{ text: 'Hello' }, { text: 'hallucination', suppressed: true }, { text: 'world' }] }))
      .toBe('Hello world');
  });

  it('cancels in-flight inference without retrying or switching providers', async () => {
    const id = randomUUID();
    let started!: () => void;
    const startedPromise = new Promise<void>(resolve => { started = resolve; });
    const fake = vi.fn(async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (String(url).endsWith('/api/tags')) return reply({ models: [{ name: 'eveal-lfm3:latest' }] });
      started();
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
      });
    }) as unknown as typeof fetch;
    const work = voiceReply({ id, provider: 'ollama', model: 'eveal-lfm3:latest', transcript: 'Hej' }, fake);
    await startedPromise;
    expect(cancelLocalVoiceRequest(id)).toBe(true);
    await expect(work).rejects.toThrow('cancelled');
    expect(cancelLocalVoiceRequest(id)).toBe(false);
    expect(fake).toHaveBeenCalledTimes(2);
  });
});
