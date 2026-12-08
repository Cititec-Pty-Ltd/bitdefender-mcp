import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { getCompaniesList, getCompanyDetails, getCredentials } from '../client.js';
import { BitdefenderApiError } from '../types.js';
import type { CallToolResult } from './types.js';
import { errorResult, PAGE_PARAMS_PROPERTIES, requireCredentials, textResult } from './shared.js';

/** JSON-RPC "Method not found". */
const METHOD_NOT_FOUND = -32601;

export const COMPANY_TOOLS: Tool[] = [
  {
    name: 'bitdefender_list_companies',
    description:
      "List the companies a GravityZone partner API key can reach (Companies API). Without companyId, calls getCompaniesList: the child companies under parentId, or under the key's own company when parentId is omitted. With companyId, calls getCompanyDetails and returns that one company (name, type 0=partner/1=customer, suspended flag, and so on). Company IDs from this tool can be passed as companyId (or parentId) to bitdefender_list_endpoints and bitdefender_list_network_inventory, and as companyId to bitdefender_list_quarantine_items. Needs an API key with the Companies API enabled. Read-only.",
    inputSchema: {
      type: 'object',
      properties: {
        companyId: {
          type: 'string',
          description: "Return the details of this one company instead of a list. Use the key's own company ID to see the partner company itself.",
        },
        parentId: {
          type: 'string',
          description: "Partner company whose child companies to list. Defaults to the API key's own company. Ignored when companyId is set.",
        },
        ...PAGE_PARAMS_PROPERTIES,
      },
    },
  },
];

const TOOL_NAMES = new Set(COMPANY_TOOLS.map((t) => t.name));
export function isCompanyTool(name: string): boolean {
  return TOOL_NAMES.has(name);
}

export async function handleCompanyTool(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  const creds = getCredentials();
  const missing = requireCredentials(creds);
  if (missing) return missing;

  try {
    if (name === 'bitdefender_list_companies') {
      const companyId = args.companyId as string | undefined;
      if (companyId) {
        return textResult(await getCompanyDetails(creds!, { companyId }));
      }
      try {
        return textResult(
          await getCompaniesList(creds!, {
            parentId: args.parentId as string | undefined,
            page: args.page as number | undefined,
            perPage: args.perPage as number | undefined,
          }),
        );
      } catch (err) {
        if (err instanceof BitdefenderApiError && err.rpcCode === METHOD_NOT_FOUND) {
          return errorResult(
            'This Control Center does not offer companies/getCompaniesList. ' +
              'Pass companyId to read one company with getCompanyDetails instead.',
          );
        }
        throw err;
      }
    }

    return errorResult(`Unknown tool: ${name}`);
  } catch (err) {
    return errorResult((err as Error).message);
  }
}
