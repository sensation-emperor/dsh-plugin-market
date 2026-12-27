# Local SearXNG search

Self-hosted internet search for DeepSeek Harness through your own local
[SearXNG](https://github.com/searxng/searxng) instance. No paid search API, no API
keys, no external plugin service — everything runs on your machine except the
requests SearXNG itself makes to public search engines.

## What it does

The plugin registers a search provider with the id `local-searxng` on DSH's
official `ctx.web` search-provider seam. It translates between DSH's search
interface and the SearXNG JSON API (`GET /search?q=...&format=json`) and returns
real sources — titles, URLs, snippets, dates — for the model to reason over. It
never fabricates summaries.

## Requirements

- A reachable SearXNG instance with the JSON output format enabled (the shipped
  Docker Compose deployment in the project repository configures this).
- DSH 0.4.0-rc.1 or later.

## Configuration

All fields are captured per search, so changes apply to the next search without
restarting:

| Field | Default | Meaning |
|---|---|---|
| `endpoint` | `http://127.0.0.1:17420` | Base URL of your SearXNG instance (http/https, no trailing path) |
| `timeoutMs` | `15000` | Per-search timeout in milliseconds (1000–120000) |
| `language` | `en` | SearXNG `language` parameter |
| `safesearch` | `1` | SearXNG safe-search level: 0 none, 1 moderate, 2 strict |
| `categories` | `general` | SearXNG categories |
| `maxResults` | unset | Optional local cap on returned sources |
| `maxResponseBytes` | `2097152` | Maximum response body size in bytes |
| `maxConcurrency` | `3` | Maximum concurrent SearXNG operations (1–10) |
| `cacheEnabled` | `false` | Enable the in-memory result cache |
| `cacheTtlMs` | `300000` | Cache entry lifetime in milliseconds |
| `cacheMaxEntries` | `100` | Maximum number of cache entries |
| `cacheBypass` | `false` | Bypass the cache for the next searches |

## Selecting the provider

In the DeepSeek Harness web search settings, choose the search provider
`local-searxng`. `available()` performs a cheap local configuration check only —
a stopped SearXNG instance never misreports the provider as unavailable; a real
search against a stopped service returns a clear
`SEARCH_SERVICE_UNREACHABLE` error. There is no paid fallback: when
`local-searxng` is selected, every search goes to your instance.

## Deployment

The project repository ships a complete Docker Compose deployment (SearXNG core
+ Valkey + Cloudflare WARP sidecar) and Windows PowerShell management scripts.
See the project README for setup and verification steps.
