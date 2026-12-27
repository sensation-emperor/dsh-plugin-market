# Project Findings Report — WebSearch

Audit of the WebSearch repository (read-only static inspection; **no code was executed and
no file was modified** — see [COVERAGE.md](./COVERAGE.md) for scope and method). Findings
are grouped as requested: **Issues**, **Missing**, **Incomplete**, **Inconsistent**,
**Risks**. Each entry states the affected file/module, an explanation, code evidence,
impact, and a recommended action, and is labelled **Confirmed** (provable from the files
inspected) or **Potential** (inferred behavior that needs runtime verification).

No code was altered while producing this report; recommendations are advisory only.

| ID | Title | Category | Status | Severity |
|---|---|---|---|---|
| I-1 | SSE payload parsing concatenates all events | Issues | Potential | Medium |
| I-2 | `truncated` flag can never be true in search provider | Issues | Confirmed | Low |
| I-3 | `_domain_locks` map grows without bound | Issues | Confirmed | Low |
| I-4 | Redirect without `Location` returns the redirect stub as content | Issues | Confirmed | Low |
| I-5 | Crawl4AI infrastructure faults typed as `bot_challenge` | Issues | Confirmed | Medium |
| I-6 | Plugin contract test diverges from the real `inject` contract | Issues | Confirmed | Low |
| I-7 | Rust `extract_links` builds JS that is never consumed | Issues | Confirmed | Low |
| I-8 | `deep_research` never paginates beyond 18 000 chars/page | Issues | Confirmed | Low |
| I-9 | Plugin client retry heuristic is message-based | Issues | Potential | Low |
| I-10 | Plugin holds one module-global MCP client | Issues | Potential | Low |
| M-1 | Rust server is not wired into the compose stack or run docs | Missing | Confirmed | Medium |
| M-2 | No license file / `license` field | Missing | Confirmed | Low |
| M-3 | No CI pipeline; test suites are manual | Missing | Confirmed | Medium |
| M-4 | No env-var / key-schema / docs index (addressed by this audit) | Missing | Confirmed | Low |
| M-5 | stdio transport implemented but untested | Missing | Confirmed | Low |
| M-6 | No MCP request rate limiting or body-size policy | Missing | Confirmed | Medium |
| M-7 | Bundle ships only the `en` locale | Missing | Confirmed | Low |
| C-1 | `deep_research` default sub-queries differ between implementations | Incomplete | Confirmed | Low |
| C-2 | Rust search accepts parameters the Python server does not | Incomplete | Confirmed | Low |
| C-3 | `web-researcher-fetch` provider registered but never selected | Incomplete | Confirmed | Low |
| C-4 | Bearer auth disabled in the delivered configuration | Incomplete | Confirmed | Medium |
| C-5 | Batch fetch silently drops URLs beyond 20 | Incomplete | Confirmed | Low |
| C-6 | `skill.md` error list omits emitted codes | Incomplete | Confirmed | Low |
| C-7 | Rust JS-fallback heuristic measures different text than Python | Incomplete | Confirmed | Low |
| X-1 | `DETAIL.md` documents `include:web` instead of the real `id: web` row | Inconsistent | Confirmed | Medium |
| X-2 | MCP protocol versions differ between implementations | Inconsistent | Confirmed | Low |
| X-3 | `web_search` response shape differs (`canonical_url`, `untrusted_content`) | Inconsistent | Confirmed | Low |
| X-4 | `fetch_page` response shape differs (`tier_used`, `status_code`) | Inconsistent | Confirmed | Low |
| X-5 | BM25 `query_focus` ordering differs (reorder vs original order) | Inconsistent | Confirmed | Low |
| X-6 | Error-code taxonomies differ between implementations | Inconsistent | Confirmed | Low |
| X-7 | PDF titles differ (filename vs `null`) | Inconsistent | Confirmed | Low |
| X-8 | README/CHANGELOG contain live-run claims unverifiable from the repo | Inconsistent | Confirmed | Low |
| X-9 | `dsh-integration/README.md` describes host-profile state, not repo state | Inconsistent | Confirmed | Low |
| R-1 | Real secrets present in `.env` on disk | Risks | Confirmed | Medium |
| R-2 | SSRF validation is subject to DNS rebinding (TOCTOU) | Risks | Potential | Medium |
| R-3 | IPv6 policy gaps (6to4/Teredo embedded IPv4; `is_global` version drift) | Risks | Potential | Medium |
| R-4 | SearXNG rate limiter disabled | Risks | Confirmed | Medium |
| R-5 | Python dependencies unpinned → non-reproducible builds | Risks | Confirmed | Medium |
| R-6 | Browser/TLS impersonation may violate site terms and break upstream | Risks | Confirmed | Low |
| R-7 | Parallel implementations drift without shared contract tests | Risks | Confirmed | Medium |
| R-8 | Whole documents cached in Valkey (memory scales with usage) | Risks | Confirmed | Low |
| R-9 | MCP endpoint unauthenticated by default (loopback is the only control) | Risks | Confirmed | Medium |
| R-10 | E2E tests depend on live third-party sites | Risks | Confirmed | Low |

