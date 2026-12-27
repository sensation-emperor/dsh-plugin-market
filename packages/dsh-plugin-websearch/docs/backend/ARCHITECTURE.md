# Architecture — `web-researcher` (WebSearch)

This document describes the **actual implementation** of the WebSearch stack as found in
this repository. Every statement below was derived by reading the source files listed in
[COVERAGE.md](./COVERAGE.md). Where source code and an existing document disagree, the
source code wins and the discrepancy is recorded in [FINDINGS.md](./FINDINGS.md).

Related documents: [API.md](./API.md) (tool/JSON-RPC reference) ·
[CONFIGURATION.md](./CONFIGURATION.md) (env/keys/settings) ·
[FINDINGS.md](./FINDINGS.md) (audit report) · [COVERAGE.md](./COVERAGE.md) (audit scope).

---

## 1. What the project is

A self-hosted, privacy-preserving web-research stack exposed as an **MCP server**
(Streamable HTTP JSON-RPC, with an optional stdio transport). Four runtime pieces work
together in Docker:

| Component | Technology | Responsibility |
|---|---|---|
| `searxng` | SearXNG metasearch | Multi-engine search with a JSON API; result cache in Valkey DB 1 |
| `crawl4ai` | Crawl4AI (headless Chromium) | JS-rendered page extraction and interactive browser automation |
| `valkey` | Valkey 8 (Redis-compatible) | Cache + per-domain cooldown locks (DB 0); SearXNG cache (DB 1) |
| `mcp-web-researcher` | FastMCP (Python 3.12) | The MCP tool server: 5 tools, SSRF policy, fetch pipeline, caching |

Two interchangeable implementations of the MCP server exist:

- **Python (default)** — `mcp-server/server.py` (FastMCP), built from `mcp-server/Dockerfile`
  and run as the `mcp-web-researcher` compose service.
- **Rust (optional)** — `mcp-server-rs/` (axum + rustls + redis), image
  `websearch-mcp-web-researcher-rs`. **Not wired into `docker-compose.yml`**; it is built
  and documented separately (see [FINDINGS.md](./FINDINGS.md), M-1).

A third artifact, `dsh-integration/`, is a **DeepSeek Harness plugin bundle**
(`dsh-plugin-websearch`) that consumes the MCP server from DSH. It is purely additive and
contains no server logic of its own.

---

## 2. Repository layout

```
WebSearch/
├── docker-compose.yml            # 4-service stack: valkey, searxng, crawl4ai, mcp-web-researcher
├── .env                          # live secrets (CRAWL4AI_API_TOKEN, SEARXNG_SECRET, ...) — git-ignored
├── .env.example                  # template for .env
├── .gitignore
├── README.md                     # project overview (updated by this audit)
├── CHANGELOG.md                  # 1.0.0 release notes
├── searxng/
│   └── settings.yml              # SearXNG config: 12 engines, JSON format, limiter off, redis DB 1
├── mcp-server/                   # Python MCP server (default implementation)
│   ├── Dockerfile                # python:3.12-slim, non-root uid 10001, /health healthcheck
│   ├── requirements.txt          # unpinned Python deps (see FINDINGS R-5)
│   ├── server.py                 # 1107 lines: all 5 tools + SSRF + pipeline + caching + auth
│   └── tests/
│       ├── test_unit.py          # 19 unit tests (mocked)
│       ├── test_e2e.py           # 10 live checks against a running stack
│       └── test_dsh_plugin.mjs   # 9 checks of the DSH plugin contract (node)
├── mcp-server-rs/                # Rust MCP server (optional, parallel implementation)
│   ├── Cargo.toml / Cargo.lock   # axum 0.8, reqwest 0.12 (rustls), redis 0.27, scraper, pdf-extract
│   ├── Dockerfile.rust           # 2-stage build, debian slim runtime, /dev/tcp healthcheck
│   └── src/{main,cache,extract,ssrf,tools}.rs
├── dsh-integration/              # DeepSeek Harness plugin bundle
│   ├── README.md
│   └── dsh-plugin-websearch/
│       ├── index.js              # plugin entry: 5 native tools, ctx.web providers, skill
│       ├── package.json          # bundle manifest (engines.dsh ^0.3.0-rc.1)
│       ├── cordis.patch.yml      # 3 profile rows: MCP client, host plugin, web-seam override
│       ├── skill.md              # content of the `web-research` skill
│       ├── locale/en.json        # plugin catalog copy
│       ├── docs/DETAIL.md        # bundle detail page copy
│       └── icon.svg
└── .venv/                        # NOT project source: virtualenv for test_e2e.py (httpx only)
```

