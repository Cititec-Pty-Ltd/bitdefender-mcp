import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer } from './server.js';
import { GATEWAY_ACCESS_URL_HEADER, GATEWAY_API_KEY_HEADER, isGatewayMode as readGatewayMode, resolveAuthMode } from './auth.js';
import { runWithCredentials } from './client.js';
import { logger } from './utils/logger.js';
import { MAX_REQUEST_BODY_BYTES } from './input-limits.js';
import { verifyS2sHeader, S2S_HEADER } from './s2s-verify.js';

/**
 * Fail closed on the gateway's service-to-service secret.
 *
 * An empty CONDUIT_S2S_SECRET used to skip the X-Gateway-S2S check while
 * still binding 0.0.0.0. Startup now refuses unless the secret is set and is
 * not a known placeholder. MCP_ALLOW_INSECURE_DEV=1 is the only bypass for an
 * empty secret: it logs a warning, does not enforce S2S, and binds 127.0.0.1
 * even when MCP_HTTP_HOST is a wider address. A known placeholder is never
 * accepted, including when that flag is set. The secret is never logged.
 * Same behaviour as the other Cititec fork HTTP transports (unifi, dialpad).
 */
const KNOWN_PLACEHOLDER_SECRETS = new Set([
  'replace-with-a-real-secret',
  'your-s2s-secret',
  'your-secret',
  'changeme',
  'change-me',
  'placeholder',
  'secret',
  'example',
  'replace-me',
  's2s-secret',
]);

const LOOPBACK_HOST = '127.0.0.1';

/** Body of the 401 a gateway-mode request gets when it does not carry both credential headers. */
export const MISSING_GATEWAY_CREDENTIALS = {
  error: 'Missing credentials',
  message: 'Gateway mode requires the X-Bitdefender-Api-Key and X-Bitdefender-Access-Url headers',
  required: ['X-Bitdefender-Api-Key', 'X-Bitdefender-Access-Url'],
};

/** One non-blank header value, trimmed; undefined when absent, blank or repeated. */
function credentialHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export const MISSING_S2S_SECRET_ERROR =
  'Refusing to start HTTP transport: CONDUIT_S2S_SECRET is empty. ' +
  'Set CONDUIT_S2S_SECRET to the gateway-provisioned secret (openssl rand -hex 32), ' +
  'or set MCP_ALLOW_INSECURE_DEV=1 for local development only.';

export const PLACEHOLDER_S2S_SECRET_ERROR =
  'Refusing to start HTTP transport: CONDUIT_S2S_SECRET is a known placeholder. ' +
  'Generate a secret with `openssl rand -hex 32` and set CONDUIT_S2S_SECRET to that value.';

const INSECURE_DEV_WARNING =
  'SECURITY WARNING: CONDUIT_S2S_SECRET is empty and MCP_ALLOW_INSECURE_DEV=1. ' +
  'HTTP /mcp is starting with service-to-service authentication DISABLED, bound to 127.0.0.1 only. ' +
  'Local development only; do not expose this port.';

/** 127.0.0.1, the rest of 127.0.0.0/8, localhost, and ::1. */
function isLoopbackBindHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[(.+)\]$/, '$1');
  if (normalized === 'localhost' || normalized === '::1') return true;
  const bare = normalized.startsWith('::ffff:') ? normalized.slice('::ffff:'.length) : normalized;
  const parts = bare.split('.');
  if (parts.length !== 4) return false;
  if (parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false;
  return parts[0] === '127';
}

/** Returns the secret, or '' only under MCP_ALLOW_INSECURE_DEV=1. Throws otherwise. */
export function resolveS2sSecret(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.CONDUIT_S2S_SECRET ?? '').trim();
  if (raw && KNOWN_PLACEHOLDER_SECRETS.has(raw.toLowerCase())) {
    throw new Error(PLACEHOLDER_S2S_SECRET_ERROR);
  }
  if (raw) return raw;
  if (env.MCP_ALLOW_INSECURE_DEV === '1') return '';
  throw new Error(MISSING_S2S_SECRET_ERROR);
}

/** No real secret: force 127.0.0.1. A real secret honours MCP_HTTP_HOST (default 0.0.0.0). */
export function resolveBindHost(s2sSecret: string, env: NodeJS.ProcessEnv = process.env): string {
  const configured = (env.MCP_HTTP_HOST ?? '').trim();
  if (s2sSecret) return configured || '0.0.0.0';
  if (configured && !isLoopbackBindHost(configured)) {
    logger.error(
      `WARNING: MCP_HTTP_HOST=${configured} is not a loopback address. ` +
        'MCP_ALLOW_INSECURE_DEV=1 without CONDUIT_S2S_SECRET cannot listen there. ' +
        `Binding ${LOOPBACK_HOST} only.`
    );
  }
  return LOOPBACK_HOST;
}