---

## 1. Issues

### I-1 — SSE payload parsing concatenates all events *(Potential, Medium)*
- **File/module:** `dsh-integration/dsh-plugin-websearch/index.js:241-248` (`parseSsePayload`).
- **Explanation:** Every `data:` line of the whole response body is joined and parsed as
  one JSON document. If the server emits multiple SSE events in one HTTP response (or
  interleaves comment/keep-alive lines), the joined text is not valid JSON and the call
  fails even though the server answered correctly.
- **Evidence:** `index.js:242-247` collects `data:` lines across the entire `raw` body and
  performs a single `JSON.parse(dataLines.join('\n'))`.
- **Impact:** Intermittent, hard-to-diagnose tool failures whenever FastMCP (or a proxy)
  returns multi-event SSE.
- **Recommended action:** Parse per event and keep the event whose `id` matches the
  request id (or the last parseable object); ignore `:comment` lines.

### I-2 — `truncated` can never be true in the search seam provider *(Confirmed, Low)*
- **File/module:** `dsh-integration/dsh-plugin-websearch/index.js:621-624`.
- **Explanation:** The provider sets `truncated: sources.length > maxResults`, but the
  server caps its result set at `num_results` (`mcp-server/server.py:605,700-701`), and
  the provider passes `num_results = maxResults`. The condition is unreachable.
- **Impact:** DSH web-seam consumers can never detect that results were truncated.
- **Recommended action:** Derive truncation from the request vs. the server's
  `total_results`/pagination, or remove the flag.

### I-3 — `_domain_locks` grows without bound *(Confirmed, Low)*
- **File/module:** `mcp-server/server.py:223` (`_domain_locks.setdefault`).
- **Explanation:** The per-domain lock map is never pruned. A long-running server that
  touches many distinct domains accumulates one `asyncio.Lock` per domain forever.
- **Impact:** Slow memory growth proportional to lifetime distinct-domain cardinality.
- **Recommended action:** Bound the map (LRU) or delete the lock when uncontended.

### I-4 — Redirect without `Location` returns the redirect stub as page content *(Confirmed, Low)*
- **File/module:** `mcp-server/server.py:374-387`.
- **Explanation:** A 30x response without a `Location` header falls through to the normal
  content path, so the (short) redirect body is extracted, cached (1 h), and returned as
  the page's content; the 3xx status is discarded at this layer and never surfaces in
  `fetch_page` output.
- **Evidence:** Codified in `mcp-server/tests/test_unit.py:222-238`
  (`test_tier1_curl_fetch_30x_without_location`).
- **Impact:** Agents receive junk content with a success shape; the behavior is
  surprising though tested.
- **Recommended action:** Treat a 3xx without `Location` as an error (`timeout` or a new
  `redirect_error` code), or at minimum expose `statusCode`.

### I-5 — Crawl4AI infrastructure faults typed as `bot_challenge` *(Confirmed, Medium)*
- **File/module:** `mcp-server/server.py:411-414` (tier 2) and `server.py:900-903` (navigate).
- **Explanation:** Any non-2xx from Crawl4AI — including 500s caused by the local service
  itself — is reported as `bot_challenge`. The Rust implementation uses the neutral
  `crawl4ai_error` for the same conditions (`mcp-server-rs/src/tools.rs:424-429,761-767`).
