/**
 * The `local-searxng` search provider: the official DSH
 * {@link @deepseek-ai/dsh-web!WebSearchProvider} adapter for a local SearXNG
 * instance. It translates DSH search requests into SearXNG JSON API calls and
 * normalizes the responses back into DSH sources. It never generates AI
 * summaries itself — SearXNG returns sources, and the DSH-configured LLM reads
 * and reasons over them.
 * @module
 */

import type { WebSearchProvider, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web'
import { SearxngClient, DEFAULT_USER_AGENT } from './client.ts'
import type { FetchLike } from './client.ts'
import { normalizeSearxngPayload } from './normalizer.ts'
import { aborted, invalidConfig } from './errors.ts'
import { isSafesearch } from './config.ts'
import type { ResolvedConfig } from './config.ts'

/** Stable provider id this provider registers under. */
export const LOCAL_SEARXNG_PROVIDER_ID = 'local-searxng'

/** Display name shown in the DSH search-provider picker. */
export const LOCAL_SEARXNG_TITLE = 'Local SearXNG Search'

/** Picker description: what the provider suits and what it costs or cannot do. */
export const LOCAL_SEARXNG_DESCRIPTION: NonNullable<WebSearchProvider['description']> = {
  en: 'Self-hosted internet search through your local SearXNG instance. No paid search API, no search credentials, no external plugin service.',
}

/** Cache entry stored in the optional in-memory cache. */
interface CacheEntry {
  readonly at: number
  readonly value: WebSearchResult
}

/**
 * Options for one provider instance. The config is captured per search (all
 * fields live in volatile references), so the plugin passes a resolver
 * function and the provider reads it on every call.
 */
export interface LocalSearxngProviderOptions {
  /** Read the current configuration snapshot at search time. */
  readonly resolveConfig: () => ResolvedConfig
  /** Fetch implementation override for tests; defaults to the global fetch. */
  readonly fetchImpl?: FetchLike
  /** Clock override for cache TTL tests; defaults to `Date.now`. */
  readonly now?: () => number
}

/**
 * The `local-searxng` search provider.
 *
 * - `available()` is a cheap synchronous configuration check that performs no
 *   network requests. The DSH selection logic distinguishes a registered
 *   provider from an available one, so a stopped SearXNG service must NOT make
 *   the provider unavailable — only invalid endpoint configuration does. An
 *   actual search against a stopped service reports `SEARCH_SERVICE_UNREACHABLE`.
 * - `search()` runs the query through the local SearXNG JSON API with
 *   cancellation passthrough, bounded concurrency, and the optional in-memory
 *   cache, then returns normalized sources.
 */
export class LocalSearxngProvider implements WebSearchProvider {
  readonly id = LOCAL_SEARXNG_PROVIDER_ID
  readonly title = LOCAL_SEARXNG_TITLE
  readonly description = LOCAL_SEARXNG_DESCRIPTION

  private readonly resolveConfig: () => ResolvedConfig
  private readonly fetchImpl: FetchLike
  private readonly now: () => number
  /** Bounded-concurrency gate shared by every search. */
  private readonly gate: Semaphore
  /** Optional in-memory result cache (disabled by default). */
  private readonly cache = new Map<string, CacheEntry>()

  constructor(options: LocalSearxngProviderOptions) {
    this.resolveConfig = options.resolveConfig
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.now = options.now ?? Date.now
    this.gate = new Semaphore(this.resolveConfig().maxConcurrency)
  }

  /**
   * Cheap local usability check: a valid configured http(s) endpoint means the
   * provider is available. Must not make network calls — the running-service
   * health check belongs to the health-check script and tests.
   */
  available(): boolean {
    const endpoint = this.resolveConfig().endpoint
    let parsed: URL
    try {
      parsed = new URL(endpoint)
    } catch {
      return false
    }
    // Mirror the client's endpoint hygiene so `available()` agrees with the
    // first search's behavior.
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    if (parsed.username !== '' || parsed.password !== '') return false
    return true
  }

  /**
   * Run one search. `request.maxResults` is capped locally as a latency/cache
   * optimization; the DSH seam enforces the bound regardless.
   */
  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const config = this.resolveConfig()
    const key = cacheKey(config, request)
    if (config.cacheEnabled && !config.cacheBypass) {
      const hit = this.cache.get(key)
      if (hit !== undefined && this.now() - hit.at < config.cacheTtlMs) return hit.value
    }
    const result = await this.gate.run(() => this.doSearch(request, signal, config))
    if (config.cacheEnabled && !config.cacheBypass) {
      this.cache.set(key, { at: this.now(), value: result })
      this.evictOverflow(config.cacheMaxEntries)
    }
    return result
  }

  /** One uncached, gated search execution. */
  private async doSearch(
    request: WebSearchRequest,
    signal: AbortSignal | undefined,
    config: ResolvedConfig,
  ): Promise<WebSearchResult> {
    if (signal?.aborted) throw aborted()
    const client = new SearxngClient({
      endpoint: config.endpoint,
      timeoutMs: config.timeoutMs,
      language: config.language,
      safesearch: isSafesearch(config.safesearch) ? config.safesearch : 1,
      categories: config.categories,
      maxResponseBytes: config.maxResponseBytes,
      userAgent: DEFAULT_USER_AGENT,
    }, this.fetchImpl)
    const payload = await client.search(request.query, signal)
    const sources = normalizeSearxngPayload(payload, {
      maxResults: request.maxResults,
    })
    return { sources, truncated: false }
  }

  /** Evict the oldest entries past the entry cap. */
  private evictOverflow(maxEntries: number): void {
    while (this.cache.size > maxEntries) {
      let oldestKey: string | undefined
      let oldestAt = Infinity
      for (const [key, entry] of this.cache) {
        if (entry.at < oldestAt) { oldestAt = entry.at; oldestKey = key }
      }
      if (oldestKey === undefined) break
      this.cache.delete(oldestKey)
    }
  }
}

/**
 * A tiny bounded semaphore limiting concurrent critical sections. At most
 * `limit` tasks run at once; waiters run FIFO.
 */
class Semaphore {
  private active = 0
  private readonly queue: Array<() => void> = []

  constructor(private readonly limit: number) {
    if (!(limit >= 1)) throw invalidConfig(`maxConcurrency must be at least 1, got ${limit}`)
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire()
    try {
      return await task()
    } finally {
      this.release()
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active++
      return Promise.resolve()
    }
    return new Promise<void>(resolve => { this.queue.push(resolve) })
  }

  private release(): void {
    const next = this.queue.shift()
    if (next !== undefined) next()
    else this.active--
  }
}

/** Deterministic cache key: normalized query + search settings + request bound. */
export function cacheKey(config: ResolvedConfig, request: WebSearchRequest): string {
  const query = request.query.trim().replace(/\s+/g, ' ')
  return [
    config.endpoint,
    config.language,
    config.safesearch,
    config.categories.join(','),
    request.maxResults ?? '',
    query,
  ].join('|')
}