/**
 * Plugin configuration for `dsh-local-searxng`, declared with the DSH schema
 * library (`@deepseek-ai/schemastery`) so the configuration surface validates
 * every field. All fields are `volatile`: they are captured per search, so
 * changing the endpoint (or any other value) applies to the next search
 * without rebuilding or remounting the plugin.
 * @module
 */

import z from '@deepseek-ai/schemastery'
import type { Volatile } from '@deepseek-ai/cordis'

export const DEFAULT_ENDPOINT = 'http://127.0.0.1:17420'
export const DEFAULT_TIMEOUT_MS = 15_000
export const DEFAULT_LANGUAGE = 'en'
export const DEFAULT_SAFESEARCH = 1 // SearXNG: 0 none, 1 moderate, 2 strict
export const DEFAULT_CATEGORIES: readonly string[] = ['general']
export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024
export const DEFAULT_MAX_CONCURRENCY = 3
export const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000
export const DEFAULT_CACHE_MAX_ENTRIES = 100

/**
 * Configurable fields of this plugin. The interface matches the schema: each
 * field is a `Volatile<T>` reference the plugin reads at search time.
 */
export interface Config {
  /** Base URL of the local SearXNG instance (protocol http/https, no trailing path). */
  endpoint: Volatile<string>
  /** Per-search timeout in milliseconds. */
  timeoutMs: Volatile<number>
  /** SearXNG `language` parameter, e.g. `en`. */
  language: Volatile<string>
  /** SearXNG safe-search level: 0 = none, 1 = moderate, 2 = strict. */
  safesearch: Volatile<number>
  /** SearXNG categories (comma-separated on the wire), e.g. general, science, news. */
  categories: Volatile<readonly string[]>
  /**
   * Optional local cap on returned sources (the DSH seam enforces the request's
   * `maxResults` regardless); unset = follow the DSH request limit.
   */
  maxResults: Volatile<number | undefined>
  /** Maximum response body size in bytes; larger responses are rejected. */
  maxResponseBytes: Volatile<number>
  /** Maximum number of concurrent SearXNG operations from this plugin. */
  maxConcurrency: Volatile<number>
  /** Enable the in-memory result cache (disabled by default). */
  cacheEnabled: Volatile<boolean>
  /** Cache entry lifetime in milliseconds. */
  cacheTtlMs: Volatile<number>
  /** Maximum number of cache entries (oldest evicted first). */
  cacheMaxEntries: Volatile<number>
  /** Bypass the cache for both reads and writes on the next searches. */
  cacheBypass: Volatile<boolean>
}

export const Config = z.object({
  endpoint: z.string().default(DEFAULT_ENDPOINT).volatile(),
  timeoutMs: z.number().step(1).min(1000).max(120000).default(DEFAULT_TIMEOUT_MS).volatile(),
  language: z.string().default(DEFAULT_LANGUAGE).volatile(),
  // 0/1/2 are validated at use; the schema keeps the numeric range.
  safesearch: z.number().step(1).min(0).max(2).default(DEFAULT_SAFESEARCH).volatile(),
  categories: z.array(z.string()).default([...DEFAULT_CATEGORIES]).volatile(),
  maxResults: z.number().step(1).min(1).volatile(),
  maxResponseBytes: z.number().step(1).min(65536).default(DEFAULT_MAX_RESPONSE_BYTES).volatile(),
  maxConcurrency: z.number().step(1).min(1).max(10).default(DEFAULT_MAX_CONCURRENCY).volatile(),
  cacheEnabled: z.boolean().default(false).volatile(),
  cacheTtlMs: z.number().step(1).min(1000).default(DEFAULT_CACHE_TTL_MS).volatile(),
  cacheMaxEntries: z.number().step(1).min(1).default(DEFAULT_CACHE_MAX_ENTRIES).volatile(),
  cacheBypass: z.boolean().default(false).volatile(),
})

/**
 * Immutable snapshot of the plugin configuration for one search, with defaults
 * applied. `undefined` fields are legal (e.g. `maxResults` unset).
 */
export interface ResolvedConfig {
  readonly endpoint: string
  readonly timeoutMs: number
  readonly language: string
  readonly safesearch: number
  readonly categories: readonly string[]
  readonly maxResults: number | undefined
  readonly maxResponseBytes: number
  readonly maxConcurrency: number
  readonly cacheEnabled: boolean
  readonly cacheTtlMs: number
  readonly cacheMaxEntries: number
  readonly cacheBypass: boolean
}

/** Capture the current volatile values into an immutable snapshot. */
export function resolveConfig(config: {
  [K in keyof Config]: ReturnType<Config[K]['get']>
}): ResolvedConfig {
  return {
    endpoint: config.endpoint ?? DEFAULT_ENDPOINT,
    timeoutMs: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    language: config.language ?? DEFAULT_LANGUAGE,
    safesearch: config.safesearch ?? DEFAULT_SAFESEARCH,
    categories: config.categories?.length ? config.categories : DEFAULT_CATEGORIES,
    maxResults: config.maxResults,
    maxResponseBytes: config.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
    maxConcurrency: config.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY,
    cacheEnabled: config.cacheEnabled ?? false,
    cacheTtlMs: config.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS,
    cacheMaxEntries: config.cacheMaxEntries ?? DEFAULT_CACHE_MAX_ENTRIES,
    cacheBypass: config.cacheBypass ?? false,
  }
}

/** Safest valid safe-search level for the caller's numeric value. */
export function isSafesearch(value: number): value is 0 | 1 | 2 {
  return value === 0 || value === 1 || value === 2
}
