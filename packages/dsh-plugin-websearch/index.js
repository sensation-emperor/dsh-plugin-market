/**
 * dsh-plugin-websearch — WebSearch suite for DeepSeek Harness.
 *
 * Integrates the local WebSearch stack (SearXNG + Crawl4AI + Valkey, exposed as
 * a FastMCP server at http://127.0.0.1:8001/mcp) with this harness:
 *
 *  - five native model tools: web_search, fetch_page, fetch_pages_batch,
 *    navigate_page, deep_research (each calling the MCP server over
 *    Streamable HTTP JSON-RPC);
 *  - a `ctx.web` search provider (`web-researcher`) so DSH's web-seam searches
 *    (web_search tool guidance, search cards, model-assisted search) default
 *    to this stack — the profile patch pins `web.searchProvider`;
 *  - a `ctx.web` fetch provider (`web-researcher-fetch`) as an optional
 *    crawler-backed fetch backend (DSH's built-in `http` fetch provider stays
 *    the default via the patch, so built-in web fetch keeps working);
 *  - a skills provider exposing the `web-research` skill (model- and
 *    user-invocable) with usage guidance for this toolset.
 *
 * The MCP server is also connected through @deepseek-ai/dsh-mcp-client
 * (tools named mcp__web-researcher__<tool>) by this bundle's patch.
 *
 * @module dsh-plugin-websearch
 */
import { readFileSync } from 'node:fs'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'dsh-plugin-websearch'

/** Services this plugin contributes to and consumes. */
export const inject = ['web', 'tools', 'skills']

// The official config schema is optional: without '@deepseek-ai/schemastery'
// resolvable from this package, the plugin still works with plain defaults.
// (devDependency + peerDependency; resolves in DSH profiles and dev setups.)
let z = null
try {
  z = (await import('@deepseek-ai/schemastery')).default
} catch {
  z = null
}

let configSchema
if (z) {
  configSchema = z.object({
    /** Base URL of the WebSearch MCP server. */
    mcpUrl: z.string().default('http://127.0.0.1:8001/mcp'),
    /** Optional bearer token; must match MCP_AUTH_TOKEN of the stack when set. */
    token: z.string().role('secret'),
    /** Per-request time budget in milliseconds. */
    requestTimeoutMs: z.number().min(1000).default(60000),
  })
}
export const Config = configSchema

const SKILL_CONTENT = readFileSync(new URL('./skill.md', import.meta.url), 'utf8')

const SKILL_SUMMARY = {
  name: 'web-research',
  description:
    'Web research via the local WebSearch stack: web_search, fetch_page, fetch_pages_batch, navigate_page, and deep_research tools backed by SearXNG and Crawl4AI. Load when the user asks to search the web, research a topic, read a webpage or PDF, batch-fetch pages, interact with a JavaScript-rendered site, or run multi-query deep research.',
  whenToUse:
    'Any task needing current or detailed web information — search queries, news, documentation, product or pricing research, code issues, and full-page or PDF reading. Use instead of generic search when accuracy, privacy, or depth matters.',
  invocation: { modelInvocable: true, userInvocable: true },
  source: 'bundled',
  provider: 'web-researcher',
}

const SKILL_CANDIDATE = {
  ...SKILL_SUMMARY,
  rank: 0,
  locator: 'bundled',
}

/**
 * Structured failure thrown for transport/protocol faults (server down,
 * timeout, unauthorized). Semantic tool errors returned by the server stay in
 * the tool's JSON result instead — e.g. `{ error: 'blocked_private_ip' }`.
 */
class MCPCallError extends Error {
  constructor(code, message, cause) {
    super(message)
    this.name = 'MCPCallError'
    this.code = code
    if (cause !== undefined) this.cause = cause
  }
}

/** Minimal Streamable-HTTP JSON-RPC client for one FastMCP server. */
class McpClient {
  constructor(url, token, timeoutMs) {
    this.url = url
    this.token = token || undefined
    this.timeoutMs = timeoutMs
    this.sessionId = null
    this.nextId = 1
    this.initPromise = null
  }