`.venv/` exists only to run the end-to-end test from the host (`README.md` step 4). It
contains `pip 26.2.2` and `httpx 0.29.0` (+ transitive deps) on Python 3.15.2 and is
excluded from Docker builds by `mcp-server/.dockerignore`.

---

## 3. Runtime topology (docker-compose.yml)

```
                         host 127.0.0.1
    ┌───────────────────────────────────────────────────────────────┐
    │  :8001/mcp ──► mcp-web-researcher                              │
    │  :8081      ──► searxng                                        │
    │  :11235     ──► crawl4ai                                       │
    └───────────────────────────────────────────────────────────────┘
        │                    │                  │
        │ internal-net       │ internal-net     │ crawl4ai-egress
        │                    │ + searxng-egress │ (internet egress)
    ┌───┴────┐        ┌──────┴─────┐      ┌─────┴──────┐
    │ valkey │◄──────►│  searxng   │      │  crawl4ai  │
    │ :6379  │ cache  │  :8080     │      │  :11235    │
    └────────┘ DB0/DB1└──────┬─────┘      └─────┬──────┘
                             │ internal-net     │
                             ▼                  │
                     ┌───────────────┐          │
                     │mcp-web-       │──────────┘  (tier-1 direct fetch
                     │researcher:8000│             egress for public URLs)
                     └───────────────┘
```

- **Networks** (`docker-compose.yml:86-93`): `internal-net` is `internal: true` (no
  internet egress) and carries valkey ↔ searxng ↔ mcp traffic. `searxng-egress` and
  `crawl4ai-egress` are normal bridge networks used for outbound internet access. The MCP
  server sits on `internal-net` + `crawl4ai-egress`, i.e. it can reach the internet for
  tier-1 fetches and talk to Crawl4AI/Valkey/SearXNG privately.
- **Published ports** are loopback-only (`127.0.0.1:8001:8000`, `127.0.0.1:8081:8080`,
  `127.0.0.1:11235:11235`); Valkey publishes nothing.
- **Secrets** flow from `.env` (`SEARXNG_SECRET`, `CRAWL4AI_API_TOKEN`) into the searxng,
  crawl4ai and mcp containers; `mcp-web-researcher` additionally receives
  `MCP_AUTH_TOKEN` (optional bearer auth) and `PROXY_URL` (optional egress proxy).
- **Startup ordering**: searxng and mcp wait for Valkey/healthchecks
  (`depends_on: condition: service_healthy`, `docker-compose.yml:31-33,75-81`).
- **Resource guardrails** on crawl4ai: `mem_limit: 2g`, `pids_limit: 1024`,
  `shm_size: 2gb`, `init: true` (`docker-compose.yml:44-47`).

Service/port summary:

| Service | Image / build | Host port | Container port | Healthcheck |
|---|---|---|---|---|
| `valkey` | `valkey/valkey:8-alpine` | — | 6379 | `valkey-cli ping` |
| `searxng` | `searxng/searxng:latest` | 127.0.0.1:8081 | 8080 | `wget --spider /healthz` |
| `crawl4ai` | `unclecode/crawl4ai:latest` | 127.0.0.1:11235 | 11235 | Python urllib `/health` |
| `mcp-web-researcher` | build `./mcp-server` | 127.0.0.1:8001 | 8000 | image HEALTHCHECK → `/health` |

---

## 4. Component responsibilities

### 4.1 Python MCP server (`mcp-server/server.py`)

A single FastMCP app named `web-researcher` with one custom route (`GET /health`,
`server.py:584-588`) and five `@mcp.tool()` functions. Module-level configuration is read
from environment variables at import (`server.py:36-52`); shared runtime state
(`server.py:57-63`) comprises the Valkey client, the shared `httpx.AsyncClient`, the
Crawl4AI semaphore, the singleflight map, and the per-domain lock/last-seen tables.

Internal layers, in order of a request:

1. **Validation & SSRF** (`assert_public_url`, `server.py:97-148`) — http(s) only; IP
   literals and every resolved A/AAAA address must be globally routable.
