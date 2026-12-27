# Web research suite

Complete local web-research suite for DeepSeek Harness: it replaces the profile's default
web search tooling with a fully local, Docker-hosted stack and adds five native research
tools plus a `web-research` skill. Merged package: the search-only capabilities of
`dsh-local-searxng` plus content fetching, browser automation, batch reading, and deep
research.

## What this bundle installs

| Row | Type | Purpose |
|---|---|---|
| `web-researcher-mcp` | `@deepseek-ai/dsh-mcp-client` | Connects the MCP server at `http://127.0.0.1:8001/mcp`; tools appear as `mcp__web-researcher__<tool>` |
| `dsh-plugin-websearch` | host plugin | Registers five native tools, two `ctx.web` providers, and the `web-research` skill |
| `web` (bare row id) | seam override | `searchProvider: web-researcher` (searches default to this stack); `fetchProvider: http` keeps DSH's built-in fetch untouched |

## Native tools

- `web_search` — multi-engine metasearch (SearXNG) with deduplication, per-domain caps, caching.
- `fetch_page` — full-page or PDF reading with pagination, BM25 `query_focus`, browser fallback (Crawl4AI).
- `fetch_pages_batch` — concurrent fetch of up to 20 URLs.
- `navigate_page` — headless-browser session automation (click, fill, scroll, wait, extract_links).
- `deep_research` — parallel multi-query research with cross-query URL ranking.

All five are also reachable as `mcp__web-researcher__*` through the MCP bridge.

## Requirements

- Docker (with Compose) on the machine running the stack.
- DSH 0.4.0-rc.1 or later.
- The plugin is Docker-*dependent for its backend*: DSH and this plugin load fine without
  the stack; only searches/fetches then fail with clear connectivity errors.

## Deployment (Docker Compose)

The `deploy/` folder in this package contains everything needed for the backend:

```
deploy/
├── docker-compose.yml        ← SearXNG (8081) + Crawl4AI (11235) + Valkey + MCP server (8001)
├── .env.example              ← template for .env
├── searxng/settings.yml      ← SearXNG settings (JSON format enabled)
└── mcp-server/               ← FastMCP server source (built by compose)
```

Steps (PowerShell, from a folder where you unpacked the plugin):

```powershell
cd deploy
Copy-Item .env.example .env
# Edit .env: set SEARXNG_SECRET and CRAWL4AI_API_TOKEN to two different
# random 64-char hex strings. Generate one with:
#   -join ((1..64) | ForEach-Object { '{0:x}' -f (Get-Random -Max 16) })
docker compose up -d --build
```

Verify:

```powershell
curl.exe http://127.0.0.1:8001/health      # -> {"status":"ok"}
curl.exe "http://127.0.0.1:8081/search?q=test&format=json"   # JSON results
```

Then restart DSH (or reload the plugin) so the MCP row connects. The stack binds
exclusively to localhost (`127.0.0.1`) — no ports are exposed to the network.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `mcpUrl` | `http://127.0.0.1:8001/mcp` | WebSearch MCP server URL |
| `token` | unset | Bearer token; must match `MCP_AUTH_TOKEN` of the stack when set |
| `requestTimeoutMs` | `60000` | Per-request time budget in milliseconds |

Selecting the search provider happens automatically through the bundled `web` row
override (`searchProvider: web-researcher`). Override the `web` row in your profile
patch to change it.

## Backend documentation

`docs/backend/` carries the upstream documentation set: `ARCHITECTURE.md` (topology,
per-tool flows, caching/cooldown/singleflight, Python↔Rust parity), `API.md`
(MCP HTTP/JSON-RPC reference for all five tools), `CONFIGURATION.md` (environment,
compose matrix, Valkey key schema), `FINDINGS.md` (audit report), and `COVERAGE.md`.
