/**
 * Shared fixture for integration tests: a ResolvedConfig snapshot pointing at
 * the local SearXNG instance.
 */
import type { ResolvedConfig } from '../src/config.ts'

export const BASE_CONFIG: ResolvedConfig = {
  endpoint: process.env.SEARXNG_TEST_ENDPOINT ?? 'http://127.0.0.1:17420',
  timeoutMs: 15000,
  language: 'en',
  safesearch: 1,
  categories: ['general'],
  maxResults: undefined,
  maxResponseBytes: 2 * 1024 * 1024,
  maxConcurrency: 3,
  cacheEnabled: false,
  cacheTtlMs: 300000,
  cacheMaxEntries: 100,
  cacheBypass: false,
}
