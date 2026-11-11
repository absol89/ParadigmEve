/**
 * Loopback-only Microsoft Copilot gateway.
 *
 * ParadigmEve never reads browser cookies or tokens. CopilotEve owns Microsoft auth and exposes
 * a bounded OpenAI-compatible surface on localhost. The visible Copilot browser remains the
 * user's auth/model-discovery surface; this module only talks to the loopback gateway.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { localModelFetch } from './local-model-fetch.js';
import { getSecret, setSecret } from './secrets.js';
import { copilotDebug, copilotTraceContent, copilotTraceId, copilotTraceSecret } from './copilot-debug.js';
import { BUILD_FLAVOR, type BuildFlavor } from '../shared/build-flavor.js';

export const COPILOT_GATEWAY = 'http://127.0.0.1:8000';
const MAX_MODELS_BYTES = 256_000;
const MAX_REPLY_BYTES = 2 * 1024 * 1024;

/** The gateway must speak the authenticated protocol below; older builds answer without proof. */
export const REQUIRED_GATEWAY_BUILD = 'c28';
const AUTH_HEADER = 'x-eve-gateway-auth';
const PROOF_HEADER = 'x-eve-gateway-proof';
/** The gateway answered, and refused, before anything could go upstream. */
const REFUSED_BEFORE_UPSTREAM = new Set([400, 401, 409, 422, 429]);

/** Proven not to have reached Microsoft, so this turn may be sent again. Every other failure is ambiguous. */
export class CopilotNotDispatchedError extends Error {}

