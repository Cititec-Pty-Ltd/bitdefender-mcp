import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { getCompaniesList, getCompanyDetails, getCredentials, getNetworkInventoryItems } from '../client.js';
import { BitdefenderApiError, type BitdefenderCredentials, type BitdefenderPagedResponse } from '../types.js';
import type { CallToolResult } from './types.js';
import { errorResult, PAGE_PARAMS_PROPERTIES, requireCredentials, textResult } from './shared.js';

/** JSON-RPC "Method not found". */
const METHOD_NOT_FOUND = -32601;

/** Network Inventory item types, as GravityZone returns them in `type`. */
const INVENTORY_TYPE_COMPANY = 1;
const INVENTORY_TYPE_FOLDER = 2;
const COMPANIES_FOLDER_NAME = 'companies';

/** Most pages read while looking for the "Companies" folder (100 items each). */
const MAX_FOLDER_SEARCH_PAGES = 5;

export const COMPANY_TOOLS: Tool[] = [
  {
    name: 'bitdefender_list_companies',
    description:
      "List the companies a GravityZone partner API key can reach. Without companyId, finds the \"Companies\" folder in the Network Inventory (under the key's own company, or under parentId) and lists the client companies in it (type 1: id, name, companyId of the partner, details such as isSuspended and licenseInfo), with page/perPage paging and the usual page/pagesCount/perPage/total/items envelope. Only if there is no such folder does it try the Companies API's getCompaniesList. With companyId, calls getCompanyDetails and returns that one company (name, type 0=partner/1=customer, parentCompanyId, companyPath, riskScore and so on). Company IDs from this tool can be passed as companyId (or parentId) to bitdefender_list_endpoints and bitdefender_list_network_inventory, and as companyId to bitdefender_list_quarantine_items. Listing needs the Network API on the key; companyId needs the Companies API. Read-only.",
    inputSchema: {
      type: 'object',
      properties: {
        companyId: {
          type: 'string',
          description: "Return the details of this one company instead of a list. Use the key's own company ID to see the partner company itself.",
        },
        parentId: {
          type: 'string',
          description:
            "Partner company whose client companies to list (its \"Companies\" folder is found automatically). Defaults to the API key's own company. Ignored when companyId is set.",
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

interface InventoryItem {
  id?: unknown;
  name?: unknown;
  type?: unknown;
}

function isCompaniesFolder(item: unknown): item is InventoryItem & { id: string } {
  if (typeof item !== 'object' || item === null) return false;
  const { id, name, type } = item as InventoryItem;
  return (
    typeof id === 'string' &&
    type === INVENTORY_TYPE_FOLDER &&
    typeof name === 'string' &&
    name.trim().toLowerCase() === COMPANIES_FOLDER_NAME
  );
}

/** The ID of the "Companies" folder (type 2) directly under parentId (default: the key's company), or null. */
async function findCompaniesFolder(creds: BitdefenderCredentials, parentId?: string): Promise<string | null> {
  for (let page = 1; page <= MAX_FOLDER_SEARCH_PAGES; page++) {
    const res = await getNetworkInventoryItems(creds, { parentId, page, perPage: 100 });
    const folder = (res.items ?? []).find(isCompaniesFolder);
    if (folder) return folder.id;
    if (!res.pagesCount || page >= res.pagesCount) break;
  }
  return null;
}

async function listCompanies(creds: BitdefenderCredentials, args: Record<string, unknown>): Promise<CallToolResult> {
  const parentId = (args.parentId as string | undefined) || undefined;
  const page = args.page as number | undefined;
  const perPage = args.perPage as number | undefined;
  const where = parentId ? `under ${parentId}` : "under the API key's company";

  // 1. The partner's "Companies" folder in the Network Inventory. A failure
  //    here (for example a key without the Network API) falls through to
  //    getCompaniesList, and its message is kept for the final error.
  let folderError: string | undefined;
  try {
    const folderId = await findCompaniesFolder(creds, parentId);
    if (folderId) {
      const res: BitdefenderPagedResponse = await getNetworkInventoryItems(creds, { parentId: folderId, page, perPage });
      const items = (res.items ?? []).filter(
        (item) => typeof item === 'object' && item !== null && (item as InventoryItem).type === INVENTORY_TYPE_COMPANY,
      );
      return textResult({ ...res, items, companiesFolderId: folderId });
    }
  } catch (err) {
    folderError = (err as Error).message;
  }

  // 2. Only when there is no such folder: the Companies API.
  try {
    return textResult(await getCompaniesList(creds, { parentId, page, perPage }));
  } catch (err) {
    const folderPart = folderError
      ? `Looking for the "Companies" folder ${where} failed (${folderError})`
      : `There is no "Companies" folder ${where} in the Network Inventory`;
    const listPart =
      err instanceof BitdefenderApiError && err.rpcCode === METHOD_NOT_FOUND
        ? 'and this Control Center does not offer companies/getCompaniesList'
        : `and companies/getCompaniesList failed (${(err as Error).message})`;
    return errorResult(`${folderPart}, ${listPart}. Pass companyId to read one company with getCompanyDetails instead.`);
  }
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
      return await listCompanies(creds!, args);
    }

    return errorResult(`Unknown tool: ${name}`);
  } catch (err) {
    return errorResult((err as Error).message);
  }
}
