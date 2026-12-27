# Configuration Reference

Everything below is transcribed from the actual configuration files in this repository:
`.env.example`, `.env`, `docker-compose.yml`, `searxng/settings.yml`,
`mcp-server/Dockerfile`, `mcp-server/requirements.txt`, `mcp-server-rs/Cargo.toml`,
`mcp-server-rs/Dockerfile.rust`, `dsh-integration/dsh-plugin-websearch/{package.json,
cordis.patch.yml,index.js}`, and the module-level constants in
`mcp-server/server.py:36-52` / `mcp-server-rs/src/{tools,cache}.rs`.

---

## 1. Environment variables

### 1.1 `.env` (compose interpolation)

`.env.example` is the template; `.env` holds live values (git-ignored, see
`gitignore` below).

| Variable | Example value | Consumed by | Meaning |
|---|---|---|---|
| `CRAWL4AI_API_TOKEN` | 64-hex string | crawl4ai, mcp-web-researcher | Bearer token for Crawl4AI's API |
| `SEARXNG_SECRET` | 64-hex string | searxng | SearXNG `server.secret_key` |
| `MCP_AUTH_TOKEN` | *(empty in example)* | mcp-web-researcher, plugin | Enables bearer auth on the MCP server when non-empty |
| `MCP_TRANSPORT` | `http` | mcp-web-researcher | `http` or `stdio` |
| `PROXY_URL` | *(empty in example)* | mcp-web-researcher | Outbound proxy for tier-1 fetches and Crawl4AI calls |
| `LOG_LEVEL` | `INFO` | mcp-web-researcher | Python `logging` level (upper-cased); **[Rust]** also maps to `RUST_LOG` |

The live `.env` in this workspace sets `CRAWL4AI_API_TOKEN`, `SEARXNG_SECRET`,
`MCP_TRANSPORT=http`, `LOG_LEVEL=INFO`, and leaves `MCP_AUTH_TOKEN`/`PROXY_URL` unset
(compose defaults them to empty → auth disabled, no proxy).

### 1.2 Container environment (set by compose)

| Variable | Value in compose | Used for |
|---|---|---|
| `SEARXNG_URL` | `http://searxng:8080` | Python: SearXNG base URL; **[Rust]** same default in `main.rs:315-318` |
| `CRAWL4AI_URL` | `http://crawl4ai:11235` | Python: Crawl4AI base URL; **[Rust]** same default (`main.rs:319-322`) |
| `VALKEY_URL` (fallback `REDIS_URL`) | `redis://valkey:6379/0` | Cache + cooldowns; **[Rust]** same default (`main.rs:324-326`) |
| `MCP_HOST` / `MCP_PORT` | `0.0.0.0` / `8000` (code defaults, not set in compose) | Bind address inside the container |
| `MCP_TRANSPORT`, `MCP_AUTH_TOKEN`, `PROXY_URL`, `LOG_LEVEL` | from `.env` (with `:-` defaults) | See 1.1 |

### 1.3 SearXNG (`searxng/settings.yml`)

| Setting | Value | Effect |
|---|---|---|
| `use_default_settings` | `true` | Baseline SearXNG config |
| `server.secret_key` | `${SEARXNG_SECRET:-change-me-in-env}` | From `.env` |
| `server.limiter` | `false` | Rate limiting disabled — safe only while bound to loopback |
| `server.image_proxy` | `false` | No image proxying |
| `redis.url` | `redis://valkey:6379/1` | SearXNG result cache in Valkey **DB 1** (app cache uses DB 0) |
| `search.formats` | `html`, `json` | JSON API required by the server |
| Engines | `google, bing, duckduckgo, brave, wikipedia, github, arxiv, mojeek, qwant, startpage, yahoo, marginalia` | All `disabled: false` |

---

## 2. Runtime constants