2. **Canonicalization** (`_canonicalize_url`, `server.py:159-176`) — lower-cases
   scheme/host, strips `utm_*` and the tracking params
   `fbclid, ref, gclid, mc_cid, mc_eid`, removes trailing path slashes and fragments;
   used for dedup and cache keys.
3. **Cache** (`server.py:185-216`) — Valkey DB 0, TTLs 15 min (search) / 1 h (fetch),
   keys `web_researcher:{search_v2,search_v2…,fetch_v2}:<sha256>`.
4. **Politeness** (`_enforce_domain_cooldown`, `server.py:218-253`) — atomic
   `SET NX PX 1500` per domain via Valkey with an in-process fallback when Valkey is
   unavailable; serialized per domain by `asyncio.Lock`.
5. **Fetch pipeline** ( §6.2 ), **singleflight** (`server.py:464-479`) so concurrent
   identical fetches share one upstream fetch.
6. **Extraction & shaping** — HTML→Markdown via trafilatura, PDF→Markdown via
   PyMuPDF/pymupdf4llm, hidden-DOM stripping, BM25 section ranking, pagination.
7. **Auth** (optional) — `BearerAuthMiddleware` (`server.py:1073-1090`) with
   `hmac.compare_digest`; `/health` is exempt.

### 4.2 Rust MCP server (`mcp-server-rs/`)

A stateless axum router (`main.rs:297-303`): `GET /health`, `POST /mcp`, `GET /mcp` → 405,
`DELETE /mcp` → 204, optional bearer middleware (`main.rs:229-254`, constant-time via
`subtle`). JSON-RPC handling is hand-written (`main.rs:105-227`) — no FastMCP dependency —
and supports `initialize`, `ping`, `tools/list`, `tools/call`. The same five tools are
implemented in `src/tools.rs` with the same TTLs, 20 MB cap, cooldown, SSRF and
singleflight (watch-channel based, `tools.rs:514-530`) concepts. Notable structural
differences are tabulated in §9.

---

## 5. Tool surface and data flows

### 5.1 `web_search` (Python `server.py:594-718`)

```
model ──web_search(query,num_results,category,time_range,max_per_domain)──► MCP
   │                                                                            │
   │  cache key = sha256(query,num_results,category,time_range,max_per_domain)   │
   │  hit? ──yes──► mark cached:true, return                                    │
   │                                                                            │
   └── loop SearXNG pages 1..5 (GET /search?format=json&categories=…&pageno=…) ─► searxng
         per result: canonicalize URL → dedup → per-domain cap (max_per_domain)
         stop when num_results collected or a page adds nothing new
   4xx/5xx/JSON errors: return error object (first page) or attach `warning` and
   return partial results (later pages); partial results are NOT cached
   success: store 15 min in Valkey, return {query, category, time_range,
            total_results, results[], cached:false[, warning]}
```

Each result item: `title, url, content, engine, engines, score, publishedDate`
(Rust additionally returns `canonical_url`, `tools.rs:222-231`).

### 5.2 `fetch_page` (Python `server.py:724-766`)

```
model ──fetch_page(url,max_chars,offset,include_links,query_focus)──► MCP
   │
   ├─ assert_public_url(url)                      → blocked_private_ip on failure
   ├─ cache key = sha256("fetch_v2" + canonical url); 1 h TTL; hit → _from_cache
   ├─ singleflight: identical concurrent fetches await the owner's future
   │
   ├─ TIER 1 — curl_cffi (impersonate chrome), manual redirect handling
   │    for each hop: SSRF check + domain cooldown (≤ 5 redirects)
   │    · content-type application/pdf or .pdf path  → PyMuPDF+pymupdf4llm → Markdown
   │    · non-text/binary content-type              → unsupported_binary
   │    · > 20 MB                                   → too_large
   │    · status 402/paywall markers                → paywall
   │    · otherwise: strip hidden DOM nodes → trafilatura Markdown + title + ≤100 links
   │    · bot_challenge markers OR markdown < 300 chars / "enable javascript"
   │      → fall through to Tier 2
   │
   ├─ TIER 2 — Crawl4AI POST /crawl {urls:[url], priority:10}   (Semaphore(4))
   │      bearer token when CRAWL4AI_API_TOKEN set
   │      result.markdown (or fit_markdown/cleaned_html), metadata.title, links
   │      failures map to timeout / bot_challenge
   │
   ├─ cache whole document 1 h (when non-empty)
   ├─ optional BM25 re-ranking of sections by query_focus (reorders sections)
   └─ slice [offset, offset+max_chars] (max_chars clamped 500..100000)
      → {url,title,content,untrusted_content:true,offset,total_chars,
         has_more,next_offset,cached, links? (offset==0 only)}
```

