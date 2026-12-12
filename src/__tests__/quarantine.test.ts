import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleQuarantineTool } from '../tools/quarantine.js';
import { runWithCredentials } from '../client.js';
import { jsonRpcSuccessResponse, textOf } from './test-helpers.js';

describe('handleQuarantineTool', () => {
  const fetchMock = vi.fn();
  const creds = { apiKey: 'key-1', accessUrl: 'https://cloud.gravityzone.bitdefender.com' };

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('bitdefender_list_quarantine_items calls getQuarantineItemsList on the quarantine/computers service', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonRpcSuccessResponse({
        page: 1,
        pagesCount: 1,
        perPage: 30,
        total: 1,
        items: [
          {
            id: 'q1',
            quarantinedOn: '2026-11-05T09:00:00',
            actionStatus: 0,
            endpointId: 'ep-1',
            endpointName: 'ENDPOINT-01',
            threatName: 'Trojan.Generic.123',
            details: { filePath: 'c:\\users\\jsmith\\downloads\\invoice.exe', fileSha256: 'abc' },
          },
        ],
      })
    );

    const result = await runWithCredentials(creds, () =>
      handleQuarantineTool('bitdefender_list_quarantine_items', {
        endpointId: 'ep-1',
        filters: { startDate: '2026-11-01T00:00:00Z', threatName: 'Trojan' },
      })
    );

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://cloud.gravityzone.bitdefender.com/v1.0/jsonrpc/quarantine/computers');
    const body = JSON.parse(init.body as string);
    expect(body.method).toBe('getQuarantineItemsList');
    expect(body.params.endpointId).toBe('ep-1');
    expect(body.params.filters.threatName).toBe('Trojan');
    expect(JSON.parse(textOf(result)).items[0].threatName).toBe('Trojan.Generic.123');
  });

  it('sends companyId to GravityZone and returns the page without filtering it locally', async () => {
    const envelope = {
      page: 1,
      pagesCount: 3,
      perPage: 2,
      total: 5,
      items: [
        { id: 'q1', companyId: 'child-1', endpointId: 'ep-1', threatName: 'Trojan.A' },
        { id: 'q2', endpointId: 'ep-2', threatName: 'Trojan.B' },
      ],
    };
    fetchMock.mockResolvedValueOnce(jsonRpcSuccessResponse(envelope));

    const result = await runWithCredentials(creds, () =>
      handleQuarantineTool('bitdefender_list_quarantine_items', { companyId: 'child-1', page: 1, perPage: 2 })
    );

    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body.params.companyId).toBe('child-1');
    expect(body.params.page).toBe(1);
    expect(body.params.perPage).toBe(2);
    expect(JSON.parse(textOf(result))).toEqual(envelope);
  });

  it('omits companyId from the request when none (or an empty string) is given', async () => {
    fetchMock.mockImplementation(async () => jsonRpcSuccessResponse({ page: 1, pagesCount: 0, perPage: 30, total: 0, items: [] }));

    await runWithCredentials(creds, () => handleQuarantineTool('bitdefender_list_quarantine_items', {}));
    await runWithCredentials(creds, () => handleQuarantineTool('bitdefender_list_quarantine_items', { companyId: '' }));

    for (const call of fetchMock.mock.calls) {
      const body = JSON.parse((call as [string, RequestInit])[1].body as string);
      expect(body.params).not.toHaveProperty('companyId');
    }
  });

  it('returns a credential error without calling fetch when no credentials are configured', async () => {
    vi.stubEnv('BITDEFENDER_API_KEY', '');
    vi.stubEnv('BITDEFENDER_ACCESS_URL', '');
    const result = await handleQuarantineTool('bitdefender_list_quarantine_items', {});

    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
