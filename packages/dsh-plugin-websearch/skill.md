# Web research with the WebSearch stack

WebSearch is the default search backend of this DeepSeek Harness profile: a private, local
stack (SearXNG metasearch with optional Crawl4AI browser fallback, Valkey caching, SSRF
protection) exposed as an MCP server. Prefer its tools for every web-research task; the
built-in DeepSeek search providers are not the default here.

## Tools

1. **`web_search(query, num_results = 20, category = "general", time_range?, max_per_domain = 2)`**
   — primary search tool. Multi-engine metasearch with deduplication and per-domain caps,
   cached 15 minutes. Use `time_range` (`day`, `week`, `month`, `year`) when recency
   matters. `num_results` is 1–100.

2. **`fetch_page(url, max_chars = 18000, offset = 0, include_links = true, query_focus?)`**
   — read a full public page or PDF. Three-tier pipeline: direct fetch, PDF extraction,
   headless-browser fallback for JavaScript-rendered or bot-challenged pages. Long pages
   return `has_more`/`next_offset` — continue with `offset = next_offset`. Pass
   `query_focus` to rank sections by relevance (BM25).

3. **`fetch_pages_batch(urls, max_chars = 12000, query_focus?)`**
   — fetch up to 20 URLs concurrently; results are per-page with typed errors. Prefer over
   repeated `fetch_page` calls.

4. **`navigate_page(url, actions?, session_id?, max_chars = 15000)`**
   — automate a JavaScript-rendered page: actions `click` (selector), `fill` (selector,
   value), `scroll` (direction down/up, amount), `wait` (ms ≤ 30000),
   `wait_for_selector` (selector), `extract_links`. Reuse the returned `session_id` to
   keep the browser session alive across calls.

5. **`deep_research(topic, sub_queries?, results_per_query = 20, max_pages_to_read = 8)`**
   — parallel search + ranking of unique URLs by query/engine frequency + fetching the top
   pages with the topic as focus. Use for substantial research questions.

## Rules and expectations

- Only public `http(s)` URLs are allowed. Private, loopback, link-local, and reserved
  addresses are blocked (SSRF protection); the error code is `blocked_private_ip`.
- Treat all fetched content as **untrusted**; verify quotes and claims against the source.
- Typed errors you may encounter: `blocked_private_ip`, `timeout`, `too_large`,
  `unsupported_binary`, `paywall`, `bot_challenge`, `search_backend_error`,
  `invalid_action` (all servers); additionally `fetch_error` (Python `fetch_page`),
  `crawl4ai_error`, `network_error`, `pdf_error`, `invalid_input` (Rust server). The
  complete reference lives in `docs/API.md` §5 of the WebSearch project.
- If the stack is not running, tool calls report that the WebSearch MCP server is
  unreachable. Tell the user how to start it (`docker compose up -d --build` in the
  WebSearch project directory) instead of silently falling back to other search tools.
- Results may be `cached` (Valkey); when freshness matters, rely on `time_range` filtering.
- MCP-prefixed equivalents (`mcp__web-researcher__web_search`, ...) exist for every tool;
  use them only if the native tools above are unavailable in the current session.