  baseHeaders() {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    }
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId
    return headers
  }

  /** Send one request, honoring an external abort signal and the request budget. */
  async post(body, signal) {
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    let response
    try {
      response = await fetch(this.url, {
        method: 'POST',
        headers: this.baseHeaders(),
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    } catch (cause) {
      if (signal?.aborted) {
        throw new MCPCallError('aborted', 'WebSearch request cancelled', cause)
      }
      if (controller.signal.aborted) {
        throw new MCPCallError('timeout', `WebSearch request timed out after ${this.timeoutMs} ms`, cause)
      }
      throw new MCPCallError(
        'websearch_unavailable',
        `Cannot reach the WebSearch MCP server at ${this.url}. Is the stack running (docker compose up -d)? ${String(cause?.message ?? cause)}`,
        cause,
      )
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    const sessionId = response.headers.get('mcp-session-id')
    if (sessionId) this.sessionId = sessionId

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new MCPCallError(
        response.status === 401 ? 'unauthorized' : 'websearch_http_error',
        response.status === 401
          ? 'WebSearch MCP server rejected the request (401). Set the plugin `token` config to the stack MCP_AUTH_TOKEN value, or clear MCP_AUTH_TOKEN in the stack .env.'
          : `WebSearch MCP server answered ${response.status} ${response.statusText}: ${detail.slice(0, 300)}`,
      )
    }

    const contentType = response.headers.get('content-type') || ''
    const raw = await response.text()
    const payload = contentType.includes('text/event-stream')
      ? parseSsePayload(raw)
      : raw
        ? JSON.parse(raw)
        : null
    if (payload === null) return undefined
    if (payload.error) {
      throw new MCPCallError(
        'websearch_rpc_error',
        `WebSearch MCP error ${payload.error.code ?? ''}: ${payload.error.message ?? String(payload.error)}`,
      )
    }
    return payload.result
  }

  /** Establish (or reuse) the MCP session. */
  async init(signal) {
    if (this.initPromise) return this.initPromise
    this.initPromise = this.performInit(signal)
    try {
      await this.initPromise
    } catch (error) {
      this.initPromise = null
      throw error
    }
    return this.initPromise
  }

  async performInit(signal) {
    await this.post(
      {
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'dsh-plugin-websearch', version: '1.0.0' },
        },
      },
      signal,
    )
    this.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, signal).catch(() => {})
  }

  /**
   * Call one server tool and return its canonical JSON value.
   * Retries once after a fresh session when the old session expired.
   */
  async callTool(toolName, args, signal) {
    await this.init(signal)
    try {
      return await this.requestCall(toolName, args, signal)
    } catch (error) {
      if (error instanceof MCPCallError && /session/i.test(error.message) && this.sessionId) {
        this.sessionId = null
        this.initPromise = null
        await this.init(signal)
        return await this.requestCall(toolName, args, signal)
      }
      throw error
    }
  }

  async requestCall(toolName, args, signal) {
    const result = await this.post(
      {
        jsonrpc: '2.0',
        id: this.nextId++,
        method: 'tools/call',
        params: { name: toolName, arguments: args ?? {} },
      },
      signal,
    )
    if (!result || result.isError) {
      const text = extractText(result?.content)
      throw new MCPCallError('websearch_tool_error', text || `WebSearch tool ${toolName} failed`)
    }
    const text = extractText(result.content)
    if (text === '') return {}
    try {
      return JSON.parse(text)
    } catch {
      return { content: text }
    }
  }
}

/** Parse a Streamable-HTTP SSE body into the last `data:` JSON value. */
function parseSsePayload(raw) {
  const dataLines = []
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
  }
  if (dataLines.length === 0) return null
  return JSON.parse(dataLines.join('\n'))
}