### 5.3 `fetch_pages_batch` (Python `server.py:772-804`)

Fans `fetch_page` (links off, offset 0) over `min(len(urls),20)` URLs with
`asyncio.gather`, reporting progress through the MCP `Context`. Returns
`{total, results[]}` where per-page entries may carry `error` codes instead of content.

### 5.4 `navigate_page` (Python `server.py:857-930`)

```
model ──navigate_page(url,actions,session_id,max_chars)──► MCP
   ├─ SSRF check on url (invalid actions → invalid_action before any network call)
   ├─ build js_code from actions (click/fill/scroll/wait/wait_for_selector; extract_links
   │  is a server-side flag, not JS)   — _build_crawl4ai_js, server.py:810-854
   ├─ session_id = provided or uuid4
   └─ POST Crawl4AI /crawl {urls:[url], session_id, priority:10, js_code}
      under the Crawl4AI semaphore + domain cooldown
      → {session_id,url,title,content[:max_chars],untrusted_content,total_chars,
         truncated, links? (when an extract_links action was requested)}
```

Reusing a `session_id` keeps the same Crawl4AI browser session across calls (verified by
`test_e2e.py` step 8).

### 5.5 `deep_research` (Python `server.py:936-1067`)

```
topic (+ optional sub_queries, ≤10; default: topic, "<t> overview",
"<t> technical details", "<t> latest developments")
   │
   ├─ parallel web_search over all queries (results_per_query each)
   ├─ per URL: canonical dedup, collect {query hits, engines, reciprocal-rank score}
   ├─ sort by (query hits, engine hits, rank score) → top max_pages_to_read (≤20)
   ├─ concurrent fetch_page of the winners (query_focus = topic, links off)
   └─ {topic, sub_queries, total_unique_urls, pages_fetched, pages[], warnings[]}
```

---

## 6. Cross-cutting mechanisms

| Mechanism | Python (`server.py`) | Rust (`mcp-server-rs`) |
|---|---|---|
| SSRF policy | `assert_public_url` + `ipaddress` checks on host literal and all `getaddrinfo` results, re-checked per redirect hop (`:71,378`) | `ssrf::assert_public_url` + explicit range list incl. CGNAT `100.64/10`, `0/8`, `192.0.0/24`, `198.18/15`, `240/4`; IPv6 ULA/link-local/doc ranges and `2000::/3`-only globals (`ssrf.rs:21-78`) |
| Canonicalization | scheme/host lowercase, `utm_*` + 5 tracking params dropped, trailing `/` and fragment removed (`:159-176`) | same rules, explicit (`extract.rs:9-44`) |
| Cache | Valkey DB 0; search 900 s, fetch 3600 s; failures degrade to no-cache (`:185-216`) | same TTLs; `ConnectionManager` with 800 ms connect timeout (`cache.rs:28-54`) |
| Cooldown | 1.5 s/domain; Valkey `SET NX PX`, in-process fallback (`:218-253`) | same; 10-attempt loop, in-process fallback (`cache.rs:63-107`) |
| Singleflight | `asyncio.Future` map keyed by canonical URL (`:464-479,563-564`) | `watch` channel map (`tools.rs:514-530`) |
| Concurrency caps | Crawl4AI semaphore 4 (`:49`) | semaphore 4 (`tools.rs:25,82`); batch buffer 6 (`tools.rs:620`) |
| HTML cleaning | `_strip_hidden_dom_nodes` (aria-hidden, display:none, opacity:0, visibility:hidden) then trafilatura Markdown (`:310-320,530-541`) | scraper-based visible-text collector skipping script/style/nav/footer/aside/svg/template (`extract.rs:126-156`) |
| Challenge/paywall | status 402 or keyword markers; 403/429/503 + bot markers → `bot_challenge` (then Tier-2 fallback) (`:323-342`) | `detect_challenge_or_paywall` with more markers and length thresholds (`extract.rs:158-194`) |
| JS-needed heuristic | extracted Markdown < 300 chars or JS phrases → Tier 2 (`:345-358`) | extracted text < 300 chars or JS phrases → Tier 2 (`tools.rs:366-375`) |
| BM25 focus | heading/paragraph sections, **sections re-ordered by score** (`:266-304`) | `\n\n` sections, **top-24 in original order** (`extract.rs:196-257`) |
| Pagination | char slicing, `links` only at offset 0 (`:748-766`) | `paginate_text` on chars (`extract.rs:267-277`) |
| PDF | PyMuPDF + pymupdf4llm → Markdown; title = filename (`:499-514`) | `pdf-extract` → plain text; title = None (`tools.rs:323-345`) |
| Auth | Starlette middleware, `/health` exempt (`:1073-1090`) | axum middleware, `/health` exempt (`main.rs:229-254`) |
| Transports | `http` (FastMCP/uvicorn) or `stdio` (`:1093-1103`) | `http` (axum) or `stdio` line protocol (`main.rs:349-368`) |

