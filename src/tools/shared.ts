import type { BitdefenderCredentials } from '../types.js';
import type { CallToolResult } from './types.js';
import { isGatewayMode } from '../auth.js';

export function textResult(value: unknown): CallToolResult {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return { content: [{ type: 'text', text }] };
}

export function errorResult(message: string): CallToolResult {
  return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
}

/** Returns an error CallToolResult if credentials are missing, else null. */
export function requireCredentials(creds: BitdefenderCredentials | null): CallToolResult | null {
  if (!creds && isGatewayMode()) {
    return errorResult(
      'No Bitdefender credentials in this request. In gateway mode (AUTH_MODE=gateway) they come only from the X-Bitdefender-Api-Key and X-Bitdefender-Access-Url request headers.'
    );
  }
  if (!creds) {
    return errorResult('No Bitdefender credentials configured. Set BITDEFENDER_API_KEY and BITDEFENDER_ACCESS_URL.');
  }
  return null;
}

/** Input-schema fragment for a child-company scope (partner keys). */
export const COMPANY_ID_PROPERTY = {
  companyId: {
    type: 'string',
    description:
      "Company ID (from bitdefender_list_companies) to list under, for a partner key reaching a child company. Same as passing it as parentId; give one or the other.",
  },
} as const;

/**
 * Resolves the container ID from parentId and its companyId alias. GravityZone's
 * parentId takes either a group ID or a company ID, so companyId is just
 * a clearer name for the second case.
 */
export function resolveParentId(args: Record<string, unknown>): { parentId?: string } | { error: CallToolResult } {
  const parentId = (args.parentId as string | undefined) || undefined;
  const companyId = (args.companyId as string | undefined) || undefined;
  if (parentId && companyId && parentId !== companyId) {
    return {
      error: errorResult('Give either parentId or companyId, not both: GravityZone takes a single parentId (a group or company ID).'),
    };
  }
  return { parentId: parentId ?? companyId };
}

/** Shared input-schema fragment for the paginated list endpoints. */
export const PAGE_PARAMS_PROPERTIES = {
  page: { type: 'number', description: 'Results page number (1-based). Defaults to 1.' },
  perPage: { type: 'number', description: 'Items per page (max 100). Defaults to 30.' },
} as const;
