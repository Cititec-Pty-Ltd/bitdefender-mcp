> **Cititec fork** of [WYRE-AI/bitdefender-mcp](https://github.com/WYRE-AI/bitdefender-mcp). Before changing anything, read
> [CITITEC-FORK.md](CITITEC-FORK.md): which changes go back to Wyre and which stay in this fork.

# Bitdefender GravityZone MCP Server

MCP server for [Bitdefender GravityZone](https://www.bitdefender.com/business/)'s Control Center API - endpoint/network inventory, security policies, the account-wide malware-hash Blocklist, and scheduled/instant reports - for AI assistants and the WYRE Conduit gateway.

> **New call shape for this catalog:** GravityZone's API is **JSON-RPC 2.0**, not REST - every other Conduit sidecar (Cork, CyberQP, Slide, UniFi, Cisco Duo) calls a conventional REST API. See [Authentication](#authentication) and [JSON-RPC shape](#json-rpc-shape) below.

## Authentication

GravityZone takes two kinds of API key. Choose which one with `BITDEFENDER_AUTH_MODE`:

| `BITDEFENDER_AUTH_MODE` | Key | Where it comes from | Sent as |
|---|---|---|---|
| `basic` (default) | Personal API key | Control Center **My Account > API keys** | **HTTP Basic** (RFC 2617): the key is the username, the password is empty - `Authorization: Basic base64(apiKey + ":")` |
| `service` | Service API key | **Accounts > Service API keys** in the GravityZone main menu | The `X-API-Key: <key>` header, with no `Authorization` header |

Both modes call the same JSON-RPC endpoints under `BITDEFENDER_ACCESS_URL` (for example `/v1.0/jsonrpc/network`). Leaving the variable unset keeps the old behaviour (`basic`). Any other value stops the server at startup with an error naming the bad value. The key never appears in logs or error messages: a 401 or 403 names only the method and the auth mode. A 401 usually means the mode doesn't match the key type. Service API keys are not tied to a user, must have an expiry (at most one year), and are shown only once when created; seeing the page needs the **Manage Service API Keys** permission.

Each key is scoped to a list of API *areas* (Network, Policies, Reports, Incidents, Companies, Licensing, Accounts, Packages, Integrations, Push, Quarantine): ticked when a personal key is generated, or chosen as the service key's permissions. This connector's key needs the **Network**, **Policies**, **Reports**, **Incidents**, and **Quarantine** areas, plus **Companies** for `bitdefender_list_companies` with `companyId` (company details). The other five are never called and do not need to be enabled. A key without an area gets HTTP 403 from that area's tools only; for example, without Companies, `bitdefender_list_companies` can still list client companies (that uses the Network API) but cannot return one company's details. `bitdefender_list_incidents` / `bitdefender_get_incident` also need a GravityZone license that includes incidents (EDR/XDR) - without one they return a JSON-RPC error.

This connector also needs the account's **Control Center Access URL** (shown on that same My Account page, under **Control Center API**) - GravityZone Cloud, its EU region, and any self-hosted/on-premise Control Center each have a different API host, so unlike most vendors in this catalog there is no single fixed base URL to hardcode.

In gateway mode, both arrive per-request via the `X-Bitdefender-Api-Key` and `X-Bitdefender-Access-Url` headers; in local/stdio mode they're read once from `BITDEFENDER_API_KEY` and `BITDEFENDER_ACCESS_URL`.

### JSON-RPC shape

GravityZone exposes several **separate** JSON-RPC 2.0 endpoints, one per product area, at `<accessUrl>/<version>/jsonrpc/<area>` (e.g. `/v1.0/jsonrpc/network`, `/v1.0/jsonrpc/policies`). Most methods are under `v1.0`; the incident-retrieval methods are only under `v1.2` (`/v1.2/jsonrpc/incidents`), and quarantine has a service suffix (`/v1.0/jsonrpc/quarantine/computers`). Every call to a given area - whatever it does - is an HTTP `POST` to that same URL with an identical envelope:

```json
{ "id": "<uuid>", "jsonrpc": "2.0", "method": "getEndpointsList", "params": { "parentId": "..." } }
```

The operation lives entirely **inside the body** (`method` + `params`), never in the URL or HTTP verb - there is no GET/POST/PATCH/DELETE distinction to key a read-only boundary off of, unlike every REST sidecar in this catalog. This connector's read-only scope is therefore enforced by only ever calling documented `getXxx`/`listXxx` **method names** (see [Scope](#scope) below and `client.ts`'s `jsonRpcCall()`), not by restricting HTTP verbs.

A successful call returns `{ "id", "jsonrpc", "result": ... }`. A failed call can come back two ways, and this connector's `client.ts` distinguishes both:
- **HTTP-layer failure** - `401` (bad/missing key), `403` (the key doesn't have this API area enabled - see above), `405` (non-POST), or `429` (rate limit).
- **JSON-RPC-layer failure** - HTTP `200` with a body `error` member (`{code, message, data.details}`, e.g. `-32602 Invalid params`).

Rate limit: **10 requests/second per API key**; GravityZone returns `429` (JSON-RPC error `-32003`) above that. A rate-limited call is retried once when GravityZone sends a `Retry-After` of at most 10 s; with no `Retry-After`, or a longer one, it fails at once. The tool error says `HTTP 429` and `Try again in N s.`, and `BitdefenderRateLimitError.retryAfterSeconds` is the same N (at least 1; 1 s when GravityZone sends no `Retry-After`).

## Configuration

| Env var | Description |
|---|---|
| `BITDEFENDER_API_KEY` | Personal or service API key, with the Network/Policies/Reports/Incidents/Quarantine areas (and Companies, for company details in `bitdefender_list_companies`). |
| `BITDEFENDER_ACCESS_URL` | The account's Control Center Access URL (e.g. `https://cloud.gravityzone.bitdefender.com`). |
| `BITDEFENDER_AUTH_MODE` | `basic` (default: personal key, HTTP Basic) or `service` (service key from Accounts > Service API keys, sent as `X-API-Key`). Any other value stops the server at startup. Not to be confused with `AUTH_MODE` below. |
| `MCP_TRANSPORT` | `stdio` (default) or `http`. |
| `AUTH_MODE` | `env` (default, reads the two vars above) or `gateway` (credentials arrive per-request via the `X-Bitdefender-Api-Key` / `X-Bitdefender-Access-Url` headers, injected by the Conduit gateway). In `gateway` mode a `/mcp` request without both headers gets 401, and `BITDEFENDER_API_KEY` / `BITDEFENDER_ACCESS_URL` in the environment are never used. |
| `CONDUIT_S2S_SECRET` | Required for `MCP_TRANSPORT=http`. Every `/mcp` request must carry a valid `X-Gateway-S2S` header (Conduit sidecar auth). The HTTP transport refuses to start when it is empty or a known placeholder. |
| `MCP_ALLOW_INSECURE_DEV` | `1` lets the HTTP transport start with an empty `CONDUIT_S2S_SECRET` for local development only: S2S is not checked and the listener binds 127.0.0.1 whatever `MCP_HTTP_HOST` says. |
| `LOG_LEVEL` | `debug` \| `info` (default) \| `warn` \| `error`. |

### Request limits

- `BITDEFENDER_MAX_UPSTREAM_BYTES` caps each GravityZone response at 16 MiB (16777216 bytes) by default, enforced while streaming before JSON parsing. Positive values are capped at 128 MiB (134217728 bytes); missing, blank, invalid, or non-positive values fall back to the default.

- HTTP request bodies are capped at 256 KiB (262144 bytes). After the `X-Gateway-S2S` check passes, a `Content-Length` above the cap returns 413 with a JSON-RPC error; bodies without `Content-Length` are capped by the MCP SDK transport. Unauthenticated requests still get 401 first.
- `tools/call` arguments are capped at 10,000 elements (every array item and object key at any depth). Larger inputs return an `isError` tool result and are never dispatched.

These limits address CVE-2026-111768 / GHSA-46jr-4wx8-v453 (memory exhaustion during validation) and GHSA-f897-62hf-6gxq (no request body / batch cap).

## Tools

### Companies - partner keys
- `bitdefender_list_companies` - lists a partner key's client companies, or with `companyId` returns one company's details.
  - **Without `companyId`:** a partner's Network Inventory root holds two folders (type 2), "Companies" and "Network". The tool finds the "Companies" folder with `getNetworkInventoryItems` (under the key's own company, or under `parentId` when given), then lists the type-1 items in it: the client companies, each with `id`, `name`, `companyId` (the partner) and `details` (`isSuspended`, `licenseInfo` and so on). `page` and `perPage` page through them, and the response is the usual `page`/`pagesCount`/`perPage`/`total`/`items` envelope plus `companiesFolderId`. This needs the **Network** area.
  - **Fallback:** only when there is no "Companies" folder does the tool try `getCompaniesList` on `<accessUrl>/v1.0/jsonrpc/companies`. That method is not on Bitdefender's public method pages, and at least one Control Center answers "Method not found", so if both fail the error says so and points to `companyId`.
  - **With `companyId`:** calls `getCompanyDetails` and returns that one company (name, type 0 = partner / 1 = customer, `parentCompanyId`, `companyPath`, `riskScore` and so on). This needs the **Companies** area.

When the key belongs to a partner company, its child companies' endpoints are reached by company ID:
- `bitdefender_list_endpoints` and `bitdefender_list_network_inventory` take `companyId` (or the same ID as `parentId`; GravityZone's `parentId` accepts a group or a company ID). Giving both with different values is an error.
- `bitdefender_list_quarantine_items` takes `companyId` and sends it to `getQuarantineItemsList`, so GravityZone returns that company's quarantine and `total`/`pagesCount` describe that company. Without it, GravityZone uses the API key's own company.

### Network - endpoint/network inventory
- `bitdefender_list_endpoints` - list managed/unmanaged endpoints (name, FQDN, IP, MACs, group, agent flags), optionally scoped and filtered.
- `bitdefender_get_endpoint` - full detail for one managed endpoint (agent version, license status, scan/update status).
- `bitdefender_list_custom_groups` - list the child groups under a Network Inventory group.
- `bitdefender_list_network_inventory` - list inventory items (groups, computers, VMs, EC2 instances) with per-type filtering.
- `bitdefender_list_scan_tasks` - list previously created on-demand scan tasks and their status.

### Policies
- `bitdefender_list_policies` - list security policies available to the account.
- `bitdefender_get_policy` - get full settings for one security policy.

### Incidents
- `bitdefender_list_blocklist_items` - list file hashes present in the account's Blocklist.
- `bitdefender_list_incidents` - list EDR/XDR incidents (status, priority, main action, timestamps), filterable by endpoint, status, priority, type and date. Calls `getIncidentsList` on **Incidents API v1.2** (`<accessUrl>/v1.2/jsonrpc/incidents`); needs a license that includes incidents.
- `bitdefender_get_incident` - full detail for one incident (severity, attack types, affected computer, nodes, alerts, MITRE tags). Calls `getIncident` on Incidents API v1.2.

### Quarantine
- `bitdefender_list_quarantine_items` - files quarantined on computers and VMs (threat name, path, SHA256, endpoint, date), for one endpoint or the whole network. Calls `getQuarantineItemsList` on `<accessUrl>/v1.0/jsonrpc/quarantine/computers`. The Exchange quarantine service is not called.

### Reports
- `bitdefender_list_reports` - list scheduled/instant reports configured on the account.
- `bitdefender_get_report_download_links` - check download readiness and get a report's download URL(s).

## Scope

**This is a deliberately narrow, read-only surface: exactly 15 of GravityZone's `getXxx`/`listXxx` methods across the Companies, Network, Policies, Incidents, Quarantine, and Reports APIs.** Every tool is classified `isAdmin: true` in the Conduit gateway - GravityZone is an endpoint-protection product, so every read this connector exposes (endpoint IP/MAC/hostname inventory, security policy settings, malware-hash blocklist entries, security posture reports) is security/PII-adjacent by construction. No mutating (`create`/`update`/`delete`/`move`/`set`/`add`/`remove`) method is implemented, by design, not by oversight:

**Hard-excluded (Companies API) - never implemented:**
- `updateCompanyDetails`, and any company create/suspend/activate/delete method - company mutation. `bitdefender_list_companies` (read) stays; these do not.

**Hard-excluded (Network API) - never implemented:**
- `createCustomGroup`, `deleteCustomGroup`, `moveCustomGroup` - group provisioning/mutation.
- `moveEndpoints`, `deleteEndpoint` - endpoint mutation/removal.
- `createScanTask` - dispatches a real on-demand scan to a real managed endpoint. `bitdefender_list_scan_tasks` (read) stays; this does not.
- `setEndpointLabel` - endpoint mutation.

**Hard-excluded (Incidents API) - never implemented:**
- `addToBlocklist`, `removeFromBlocklist` - Blocklist mutation. `bitdefender_list_blocklist_items` (read) stays; these do not.
- `createIsolateEndpointTask`, `createRestoreEndpointFromIsolationTask` - genuine remote-response actions that isolate/restore a real managed endpoint from the network.
- `changeIncidentStatus`, `changeIncidentPriority`, `assignIncident`, `updateIncidentNote` - incident triage mutation. `bitdefender_list_incidents` / `bitdefender_get_incident` (read) stay; these do not.
- `createResponseAction`, `startYaraScan`, `createCustomRule`, `updateCustomRule`, `deleteCustomRule` - response actions and detection-rule changes.

**Hard-excluded (Quarantine API) - never implemented:**
- `createRemoveQuarantineItemTask`, `createRestoreQuarantineItemTask` (and their Exchange equivalents), `createEmptyQuarantineTask`, `createAddFileToQuarantineTask`, and `createReleaseQuarantineExchangeItemTask` - write methods that empty quarantine, add, delete, or release a quarantined file on a real endpoint. `bitdefender_list_quarantine_items` (read) stays; these do not.

**Hard-excluded (Reports API) - never implemented:**
- `createReport` - creates a new scheduled/instant report definition.
- `deleteReport` - deletes a report definition.

**Out of scope entirely (not requested, not implemented):** the Licensing, Accounts, Packages, Integrations, and Push APIs. Push (`setPushEventSettings`) would stream events to a receiver, but configuring it is itself a write, so detections are read here by pulling incidents and quarantine instead.

They can be added as a follow-up if there's demand, after a deliberate scope decision - not by default.

### Credential scope

**Two-tier confidence split**, per this catalog's convention for a claim about what a credential can and cannot reach:

- **STRUCTURALLY VERIFIED** - this connector's own code never calls a mutating JSON-RPC method: confirmed against `client.ts`/`tools/*.ts`, only the 15 `getXxx`/`listXxx` methods listed under [Tools](#tools) are ever sent, no passthrough/arbitrary-method call exists anywhere in `src/`. This connector is read-only **by construction**.
- **VENDOR-DOCUMENTED, AND THE FINDING RUNS THE OTHER WAY** - GravityZone's own API-key generation UI (Control Center -> My Account -> API keys) only gates access **per API area** (Network/Policies/Reports/Incidents/...), confirmed against Bitdefender's official API Guide (Getting Started section 1.3, "API Keys": *"Each API key allows the application to call methods exposed by one or several APIs. The allowed APIs are selected at the time the API key is generated"*). There is **no documented per-method or read/write permission flag**. A key with the Network area enabled can call `getEndpointsList` (read) **and** `moveEndpoints`/`deleteEndpoint`/`createScanTask` (write) - the same area, the same permission checkbox, no finer-grained scoping exists on Bitdefender's side. **This connector's read-only posture is enforced entirely by its own code, not by any narrower credential scope GravityZone itself offers** - the same posture this catalog's other security-product connectors (Cork, CyberQP, Cisco Duo) already document for their own admin-tier classification, stated once here for the credential-scope question specifically.

## Development

```bash
npm install
npm run build
npm test
npm run lint   # tsc --noEmit
```

## Docker

```bash
docker build -t bitdefender-mcp .
docker run -p 8080:8080 -e BITDEFENDER_API_KEY=... -e BITDEFENDER_ACCESS_URL=... bitdefender-mcp
```
