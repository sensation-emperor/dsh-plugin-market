# Changelog

## 1.0.0 (2026-12-13)

Initial completed release — local web research stack + DeepSeek Harness integration.

### Stack (mcp-server/, searxng/, docker-compose.yml)
- FastMCP server with 5 tools: `web_search`, `fetch_page`, `fetch_pages_batch`,
  `navigate_page`, `deep_research`.
- Three-tier fetch pipeline: curl_cffi direct fetch → PDF extraction (PyMuPDF) →
  Crawl4AI headless-browser fallback for JS-rendered and bot-challenged pages.
- SSRF protection (public-address-only policy, IPv4/IPv6/DNS-level), per-domain
  cooldowns, canonical deduplication, Valkey caching (search 15 min / fetch 1 h),
  singleflight fetch coalescing, BM25 section ranking via `query_focus`, typed
  errors (`blocked_private_ip`, `paywall`, `bot_challenge`, `timeout`, …).
- Optional bearer auth (`MCP_AUTH_TOKEN`) and stdio/HTTP transports.
- Compose stack hardened: healthchecks on every service, env-based secrets
  (`SEARXNG_SECRET`, `CRAWL4AI_API_TOKEN`), dependency ordering, isolated networks.

### Rust variant (mcp-server-rs/)
- Parallel high-performance implementation (`web-researcher-rs`, axum + rustls +
  redis), built via `Dockerfile.rust`; verified running (`/health` OK).

### Tests
- `test_unit.py` — 19 unit tests (SSRF policy, URL canonicalization, HTML cleaning,
  BM25, Crawl4AI JS builder, …).
- `test_e2e.py` — 10 end-to-end checks against the live stack (search+cache,
  HTML/PDF/JS-SPA fetch, SSRF blocks incl. IPv6 and metadata IPs, batch, navigate
  sessions, deep_research).
- `test_dsh_plugin.mjs` — 9 checks of the DSH plugin contract.

### DeepSeek Harness integration (dsh-integration/)
- `dsh-plugin-websearch` bundle (DSH 0.3.0-rc.1):
  - MCP client row `web-researcher-mcp` → `mcp__web-researcher__*` tools + resources.
  - Host plugin row `dsh-plugin-websearch` → 5 native tools, `ctx.web` providers
    (`web-researcher`, `web-researcher-fetch`), and the `web-research` skill.
  - Web-seam override on the `web` row: `searchProvider: web-researcher`
    (searches default to the local stack), `fetchProvider: http`
    (DSH built-in fetch preserved).
- Verified live in the desktop profile: 10 tools visible, skill cataloged, seam
  search returns SearXNG results through the plugin provider, built-in fetch intact.