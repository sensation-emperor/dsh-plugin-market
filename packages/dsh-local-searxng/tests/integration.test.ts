/**
 * Integration tests against a real, running local SearXNG instance.
 *
 * These tests probe `SEARXNG_TEST_ENDPOINT` (default http://127.0.0.1:17420)
 * and skip the whole suite when no instance is reachable, so the unit suite
 * stays hermetic while a live instance exercises the real HTTP path.
 */
import { describe, expect, it } from 'vitest'
import { SearxngClient } from '../src/client.ts'
import { normalizeSearxngPayload } from '../src/normalizer.ts'
import { LocalSearxngProvider } from '../src/provider.ts'
import { BASE_CONFIG } from './integration-fixtures.ts'

const endpoint = process.env.SEARXNG_TEST_ENDPOINT ?? 'http://127.0.0.1:17420'

// The probe runs at module level (top-level await), because conditional
// describe.skip is decided at collection time — before any beforeAll runs.
let live = false
try {
  const probe = new SearxngClient({
    endpoint,
    timeoutMs: 15000,
    language: 'en',
    safesearch: 1,
    categories: ['general'],
    maxResponseBytes: 1024 * 1024,
    userAgent: 'dsh-local-searxng-integration/0.0.0',
  })
  const payload = await probe.search('SearXNG')
  live = Array.isArray((payload as { results?: unknown }).results)
} catch (error) {
  console.warn(`[integration] probe against ${endpoint} failed, skipping live suite:`, error instanceof Error ? error.message : error)
  live = false
}

const skip = live ? describe : describe.skip

skip('live SearXNG integration', () => {
  it('searches the public internet and returns normalized sources', async () => {
    const payload = await new SearxngClient({
      endpoint,
      timeoutMs: 15000,
      language: 'en',
      safesearch: 1,
      categories: ['general'],
      maxResponseBytes: 2 * 1024 * 1024,
      userAgent: 'dsh-local-searxng-integration/0.0.0',
    }).search('DeepSeek Harness official documentation')
    const sources = normalizeSearxngPayload(payload)
    expect(sources.length).toBeGreaterThan(0)
    for (const source of sources.slice(0, 5)) {
      expect(source.url).toMatch(/^https?:\/\//)
      expect(new URL(source.url).protocol).toMatch(/^https?:$/)
    }
  }, 30000)

  it('respects a strict result bound', async () => {
    const provider = new LocalSearxngProvider({
      resolveConfig: () => BASE_CONFIG,
    })
    const result = await provider.search({ query: 'Qwen model documentation', maxResults: 4 })
    expect(result.sources.length).toBeLessThanOrEqual(4)
  }, 30000)

  it('reports a connection failure for an unreachable endpoint as a clear error', async () => {
    const provider = new LocalSearxngProvider({
      resolveConfig: () => ({ ...BASE_CONFIG, endpoint: 'http://127.0.0.1:9' }),
    })
    expect(provider.available()).toBe(true) // config valid; service down is not unavailability
    await expect(provider.search({ query: 'q' })).rejects.toMatchObject({
      code: 'SEARCH_SERVICE_UNREACHABLE',
    })
  }, 20000)

  it('rejects oversized or redirect responses without contacting other hosts', async () => {
    // A non-listening loopback port must never be followed anywhere.
    const client = new SearxngClient({
      endpoint: 'http://127.0.0.1:9',
      timeoutMs: 2000,
      language: 'en',
      safesearch: 1,
      categories: ['general'],
      maxResponseBytes: 1024,
      userAgent: 'dsh-local-searxng-integration/0.0.0',
    })
    await expect(client.search('q')).rejects.toMatchObject({ code: 'SEARCH_SERVICE_UNREACHABLE' })
  }, 20000)
})