/** Extract concatenated text from an MCP content block array. */
function extractText(content) {
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => {
      if (block?.type === 'text') return block.text ?? ''
      if (block?.type === 'resource') {
        const r = block.resource
        return r?.text ?? r?.blob ?? ''
      }
      return ''
    })
    .join('\n')
    .trim()
}

// ---------------------------------------------------------------------------
// Tool definitions (model-facing surface over the MCP server)
// ---------------------------------------------------------------------------

const TEXT_OUTPUT = (render) => ({
  schema: { type: 'object' },
  render,
})

function textBlock(text) {
  return [{ type: 'text', text }]
}

const webSearchRender = (_args, value) => {
  if (!value || typeof value !== 'object') return textBlock(String(value))
  if (value.error) {
    return textBlock(`Web search failed (${value.error}): ${value.message ?? ''}`)
  }
  const results = Array.isArray(value.results) ? value.results : []
  const lines = [`## Web search: ${value.query ?? ''}`, `Found ${results.length} result(s)${value.cached ? ' (cached)' : ''}.`]
  results.forEach((item, index) => {
    const title = item?.title || item?.url || '(untitled)'
    lines.push(`\n${index + 1}. **${title}**`)
    if (item?.url) lines.push(`   ${item.url}`)
    if (item?.publishedDate) lines.push(`   Published: ${item.publishedDate}`)
    const content = String(item?.content ?? '').trim()
    if (content) lines.push(`   ${content.slice(0, 400)}`)
  })
  if (value.warning) lines.push(`\nWarning: ${value.warning}`)
  return textBlock(lines.join('\n'))
}

const fetchPageRender = (_args, value) => {
  if (!value || typeof value !== 'object') return textBlock(String(value))
  if (value.error) {
    return textBlock(`Fetch failed (${value.error}): ${value.message ?? ''} — ${value.url ?? ''}`)
  }
  const content = String(value.content ?? '').trim()
  const lines = [`## ${value.title || value.url || 'Fetched page'}`, `URL: ${value.url ?? ''}`]
  if (value.cached) lines.push('Cached.')
  lines.push('')
  if (content) lines.push(content.slice(0, 20000))
  else lines.push('(empty page content)')
  if (value.has_more) {
    lines.push(`\n(truncated — ${value.total_chars ?? '?'} chars total; use offset=${value.next_offset ?? '?'} to continue)`)
  }
  return textBlock(lines.join('\n'))
}

const batchRender = (_args, value) => {
  if (!value || typeof value !== 'object') return textBlock(String(value))
  const results = Array.isArray(value.results) ? value.results : []
  const lines = [`Fetched ${value.total ?? results.length} page(s).`]
  results.forEach((item, index) => {
    if (!item || typeof item !== 'object') return
    if (item.error) {
      lines.push(`\n${index + 1}. ${item.url ?? '(no url)'} — ERROR ${item.error}: ${item.message ?? ''}`)
    } else {
      lines.push(`\n${index + 1}. ${item.title || item.url || '(untitled)'} — ${item.url ?? ''}`)
      const content = String(item.content ?? '').trim().slice(0, 1200)
      if (content) lines.push(content)
    }
  })
  return textBlock(lines.join('\n'))
}

const navigateRender = (_args, value) => {
  if (!value || typeof value !== 'object') return textBlock(String(value))
  if (value.error) {
    return textBlock(`Navigation failed (${value.error}): ${value.message ?? ''} — ${value.url ?? ''}`)
  }
  const lines = [`## ${value.title || value.url || 'Page'}`, `URL: ${value.url ?? ''}`]
  if (value.session_id) lines.push(`Session: ${value.session_id}`)
  lines.push('')
  lines.push(String(value.content ?? '').trim().slice(0, 20000) || '(empty page content)')
  if (value.truncated) lines.push('\n(truncated)')
  return textBlock(lines.join('\n'))
}