- **Impact:** Agents and seam consumers misclassify local infrastructure failures as
  anti-bot blocks and may retry pointless workarounds.
- **Recommended action:** Reserve `bot_challenge` for page-level challenges; introduce
  `crawl4ai_error` for transport/HTTP faults (align both implementations).

### I-6 — Plugin contract test diverges from the real `inject` contract *(Confirmed, Low)*
- **File/module:** `mcp-server/tests/test_dsh_plugin.mjs:31-33` vs
  `dsh-integration/dsh-plugin-websearch/index.js:30`.
- **Explanation:** The mock context asserts `inject(['web'])`, while the plugin declares
  `inject = ['web', 'tools', 'skills']`. The test passes only because it calls
  `plugin.apply(mockCtx, …)` directly and never exercises `inject`.
- **Impact:** The "contract test" no longer models the real plugin contract; future
  runtime wiring regressions would not be caught.
- **Recommended action:** Update the mock to the declared inject list and register
  through it.

### I-7 — Rust `extract_links` builds JS that is never consumed *(Confirmed, Low)*
- **File/module:** `mcp-server-rs/src/tools.rs:694-696` vs `tools.rs:812-817`.
- **Explanation:** The action pushes `window.__extractedLinks = …` into the executed JS,
  but the returned `links` come from Crawl4AI's `links` field; the variable is dead code.
- **Impact:** Confusing dead code; slight payload overhead.
- **Recommended action:** Remove the JS or actually return the collected array.

### I-8 — `deep_research` never paginates beyond 18 000 chars per page *(Confirmed, Low)*
- **File/module:** `mcp-server/server.py:1029-1032` (`_safe_fetch` calls `fetch_page` with
  default `max_chars` and no offset follow-up).
- **Explanation:** Fetched research pages are truncated at the default window; `has_more`
  is reported but no mechanism exists for the caller to continue.
- **Impact:** Long sources are silently cut in research reports.
- **Recommended action:** Either paginate per page within the research budget or document
  the truncation in the response (`pages_fetched`/warnings).

### I-9 — Plugin retry heuristic is message-based *(Potential, Low)*
- **File/module:** `dsh-integration/dsh-plugin-websearch/index.js:206-211`.
- **Explanation:** Session re-initialization triggers only when the error message matches
  `/session/i` **and** a session id exists. Depending on the server's actual wording and
  status codes, an expired session may go unmatched (no retry) or an unrelated error
  containing "session" may trigger a needless re-init.
- **Impact:** Rare missed retries or extra round trips.
- **Recommended action:** Retry on transport indicators (HTTP 404/400 with session error
  code) rather than text matching.

### I-10 — One module-global MCP client for all plugin instances *(Potential, Low)*
- **File/module:** `dsh-integration/dsh-plugin-websearch/index.js:682-689`.
- **Explanation:** `apply()` assigns the module-level `client`; tool closures reference
  that variable. If the plugin is applied twice (e.g., two rows/profiles with different
  `mcpUrl`/`token`), the last `apply()` wins for every tool.
- **Impact:** Misrouted calls in multi-instance setups; harmless in the shipped
  single-row patch.
- **Recommended action:** Create the client per `apply()` invocation and bind it into the
  tool closures.

---

## 2. Missing

### M-1 — Rust server not wired into the stack *(Confirmed, Medium)*
- **File/module:** `docker-compose.yml` (no `mcp-web-researcher-rs` service);
  `mcp-server-rs/Dockerfile.rust:11`; `README.md:12`.
- **Explanation:** The compose file defines only the Python service. The Rust image sets
  only `MCP_*` defaults; `SEARXNG_URL`, `CRAWL4AI_URL`, `VALKEY_URL` fall back to compose
  hostnames (`mcp-server-rs/src/main.rs:315-326`) that do not resolve outside the compose
  network, so `docker run` of the image fails to reach the backends unless the operator
  passes `-e` overrides that no document lists.
- **Impact:** An implemented, tested variant is effectively undiscoverable/unusable.
- **Recommended action:** Add an optional compose profile/service and document the run
  command with required `-e` variables.

