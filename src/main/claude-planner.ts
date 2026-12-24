import Anthropic from '@anthropic-ai/sdk';
import { CLAUDE_PLANNER_MODEL } from '../shared/echo-planner.js';
import { EchoPlannerError, echoPlannerImage, type EchoPlannerPrompt } from './echo-planner.js';

const ENDPOINT = 'https://api.anthropic.com';
const MAX_TOKENS = 16_000;
const JPEG_PREFIX = 'data:image/jpeg;base64,';

const failed = (message: string): EchoPlannerError => new EchoPlannerError(502, 'provider_failed', message);
const notReady = (message: string): EchoPlannerError => new EchoPlannerError(503, 'not_ready', message);

export function claudePlannerFailure(error: unknown): EchoPlannerError {
  if (error instanceof EchoPlannerError) return error;
  if (error instanceof Anthropic.AuthenticationError) return notReady('Anthropic did not accept the API key. Check it in Eve\'s Echo settings.');
  if (error instanceof Anthropic.PermissionDeniedError) return notReady('This Anthropic API key may not use Claude Sonnet 5.6. Check the key in the Claude Console.');
  if (error instanceof Anthropic.NotFoundError) return notReady('Claude Sonnet 5.6 is not available to this Anthropic API key.');
  if (error instanceof Anthropic.RateLimitError) return failed('Anthropic\'s limit for this API key is reached. Wait a moment, or check the limits in the Claude Console.');
  if (error instanceof Anthropic.APIConnectionError) return failed('Eve could not reach Anthropic. Check the internet connection.');
  if (error instanceof Anthropic.APIError) {
    if (error.status === 402 || /credit balance is too low/i.test(error.message)) {
      return notReady('The Anthropic account of this API key has no credit left. Add credit in the Claude Console.');
    }
    return failed(`Claude could not plan this step (Anthropic error ${error.status ?? 'without a status'}).`);
  }
  return failed('Claude could not plan this step.');
}

export async function askClaude(apiKey: string, prompt: EchoPlannerPrompt, signal: AbortSignal,
  log: (line: string) => void, request: typeof globalThis.fetch = globalThis.fetch): Promise<string> {
  const client = new Anthropic({ apiKey, authToken: null, baseURL: ENDPOINT, logLevel: 'off', fetch: request });
  const images = await Promise.all(prompt.images.map(image => echoPlannerImage(image, 'jpeg')));
  try {
    const answer = await client.messages.create({
      model: CLAUDE_PLANNER_MODEL,
      max_tokens: MAX_TOKENS,
      output_config: { effort: 'medium' },
      system: [{ type: 'text', text: prompt.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: [
        ...images.map(url => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: url.slice(JPEG_PREFIX.length) } })),
        { type: 'text', text: prompt.text }
      ] }]
    }, { signal });
    const { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens } = answer.usage;
    log(`echo planner: Claude tokens in=${input_tokens} out=${output_tokens} cache-read=${cache_read_input_tokens ?? 0} cache-write=${cache_creation_input_tokens ?? 0}`);
    if (answer.stop_reason === 'refusal') throw failed('Claude declined to plan this step.');
    if (answer.stop_reason !== 'end_turn') throw failed(`Claude stopped before its answer was complete (${answer.stop_reason}).`);
    return answer.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
  } catch (error) {
    if (signal.aborted) throw error;
    throw claudePlannerFailure(error);
  }
}