/**
 * Binds the HTTP listener to MCP_HTTP_HOST:MCP_HTTP_PORT.
 *
 * @returns Resolves with the running HTTP server once it is listening; rejects
 * if the listener emits a startup error.
 */
export async function startHttpServer(): Promise<HttpServer> {
  // Rejects (and the entry point exits) on a bad BITDEFENDER_AUTH_MODE.
  const bitdefenderAuthMode = resolveAuthMode();
  // Rejects (and the entry point exits) when CONDUIT_S2S_SECRET is missing or a placeholder.
  const S2S_SECRET = resolveS2sSecret();
  const port = parseInt(process.env.MCP_HTTP_PORT || '8080', 10);
  const host = resolveBindHost(S2S_SECRET);
  if (!S2S_SECRET) {
    // error level so LOG_LEVEL=warn|error cannot hide the bypass.
    logger.error(INSECURE_DEV_WARNING);
  }
  const isGatewayMode = readGatewayMode();

  const httpServer = createHttpServer(async (req, res) => {
    // Only the path is used, so parse against a fixed base rather than the
    // client-supplied Host header. A target that still cannot be parsed (e.g. "//")
    // must answer 400, never throw out of the listener.
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Bad request' }));
      return;
    }

    if (url.pathname === '/health') {
      // /health is container LIVENESS, not credential-readiness, and it is
      // unauthenticated: it does not read credentials and does not say
      // whether any are configured.
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'ok',
          transport: 'http',
          mode: isGatewayMode ? 'gateway' : 'standalone',
          timestamp: new Date().toISOString(),
        })
      );
      return;
    }

    if (url.pathname !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found', endpoints: ['/mcp', '/health'] }));
      return;
    }

    // S2S_SECRET is empty only under MCP_ALLOW_INSECURE_DEV=1 on loopback.
    if (S2S_SECRET && !verifyS2sHeader(req.headers[S2S_HEADER] as string | undefined, S2S_SECRET)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: 'Missing or invalid X-Gateway-S2S header: this endpoint only accepts requests signed by the gateway.',
        })
      );
      return;
    }

    // Gateway mode: every request must bring both credential headers. One
    // without them is refused here and never falls back to BITDEFENDER_* in
    // the process environment, which is not request-scoped.
    const apiKey = isGatewayMode ? credentialHeader(req.headers[GATEWAY_API_KEY_HEADER]) : undefined;
    const accessUrl = isGatewayMode ? credentialHeader(req.headers[GATEWAY_ACCESS_URL_HEADER]) : undefined;
    if (isGatewayMode && (!apiKey || !accessUrl)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(MISSING_GATEWAY_CREDENTIALS));
      return;
    }

    // Body cap runs only after S2S (and, in gateway mode, the credential check) passes so unauthenticated callers still get 401.
    const contentLength = Number(req.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BODY_BYTES) {
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32600, message: `Request body exceeds ${MAX_REQUEST_BODY_BYTES} bytes` },
          id: null,
        })
      );
      return;
    }


    const handle = async () => {
      // SECURITY-CRITICAL invariant: this transport MUST stay stateless
      // (sessionIdGenerator: undefined + enableJsonResponse: true).
      // Per-request tenant credentials are carried in an AsyncLocalStorage
      // context opened by runWithCredentials() below. A stateless
      // request->single-response flow keeps the tool call inside that
      // context - switching to a stateful/SSE transport would let a
      // long-lived connection serve later messages under a stale/foreign
      // credential context.
      const server = createServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
      });
      res.on('close', () => {
        transport.close();
        server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res);
    };

    if (isGatewayMode && apiKey && accessUrl) {
      await runWithCredentials({ apiKey, accessUrl }, handle);
    } else {
      // Env mode: tools read BITDEFENDER_API_KEY / BITDEFENDER_ACCESS_URL.
      await handle();
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, () => {
      logger.info(`HTTP streaming server listening on ${host}:${port}`, { authMode: bitdefenderAuthMode });
      resolve();
    });
  });

  return httpServer;
}

// Entry point. Vitest imports this module to call startHttpServer, so skip the
// CLI entrypoint there. `node dist/http.js` still starts HTTP or stdio.
if (process.env.VITEST !== 'true') {
  if (process.env.MCP_TRANSPORT === 'http') {
    startHttpServer().catch((error) => {
      logger.error('Fatal startup error', { error: (error as Error).message });
      process.exit(1);
    });
  } else {
    await import('./index.js');
  }
}