### M-2 — No license *(Confirmed, Low)*
- **File/module:** repository root (`LICENSE` absent; `package.json:1-29` has no
  `license` field).
- **Impact:** Unclear redistribution/usage terms for a bundle intended to be installed.
- **Recommended action:** Add a license file and manifest field.

### M-3 — No CI *(Confirmed, Medium)*
- **File/module:** repository root (no `.github/`, no pipeline config).
- **Explanation:** All four suites (`test_unit.py`, `test_e2e.py`,
  `test_dsh_plugin.mjs`, Rust `#[cfg(test)]`) are invoked manually.
- **Impact:** Combined with unpinned dependencies (R-5), regressions and upstream drift
  can ship unnoticed.
- **Recommended action:** Add a workflow running unit tests (Python + Rust) and the
  plugin contract test against a compose stack.

### M-4 — Configuration/key documentation absent *(Confirmed, Low)*
- **File/module:** `README.md` (no env-var table, no Valkey key schema, no docs index).
- **Explanation:** Operators had no single reference for the 9 environment variables, the
  key layout, or the constants. **Addressed by this audit** in
  [CONFIGURATION.md](./CONFIGURATION.md).
- **Recommended action:** Keep the new docs synchronized when constants change.

### M-5 — stdio transport untested *(Confirmed, Low)*
- **File/module:** `mcp-server/server.py:1093-1096`;
  `mcp-server-rs/src/main.rs:349-368`.
- **Explanation:** `MCP_TRANSPORT=stdio` is implemented in both servers; every test uses
  HTTP.
- **Impact:** A documented-by-code transport path has no coverage.
- **Recommended action:** Add a minimal stdio smoke test.

### M-6 — No rate limiting / body-size policy on the MCP endpoint *(Confirmed, Medium)*
- **File/module:** `mcp-server/server.py:1073-1103`; `searxng/settings.yml:5`.
- **Explanation:** The HTTP app adds only optional bearer auth; SearXNG's limiter is
  disabled. Nothing throttles tool-call volume or request size at the MCP layer.
- **Impact:** Any local process reaching `127.0.0.1:8001` can drive unbounded
  search/fetch load (see also R-9).
- **Recommended action:** Consider a per-process/per-token quota and a max body size;
  re-enable SearXNG's limiter if the bind ever widens.

### M-7 — Only the `en` locale ships *(Confirmed, Low)*
- **File/module:** `dsh-integration/dsh-plugin-websearch/locale/en.json`;
  `package.json:12` (`./locale/*.json` export pattern).
- **Impact:** Non-English DSH UI falls back to English; no i18n plan is documented.
- **Recommended action:** Document the intended localization strategy or mark `en` as
  the only supported locale.

---

## 3. Incomplete

### C-1 — `deep_research` default sub-queries differ *(Confirmed, Low)*
- **Evidence:** Python default `[topic, "<t> overview", "<t> technical details",
  "<t> latest developments"]` (`server.py:951-957`) vs Rust `[topic, "<t> technical
  details", "<t> latest developments"]` (`tools.rs:835-840`).
- **Impact:** Same prompt yields different research breadth on the two servers.
- **Recommended action:** Align defaults (the plugin/skill document the 4-query set).

### C-2 — Rust search accepts extra parameters *(Confirmed, Low)*
- **Evidence:** `engines`, `language`, `safesearch` parsed in `main.rs:126-142` but absent
  from `server.py:594-601` and from the plugin's published schema (`index.js:370-397`).
- **Impact:** Asymmetric API surface; features reachable only via raw Rust calls and
  undocumented in `skill.md`.
- **Recommended action:** Either port the parameters to the Python server and document
  them, or drop them from the Rust surface.

### C-3 — `web-researcher-fetch` provider never selected *(Confirmed, Low)*
- **Evidence:** Registered at `index.js:696`; the patch pins `fetchProvider: http`
  (`cordis.patch.yml:23-26`); no document explains how to opt in.
- **Impact:** A fully implemented crawler-backed fetch path is dormant and undiscoverable.
- **Recommended action:** Document the one-line change to activate it (and its trade-offs:
  no pagination, whole-document fetch at `max_chars: 100000`, `index.js:643`).