const deepResearchRender = (_args, value) => {
  if (!value || typeof value !== 'object') return textBlock(String(value))
  const pages = Array.isArray(value.pages) ? value.pages : []
  const lines = [`## Deep research: ${value.topic ?? ''}`, `Queries: ${(value.sub_queries ?? []).join(' | ')}`]
  lines.push(`Unique URLs found: ${value.total_unique_urls ?? 0}; pages fetched: ${value.pages_fetched ?? 0}.`)
  pages.forEach((page, index) => {
    if (!page || typeof page !== 'object') return
    lines.push(`\n### ${index + 1}. ${page.title || page.url || '(untitled)'}`)
    if (page.url) lines.push(`URL: ${page.url} (query hits: ${page.query_hits ?? 0}, engine hits: ${page.engine_hits ?? 0})`)
    if (page.error) lines.push(`ERROR ${page.error}`)
    const content = String(page.content ?? '').trim()
    if (content) lines.push(content.slice(0, 2000))
  })
  if (Array.isArray(value.warnings) && value.warnings.length) {
    lines.push('\nWarnings:')
    for (const w of value.warnings) lines.push(`- ${w.query ?? w.error ?? ''}: ${w.message ?? ''}`)
  }
  return textBlock(lines.join('\n'))
}

const TOOLS = [
  {
    name: 'web_search',
    description:
      'Search the web via the local SearXNG metasearch. Returns deduplicated results with titles, URLs, snippets, engines, and optional published dates, cached for 15 minutes.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query. Required.' },
        num_results: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 20,
          description: 'Number of results to return, 1–100.',
        },
        category: {
          type: 'string',
          default: 'general',
          description: 'SearXNG category, e.g. general, science, news, images.',
        },
        time_range: {
          type: 'string',
          enum: ['day', 'week', 'month', 'year'],
          description: 'Restrict results to a recency window.',
        },
        max_per_domain: {
          type: 'integer',
          minimum: 1,
          default: 2,
          description: 'Maximum results allowed from one domain.',
        },
      },
      required: ['query'],
    },
    output: TEXT_OUTPUT(webSearchRender),
    async execute(args, exec) {
      const { query, num_results = 20, category = 'general', time_range, max_per_domain = 2 } = args ?? {}
      return client.callTool('web_search', { query, num_results, category, time_range: time_range ?? null, max_per_domain }, exec?.signal)
    },
  },
  {
    name: 'fetch_page',
    description:
      'Fetch one public URL through the three-tier pipeline (direct fetch, PDF extraction, browser fallback) and return cleaned text with pagination. Use for reading full pages, PDFs, or JavaScript-rendered content.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Absolute http(s) URL of a public page or PDF. Required.' },
        max_chars: {
          type: 'integer',
          minimum: 500,
          maximum: 100000,
          default: 18000,
          description: 'Characters to return per call.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          default: 0,
          description: 'Character offset for paginating long pages; use next_offset from a previous call.',
        },
        include_links: {
          type: 'boolean',
          default: true,
          description: 'Include the page\'s first 100 links in the result on the first page.',
        },
        query_focus: {
          type: 'string',
          description: 'Optional focus phrase; sections are re-ranked by BM25 relevance before slicing.',
        },
      },
      required: ['url'],
    },
    output: TEXT_OUTPUT(fetchPageRender),
    async execute(args, exec) {
      const { url, max_chars = 18000, offset = 0, include_links = true, query_focus } = args ?? {}
      return client.callTool('fetch_page', { url, max_chars, offset, include_links, query_focus: query_focus ?? null }, exec?.signal)
    },
  },
  {
    name: 'fetch_pages_batch',
    description:
      'Concurrently fetch up to 20 public URLs and return each page\'s title and text, or its typed error. Prefer this over repeated fetch_page calls for many URLs.',
    parameters: {
      type: 'object',
      properties: {
        urls: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 20,
          minItems: 1,
          description: 'Absolute http(s) URLs to fetch.',
        },
        max_chars: {
          type: 'integer',
          minimum: 500,
          maximum: 100000,
          default: 12000,
          description: 'Characters per page.',
        },
        query_focus: {
          type: 'string',
          description: 'Optional focus phrase passed to each page fetch.',
        },
      },
      required: ['urls'],
    },
    output: TEXT_OUTPUT(batchRender),
    async execute(args, exec) {
      const { urls, max_chars = 12000, query_focus } = args ?? {}
      return client.callTool('fetch_pages_batch', { urls, max_chars, query_focus: query_focus ?? null }, exec?.signal)
    },
  },
  {
    name: 'navigate_page',
    description:
      'Automate a JavaScript-rendered page through a headless browser session: click, fill, scroll, wait, wait for a selector, or extract links. Reuse the returned session_id to keep page state across calls.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Absolute http(s) URL to load. Required.' },
        actions: {
          type: 'array',
          description: 'Actions to run in order. click/fill/wait_for_selector need a CSS selector; fill also needs value; scroll uses direction (down/up) and amount; wait uses ms; extract_links adds the page links to the result.',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['click', 'fill', 'scroll', 'wait', 'wait_for_selector', 'extract_links'] },
              selector: { type: 'string' },
              value: { type: 'string' },
              direction: { type: 'string', enum: ['down', 'up'] },
              amount: { type: 'integer' },
              ms: { type: 'integer', maximum: 30000 },
            },
            required: ['type'],
          },
        },
        session_id: {
          type: 'string',
          description: 'Session id from a previous call to continue an existing browser session.',
        },
        max_chars: {
          type: 'integer',
          minimum: 500,
          maximum: 100000,
          default: 15000,
          description: 'Characters of rendered content to return.',
        },
      },
      required: ['url'],
    },
    output: TEXT_OUTPUT(navigateRender),
    async execute(args, exec) {
      const { url, actions = null, session_id = null, max_chars = 15000 } = args ?? {}
      return client.callTool('navigate_page', { url, actions, session_id, max_chars }, exec?.signal)
    },
  },
  {
    name: 'deep_research',
    description:
      'Multi-query research: runs several web_search queries in parallel, ranks unique URLs by cross-query and cross-engine frequency, then fetches the top pages with a focus phrase. Use for serious topic research.',
    parameters: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Research topic. Required.' },
        sub_queries: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 10,
          description: 'Optional specific queries; defaults to topic, overview, technical details, latest developments.',
        },
        results_per_query: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 20,
          description: 'Search results collected per query.',
        },
        max_pages_to_read: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          default: 8,
          description: 'Top pages to fetch and return.',
        },
      },
      required: ['topic'],
    },
    output: TEXT_OUTPUT(deepResearchRender),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const { topic, sub_queries = null, results_per_query = 20, max_pages_to_read = 8 } = args ?? {}
      return client.callTool(
        'deep_research',
        { topic, sub_queries, results_per_query, max_pages_to_read },
        exec?.signal,
      )
    },
  },
]

