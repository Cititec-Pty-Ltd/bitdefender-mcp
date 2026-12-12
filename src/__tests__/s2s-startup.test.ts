import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MISSING_S2S_SECRET_ERROR,
  PLACEHOLDER_S2S_SECRET_ERROR,
  resolveBindHost,
  resolveS2sSecret,
  startHttpServer,
} from '../http.js';

describe('resolveS2sSecret (fail closed)', () => {
  it('refuses an empty or blank secret without MCP_ALLOW_INSECURE_DEV', () => {
    expect(() => resolveS2sSecret({})).toThrow(MISSING_S2S_SECRET_ERROR);
    expect(() => resolveS2sSecret({ CONDUIT_S2S_SECRET: '   ' })).toThrow(MISSING_S2S_SECRET_ERROR);
    expect(() => resolveS2sSecret({ MCP_ALLOW_INSECURE_DEV: 'true' })).toThrow(MISSING_S2S_SECRET_ERROR);
  });

  it('allows an empty secret only with MCP_ALLOW_INSECURE_DEV=1', () => {
    expect(resolveS2sSecret({ MCP_ALLOW_INSECURE_DEV: '1' })).toBe('');
  });

  it('refuses a known placeholder, even with MCP_ALLOW_INSECURE_DEV=1', () => {
    expect(() => resolveS2sSecret({ CONDUIT_S2S_SECRET: 'ChangeMe' })).toThrow(PLACEHOLDER_S2S_SECRET_ERROR);
    expect(() =>
      resolveS2sSecret({ CONDUIT_S2S_SECRET: 'secret', MCP_ALLOW_INSECURE_DEV: '1' }),
    ).toThrow(PLACEHOLDER_S2S_SECRET_ERROR);
  });

  it('returns a real secret trimmed', () => {
    expect(resolveS2sSecret({ CONDUIT_S2S_SECRET: '  abc123def456  ' })).toBe('abc123def456');
  });
});

describe('resolveBindHost', () => {
  it('keeps MCP_HTTP_HOST, default 0.0.0.0, when a real secret is set', () => {
    expect(resolveBindHost('s', {})).toBe('0.0.0.0');
    expect(resolveBindHost('s', { MCP_HTTP_HOST: '10.0.0.5' })).toBe('10.0.0.5');
  });

  it('forces 127.0.0.1 without a secret, whatever MCP_HTTP_HOST says', () => {
    expect(resolveBindHost('', {})).toBe('127.0.0.1');
    expect(resolveBindHost('', { MCP_HTTP_HOST: '0.0.0.0' })).toBe('127.0.0.1');
  });
});

describe('startHttpServer without a secret', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('rejects instead of listening unauthenticated', async () => {
    vi.stubEnv('CONDUIT_S2S_SECRET', '');
    vi.stubEnv('MCP_ALLOW_INSECURE_DEV', '');
    await expect(startHttpServer()).rejects.toThrow(MISSING_S2S_SECRET_ERROR);
  });
});