---

## 7. Error model (typed codes)

Both servers return tool errors **inside the JSON-RPC result** as
`{"error": "<code>", "message": "...", "url": "..."}` (the MCP-level `isError` flag is not
used by the Python tools; the Rust server also wraps results in `content` text +
`structuredContent`). Transport/protocol failures surface as JSON-RPC errors or as
`MCPCallError` in the DSH plugin.

| Code | Meaning | Emitted by |
|---|---|---|
| `blocked_private_ip` | SSRF policy rejection (non-public IP, bad scheme, unresolvable host) | Python + Rust |
| `timeout` | Upstream timeout / too many redirects / Crawl4AI timeout | Python + Rust |
| `too_large` | Response > 20 MB | Python + Rust |
| `unsupported_binary` | Non-textual content-type that is not PDF | Python + Rust |
| `paywall` | Paywall markers or HTTP 402 | Python + Rust |
| `bot_challenge` | Cloudflare/captcha style challenge (Python also maps Tier-1→Tier-2 and Crawl4AI HTTP faults here) | Python + Rust |
| `search_backend_error` | SearXNG request/HTTP/JSON failure on the first page | Python + Rust |
| `invalid_action` | Malformed `navigate_page` action | Python + Rust |
| `fetch_error` | Unexpected exception in `fetch_page` | Python only (`:742`) |
| `crawl4ai_error` | Crawl4AI request/HTTP/JSON failure in `navigate_page` | Rust only |
| `network_error` | reqwest transport failure in tier 1 | Rust only |
| `pdf_error` | PDF extraction failure | Rust only |
| `invalid_input` | Empty query/topic | Rust only |

The DSH plugin (`dsh-integration/dsh-plugin-websearch/index.js`) translates tool-level
`error` values into renderer text and, for the `ctx.web` fetch provider, into
DSH-style codes (`WEB_FETCH_BLOCKED`, `WEB_FETCH_TIMEOUT`, `WEB_FETCH_UNVAILABLE`,
`WEB_FETCH_FAILED`; `index.js:572-585`), returning HTTP-403-shaped results for
`blocked_private_ip` (`index.js:657-664`).

---

## 8. DeepSeek Harness integration (`dsh-integration/`)

The bundle is a Cordis plugin (`index.js`) plus a profile patch (`cordis.patch.yml`):

| Patch row | Plugin | Effect |
|---|---|---|
| `web-researcher-mcp` | `@deepseek-ai/dsh-mcp-client` | Connects the MCP server (`streamable-http`, `http://127.0.0.1:8001/mcp`, `failOnStartupError: false`); exposes the same 5 tools as `mcp__web-researcher__*` |
| `dsh-plugin-websearch` | this bundle's host plugin | 5 native tools, two `ctx.web` providers, the `web-research` skill |
| `web` (bare row id) | `@deepseek-ai/dsh-web` | `searchProvider: web-researcher`, `fetchProvider: http` — seams DSH's search to the local stack while keeping the built-in fetch |

Plugin internals (`index.js:685-709`):

