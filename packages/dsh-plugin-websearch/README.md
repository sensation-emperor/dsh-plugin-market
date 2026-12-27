# dsh-plugin-websearch

Complete local web-research suite for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
(DSH): five research tools, a `ctx.web` search provider, and the `web-research`
skill, all backed by a fully local Docker stack — [SearXNG](https://github.com/searxng/searxng)
metasearch + [Crawl4AI](https://github.com/unclecode/crawl4ai) browser fallback +
Valkey caching + a FastMCP MCP server. No paid search API, no API keys, no
external plugin service; every port binds to `127.0.0.1` only.

This package is listed in the [Personal DSH Plugin Market](https://sensation-emperor.github.io/dsh-plugin-market/)
and installable directly from DSH (**Plugins → Discover**) as a commit-pinned
git-hosted bundle. It merges and supersedes the search-only `dsh-local-searxng`
package: everything that package did, plus content fetching, batch reading,
browser automation, and deep research.

## What you get

| Tool | Purpose |
|---|---|
| `web_search` | Multi-engine metasearch with deduplication, per-domain caps, 15-min cache |
| `fetch_page` | Full-page or PDF reading; three-tier pipeline with browser fallback; pagination; BM25 `query_focus` |
| `fetch_pages_batch` | Concurrent fetch of up to 20 URLs |
| `navigate_page` | Headless-browser automation: click, fill, scroll, wait, extract_links, persistent sessions |
| `deep_research` | Parallel multi-query research with cross-query URL ranking |

All five are also exposed as `mcp__web-researcher__*` through the bundled MCP
bridge, and the `web-research` skill teaches agents when and how to use them.
The bundle pins the `web` seam so searches default to this stack while DSH's
built-in `http` fetch provider stays untouched, and disables the built-in
`web_search` tool row on base/headless profiles to avoid a name collision.

## Install

1. Deploy the backend first — the `deploy/` directory in this package carries
   everything: `docker-compose.yml` (SearXNG 8081 + Crawl4AI 11235 + Valkey +
   MCP server 8001), `searxng/settings.yml` (JSON output enabled), and the
   FastMCP server source. Copy `deploy/.env.example` to `deploy/.env`, set
   `SEARXNG_SECRET` and `CRAWL4AI_API_TOKEN` to two different long random hex
   values, then `docker compose up -d --build`. Verify:
   `curl http://127.0.0.1:8001/health` → `{"status":"ok"}`.
2. In DSH: **Plugins → Discover → Personal DSH Plugin Market → Web research
   suite → Install** (or install the package directory with **Add plugin**).
3. Restart DSH (or reload the plugin) so the MCP row connects, then search —
   the `web` seam override makes this stack the default search provider.

## Compatibility

- DSH `>= 0.4.0-rc.1`
- Node `>= 18`
- Docker with Compose for the backend

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `mcpUrl` | `http://127.0.0.1:8001/mcp` | WebSearch MCP server URL |
| `token` | unset | Bearer token; must match `MCP_AUTH_TOKEN` when set |
| `requestTimeoutMs` | `60000` | Per-request time budget |

## Documentation

- Detail page (**Web research suite → Details**) — install steps, config table.
- `docs/backend/ARCHITECTURE.md` — topology, per-tool flows, caching/cooldown.
- `docs/backend/API.md` — MCP HTTP/JSON-RPC reference for all five tools.
- `docs/backend/CONFIGURATION.md` — environment, compose matrix, Valkey keys.
- `docs/backend/FINDINGS.md` — audit report with evidence.
- Upstream development history lives in the private WebSearch-MCP workspace;
  this package is the published form.

## License

MIT — see [LICENSE](./LICENSE).