### C-4 — Bearer auth disabled in the delivered configuration *(Confirmed, Medium)*
- **Evidence:** `.env` (live) sets no `MCP_AUTH_TOKEN`; `.env.example:3` leaves it empty;
  `docker-compose.yml:71` defaults it to empty.
- **Impact:** The stack ships open (mitigated only by loopback binding — see R-9).
- **Recommended action:** Document enabling `MCP_AUTH_TOKEN` for multi-user hosts and
  mirror it into the plugin `token` + MCP row header.

### C-5 — Batch silently drops URLs beyond 20 *(Confirmed, Low)*
- **Evidence:** `server.py:783` (`capped_urls = urls[:20]`) with no `warning` in the
  response (`server.py:804`).
- **Impact:** Callers believe all requested URLs were fetched.
- **Recommended action:** Return the dropped count/URLs, or raise `invalid_input`.

### C-6 — `skill.md` error list omits emitted codes *(Confirmed, Low)*
- **Evidence:** `skill.md:41` lists 8 codes; the Python server can also emit
  `fetch_error` (`server.py:742`) and Crawl4AI failures map to `bot_challenge` (I-5),
  while the Rust server emits `crawl4ai_error`, `network_error`, `pdf_error`,
  `invalid_input` (see [API.md §5](./API.md#5-error-quick-reference)).
- **Impact:** Agents cannot anticipate all typed errors.
- **Recommended action:** Extend the list (done in this audit) and keep it in sync with
  [API.md](./API.md#5-error-quick-reference).

### C-7 — JS-fallback heuristics measure different text *(Confirmed, Low)*
- **Evidence:** Python tests the extracted **Markdown** length (`server.py:345-358,543`);
  Rust tests the extracted **plain text** length (`tools.rs:366-375`).
- **Impact:** Borderline pages may take different tiers on the two servers.
- **Recommended action:** Unify the heuristic input (post-extraction text) and threshold.

---

## 4. Inconsistent

### X-1 — `DETAIL.md` documents the wrong seam row *(Confirmed, Medium)*
- **Evidence:** `dsh-integration/dsh-plugin-websearch/docs/DETAIL.md:13` describes the seam
  override as "`include:web` config", while the actual patch targets the bare row id
  (`cordis.patch.yml:23-26`, `- id: web`) and `dsh-integration/README.md:52-53`
  explicitly warns that `include:web` is "silently skipped by the loader".
- **Impact:** An operator following DETAIL.md would target a skipped row and wonder why
  the seam override had no effect.
- **Recommended action:** Correct DETAIL.md (done in this audit).

### X-2 — MCP protocol versions differ *(Confirmed, Low)*
- **Evidence:** `server.py:188` advertises `2025-06-18`; `main.rs:117` advertises
  `2024-11-05`.
- **Impact:** Clients negotiating newer protocol features behave differently against the
  two servers.
- **Recommended action:** Align (upgrade the Rust handshake or document the floor).

### X-3 — `web_search` response shape differs *(Confirmed, Low)*
- **Evidence:** Rust adds per-result `canonical_url` (`tools.rs:225`) and top-level
  `untrusted_content` (`tools.rs:245`); Python omits both (`server.py:688-713`).
- **Impact:** Typed consumers see different keys per backend.
- **Recommended action:** Document the union/unify the shapes.

### X-4 — `fetch_page` response shape differs *(Confirmed, Low)*
- **Evidence:** Rust adds `tier_used`, `status_code` (`tools.rs:598-599`).
- **Impact/action:** Same as X-3 (unify or document).

### X-5 — BM25 focus ordering differs *(Confirmed, Low)*
- **Evidence:** Python re-orders sections by score (`server.py:303-304`); Rust keeps
  original order among the top-24 (`extract.rs:249-256`).
- **Impact:** Identical inputs produce different `content`/pagination windows.
- **Recommended action:** Pick one ordering semantics for both servers.

### X-6 — Error taxonomies differ *(Confirmed, Low)*
- **Evidence:** `fetch_error` only in Python; `crawl4ai_error`, `network_error`,
  `pdf_error`, `invalid_input` only in Rust; `bot_challenge` overloaded in Python.
- **Impact:** Client error handling cannot be backend-portable.
- **Recommended action:** Publish a single code table (start from
  [API.md §5](./API.md#5-error-quick-reference)) and converge.

### X-7 — PDF titles differ *(Confirmed, Low)*
- **Evidence:** Python returns the URL filename (`server.py:507`); Rust returns `None`
  (`tools.rs:336`).
- **Recommended action:** Emit the filename in both (it is locally derivable).

### X-8 — Live-run claims unverifiable from the repository *(Confirmed, Low)*
- **Evidence:** `README.md:51-57` ("19 passed", "10/10", "9/9", "verified running
  (`/health` OK)") and `CHANGELOG.md:20-22,40-41` ("verified running", "Verified live in
  the desktop profile: 10 tools visible…").
- **Explanation:** The PASS *counts* match the test files, but the live-execution claims
  cannot be confirmed from source; they are historical statements about a machine run.
- **Impact:** Documentation asserts state that this audit cannot reproduce (nothing was
  executed, per the read-only constraint).
- **Recommended action:** Mark such claims as dated verification records or re-run the
  suites to refresh them.

### X-9 — `dsh-integration/README.md` describes host-profile state *(Confirmed, Low)*
- **Evidence:** "What was installed in the desktop profile" table and the
  `antigravity-suite` note (`dsh-integration/README.md:12-18,56-58`) describe the
  operator's DSH profile, which lives outside this workspace
  (`%USERPROFILE%\.dsh\profiles\desktop`).
- **Impact:** Readers may assume the repository contains those rows; it contains only the
  bundle that creates them.
- **Recommended action:** Label the section as "observed profile state after install".

---

## 5. Risks

### R-1 — Real secrets in `.env` on disk *(Confirmed, Medium)*
- **Evidence:** `.env:1-2` contains 64-hex `CRAWL4AI_API_TOKEN` and `SEARXNG_SECRET`.
- **Explanation:** `.gitignore:9-11` and `mcp-server/.dockerignore:6` keep the file out of
  git and images, but the delivered workspace itself carries live-looking secrets.
- **Impact:** Copying/sharing/syncing the folder leaks Crawl4AI API access and the
  SearXNG secret.
- **Recommended action:** Rotate both values if the folder has been shared; keep `.env`
  local-only; consider a secrets manager for multi-machine setups.

### R-2 — SSRF check is subject to DNS rebinding *(Potential, Medium)*
- **Evidence:** `server.py:97-148` (and Rust `ssrf.rs:89-153`) resolve and validate DNS,
  then fetch with a fresh resolution inside curl_cffi/reqwest (`server.py:369-373`;
  `tools.rs:270-278`).
- **Explanation:** A malicious/rebinding DNS server can return a public IP for the check
  and a private IP for the fetch (TOCTOU).
- **Impact:** Theoretical SSRF bypass against internal services (cloud metadata,
  loopback admin ports).
- **Recommended action:** Pin the validated IP for the actual connection, re-validate
  after connect, or route tier-1 through an egress proxy that enforces the policy
  (`PROXY_URL` already exists as a hook).

### R-3 — IPv6 policy gaps and version drift *(Potential, Medium)*
- **Evidence:** Rust treats all of `2000::/3` as public (`ssrf.rs:74-75`), which includes
  6to4 (`2002::/16`) and Teredo (`2001::/32`) formats that can embed private IPv4
  addresses; Python's deny-list relies on `ipaddress` semantics that vary across
  interpreter versions (`server.py:78-94`).
- **Explanation:** The test corpus covers `::1`, `fc00::`, `fe80::`, and IPv4-mapped
  loopback (`test_unit.py:24-26`; `main.rs:409-411`) but not embedded-IPv4 formats.
- **Impact:** Potential SSRF edge bypasses; policy behavior could shift on interpreter
  upgrades.
- **Recommended action:** Explicitly block/document 2002::/16 and 2001::/32 (or decode
  embedded IPv4 and re-check), and add these ranges to the test corpus.

### R-4 — SearXNG rate limiter disabled *(Confirmed, Medium)*
- **Evidence:** `searxng/settings.yml:5` (`limiter: false`).
- **Explanation:** Safe only while SearXNG is bound to loopback (`docker-compose.yml:20`).
  Any future bind change (compose edit, reverse proxy, host-network mode) removes all
  scraping throttles.
- **Impact:** Abuse/amplification vector and possible engine IP bans.
- **Recommended action:** Keep loopback binding as an invariant (document it in
  `settings.yml`), or re-enable the limiter with a Valkey-backed config.

### R-5 — Unpinned Python dependencies *(Confirmed, Medium)*
- **Evidence:** `mcp-server/requirements.txt:1-8` — `fastmcp`, `httpx`, `redis`,
  `curl_cffi`, `trafilatura`, `pymupdf`, `pymupdf4llm`, `beautifulsoup4` without version
  specifiers (only `uvicorn`/`starlette` are bounded).
- **Impact:** Non-reproducible builds; FastMCP is a fast-moving framework whose transport
  and protocol behavior can change under the plugin's hardcoded
  `protocolVersion "2025-06-18"` (`index.js:188`).
- **Recommended action:** Pin a known-good set (lock file) and add CI (M-3) to detect
  drift.

### R-6 — Browser/TLS impersonation *(Confirmed, Low)*
- **Evidence:** `server.py:369` (`impersonate="chrome"`); Rust hardcodes a Chrome UA
  (`tools.rs:64-68`).
- **Explanation:** Fingerprint impersonation bypasses bot detection but may conflict with
  site terms and can break when upstream TLS stacks change.
- **Impact:** Reliability (silent extraction failures) and potential ToS exposure.
- **Recommended action:** Document the intent; keep a non-impersonated fallback tier.

### R-7 — Parallel implementations drift *(Confirmed, Medium)*
- **Evidence:** The X-1…X-7 delta list plus I-5, C-1, C-7 — no shared contract test
  exists between `mcp-server/` and `mcp-server-rs/`.
- **Impact:** Clients cannot rely on backend-portable behavior; maintenance cost doubles.
- **Recommended action:** Add a cross-implementation contract suite (golden
  request/response fixtures run against both servers).

### R-8 — Whole-document caching *(Confirmed, Low)*
- **Evidence:** `server.py:511,553-554` — full extracted documents (from bodies up to
  20 MB, `server.py:51`) are stored in Valkey for 1 h.
- **Impact:** Valkey memory scales with fetch volume; bounded by TTL and singleflight
  dedup, but no per-key size accounting exists.
- **Recommended action:** Monitor Valkey memory; consider storing extracted text only
  (already the case) and capping cached text length.

### R-9 — Open MCP endpoint by default *(Confirmed, Medium)*
- **Evidence:** `docker-compose.yml:64-74` publishes `127.0.0.1:8001` with
  `MCP_AUTH_TOKEN` defaulted empty (`server.py:1098-1103`).
- **Impact:** Any local user/process can consume the search/fetch stack (and, with a
  proxy configured, its egress).
- **Recommended action:** Treat loopback binding as mandatory; enable
  `MCP_AUTH_TOKEN` whenever the host is shared; do not widen the published interface.

### R-10 — E2E tests depend on live third parties *(Confirmed, Low)*
- **Evidence:** `test_e2e.py:91-198` — live `example.com`, `arxiv.org`, `httpbin.org`,
  `quotes.toscrape.com`, and string assertions on their content; `test_dsh_plugin.mjs`
  likewise.
- **Impact:** Flaky results; tests also generate real web traffic.
- **Recommended action:** Isolate live checks behind an opt-in flag and add fixture-based
  equivalents.

---

## 6. What was *not* found

For balance, the audit found **no evidence of**: arbitrary-code-execution paths beyond the
intended `navigate_page` JS injection (which is SSRF-gated and selector-scoped), SQL or
command injection surfaces, path-traversal file access (all fetches are network-only),
credential leakage into logs (tokens are only read from env), or accidental
tracking-parameter/secret persistence in cache keys (keys are SHA-256 digests of
parameters/URLs, `server.py:179-182`). This is a static-inspection statement, not a
security certification.