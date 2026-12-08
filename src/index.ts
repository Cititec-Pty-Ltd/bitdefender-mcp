import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { resolveAuthMode } from './auth.js';
import { createServer } from './server.js';
import { logger } from './utils/logger.js';

// Fail fast on a bad BITDEFENDER_AUTH_MODE rather than on the first tool call.
let authMode: string;
try {
  authMode = resolveAuthMode();
} catch (error) {
  logger.error('Fatal startup error', { error: (error as Error).message });
  process.exit(1);
}

const server = createServer();
const transport = new StdioServerTransport();
await server.connect(transport);
logger.info('Bitdefender GravityZone MCP server started (stdio)', { authMode });
