/**
 * How the GravityZone API key is sent.
 *
 * - `basic` (default): a personal API key (My Account > API keys), sent as
 *   HTTP Basic with the key as the username and an empty password.
 * - `service`: a service API key (Accounts > Service API keys), sent in the
 *   `X-API-Key` header with no Authorization header.
 *
 * Both modes call the same JSON-RPC endpoints under BITDEFENDER_ACCESS_URL.
 */
export type BitdefenderAuthMode = 'basic' | 'service';

export const AUTH_MODE_ENV = 'BITDEFENDER_AUTH_MODE';
const AUTH_MODES: readonly BitdefenderAuthMode[] = ['basic', 'service'];

/** Thrown at startup (and on any call) when BITDEFENDER_AUTH_MODE is set to something unknown. */
export class BitdefenderConfigError extends Error {}

/**
 * Reads BITDEFENDER_AUTH_MODE. Unset or blank means `basic`, so existing
 * deployments keep working. Matching ignores case and surrounding spaces.
 * The error names only the bad value, never the API key.
 */
export function resolveAuthMode(env: NodeJS.ProcessEnv = process.env): BitdefenderAuthMode {
  const raw = env[AUTH_MODE_ENV]?.trim().toLowerCase();
  if (!raw) return 'basic';
  if ((AUTH_MODES as readonly string[]).includes(raw)) return raw as BitdefenderAuthMode;
  throw new BitdefenderConfigError(
    `Invalid ${AUTH_MODE_ENV} "${env[AUTH_MODE_ENV]}": use "basic" (personal API key, the default) ` +
      `or "service" (service API key, sent as X-API-Key).`,
  );
}

/**
 * AUTH_MODE=gateway: credentials arrive with each HTTP request, in the
 * X-Bitdefender-Api-Key and X-Bitdefender-Access-Url headers. In that mode
 * BITDEFENDER_API_KEY / BITDEFENDER_ACCESS_URL in the process environment are
 * never used: they are not request-scoped, so a request without its own
 * headers must not run as whoever configured the process. Any other value
 * (or none) is env mode. Not to be confused with BITDEFENDER_AUTH_MODE above.
 */
export function isGatewayMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AUTH_MODE === 'gateway';
}

/** Request headers that carry the per-request credentials in gateway mode. Node lowercases incoming header names. */
export const GATEWAY_API_KEY_HEADER = 'x-bitdefender-api-key';
export const GATEWAY_ACCESS_URL_HEADER = 'x-bitdefender-access-url';

/** The auth headers for one request. The only place the key is put into a header. */
export function buildAuthHeaders(apiKey: string, mode: BitdefenderAuthMode): Record<string, string> {
  if (mode === 'service') return { 'X-API-Key': apiKey };
  return { Authorization: `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}` };
}