let creatingKey: Promise<string> | null = null;
/** This installation's gateway key: a spawned gateway gets it by environment and it never crosses the wire. */
export function copilotGatewayKey(): Promise<string> {
  creatingKey ??= (async () => {
    const existing = await getSecret('copilotGatewayKey');
    copilotDebug('gateway_secret', { gateway_secret: copilotTraceSecret(existing) });
    if (existing) return existing;
    const created = randomBytes(32).toString('hex');
    await setSecret('copilotGatewayKey', created);
    return created;
  })().finally(() => { creatingKey = null; });
  return creatingKey;
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const hmac = (key: string, text: string): string => createHmac('sha256', key).update(text, 'utf8').digest('hex');
export const gatewayRequestSignature = (key: string, method: string, pathname: string, timestamp: string, nonce: string, body: string): string =>
  hmac(key, ['req', method, pathname, timestamp, nonce, sha256(body)].join('\n'));
export const gatewayResponseProof = (key: string, nonce: string, status: number, body: string): string =>
  hmac(key, ['res', nonce, String(status), sha256(body)].join('\n'));

/** One signed request. `proven` says the answer came from the holder of this installation's key. */
async function gatewayRequest(fetchImpl: typeof fetch, pathname: string, max: number, label: string,
  init: { body?: string; signal: AbortSignal }): Promise<{ response: Response; text: string; proven: boolean }> {
  const key = await copilotGatewayKey();
  const method = init.body === undefined ? 'GET' : 'POST';
  const timestamp = String(Date.now());
  const nonce = randomBytes(16).toString('hex');
  const response = await fetchImpl(COPILOT_GATEWAY + pathname, {
    method,
    redirect: 'error',
    headers: {
      [AUTH_HEADER]: ['v1', timestamp, nonce, gatewayRequestSignature(key, method, pathname, timestamp, nonce, init.body ?? '')].join('.'),
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' })
    },
    ...(init.body === undefined ? {} : { body: init.body }),
    signal: init.signal
  });
  const text = await boundedText(response, max, label);
  const expected = Buffer.from(gatewayResponseProof(key, nonce, response.status, text));
  const actual = Buffer.from(response.headers.get(PROOF_HEADER) ?? '');
  return { response, text, proven: actual.length === expected.length && timingSafeEqual(actual, expected) };
}

export interface CopilotModel { id: string; name: string }
/** `refreshable`: the access token expired but a silent renewal has not been ruled out.
 * `reauth_required`: that renewal was tried for this sign-in, and a human has to sign in again. */
export type CopilotAuthState = 'ready' | 'refreshable' | 'reauth_required' | 'sign_in_required';
/** What one renewal attempt ended in; the last two say what stopped it. */
export type CopilotRenewal = CopilotAuthState | 'offline' | 'account_mismatch';
export interface CopilotHealth {
  status: string;
  /** Prevent C14 from mistakenly using an older detached gateway. */
  gatewayBuild: string | null;
  diagnosticsEnabled: boolean;
  authenticated: boolean;
  authState: CopilotAuthState;
  /** Seconds until the access token expires (negative once it has); null when unknown. */
  accessExpiresIn: number | null;
  /** Seconds until Microsoft's 24-hour cap ends plain renewal of this sign-in; null when unknown. */
  renewableFor: number | null;
  accountType: 'consumer' | 'organization' | 'unknown';
  /** Stable opaque account scope, never a token, OID or login address. */
  accountFingerprint: string | null;
  /** Gateway-proven same-OID legacy fingerprints, never arbitrary account switches. */
  accountFingerprintAliases: string[];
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
  let reply: Awaited<ReturnType<typeof gatewayRequest>>;
  try {
    reply = await gatewayRequest(fetchImpl, '/v1/models', MAX_MODELS_BYTES, 'Copilot model discovery', { signal: AbortSignal.timeout(4_000) });
  } catch {
    throw new Error('Copilot gateway is not running on 127.0.0.1:8000. Open Microsoft Copilot to sign in, then start CopilotEve.');
  }
  const { response, text: raw, proven } = reply;
  if (!proven) throw new Error('COPILOT_GATEWAY_UNVERIFIED: the service on port 8000 did not prove it is this Eve\'s Copilot gateway.');
  if (!response.ok) throw new Error('Copilot model discovery failed (HTTP ' + response.status + ')');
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
  let reply: Awaited<ReturnType<typeof gatewayRequest>>;
  try {
    reply = await gatewayRequest(fetchImpl, '/health', MAX_MODELS_BYTES, 'Copilot health', { signal: AbortSignal.timeout(3_000) });
  } catch {
    throw new Error('Copilot gateway is not running on 127.0.0.1:8000.');
  }
  const { response, text: raw, proven } = reply;
  let value: any = null;
  try { value = JSON.parse(raw); } catch { /* Handled by the checks below. */ }
  if (!proven) {
    // Unproven text only ever words the refusal.
    if (value?.error?.code === 'gateway_auth_required') {
      throw new Error('COPILOT_GATEWAY_UNVERIFIED: a Copilot gateway started by another Eve installation is listening on port 8000. Close it or restart Windows, then retry in Eve.');
    }
    if (value?.service === 'copilot-eve') {
      throw new Error('COPILOT_GATEWAY_VERSION_MISMATCH: an older Copilot gateway is already listening on port 8000. ' +
        'Do not send a request through the old gateway. Close that gateway or restart Windows, then retry in Eve.');
    }
    throw new Error('Port 8000 is not serving the expected CopilotEve gateway');
  }
  if (!response.ok) throw new Error('Copilot gateway health check failed (HTTP ' + response.status + ')');
  if (value?.service !== 'copilot-eve' || value?.status !== 'ok') throw new Error('Copilot gateway returned invalid health JSON');
  if (value?.gateway_build !== REQUIRED_GATEWAY_BUILD) {
    throw new Error('COPILOT_GATEWAY_VERSION_MISMATCH: a different Copilot gateway build is already listening on port 8000. Close that gateway or restart Windows, then retry in Eve.');
  }
  assertCopilotGatewayDiagnosticsPolicy(value?.diagnostics_enabled);
  const accountType = value?.account_type === 'consumer' || value?.account_type === 'organization' ? value.account_type : 'unknown';
  const models = Array.isArray(value?.models) ? value.models.flatMap((row: any) =>
    typeof row?.id === 'string' && row.id.trim()
      ? [{ id: row.id, name: typeof row.label === 'string' && row.label.trim() ? row.label : row.id }]
      : []) : [];
  const verifiedAliases: string[] = [];
  if (Array.isArray(value?.account_fingerprint_aliases)) {
    for (const alias of value.account_fingerprint_aliases) {
      if (typeof alias === 'string' && /^[a-f0-9]{64}$/.test(alias) && !verifiedAliases.includes(alias)) {
        verifiedAliases.push(alias);
        if (verifiedAliases.length === 4) break;
      }
    }
  }
  const authenticated = value?.authenticated === true;
  const seconds = (field: unknown): number | null => typeof field === 'number' && Number.isFinite(field) ? field : null;
  const health: CopilotHealth = {
    status: typeof value?.status === 'string' ? value.status : 'unknown',
    gatewayBuild: typeof value?.gateway_build === 'string' ? value.gateway_build : null,
    diagnosticsEnabled: value.diagnostics_enabled === true,
    authenticated,
    // `authenticated` stays the authority on a usable token; the state only qualifies an expired one.
    authState: authenticated ? 'ready'
      : accountType === 'unknown' ? 'sign_in_required'
        : value?.auth_state === 'reauth_required' ? 'reauth_required' : 'refreshable',
    accessExpiresIn: seconds(value?.access_expires_in),
    renewableFor: seconds(value?.renewable_for),
    accountType,
    accountFingerprint: typeof value?.account_fingerprint === 'string' && /^[a-f0-9]{64}$/.test(value.account_fingerprint)
      ? value.account_fingerprint : null,
    accountFingerprintAliases: verifiedAliases,
    tenant: typeof value?.tenant === 'string' ? value.tenant : null,
    licenseType: typeof value?.license_type === 'string' ? value.license_type : null,
    scenario: typeof value?.scenario === 'string' ? value.scenario : null,
    discoveryComplete: value?.discovery_complete === true,
    models
  };
  copilotDebug('gateway_health', {
    gateway_build: health.gatewayBuild, authenticated: health.authenticated, auth_state: health.authState,
    access_expires_in: health.accessExpiresIn, renewable_for: health.renewableFor, account_type: health.accountType,
    account_fingerprint: copilotTraceId(health.accountFingerprint), tenant_id: copilotTraceId(health.tenant),
    license_type: health.licenseType, scenario: health.scenario,
    discovery_complete: health.discoveryComplete, models: health.models.map(model => model.id)
  });
  return health;
}

/**
 * Ask the gateway to renew its sign-in: Microsoft's token endpoint and the headless private profile
 * only (the profile only with `profile`). It never sends a chat and never opens a window, so an
 * idle timer may call it. `extend` also lets it try for a new 24-hour chain shortly before the cap.
 */
export async function renewCopilotAuth(
  options: { extend?: boolean; profile?: boolean } = {},
  fetchImpl: typeof fetch = localModelFetch
): Promise<{ state: CopilotRenewal; health: CopilotHealth }> {
  // A person who is waiting gets the token endpoint's answer in seconds; only the idle keeper
  // spends time on the headless profile.
  const extend = options.extend === true;
  const profile = options.profile === true;
  await copilotHealth(fetchImpl); // the listener proves itself, and its build, before any POST
  let reply: Awaited<ReturnType<typeof gatewayRequest>>;
  try {
    // A refresh request and one headless profile attempt are both bounded inside the gateway.
    reply = await gatewayRequest(fetchImpl, '/v1/auth/renew', MAX_MODELS_BYTES, 'Copilot sign-in renewal', {
      body: JSON.stringify({ extend, profile }), signal: AbortSignal.timeout(120_000)
    });
  } catch {
    throw new Error('The Copilot gateway did not finish renewing its sign-in.');
  }
  if (!reply.proven) throw new Error('COPILOT_GATEWAY_UNVERIFIED: the sign-in renewal reply could not be verified.');
  if (!reply.response.ok) throw new Error('Copilot sign-in renewal failed (HTTP ' + reply.response.status + ')');
  let reported: unknown = null;
  try { reported = JSON.parse(reply.text)?.auth_state; } catch { /* The health check below still decides. */ }
  const health = await copilotHealth(fetchImpl);
  const state: CopilotRenewal = health.authenticated ? 'ready'
    : reported === 'offline' || reported === 'account_mismatch' || reported === 'reauth_required' ? reported
      : health.authState;
  copilotDebug('auth_renewal', { state, extend, profile, access_expires_in: health.accessExpiresIn, renewable_for: health.renewableFor });
  return { state, health };
}

/** Why a turn was refused before anything was staged or sent, worded for the chat. */
export function copilotRenewalRefusal(state: CopilotRenewal): string {
  if (state === 'offline') {
    return 'COPILOT_AUTH_OFFLINE: Eve could not reach Microsoft to renew the Copilot sign-in. Nothing was sent; check the connection and send again.';
  }
  if (state === 'account_mismatch') {
    return 'COPILOT_ACCOUNT_CHANGED: Eve\'s Copilot Edge profile is signed in to a different Microsoft account. Nothing was sent. Reconnect Copilot with the original account to continue this chat.';
  }
  return 'COPILOT_REAUTH_REQUIRED: Microsoft needs you to sign in again before Copilot can continue. Nothing was sent. Choose Reconnect Copilot above the message box, then send again.';
}

/** Fail closed if a non-debug Eve would reuse a detached gateway still logging to disk. */
export function assertCopilotGatewayDiagnosticsPolicy(enabled: unknown, flavor: BuildFlavor = BUILD_FLAVOR): void {
  if (flavor !== 'debug' && enabled !== false) {
    throw new Error('COPILOT_GATEWAY_DIAGNOSTICS_UNSAFE: a debug-enabled or unverified Copilot gateway is running. Close that gateway normally or restart Windows before using this non-debug build. No request was sent.');
  }
}

async function sendCopilotRequest(
  model: string,
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
  signal: AbortSignal,
  identity: { conversationId: string | null; accountFingerprint: string } | null,
  fetchImpl: typeof fetch
): Promise<{ text: string; conversationId: string | null }> {
  // The send boundary: no prompt leaves Eve until the listener proves it holds this installation's key.
  await copilotHealth(fetchImpl).catch((error: Error) => {
    copilotDebug('preflight_failed', { error_type: error.name, dispatched: false });
    throw new CopilotNotDispatchedError(error.message);
  });
  if (signal.aborted) throw new CopilotNotDispatchedError('Stopped before the request was sent.');
  const body = JSON.stringify({
    model, messages, stream: false,
    ...(identity ? { conversation_id: identity.conversationId,
      expected_account_fingerprint: identity.accountFingerprint } : {})
  });
  copilotDebug('eve_to_gateway', {
    model, stream: false, message_count: messages.length,
    messages: messages.map(message => ({ role: message.role, ...copilotTraceContent(message.content) })),
    body: copilotTraceContent(body),
    conversation_id: copilotTraceId(identity?.conversationId ?? null),
    account_fingerprint: copilotTraceId(identity?.accountFingerprint ?? null),
    gateway_secret: '[present: redacted]'
  });
  let reply: Awaited<ReturnType<typeof gatewayRequest>>;
  try {
    reply = await gatewayRequest(fetchImpl, '/v1/chat/completions', MAX_REPLY_BYTES, 'Copilot chat', {
      body,
      signal
    });
  } catch (error) {
    copilotDebug('gateway_transport_failure', { dispatched: 'uncertain', aborted: signal.aborted, error_type: (error as Error)?.name ?? 'unknown' });
    if (signal.aborted) throw signal.reason;
    throw new Error('Copilot gateway is unavailable: ' + (error as Error).message);
  }
  const { response, text: raw, proven } = reply;
  copilotDebug('gateway_response', {
    status: response.status, proof_valid: proven, bytes: raw.length,
    outcome: proven ? (response.ok ? 'success' : 'failed') : 'uncertain'
  });
  // An unproven reply never reaches the tool loop, and says nothing reliable about delivery.
  if (!proven) throw new Error('COPILOT_GATEWAY_UNVERIFIED: the Copilot reply could not be verified; result uncertain, do not replay.');
  let parsed: any;
  try { parsed = JSON.parse(raw); } catch { throw new Error('Copilot gateway returned invalid JSON'); }
  if (!response.ok) {
    copilotDebug('gateway_refusal', {
      status: response.status, pre_upstream: REFUSED_BEFORE_UPSTREAM.has(response.status),
      diagnostic_id: copilotTraceId(typeof parsed?.error?.diagnostic_id === 'string' ? parsed.error.diagnostic_id : null),
      error_type: typeof parsed?.error?.type === 'string' ? parsed.error.type.slice(0, 80) : null
    });
    const message = parsed?.error?.message;
    const text = typeof message === 'string' && message.trim() ? message : 'Copilot gateway failed (HTTP ' + response.status + ')';
    throw REFUSED_BEFORE_UPSTREAM.has(response.status) ? new CopilotNotDispatchedError(text) : new Error(text);
  }
  const text = parsed?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new Error('Copilot returned an empty reply');
  const conversationId = typeof parsed?.conversation_id === 'string' ? parsed.conversation_id : null;
  copilotDebug('gateway_result', {
    conversation_id: copilotTraceId(conversationId), reply: copilotTraceContent(text),
    response_keys: parsed && typeof parsed === 'object' ? Object.keys(parsed).filter(key => /^[a-z_]{1,40}$/i.test(key)).slice(0, 20) : []
  });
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
