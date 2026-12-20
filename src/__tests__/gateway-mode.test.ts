/**
 * Gateway mode (AUTH_MODE=gateway) takes credentials from the request headers
 * only. A request without them is refused with 401 and never runs with
 * BITDEFENDER_API_KEY / BITDEFENDER_ACCESS_URL from the process environment.
 * Env mode keeps reading the environment. /health says nothing about
 * credentials.
 */

import { createHmac } from 'node:crypto';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isGatewayMode } from '../auth.js';
import { getCredentials, runWithCredentials } from '../client.js';
import { MISSING_GATEWAY_CREDENTIALS, startHttpServer } from '../http.js';
import { requireCredentials } from '../tools/shared.js';
import { jsonRpcSuccessResponse, textOf } from './test-helpers.js';

const S2S_SECRET = 'gateway-mode-test-secret-5d1e';
const ENV_KEY = 'env-key-000';
const ENV_URL = 'https://env.gravityzone.example';
const REQUEST_KEY = 'request-key-111';
const REQUEST_URL = 'https://request.gravityzone.example';

const servers: Server[] = [];
const fetchMock = vi.fn();

function s2s(): string {
  const message = `t=${Math.floor(Date.now() / 1000)}`;
  return `${message},v1=${createHmac('sha256', S2S_SECRET).update(message).digest('hex')}`;
}

function send(port: number, method: 'GET' | 'POST', path: string, headers: Record<string, string>, body = '') {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'content-length': String(Buffer.byteLength(body)),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

const post = (port: number, headers: Record<string, string>, body: unknown) =>
  send(port, 'POST', '/mcp', headers, JSON.stringify(body));

const LIST_TOOLS = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const CALL_TOOL = {
  jsonrpc: '2.0',
  id: 2,
  method: 'tools/call',
  params: { name: 'bitdefender_list_policies', arguments: {} },
};

async function listen(): Promise<number> {
  const server = await startHttpServer();
  servers.push(server);
  return (server.address() as AddressInfo).port;
}

/** The URL and auth header of the one request sent to GravityZone. */
function sentToGravityZone(): { url: string; authorization?: string } {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, authorization: (init.headers as Record<string, string>).Authorization };
}

const basic = (key: string) => `Basic ${Buffer.from(`${key}:`).toString('base64')}`;

beforeEach(() => {
  vi.stubEnv('CONDUIT_S2S_SECRET', S2S_SECRET);
  vi.stubEnv('MCP_ALLOW_INSECURE_DEV', '');
  vi.stubEnv('MCP_HTTP_PORT', '0');
  vi.stubEnv('MCP_HTTP_HOST', '127.0.0.1');
  vi.stubEnv('BITDEFENDER_AUTH_MODE', '');
  // The process has credentials of its own in every test: gateway mode must not use them.
  vi.stubEnv('BITDEFENDER_API_KEY', ENV_KEY);
  vi.stubEnv('BITDEFENDER_ACCESS_URL', ENV_URL);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => jsonRpcSuccessResponse({ page: 1, pagesCount: 1, perPage: 30, total: 0, items: [] }));
});

afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('gateway mode (AUTH_MODE=gateway) over HTTP', () => {
  beforeEach(() => {
    vi.stubEnv('AUTH_MODE', 'gateway');
  });

  it('answers 401 without the credential headers and never uses the environment credentials', async () => {
    const port = await listen();
    for (const body of [LIST_TOOLS, CALL_TOOL]) {
      const res = await post(port, { 'x-gateway-s2s': s2s() }, body);
      expect(res.status).toBe(401);
      expect(JSON.parse(res.body)).toEqual(MISSING_GATEWAY_CREDENTIALS);
      expect(res.body).not.toContain(ENV_KEY);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 401 when only one header is sent, or one is blank', async () => {
    const port = await listen();
    const cases: Record<string, string>[] = [
      { 'x-bitdefender-api-key': REQUEST_KEY },
      { 'x-bitdefender-access-url': REQUEST_URL },
      { 'x-bitdefender-api-key': '   ', 'x-bitdefender-access-url': REQUEST_URL },
      { 'x-bitdefender-api-key': REQUEST_KEY, 'x-bitdefender-access-url': '' },
    ];
    for (const headers of cases) {
      const res = await post(port, { 'x-gateway-s2s': s2s(), ...headers }, CALL_TOOL);
      expect(res.status).toBe(401);
      expect(JSON.parse(res.body).error).toBe('Missing credentials');
      expect(res.body).not.toContain(REQUEST_KEY);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('checks the gateway signature before the credential headers', async () => {
    const port = await listen();
    const res = await post(port, {}, CALL_TOOL);
    expect(res.status).toBe(401);
    expect(JSON.parse(res.body).error).toContain('X-Gateway-S2S');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('runs a request with both headers under those credentials, not the environment ones', async () => {
    const port = await listen();
    const res = await post(
      port,
      { 'x-gateway-s2s': s2s(), 'x-bitdefender-api-key': REQUEST_KEY, 'x-bitdefender-access-url': REQUEST_URL },
      CALL_TOOL,
    );
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).result.isError).toBeUndefined();
    const sent = sentToGravityZone();
    expect(sent.url).toBe(`${REQUEST_URL}/v1.0/jsonrpc/policies`);
    expect(sent.authorization).toBe(basic(REQUEST_KEY));
  });
});

describe('env mode over HTTP (no gateway)', () => {
  it.each([undefined, 'env'])('AUTH_MODE=%s: uses the environment credentials, with no headers needed', async (mode) => {
    vi.stubEnv('AUTH_MODE', mode as string);
    const port = await listen();
    const list = await post(port, { 'x-gateway-s2s': s2s() }, LIST_TOOLS);
    expect(list.status).toBe(200);
    expect(JSON.parse(list.body).result.tools.length).toBeGreaterThan(0);

    const res = await post(port, { 'x-gateway-s2s': s2s() }, CALL_TOOL);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).result.isError).toBeUndefined();
    const sent = sentToGravityZone();
    expect(sent.url).toBe(`${ENV_URL}/v1.0/jsonrpc/policies`);
    expect(sent.authorization).toBe(basic(ENV_KEY));
  });

  it('ignores credential headers, as before', async () => {
    vi.stubEnv('AUTH_MODE', 'env');
    const port = await listen();
    const res = await post(
      port,
      { 'x-gateway-s2s': s2s(), 'x-bitdefender-api-key': REQUEST_KEY, 'x-bitdefender-access-url': REQUEST_URL },
      CALL_TOOL,
    );
    expect(res.status).toBe(200);
    expect(sentToGravityZone()).toEqual({ url: `${ENV_URL}/v1.0/jsonrpc/policies`, authorization: basic(ENV_KEY) });
  });
});

describe('getCredentials', () => {
  it('reads only AUTH_MODE=gateway as gateway mode', () => {
    expect(isGatewayMode({ AUTH_MODE: 'gateway' })).toBe(true);
    expect(isGatewayMode({ AUTH_MODE: 'env' })).toBe(false);
    expect(isGatewayMode({})).toBe(false);
  });

  it('gateway mode: request credentials or nothing, never the environment', () => {
    vi.stubEnv('AUTH_MODE', 'gateway');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(getCredentials()).toBeNull();
    const scoped = { apiKey: REQUEST_KEY, accessUrl: REQUEST_URL };
    expect(runWithCredentials(scoped, () => getCredentials())).toEqual(scoped);
    // An incomplete request context does not fall back either.
    expect(runWithCredentials({ apiKey: REQUEST_KEY, accessUrl: '' }, () => getCredentials())).toBeNull();

    const result = requireCredentials(getCredentials())!;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('X-Bitdefender-Api-Key');
    expect(textOf(result)).not.toContain(ENV_KEY);
  });

  it('env mode: the environment, or request credentials when a caller scopes them', () => {
    vi.stubEnv('AUTH_MODE', '');
    expect(getCredentials()).toEqual({ apiKey: ENV_KEY, accessUrl: ENV_URL });
    const scoped = { apiKey: REQUEST_KEY, accessUrl: REQUEST_URL };
    expect(runWithCredentials(scoped, () => getCredentials())).toEqual(scoped);
    expect(requireCredentials(getCredentials())).toBeNull();
  });
});

describe('/health', () => {
  it.each(['gateway', 'env'])('AUTH_MODE=%s: answers ok without saying whether credentials are configured', async (mode) => {
    vi.stubEnv('AUTH_MODE', mode);
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const port = await listen();
    logSpy.mockClear();
    const res = await send(port, 'GET', '/health', {});
    expect(res.status).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.status).toBe('ok');
    expect(Object.keys(body).sort()).toEqual(['mode', 'status', 'timestamp', 'transport']);
    expect(res.body).not.toMatch(/credential|configured/i);
    expect(res.body).not.toContain(ENV_KEY);
    // It no longer reads the credentials at all (no "Missing credentials" log line per probe).
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('gives the same answer whether or not the process has credentials', async () => {
    vi.stubEnv('AUTH_MODE', 'env');
    const port = await listen();
    const withCreds = JSON.parse((await send(port, 'GET', '/health', {})).body);
    vi.stubEnv('BITDEFENDER_API_KEY', '');
    vi.stubEnv('BITDEFENDER_ACCESS_URL', '');
    const without = JSON.parse((await send(port, 'GET', '/health', {})).body);
    delete withCreds.timestamp;
    delete without.timestamp;
    expect(without).toEqual(withCreds);
  });
});