// ---------------------------------------------------------------------------
// Web seam providers
// ---------------------------------------------------------------------------

/** Map a server error code to a stable dsh-web style code (open string). */
function mapFetchErrorCode(code) {
  switch (code) {
    case 'blocked_private_ip':
    case 'paywall':
    case 'bot_challenge':
      return 'WEB_FETCH_BLOCKED'
    case 'timeout':
    case 'too_large':
    case 'unsupported_binary':
      return `WEB_FETCH_${String(code).toUpperCase()}`
    default:
      return 'WEB_FETCH_FAILED'
  }
}

function makeSearchProvider(client) {
  return {
    id: 'web-researcher',
    title: 'WebSearch (local SearXNG stack)',
    description: {
      en: 'Private local metasearch with caching, SSRF protection, and per-domain limits; requires the Docker stack to be running.',
    },
    available() {
      return true // cheap local check: the URL is a configuration default
    },
    async ready() {
      return true // no credentials involved
    },
    async search(request, signal) {
      const maxResults = request.maxResults ?? 10
      let value
      try {
        value = await client.callTool('web_search', { query: request.query, num_results: maxResults }, signal)
      } catch (error) {
        if (error instanceof MCPCallError) {
          const wrapped = new Error(`WebSearch provider: ${error.message}`)
          wrapped.code = error.code === 'timeout' ? 'WEB_SEARCH_TIMEOUT' : 'WEB_SEARCH_PROVIDER_UNAVAILABLE'
          throw wrapped
        }
        throw error
      }
      const results = Array.isArray(value?.results) ? value.results : []
      const sources = results.map((item) => ({
        url: item.url,
        title: item.title,
        snippet: String(item.content ?? '').slice(0, 500),
        summary: item.content,
        ...(item.publishedDate ? { publishedAt: item.publishedDate } : {}),
      }))
      return {
        sources,
        truncated: sources.length > maxResults,
        ...(value?.warning ? { content: `Partial results: ${value.warning}` } : {}),
      }
    },
  }
}

