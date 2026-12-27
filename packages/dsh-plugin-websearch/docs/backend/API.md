# API Reference — WebSearch MCP server

The MCP server speaks **Streamable-HTTP JSON-RPC 2.0** at `http://127.0.0.1:8001/mcp`
(host port 8001 → container 8000). An alternative **stdio** transport is available by
setting `MCP_TRANSPORT=stdio`. This reference reflects the Python implementation
(`mcp-server/server.py`); Rust differences are marked **[Rust]** and consolidated in
[ARCHITECTURE.md §9](./ARCHITECTURE.md#9-python-vs-rust-parity-observed-differences).

Source of truth for tool names/parameters: the plugin's tool table
(`dsh-integration/dsh-plugin-websearch/index.js:365-565`) and the server's function
signatures (`mcp-server/server.py:594-1067`). Both agree on parameter names.

---

## 1. HTTP surface

| Route | Method | Auth | Purpose |
|---|---|---|---|
| `/mcp` | `POST` | Bearer if `MCP_AUTH_TOKEN` set | JSON-RPC endpoint (request or notification) |
| `/health` | `GET` | none | Liveness: `{"status":"ok"}` (`server.py:584-588`) |

**[Rust]** `GET /mcp` → `405` with `Allow: POST, DELETE`; `DELETE /mcp` → `204`
(`main.rs:285-295`). The Rust server echoes/generates an `mcp-session-id` header on every
POST; the Python server manages sessions through FastMCP.

### Authentication

When `MCP_AUTH_TOKEN` is non-empty, every request except `/health` must carry
`Authorization: Bearer <token>`; comparison is constant-time
(`hmac.compare_digest` in Python `server.py:1085`, `subtle::ConstantTimeEq` in Rust
`main.rs:244`). Unauthorized requests receive HTTP 401 `{"error":"Unauthorized"}`. The
DSH bundle requires the same token on the plugin's `token` config and on the
`web-researcher-mcp` row (`dsh-integration/README.md`).

### JSON-RPC methods

| Method | Supported | Notes |
|---|---|---|
| `initialize` | yes | Python negotiates protocol `2025-06-18` and returns a session id header; **[Rust]** advertises `2024-11-05` |
| `notifications/initialized` | yes (notification) | No response expected |
| `ping` | **[Rust]** only | Rust returns `{}` |
| `tools/list` | yes | Five tools (schemas below) |
| `tools/call` | yes | `params.name` + `params.arguments` |
| `resources/*` | not implemented | Neither server exposes MCP resources; the DSH MCP row therefore contributes tools only |

### Response conventions

- Tool results arrive as `result.content[0].text` containing a **JSON string**; semantic
  tool failures are **not** JSON-RPC errors — they are JSON objects with an `error` key,
  e.g. `{"error":"blocked_private_ip","message":"…","url":"…"}`.
- **[Rust]** additionally populates `result.structuredContent` with the same object.

---

## 2. Tools

All five tools accept/return the fields below. `required` marks mandatory parameters.
Limits enforced server-side: `num_results` and `max_per_domain` are clamped
(`num_results` to 1–100), `max_chars` to 500–100000, batch URL count to ≤ 20,
`sub_queries` to ≤ 10, `max_pages_to_read` to 1–20.

### 2.1 `web_search`

Search the web via the local SearXNG metasearch.

| Parameter | Type | Default | Constraints | Description |
|---|---|---|---|---|
| `query` | string | — | required, non-empty | Search query |
| `num_results` | integer | 20 | 1–100 (clamped) | Results to collect |
| `category` | string | `general` | SearXNG category | e.g. `general`, `science`, `news`, `images` |
| `time_range` | string\|null | null | `day\|week\|month\|year` | Recency filter (ignored when null/other) |
| `max_per_domain` | integer | 2 | ≥ 1 | Max results per registrable domain |

Response object:

| Field | Type | Notes |
|---|---|---|
| `query` | string | Trimmed query |
| `category`, `time_range` | string / string\|null | Echo of inputs |
| `total_results` | integer | `len(results)` |
| `results` | array | Items: `title, url, content, engine, engines[], score, publishedDate` **[Rust]** adds `canonical_url` |
| `cached` | boolean | `true` on a Valkey hit |
| `warning` | string? | Present when a later SearXNG page failed (partial results; **not cached**) |
| `error` | string? | `search_backend_error` / `timeout` with `message`, `results: []` when the first page fails |

Behavior: results are de-duplicated by canonical URL and capped per domain across up to
5 SearXNG pages; a page that adds nothing ends pagination. Cache key includes all
parameters; TTL 15 minutes.

### 2.2 `fetch_page`

Fetch and extract one public URL through the three-tier pipeline.

| Parameter | Type | Default | Constraints | Description |
|---|---|---|---|---|
| `url` | string | — | required, http(s), public | Target URL |
| `max_chars` | integer | 18000 | 500–100000 | Window size |
| `offset` | integer | 0 | ≥ 0 | Char offset for pagination |
| `include_links` | boolean | true | — | Include `links` **only when `offset == 0`** |
| `query_focus` | string\|null | null | — | BM25 focus phrase for section ranking |

Response object:

| Field | Type | Notes |
|---|---|---|
| `url` | string | Final URL after redirects (cached doc's canonical target) |
| `title` | string | Page title; PDF filename in Python, `null` in **[Rust]** |
| `content` | string | Extracted text slice |
| `untrusted_content` | boolean | Always `true` when successful |
| `offset` / `total_chars` / `has_more` / `next_offset` | integer / integer / boolean / integer\|null | Pagination window over the full text |
| `cached` | boolean | Served from the 1 h document cache |
| `links` | array? | ≤ 100 `{href,text}` links, first page only |
| `error` | string? | Typed code with `message`, `url` (see [ARCHITECTURE.md §7](./ARCHITECTURE.md#7-error-model-typed-codes)) |
| **[Rust]** `tier_used`, `status_code` | string / integer | Provenance of the extraction |

With `query_focus`, sections are ranked before slicing (Python re-orders sections; Rust
keeps original order of the top-24), so `total_chars`/pagination windows follow the
ranked text.

### 2.3 `fetch_pages_batch`

Concurrent fetch of up to 20 URLs.

| Parameter | Type | Default | Constraints | Description |
|---|---|---|---|---|
| `urls` | string[] | — | required, 1–20 items (extra items dropped silently) | Absolute http(s) URLs |
| `max_chars` | integer | 12000 | 500–100000 | Per-page window |
| `query_focus` | string\|null | null | — | Passed to each `fetch_page` |

Response: `{total: N, results: [ …fetch_page objects… ]}` — per-page entries carry either
content fields or an `error` code. Python reports MCP progress notifications
(`report_progress`) while fetching; **[Rust]** returns `untrusted_content: true` at top
level and caps concurrency at 6.

### 2.4 `navigate_page`

Drive a headless browser session through Crawl4AI.

| Parameter | Type | Default | Constraints | Description |
|---|---|---|---|---|
| `url` | string | — | required, http(s), public | Page to load |
| `actions` | array | null | — | Action objects (see below) |
| `session_id` | string\|null | null | — | Reuse a previous session to keep browser state |
| `max_chars` | integer | 15000 | 500–100000 | Rendered-content window |

Action object (`server.py:810-854`, **[Rust]** `tools.rs:630-706`):

| `type` | Additional fields | Effect |
|---|---|---|
| `click` | `selector` (required) | `document.querySelector(sel)?.click()` |
| `fill` | `selector` (required), `value` | Sets value + dispatches `input` event |
| `scroll` | `direction` (`down`\|`up`, default `down`), `amount` (or `value`/`pixels`, default 500) | `window.scrollBy(0, ±amount)` |
| `wait` | `ms` (0–30000) or `seconds` | `setTimeout` wait |
| `wait_for_selector` | `selector` (required) | Poll every 100 ms, give up after 10 s |
| `extract_links` | — | No JS; flag that adds `links` from the Crawl4AI result |

Invalid actions produce `{"error":"invalid_action", …}` before any network call.

Response: `{session_id, url, title, content, untrusted_content, total_chars, truncated,
links?}`. Sessions persist server-side in Crawl4AI; reusing `session_id` continues the
same browser context (verified by `mcp-server/tests/test_e2e.py` step 8).

### 2.5 `deep_research`

Multi-query research with cross-query URL ranking.

| Parameter | Type | Default | Constraints | Description |
|---|---|---|---|---|
| `topic` | string | — | required, non-empty | Research topic |
| `sub_queries` | string[]\|null | null | ≤ 10 items | Queries; default: `topic`, `<topic> overview`, `<topic> technical details`, `<topic> latest developments` (**[Rust]**: same minus `overview`) |
| `results_per_query` | integer | 20 | 1–100 | Per-query result budget |
| `max_pages_to_read` | integer | 8 | 1–20 | Top pages to fetch |

Response:

| Field | Type | Notes |
|---|---|---|
| `topic`, `sub_queries` | string / string[] | Echo / effective queries |
| `total_unique_urls` | integer | Unique canonical URLs seen across queries |
| `pages_fetched` | integer | `len(pages)` |
| `pages` | array | Per page: `url, title, query_hits, engine_hits, content, has_more, error` (failures keep the error entry; successes carry `untrusted_content: true`) |
| `warnings` | array | `{query, error, message}` entries for failed/partial searches |

Ranking key: (number of distinct queries, number of distinct engines, reciprocal-rank
score) — descending.

---

## 3. Tool schemas as exposed to models

The Python server publishes its parameters through FastMCP's generated schema; the DSH
plugin ships explicit JSON-schema copies (`index.js:365-565`) that match the server
signatures exactly (names, defaults, ranges). Models see identical parameter names
whether they call the native plugin tools (`web_search`, `fetch_page`,
`fetch_pages_batch`, `navigate_page`, `deep_research`) or the MCP bridge
(`mcp__web-researcher__web_search`, …). The Rust `tools/list` schemas (`main.rs:29-103`)
cover the same names but omit the plugins' range annotations and add `engines`,
`language`, `safesearch` (search) and `max_chars_per_page` (deep_research) inputs.

---

## 4. Client examples

Initialize + call (HTTP):

```http
POST http://127.0.0.1:8001/mcp
Content-Type: application/json
Accept: application/json, text/event-stream

{"jsonrpc":"2.0","id":1,"method":"initialize",
 "params":{"protocolVersion":"2025-06-18","capabilities":{},
           "clientInfo":{"name":"my-client","version":"1.0"}}}
```

```http
POST http://127.0.0.1:8001/mcp
Content-Type: application/json
Mcp-Session-Id: <session from initialize>

{"jsonrpc":"2.0","id":2,"method":"tools/call",
 "params":{"name":"web_search","arguments":{"query":"open news","num_results":5,"time_range":"week"}}}
```

The response's `result.content[0].text` is a JSON string such as
`{"query":"open news","results":[…],"cached":false,…}`. `mcp-server/tests/test_e2e.py`
contains a complete reference client (initialize → tools/list → all five tools).

---

## 5. Error quick reference

| Situation | Code | Where |
|---|---|---|
| Private/loopback/link-local IP, bad scheme, unresolvable host | `blocked_private_ip` | Any URL-taking tool |
| Upstream timeout, redirect loop, Crawl4AI timeout | `timeout` | fetch/navigate |
| Body > 20 MB | `too_large` | fetch |
| ZIP/images/etc. content-type | `unsupported_binary` | fetch |
| Subscribe-wall page / HTTP 402 | `paywall` | fetch |
| Cloudflare/captcha style challenge (Python: also Crawl4AI HTTP faults) | `bot_challenge` | fetch/navigate |
| SearXNG unreachable/HTTP/JSON failure (first page) | `search_backend_error` | search |
| Malformed navigate action | `invalid_action` | navigate |
| Unexpected internal exception | `fetch_error` | fetch (Python only) |
| Crawl4AI request failure in navigate | `crawl4ai_error` | navigate (Rust only) |