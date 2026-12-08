import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithCredentials } from '../client.js';
import { handleCompanyTool } from '../tools/companies.js';
import { handleNetworkTool } from '../tools/network.js';
import { handleQuarantineTool } from '../tools/quarantine.js';
import { httpErrorResponse, jsonRpcErrorResponse, jsonRpcSuccessResponse, textOf } from './test-helpers.js';

const creds = { apiKey: 'key-1', accessUrl: 'https://cloud.gravityzone.bitdefender.com' };
const COMPANIES_URL = 'https://cloud.gravityzone.bitdefender.com/v1.0/jsonrpc/companies';
const CHILD = '5e0f00000000000000000001';

describe('partner companies', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function sent(i = 0): { url: string; body: { method: string; params: Record<string, unknown> } } {
    const [url, init] = fetchMock.mock.calls[i] as [string, RequestInit];
    return { url, body: JSON.parse(init.body as string) };
  }

  describe('bitdefender_list_companies', () => {
    const PARTNER = '5e0f000000000000000000aa';
    const FOLDER = '5e0f000000000000000000bb';
    const NETWORK_FOLDER = '5e0f000000000000000000cc';
    const NETWORK_URL = 'https://cloud.gravityzone.bitdefender.com/v1.0/jsonrpc/network';

    /** The root of a partner key's Network Inventory: a "Companies" and a "Network" folder. */
    function rootPage(): Response {
      return jsonRpcSuccessResponse({
        page: 1,
        pagesCount: 1,
        perPage: 100,
        total: 2,
        items: [
          { id: FOLDER, name: 'Companies', type: 2, parentId: PARTNER, companyId: PARTNER },
          { id: NETWORK_FOLDER, name: 'Network', type: 2, parentId: PARTNER, companyId: PARTNER },
        ],
      });
    }

    it('without companyId, lists the type-1 companies in the root "Companies" folder with the same paging', async () => {
      fetchMock.mockResolvedValueOnce(rootPage()).mockResolvedValueOnce(
        jsonRpcSuccessResponse({
          page: 2,
          pagesCount: 13,
          perPage: 5,
          total: 65,
          items: [
            { id: CHILD, name: 'Example Co', type: 1, companyId: PARTNER, details: { isSuspended: false } },
            { id: '5e0f000000000000000000dd', name: 'Sample Pty', type: 1, companyId: PARTNER },
          ],
        }),
      );

      const result = await runWithCredentials(creds, () =>
        handleCompanyTool('bitdefender_list_companies', { page: 2, perPage: 5 }),
      );

      expect(result.isError).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(sent(0).url).toBe(NETWORK_URL);
      expect(sent(0).body.method).toBe('getNetworkInventoryItems');
      expect(sent(0).body.params.parentId).toBeUndefined();
      expect(sent(1).url).toBe(NETWORK_URL);
      expect(sent(1).body.params).toEqual({ parentId: FOLDER, page: 2, perPage: 5 });
      const out = JSON.parse(textOf(result));
      expect(out).toMatchObject({ page: 2, pagesCount: 13, perPage: 5, total: 65, companiesFolderId: FOLDER });
      expect(out.items.map((i: { name: string }) => i.name)).toEqual(['Example Co', 'Sample Pty']);
    });

    it('looks for the folder under parentId when one is given, and keeps only type-1 items', async () => {
      fetchMock.mockResolvedValueOnce(rootPage()).mockResolvedValueOnce(
        jsonRpcSuccessResponse({
          page: 1,
          pagesCount: 1,
          perPage: 30,
          total: 2,
          items: [
            { id: CHILD, name: 'Example Co', type: 1 },
            { id: 'g9', name: 'Some group', type: 4 },
          ],
        }),
      );

      const result = await runWithCredentials(creds, () =>
        handleCompanyTool('bitdefender_list_companies', { parentId: PARTNER }),
      );

      expect(sent(0).body.params.parentId).toBe(PARTNER);
      expect(sent(1).body.params.parentId).toBe(FOLDER);
      expect(JSON.parse(textOf(result)).items).toEqual([{ id: CHILD, name: 'Example Co', type: 1 }]);
    });

    it('searches further pages of the root for the folder', async () => {
      fetchMock
        .mockResolvedValueOnce(
          jsonRpcSuccessResponse({ page: 1, pagesCount: 2, perPage: 100, total: 101, items: [{ id: 'x', name: 'Network', type: 2 }] }),
        )
        .mockResolvedValueOnce(
          jsonRpcSuccessResponse({ page: 2, pagesCount: 2, perPage: 100, total: 101, items: [{ id: FOLDER, name: 'Companies', type: 2 }] }),
        )
        .mockResolvedValueOnce(jsonRpcSuccessResponse({ page: 1, pagesCount: 1, perPage: 30, total: 0, items: [] }));

      const result = await runWithCredentials(creds, () => handleCompanyTool('bitdefender_list_companies', {}));

      expect(result.isError).toBeUndefined();
      expect(sent(1).body.params.page).toBe(2);
      expect(sent(2).body.params.parentId).toBe(FOLDER);
    });

    it('falls back to companies/getCompaniesList only when there is no "Companies" folder', async () => {
      fetchMock
        .mockResolvedValueOnce(
          // A folder must be type 2: a company named "Companies" does not count.
          jsonRpcSuccessResponse({ page: 1, pagesCount: 1, perPage: 100, total: 1, items: [{ id: 'c1', name: 'Companies', type: 1 }] }),
        )
        .mockResolvedValueOnce(
          jsonRpcSuccessResponse({ page: 2, pagesCount: 2, perPage: 50, total: 51, items: [{ id: CHILD, name: 'Example Co' }] }),
        );

      const result = await runWithCredentials(creds, () =>
        handleCompanyTool('bitdefender_list_companies', { parentId: 'p1', page: 2, perPage: 50 }),
      );

      expect(result.isError).toBeUndefined();
      const { url, body } = sent(1);
      expect(url).toBe(COMPANIES_URL);
      expect(body.method).toBe('getCompaniesList');
      expect(body.params).toEqual({ parentId: 'p1', page: 2, perPage: 50 });
      expect(JSON.parse(textOf(result)).items[0].id).toBe(CHILD);
    });

    it('with companyId, calls getCompanyDetails for that one company', async () => {
      fetchMock.mockResolvedValueOnce(jsonRpcSuccessResponse({ id: CHILD, name: 'Example Co', type: 1 }));

      const result = await runWithCredentials(creds, () =>
        handleCompanyTool('bitdefender_list_companies', { companyId: CHILD, parentId: 'ignored' }),
      );

      const { url, body } = sent();
      expect(url).toBe(COMPANIES_URL);
      expect(body.method).toBe('getCompanyDetails');
      expect(body.params).toEqual({ companyId: CHILD });
      expect(JSON.parse(textOf(result)).type).toBe(1);
    });

    it('a clear error when there is no folder and no getCompaniesList', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonRpcSuccessResponse({ page: 1, pagesCount: 1, perPage: 100, total: 0, items: [] }))
        .mockResolvedValueOnce(jsonRpcErrorResponse(-32601, 'Method not found'));

      const result = await runWithCredentials(creds, () => handleCompanyTool('bitdefender_list_companies', {}));

      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/no "Companies" folder.*does not offer companies\/getCompaniesList.*companyId/s);
    });

    it('when the folder lookup fails (no Network API), tries getCompaniesList and reports both failures', async () => {
      fetchMock.mockResolvedValueOnce(httpErrorResponse(403)).mockResolvedValueOnce(httpErrorResponse(403));

      const result = await runWithCredentials(creds, () => handleCompanyTool('bitdefender_list_companies', {}));

      expect(result.isError).toBe(true);
      expect(sent(1).url).toBe(COMPANIES_URL);
      expect(textOf(result)).toMatch(/"Network" API.*"Companies" API/s);
    });

    it('companyId with a 403 points at the Companies API permission', async () => {
      fetchMock.mockResolvedValueOnce(httpErrorResponse(403));

      const result = await runWithCredentials(creds, () => handleCompanyTool('bitdefender_list_companies', { companyId: CHILD }));

      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/"Companies" API/);
    });
  });

  describe('company ID on list tools', () => {
    it.each(['bitdefender_list_endpoints', 'bitdefender_list_network_inventory'])(
      '%s sends companyId as parentId',
      async (tool) => {
        fetchMock.mockResolvedValueOnce(jsonRpcSuccessResponse({ items: [] }));

        const result = await runWithCredentials(creds, () => handleNetworkTool(tool, { companyId: CHILD }));

        expect(result.isError).toBeUndefined();
        expect(sent().body.params.parentId).toBe(CHILD);
        expect(sent().body.params).not.toHaveProperty('companyId');
      },
    );

    it('still accepts a company ID passed as parentId', async () => {
      fetchMock.mockResolvedValueOnce(jsonRpcSuccessResponse({ items: [] }));

      await runWithCredentials(creds, () => handleNetworkTool('bitdefender_list_endpoints', { parentId: CHILD }));

      expect(sent().body.params.parentId).toBe(CHILD);
    });

    it('rejects different parentId and companyId without calling GravityZone', async () => {
      const result = await runWithCredentials(creds, () =>
        handleNetworkTool('bitdefender_list_network_inventory', { parentId: 'g1', companyId: CHILD }),
      );

      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/either parentId or companyId/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('bitdefender_list_quarantine_items keeps only items from companyId and labels the filter', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonRpcSuccessResponse({
          page: 1,
          pagesCount: 3,
          perPage: 3,
          total: 9,
          items: [
            { id: 'q1', companyId: CHILD },
            { id: 'q2', companyId: 'other' },
            { id: 'q3', companyId: CHILD },
          ],
        }),
      );

      const result = await runWithCredentials(creds, () =>
        handleQuarantineTool('bitdefender_list_quarantine_items', { companyId: CHILD }),
      );

      // GravityZone has no company parameter for this method: nothing extra is sent.
      expect(sent().body.params).not.toHaveProperty('companyId');
      const out = JSON.parse(textOf(result));
      expect(out.items.map((i: { id: string }) => i.id)).toEqual(['q1', 'q3']);
      expect(out.total).toBe(9);
      expect(out.companyFilter).toMatchObject({ companyId: CHILD, matchedOnThisPage: 2 });
    });

    it('bitdefender_list_quarantine_items is unchanged without companyId', async () => {
      const page = { page: 1, pagesCount: 1, perPage: 30, total: 1, items: [{ id: 'q1', companyId: 'x' }] };
      fetchMock.mockResolvedValueOnce(jsonRpcSuccessResponse(page));

      const result = await runWithCredentials(creds, () => handleQuarantineTool('bitdefender_list_quarantine_items', {}));

      expect(JSON.parse(textOf(result))).toEqual(page);
    });
  });
});
