/** A test gateway that holds the installation's key and answers with the real proof. */
import { gatewayResponseProof, REQUIRED_GATEWAY_BUILD } from '../src/main/copilot-client.js';

export const TEST_GATEWAY_KEY = 'k'.repeat(64);

export async function signGatewayReply(key: string, init: RequestInit | undefined, response: Response): Promise<Response> {
  const nonce = new Headers(init?.headers).get('x-eve-gateway-auth')?.split('.')[2] ?? '';
  const text = await response.text();
  const headers = new Headers(response.headers);
  headers.set('x-eve-gateway-proof', gatewayResponseProof(key, nonce, response.status, text));
  return new Response(text, { status: response.status, headers });
}

export const healthReply = (fields: Record<string, unknown> = {}): Response => Response.json({
  service: 'copilot-eve', status: 'ok', gateway_build: REQUIRED_GATEWAY_BUILD, authenticated: true, ...fields
});

/** Signs every reply of `handler`. */
export const signedGateway = (handler: typeof fetch): typeof fetch => async (resource, init) =>
  signGatewayReply(TEST_GATEWAY_KEY, init, await handler(resource, init));

/** Also answers the health check that precedes every send, so `handler` sees only the send. */
export const provenGateway = (handler: typeof fetch): typeof fetch => signedGateway(async (resource, init) =>
  String(resource).endsWith('/health') ? healthReply() : handler(resource, init));