function makeFetchProvider(client) {
  return {
    id: 'web-researcher-fetch',
    title: 'WebSearch fetch (Crawl4AI)',
    description: {
      en: 'Fetches through the WebSearch stack: JS rendering fallback, PDF extraction, SSRF protection. Requires the Docker stack to be running.',
    },
    available() {
      return true
    },
    async fetch(request, signal) {
      let value
      try {
        value = await client.callTool('fetch_page', { url: request.url, max_chars: 100000, include_links: false }, signal)
      } catch (error) {
        if (error instanceof MCPCallError) {
          const wrapped = new Error(`WebSearch fetch provider: ${error.message}`)
          wrapped.code = error.code === 'timeout' ? 'WEB_FETCH_TIMEOUT' : 'WEB_FETCH_UNAVAILABLE'
          throw wrapped
        }
        throw error
      }
      if (value?.error) {
        const wrapped = new Error(`WebSearch fetch provider: ${value.message ?? value.error}`)
        wrapped.code = mapFetchErrorCode(value.error)
        // A blocked URL is a resource-state result, not a transport failure:
        // report it as a 403 response like DSH's own fetch providers do.
        if (value.error === 'blocked_private_ip') {
          return {
            url: value.url ?? request.url,
            statusCode: 403,
            body: { kind: 'text', content: `${value.error}: ${value.message ?? 'URL blocked by SSRF policy'}` },
            truncated: false,
          }
        }
        throw wrapped
      }
      const content = String(value?.content ?? '')
      return {
        url: value?.url ?? request.url,
        statusCode: 200,
        body: { kind: 'text', content },
        truncated: value?.has_more === true,
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Plugin entry
// ---------------------------------------------------------------------------

let client = null

/** @param ctx - plugin context; @param config - plugin row configuration. */
export function apply(ctx, config) {
  const mcpUrl = config?.mcpUrl ?? 'http://127.0.0.1:8001/mcp'
  const token = config?.token || undefined
  const requestTimeoutMs = config?.requestTimeoutMs ?? 60000
  client = new McpClient(mcpUrl, token, requestTimeoutMs)

  for (const tool of TOOLS) {
    ctx.effect(() => ctx.tools.register({ ...tool, host: 'independent' }))
  }

  ctx.effect(() => ctx.web.registerSearchProvider(makeSearchProvider(client)))
  ctx.effect(() => ctx.web.registerFetchProvider(makeFetchProvider(client)))

  const skillsProvider = {
    name: SKILL_SUMMARY.provider,
    async list() {
      return { candidates: [SKILL_CANDIDATE], complete: true }
    },
    async get(candidate) {
      if (candidate?.name !== SKILL_SUMMARY.name) return undefined
      return { ...SKILL_SUMMARY, content: SKILL_CONTENT }
    },
  }
  ctx.effect(() => ctx.skills.registerProvider(() => skillsProvider))
}