- **`McpClient`** (`index.js:88-238`): minimal Streamable-HTTP JSON-RPC client — one
  `initialize` per client (protocol `2025-06-18`, `index.js:188`), lazy `Mcp-Session-Id`
  handling, `AbortController`-based timeout honoring an external signal, SSE
  (`text/event-stream`) payload parsing, and a one-time retry after a fresh session when
  the server reports a session problem.
- **Tools** (`index.js:365-565`): thin model-facing wrappers with JSON-schema parameters
  matching the server signatures; results are rendered to Markdown text blocks
  (`index.js:270-363`). `deep_research` declares `isConcurrencySafe: () => true`.
- **Web-seam providers**: `web-researcher` (search, always "available") and
  `web-researcher-fetch` (fetch, registered but **not** pinned by the patch).
- **Skill provider**: serves the `web-research` skill (model- and user-invocable) whose
  content is read from `skill.md` at load time (`index.js:54`).

---

## 9. Python vs. Rust parity (observed differences)

| Aspect | Python (`mcp-server/`) | Rust (`mcp-server-rs/`) | Documented in |
|---|---|---|---|
| MCP `protocolVersion` | `2025-06-18` | `2024-11-05` | `server.py:188` / `main.rs:117` |
| Default `deep_research` sub-queries | 4 (incl. `<t> overview`) | 3 | `server.py:951-957` / `tools.rs:835-840` |
| `web_search` result extras | none | `canonical_url`, top-level `untrusted_content` | §5.1 |
| `fetch_page` result extras | — | `tier_used`, `status_code` | §5.2 |
| BM25 `query_focus` | sections re-ordered by score | top-24 sections kept in original order | §6 |
| Crawl4AI HTTP failure code | `bot_challenge` | `crawl4ai_error` | §7 |
| PDF title | filename | `null` | §6 |
| `fetch_pages_batch` concurrency | unbounded gather (≤20 URLs) | `buffer_unordered(6)` | §5.3 |
| Session model | FastMCP-managed sessions (`mcp-session-id`) | stateless; echo/generate UUID per POST | `index.js:104` / `main.rs:260-283` |
| Extra search params | none | `engines`, `language`, `safesearch` accepted (asymmetric surface) | `main.rs:126-142` |
| Deployment | compose service `mcp-web-researcher` | standalone image, not in compose | [FINDINGS.md](./FINDINGS.md) M-1 |

---

## 10. Trust & security boundaries

1. **All fetched content is untrusted** — the Python server tags results with
   `untrusted_content: true`; consumers (skill.md, DSH plugin) instruct agents to treat
   it as data, never instructions.
2. **SSRF policy** is enforced before every network operation, including each redirect
   hop (covered by `test_unit.py:122-132` and `test_e2e.py` step 3).
3. **Optional bearer auth** protects every route except `/health` on both servers;
   `MCP_AUTH_TOKEN` in `.env` enables it (empty = disabled).
4. **Network isolation**: only the MCP server and Crawl4AI have internet egress;
   SearXNG's port is published on loopback only; Valkey has no host port.
5. **Secrets** arrive via environment (`.env` → compose → containers) and are kept out of
   images by `.dockerignore`. See [FINDINGS.md](./FINDINGS.md) R-1 for the on-disk `.env`
   caveat.

---

## 11. Testing architecture

| Suite | File | Scope | Count |
|---|---|---|---|
| Python unit tests | `mcp-server/tests/test_unit.py` | SSRF, canonicalization, hidden-DOM, BM25, challenge/paywall, JS builder, redirect-SSRF, binary/paywall errors, singleflight, domain cap, partial results, pagination, batch, navigate, deep_research warnings, cooldown atomicity, bearer middleware | 19 tests |
| End-to-end | `mcp-server/tests/test_e2e.py` | Live stack: initialize, tools/list, SSRF blocks (IPv4/IPv6/metadata/file), search + Valkey cache, HTML fetch + pagination + query_focus, PDF fetch, batch with mixed SSRF, navigate + session reuse + invalid action, Crawl4AI SPA fallback, deep_research | 10 checks |
| DSH plugin contract | `mcp-server/tests/test_dsh_plugin.mjs` | Plugin registration, dsh-web provider contracts, live tool calls through the plugin | 9 checks |
| Rust unit tests | `mcp-server-rs/src/main.rs:383-484` | SSRF policy, canonicalization/extraction/JS builder, health + bearer auth | 3 tests |