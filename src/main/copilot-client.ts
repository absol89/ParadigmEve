/**
 * Loopback-only Microsoft Copilot gateway.
 *
 * ParadigmEve never reads browser cookies or tokens. CopilotEve owns Microsoft auth and exposes
 * a bounded OpenAI-compatible surface on localhost. The visible Copilot browser remains the
 * user's auth/model-discovery surface; this module only talks to the loopback gateway.
 */
import { localModelFetch } from './local-model-fetch.js';

export const COPILOT_GATEWAY = 'http://127.0.0.1:8000';
const MAX_MODELS_BYTES = 256_000;
const MAX_REPLY_BYTES = 2 * 1024 * 1024;

export interface CopilotModel { id: string; name: string }
export interface CopilotHealth {
  status: string;
  /** Prevent C14 from mistakenly using an older detached gateway. */
  gatewayBuild: string | null;
  authenticated: boolean;
  accountType: 'consumer' | 'organization' | 'unknown';
  /** Stable opaque account scope, never a token, OID or login address. */
  accountFingerprint: string | null;
  tenant: string | null;
  licenseType: string | null;
  scenario: string | null;
  discoveryComplete: boolean;
  models: CopilotModel[];
}

async function boundedText(response: Response, max: number, label: string): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) throw new Error(label + ' response is too large');
  const text = await response.text();
  if (text.length > max) throw new Error(label + ' response is too large');
  return text;
}

export async function listCopilotModels(fetchImpl: typeof fetch = localModelFetch): Promise<CopilotModel[]> {
  let response: Response;
  try {
    response = await fetchImpl(COPILOT_GATEWAY + '/v1/models', {
      redirect: 'error',
      signal: AbortSignal.timeout(4_000)
    });
  } catch {
    throw new Error('Copilot gateway is not running on 127.0.0.1:8000. Open Microsoft Copilot to sign in, then start CopilotEve.');
  }
  if (!response.ok) throw new Error('Copilot model discovery failed (HTTP ' + response.status + ')');
  const raw = await boundedText(response, MAX_MODELS_BYTES, 'Copilot model discovery');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error('Copilot gateway returned an invalid model list'); }
  const data = (parsed as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new Error('Copilot gateway did not return an OpenAI-compatible model list');
  const models = data.flatMap((row: unknown) => {
    const value = row as { id?: unknown; name?: unknown } | null;
    if (typeof value?.id !== 'string' || !value.id.trim() || value.id.length > 160) return [];
    const name = typeof value.name === 'string' && value.name.trim() && value.name.length <= 160 ? value.name : value.id;
    return [{ id: value.id, name }];
  });
  return [...models.reduce((seen, model) => {
    if (!seen.has(model.id)) seen.set(model.id, model);
    return seen;
  }, new Map<string, CopilotModel>()).values()];
}

export async function copilotHealth(fetchImpl: typeof fetch = localModelFetch): Promise<CopilotHealth> {
  let response: Response;
  try {
    response = await fetchImpl(COPILOT_GATEWAY + '/health', {
      redirect: 'error',
      signal: AbortSignal.timeout(3_000)
    });
  } catch {
    throw new Error('Copilot gateway is not running on 127.0.0.1:8000.');
  }
  if (!response.ok) throw new Error('Copilot gateway health check failed (HTTP ' + response.status + ')');
  const raw = await boundedText(response, MAX_MODELS_BYTES, 'Copilot health');
  let value: any;
  try { value = JSON.parse(raw); } catch { throw new Error('Copilot gateway returned invalid health JSON'); }
  if (value?.service !== 'copilot-eve' || value?.status !== 'ok') {
    throw new Error('Port 8000 is not serving the expected CopilotEve gateway');
  }
  const accountType = value?.account_type === 'consumer' || value?.account_type === 'organization' ? value.account_type : 'unknown';
  const models = Array.isArray(value?.models) ? value.models.flatMap((row: any) =>
    typeof row?.id === 'string' && row.id.trim()
      ? [{ id: row.id, name: typeof row.label === 'string' && row.label.trim() ? row.label : row.id }]
      : []) : [];
  return {
    status: typeof value?.status === 'string' ? value.status : 'unknown',
    gatewayBuild: typeof value?.gateway_build === 'string' ? value.gateway_build : null,
    authenticated: value?.authenticated === true,
    accountType,
    accountFingerprint: typeof value?.account_fingerprint === 'string' && /^[a-f0-9]{64}$/.test(value.account_fingerprint)
      ? value.account_fingerprint : null,
    tenant: typeof value?.tenant === 'string' ? value.tenant : null,
    licenseType: typeof value?.license_type === 'string' ? value.license_type : null,
    scenario: typeof value?.scenario === 'string' ? value.scenario : null,
    discoveryComplete: value?.discovery_complete === true,
    models
  };
}

async function sendCopilotRequest(
  model: string,
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
  signal: AbortSignal,
  identity: { conversationId: string | null; accountFingerprint: string } | null,
  fetchImpl: typeof fetch
): Promise<{ text: string; conversationId: string | null }> {
  let response: Response;
  try {
    response = await fetchImpl(COPILOT_GATEWAY + '/v1/chat/completions', {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model, messages, stream: false,
        ...(identity ? { conversation_id: identity.conversationId,
          expected_account_fingerprint: identity.accountFingerprint } : {})
      }),
      signal
    });
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw new Error('Copilot gateway is unavailable: ' + (error as Error).message);
  }
  const raw = await boundedText(response, MAX_REPLY_BYTES, 'Copilot chat');
  let parsed: any;
  try { parsed = JSON.parse(raw); } catch { throw new Error('Copilot gateway returned invalid JSON'); }
  if (!response.ok) {
    const message = parsed?.error?.message;
    throw new Error(typeof message === 'string' && message.trim() ? message : 'Copilot gateway failed (HTTP ' + response.status + ')');
  }
  const text = parsed?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new Error('Copilot returned an empty reply');
  const conversationId = typeof parsed?.conversation_id === 'string' ? parsed.conversation_id : null;
  return { text, conversationId };
}

/** The C12 route requires a returned Microsoft id on every successful request. */
export async function copilotChatWithIdentity(
  model: string,
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
  signal: AbortSignal,
  identity: { conversationId: string | null; accountFingerprint: string },
  fetchImpl: typeof fetch = localModelFetch
): Promise<{ text: string; conversationId: string }> {
  const result = await sendCopilotRequest(model, messages, signal, identity, fetchImpl);
  if (!result.conversationId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(result.conversationId)) {
    throw new Error('COPILOT_UPSTREAM_ID_MISSING: gateway response has no valid Microsoft conversation_id.');
  }
  if (identity.conversationId && result.conversationId.toLowerCase() !== identity.conversationId.toLowerCase()) {
    throw new Error('COPILOT_UPSTREAM_ID_CHANGED: gateway returned a different Microsoft conversation.');
  }
  return { text: result.text, conversationId: result.conversationId };
}

/** Legacy direct text API retained for bounded plain-chat clients and unit tests. */
export async function copilotChat(
  model: string,
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
  signal: AbortSignal,
  fetchImpl: typeof fetch = localModelFetch
): Promise<string> {
  return (await sendCopilotRequest(model, messages, signal, null, fetchImpl)).text;
}
