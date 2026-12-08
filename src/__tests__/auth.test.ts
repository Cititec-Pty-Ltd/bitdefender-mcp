import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BitdefenderConfigError, buildAuthHeaders, resolveAuthMode } from '../auth.js';
import { jsonRpcCall } from '../client.js';
import { startHttpServer } from '../http.js';
import { BitdefenderAuthError, BitdefenderForbiddenError } from '../types.js';
import { httpErrorResponse, jsonRpcSuccessResponse } from './test-helpers.js';

const KEY = 'secret-key-abc123';
const creds = { apiKey: KEY, accessUrl: 'https://cloud.gravityzone.bitdefender.com' };

describe('resolveAuthMode', () => {
  it('defaults to basic when BITDEFENDER_AUTH_MODE is unset or blank', () => {
    expect(resolveAuthMode({})).toBe('basic');
    expect(resolveAuthMode({ BITDEFENDER_AUTH_MODE: '' })).toBe('basic');
    expect(resolveAuthMode({ BITDEFENDER_AUTH_MODE: '  ' })).toBe('basic');
  });

  it('accepts basic and service, ignoring case and spaces', () => {
    expect(resolveAuthMode({ BITDEFENDER_AUTH_MODE: 'basic' })).toBe('basic');
    expect(resolveAuthMode({ BITDEFENDER_AUTH_MODE: 'service' })).toBe('service');
    expect(resolveAuthMode({ BITDEFENDER_AUTH_MODE: ' Service ' })).toBe('service');
  });

  it('throws a clear BitdefenderConfigError for any other value', () => {
    expect(() => resolveAuthMode({ BITDEFENDER_AUTH_MODE: 'bearer' })).toThrow(BitdefenderConfigError);
    expect(() => resolveAuthMode({ BITDEFENDER_AUTH_MODE: 'bearer' })).toThrow(
      /Invalid BITDEFENDER_AUTH_MODE "bearer".*"basic".*"service"/,
    );
  });
});

describe('buildAuthHeaders', () => {
  it('basic: Authorization Basic base64(key:) and no X-API-Key', () => {
    expect(buildAuthHeaders(KEY, 'basic')).toEqual({
      Authorization: `Basic ${Buffer.from(`${KEY}:`).toString('base64')}`,
    });
  });

  it('service: X-API-Key only, no Authorization header', () => {
    expect(buildAuthHeaders(KEY, 'service')).toEqual({ 'X-API-Key': KEY });
  });
});

describe('jsonRpcCall auth modes', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function sentHeaders(): Record<string, string> {
    return (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
  }

  it('sends HTTP Basic by default (existing deployments unchanged)', async () => {
    vi.stubEnv('BITDEFENDER_AUTH_MODE', '');
    fetchMock.mockResolvedValueOnce(jsonRpcSuccessResponse([]));

    await jsonRpcCall(creds, 'network', 'getCustomGroupsList', {});

    const headers = sentHeaders();
    expect(headers.Authorization).toBe(`Basic ${Buffer.from(`${KEY}:`).toString('base64')}`);
    expect(headers['X-API-Key']).toBeUndefined();
  });

  it('service mode sends X-API-Key to the same JSON-RPC endpoint with no Authorization header', async () => {
    vi.stubEnv('BITDEFENDER_AUTH_MODE', 'service');
    fetchMock.mockResolvedValueOnce(jsonRpcSuccessResponse([]));

    await jsonRpcCall(creds, 'network', 'getCustomGroupsList', {});

    expect(fetchMock.mock.calls[0][0]).toBe('https://cloud.gravityzone.bitdefender.com/v1.0/jsonrpc/network');
    const headers = sentHeaders();
    expect(headers['X-API-Key']).toBe(KEY);
    expect(headers.Authorization).toBeUndefined();
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('rejects an invalid mode without sending a request', async () => {
    vi.stubEnv('BITDEFENDER_AUTH_MODE', 'oauth');

    await expect(jsonRpcCall(creds, 'network', 'getCustomGroupsList', {})).rejects.toThrow(BitdefenderConfigError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('401 names the method and auth mode, never the key', async () => {
    vi.stubEnv('BITDEFENDER_AUTH_MODE', 'service');
    fetchMock.mockResolvedValueOnce(httpErrorResponse(401));

    const err = await jsonRpcCall(creds, 'network', 'getEndpointsList', {}).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(BitdefenderAuthError);
    const message = (err as Error).message;
    expect(message).toContain('getEndpointsList');
    expect(message).toContain('auth mode service');
    expect(message).not.toContain(KEY);
    expect(message).not.toContain(Buffer.from(`${KEY}:`).toString('base64'));
  });

  it('403 names the method and auth mode, never the key', async () => {
    vi.stubEnv('BITDEFENDER_AUTH_MODE', 'basic');
    fetchMock.mockResolvedValueOnce(httpErrorResponse(403));

    const err = await jsonRpcCall(creds, 'companies', 'getCompanyDetails', {}).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(BitdefenderForbiddenError);
    const message = (err as Error).message;
    expect(message).toContain('getCompanyDetails');
    expect(message).toContain('auth mode basic');
    expect(message).toContain('Companies');
    expect(message).not.toContain(KEY);
    expect(message).not.toContain(Buffer.from(`${KEY}:`).toString('base64'));
  });

  it('never writes the key to the log', async () => {
    vi.stubEnv('BITDEFENDER_AUTH_MODE', 'service');
    vi.stubEnv('LOG_LEVEL', 'debug');
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(httpErrorResponse(401));

    await jsonRpcCall(creds, 'network', 'getEndpointsList', {}).catch(() => undefined);

    const logged = logSpy.mock.calls.flat().map(String).join('\n');
    expect(logged).not.toContain(KEY);
  });
});

describe('startup check', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('startHttpServer fails with a clear error on an invalid BITDEFENDER_AUTH_MODE', async () => {
    vi.stubEnv('BITDEFENDER_AUTH_MODE', 'nope');
    await expect(startHttpServer()).rejects.toThrow(/Invalid BITDEFENDER_AUTH_MODE "nope"/);
  });
});