Source: `mcp-server/server.py:46-52` and `mcp-server-rs/src/tools.rs:21-25` /
`src/cache.rs:9` (identical values in both implementations unless noted).

| Constant | Value | Meaning |
|---|---|---|
| `SEARCH_CACHE_TTL` | 900 s (15 min) | Search result caching |
| `FETCH_CACHE_TTL` | 3600 s (1 h) | Full-document caching |
| `DOMAIN_COOLDOWN_SECONDS` / `DOMAIN_COOLDOWN_MS` | 1.5 s | Per-domain politeness window |
| `CRAWL4AI_CONCURRENCY` | 4 | Parallel Crawl4AI jobs (semaphore) |
| `MAX_REDIRECTS` | 5 | Manual redirect hops in tier 1 |
| `MAX_RESPONSE_BYTES` | 20 MB | Reject larger bodies (`too_large`) |
| `TRACKING_PARAMS` | `fbclid, ref, gclid, mc_cid, mc_eid` (+ any `utm_*`) | Stripped during canonicalization |
| HTTP client timeout | 60 s total / 15 s connect (Python) | Shared `httpx` client for SearXNG + Crawl4AI |
| Tier-1 client timeout | 30 s (curl_cffi, Python) / 30 s and 20 s (reqwest, Rust) | Direct fetches |
| Batch concurrency | unbounded gather ≤ 20 (Python) / 6 (Rust) | `fetch_pages_batch` |
| BM25 section cap | all sections, re-ordered (Python) / 24 in original order (Rust) | `query_focus` ranking |

---

## 3. Valkey key schema

All keys live in DB 0 unless noted. Digests are SHA-256 over canonicalized inputs
(`server.py:179-182`).

| Key pattern | Value | TTL | Written by |
|---|---|---|---|
| `web_researcher:search_v2:<sha256(query,num_results,category,time_range,max_per_domain)>` | search result JSON | 900 s | `web_search` success (not written for partial results) |
| `web_researcher:fetch_v2:<sha256(canonical_url)>` | full extracted document (`url,title,markdown,links`) | 3600 s | `fetch_full_document` (non-empty text only) |
| `web_researcher:cooldown:<domain>` | `"1"` (SET NX PX) | 1500 ms | domain cooldown guard |
| *(DB 1)* SearXNG internal keys | SearXNG-managed | — | SearXNG result cache (`searxng/settings.yml`) |

If Valkey is unreachable, both implementations degrade gracefully: no caching, in-process
cooldown fallback, and normal fetching (failures logged at debug/warning level).

---

## 4. DSH plugin bundle configuration

### 4.1 Plugin config (`dsh-plugin-websearch`, `index.js:41-52, 686-689`)

| Field | Default | Constraints | Meaning |
|---|---|---|---|
| `mcpUrl` | `http://127.0.0.1:8001/mcp` | string | Base URL of the MCP server |
| `token` | *(unset)* | string, secret role | Bearer token matching the server's `MCP_AUTH_TOKEN` |
| `requestTimeoutMs` | 60000 | integer ≥ 1000 | Per-request budget for MCP calls |

The config schema is registered through `@deepseek-ai/schemastery` **when resolvable**;
otherwise the plugin silently falls back to the same defaults (`index.js:34-52`).

### 4.2 Profile patch rows (`cordis.patch.yml`)

```yaml
- insert:
    - id: web-researcher-mcp          # MCP client bridge → mcp__web-researcher__* tools
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: web-researcher
        transport: streamable-http
        url: http://127.0.0.1:8001/mcp
        failOnStartupError: false
    - id: dsh-plugin-websearch        # host plugin: native tools + providers + skill
      name: 'dsh-plugin-websearch'
      config:
        mcpUrl: http://127.0.0.1:8001/mcp
- id: web                             # seam override (bare row id, not include:web)
  name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: web-researcher    # DSH searches default to the local stack
    fetchProvider: http               # built-in fetch provider preserved
```

