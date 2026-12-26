# Changelog

All notable changes to this project will be documented in this file. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/).

Per-version release notes for tagged releases are published on the [GitHub Releases page](https://github.com/WYRE-AI/bitdefender-mcp/releases) - `semantic-release` generates them from commit history at release time.

## [Unreleased]

### Security

- Development only: vitest 5.1.2 and vite 8.4.6, which fix CVE-2026-140097 and the critical alerts in the test tools. The published server does not include them.
- Gateway mode (`AUTH_MODE=gateway`) no longer falls back to the process environment. A `/mcp` request without both `X-Bitdefender-Api-Key` and `X-Bitdefender-Access-Url` (missing or blank) now gets 401 `Missing credentials`; before, it ran with `BITDEFENDER_API_KEY` / `BITDEFENDER_ACCESS_URL` when the process had them. In gateway mode those two variables are never read. Env mode (`AUTH_MODE` unset or `env`, stdio or HTTP) is unchanged.
- The unauthenticated `/health` endpoint no longer reports whether credentials are configured (the `credentials` field is gone) and no longer reads them. It still answers 200 with `status`, `transport`, `mode` and `timestamp`.

### Fixed

- Rate-limit retry: a failure to release the unread response is logged instead of ignored.
- `bitdefender_list_quarantine_items` with `companyId` returned nothing for a child company that had quarantined items. The tool did not send `companyId`, so for a partner key GravityZone returned the partner company's quarantine, and the per-page filter on `companyId` then dropped every item. `companyId` is now sent to `getQuarantineItemsList`, which takes it (default: the API key's own company), the local filter and its `companyFilter` block are gone, and `total`/`pagesCount` now describe the requested company.
- `bitdefender_list_companies` without `companyId` failed on Control Centers without `companies/getCompaniesList` ("Method not found"). It now finds the partner's "Companies" folder (type 2) in the Network Inventory and lists the type-1 companies in it, with the same `page`/`perPage` paging and envelope. `getCompaniesList` is only tried when there is no such folder, and the error names both failures.

### Added

- `BITDEFENDER_AUTH_MODE=basic|service`. `service` sends a GravityZone service API key (Accounts > Service API keys) in the `X-API-Key` header instead of HTTP Basic. The default, `basic`, is unchanged; any other value stops the server at startup. 401/403 errors now name the method and the auth mode, never the key.
- `bitdefender_list_companies` (Companies API, read-only): `getCompaniesList` for a partner key's child companies, or `getCompanyDetails` for one company. Needs the Companies API on the key.
- `companyId` on `bitdefender_list_endpoints` and `bitdefender_list_network_inventory` (sent as `parentId`), and on `bitdefender_list_quarantine_items` (sent as `companyId`), so endpoints under child companies can be reached.

- Initial v1 release: 10 read-only tools covering endpoint/network inventory (endpoints, managed-endpoint detail, custom groups, network inventory items, scan tasks), security policies, the account-wide malware-hash Blocklist, and scheduled/instant reports. HTTP Basic authentication (API key as username, empty password) against Bitdefender GravityZone's **JSON-RPC 2.0** API - a new call shape for this catalog (every other Conduit sidecar calls REST). See README's Authentication and Scope sections for the full accounting of excluded mutating methods and the credential-scope finding (a GravityZone API key is scoped per API area, not per method).
- Read-only incident and quarantine tools contributed by Adrian Waterfall (@AdrianCititec) in #5: `bitdefender_list_incidents` and `bitdefender_get_incident` (Incidents API v1.2, with filters, date-pair validation, and pagination) and `bitdefender_list_quarantine_items` (quarantine/computers v1.0).
- `BITDEFENDER_MAX_UPSTREAM_BYTES` setting. Default 16 MiB, ceiling 128 MiB; missing, blank, invalid, or non-positive values fall back to the default.

### Changed

- Upstream responses are now capped and streamed through `readBoundedText`. Responses above the limit fail with `BitdefenderApiError`. Invalid JSON now raises `BitdefenderApiError`.
- HTTP 403 messages now use Control Center area names (for example "Incidents" and "Quarantine").
- `BitdefenderApiArea` now includes `quarantine/computers`. `BitdefenderApiVersion` is added. Incident and quarantine types are exported.

### Fixed

- A rate-limited request (HTTP 429 with JSON-RPC error `-32003`, or a 503 with `Retry-After`) is now retried once when GravityZone sends a `Retry-After` of at most 10 s, after waiting that long; the retry gets its own timeout. With no `Retry-After` (reported as 1 s), or a longer one, the error is returned at once. When the wait would be longer, the error says how long to wait (`Try again in N s.`) and `BitdefenderRateLimitError` carries `retryAfterSeconds`. A `-32003` in a 2xx envelope is also reported as a rate limit.
- The HTTP transport no longer exits on a malformed request (WYREAI-741). The request target was parsed against the client-supplied `Host` header, and a value that does not parse (or a target such as `//`) threw inside the request listener before authentication. The target is now parsed against a fixed base, so `Host` is no longer consulted, and a target that still cannot be parsed gets a `400` JSON response while the server keeps running.