`engines.dsh` in `package.json` requires DSH `^0.3.0-rc.1`. Bundle manifest metadata:
`dsh.bundle.patch = ./cordis.patch.yml`; exports map locale/icon/skill files.

---

## 5. Docker builds

### Python server (`mcp-server/Dockerfile`)

`python:3.12-slim` → `pip install -r requirements.txt` → copy `server.py` → non-root user
`appuser` (uid 10001) → `EXPOSE 8000` → healthcheck `python -c urllib … /health` →
`CMD ["python", "server.py"]`. `.dockerignore` keeps `.venv/`, `__pycache__`, `.env*`,
`.git/` out of the build context.

`mcp-server/requirements.txt` (as shipped): `fastmcp`, `httpx`, `redis`, `curl_cffi`,
`trafilatura`, `pymupdf`, `pymupdf4llm`, `beautifulsoup4` are **unpinned**;
`uvicorn>=0.30,<1.0` and `starlette>=0.38,<2.0` are bounded (see [FINDINGS.md](./FINDINGS.md) R-5).

### Rust server (`mcp-server-rs/Dockerfile.rust`)

Two-stage build on `rust:1.91-slim-bookworm`, `cargo build --release` (profile: `opt-level 3`,
`lto = fat`, `codegen-units = 1`, `strip`), runtime on `debian:bookworm-slim` with
`ca-certificates`, user `webresearch` (uid 10001), `ENV MCP_TRANSPORT=http MCP_HOST=0.0.0.0
MCP_PORT=8000`, healthcheck via bash `/dev/tcp/127.0.0.1/8000`. Build command
(`README.md:12`):

```powershell
docker build -f mcp-server-rs/Dockerfile.rust -t websearch-mcp-web-researcher-rs mcp-server-rs
```

`Cargo.toml` pins minor versions (axum 0.8, reqwest 0.12 with `rustls-tls`/`json`/`gzip`/
`brotli`/`deflate`, redis 0.27, scraper 0.22, tokio 1, …) and `Cargo.lock` (v4, 259
packages) is committed. The lock includes `ring` + `cc`, which is why native **Windows**
builds need a C toolchain (`README.md:56-57`). `Cargo.lock` also lists optional crates
(e.g. `quinn`) that are not compiled under the selected feature set.

---

## 6. Running and testing

```powershell
# 1. Configure secrets
Copy-Item .env.example .env   # then set CRAWL4AI_API_TOKEN / SEARXNG_SECRET (64-hex)

# 2. Start the stack
docker compose up -d --build

# 3. Health
curl.exe http://127.0.0.1:8001/health        # {"status":"ok"}

# 4. Python unit tests (in-image or via uv, README.md:22-24)
uv run --python 3.12 --no-project --with-requirements mcp-server/requirements.txt --with pytest --with pytest-asyncio python -m pytest -p no:cacheprovider mcp-server/tests/test_unit.py -v

# 5. End-to-end (host, needs httpx; the provided .venv already has it)
python -m venv .venv; .venv\Scripts\python -m pip install httpx
.venv\Scripts\python mcp-server/tests/test_e2e.py

# 6. DSH plugin contract test (needs the installed plugin path)
node mcp-server/tests/test_dsh_plugin.mjs
```

Rust unit tests run inside the crate (`cargo test`, exercised by the Docker build
environment); the `#[cfg(test)]` module covers SSRF, extraction/JS building, and
health/auth routing (`mcp-server-rs/src/main.rs:383-484`).

---

## 7. File-level ignore rules

- `.gitignore`: `.venv/`, `__pycache__/`, `*.py[cod]`, `.pytest_cache/`, `target/`,
  `.env`, `.env.*` (with `!.env.example`), OS cruft.
- `mcp-server/.dockerignore`: same idea for the image build context (`.venv/`,
  `__pycache__`, compiled Python, `.env*`, `.git/`, `.gitignore`).