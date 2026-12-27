/**
 * Unit tests for the LocalSearxngProvider: availability semantics, the search
 * pipeline, caching, and bounded concurrency.
 */
import { describe, expect, it, vi } from 'vitest'
import { LocalSearxngProvider, cacheKey } from '../src/provider.ts'
import { LOCAL_SEARXNG_PROVIDER_ID } from '../src/provider.ts'
import type { ResolvedConfig } from '../src/config.ts'
import type { WebSearchRequest } from '@deepseek-ai/dsh-web'

const BASE: ResolvedConfig = {
  endpoint: 'http://127.0.0.1:17420',
  timeoutMs: 5000,
  language: 'en',
  safesearch: 1,
  categories: ['general'],
  maxResults: undefined,
  maxResponseBytes: 1024 * 1024,
  maxConcurrency: 3,
  cacheEnabled: false,
  cacheTtlMs: 300000,
  cacheMaxEntries: 100,
  cacheBypass: false,
}

function snapshot(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return { ...BASE, ...overrides }
}

function okPayload(count = 3): unknown {
  return {
    results: Array.from({ length: count }, (_, i) => ({
      url: `https://example.org/${i}`,
      title: `Result ${i}`,
      content: `Excerpt ${i}`,
      publishedDate: '2026-01-02',
    })),
  }
}

function makeProvider(config: ResolvedConfig, fetchImpl: typeof globalThis.fetch, now?: () => number): LocalSearxngProvider {
  return new LocalSearxngProvider({
    resolveConfig: () => config,
    fetchImpl,
    now,
  })
}

const fetchNoNetwork = (() => {
  throw new Error('available() must not perform network requests')
}) as unknown as typeof globalThis.fetch

describe('LocalSearxngProvider contract', () => {
  it('exposes the stable provider id, title and description', () => {
    const provider = makeProvider(snapshot(), fetchNoNetwork)
    expect(provider.id).toBe(LOCAL_SEARXNG_PROVIDER_ID)
    expect(provider.id).toBe('local-searxng')
    expect(provider.title).toBe('Local SearXNG Search')
    expect((provider.description as { en: string }).en.toLowerCase()).toContain('no paid search api')
  })

  it('is available for a valid configured endpoint without any network call', () => {
    const provider = makeProvider(snapshot({ endpoint: 'http://127.0.0.1:17420' }), fetchNoNetwork)
    expect(provider.available()).toBe(true)
    const https = makeProvider(snapshot({ endpoint: 'https://localhost:8443' }), fetchNoNetwork)
    expect(https.available()).toBe(true)
  })

  it('is unavailable only for invalid endpoint configuration', () => {
    expect(makeProvider(snapshot({ endpoint: 'not a url' }), fetchNoNetwork).available()).toBe(false)
    expect(makeProvider(snapshot({ endpoint: 'ftp://example.org' }), fetchNoNetwork).available()).toBe(false)
    expect(makeProvider(snapshot({ endpoint: '' }), fetchNoNetwork).available()).toBe(false)
    expect(makeProvider(snapshot({ endpoint: 'http://user:pass@host:17420' }), fetchNoNetwork).available()).toBe(false)
  })
})

describe('LocalSearxngProvider.search', () => {
  it('normalizes the SearXNG payload into DSH sources and caps by maxResults', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(okPayload(5)), { status: 200 }))
    const provider = makeProvider(snapshot(), fetchImpl as unknown as typeof globalThis.fetch)
    const request: WebSearchRequest = { query: 'DeepSeek Harness', maxResults: 3 }
    const result = await provider.search(request)
    expect(result.sources).toHaveLength(3)
    expect(result.truncated).toBe(false)
    expect(result.sources[0]).toMatchObject({
      url: 'https://example.org/0',
      title: 'Result 0',
      snippet: 'Excerpt 0',
      publishedAt: '2026-01-02T00:00:00.000Z',
    })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('returns an empty source list for an empty result set instead of throwing', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ results: [] }), { status: 200 }))
    const provider = makeProvider(snapshot(), fetchImpl as unknown as typeof globalThis.fetch)
    const result = await provider.search({ query: 'nothing here' })
    expect(result.sources).toEqual([])
  })

  it('never produces provider-generated answer content', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(okPayload(1)), { status: 200 }))
    const provider = makeProvider(snapshot(), fetchImpl as unknown as typeof globalThis.fetch)
    const result = await provider.search({ query: 'q' })
    expect(result.content).toBeUndefined()
  })

  it('propagates a stopped-service connection failure without marking the provider unavailable', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed: ECONNREFUSED 127.0.0.1:17420')
    })
    const provider = makeProvider(snapshot(), fetchImpl as unknown as typeof globalThis.fetch)
    expect(provider.available()).toBe(true)
    await expect(provider.search({ query: 'q' })).rejects.toMatchObject({ code: 'SEARCH_SERVICE_UNREACHABLE' })
  })

  it('honors caller cancellation', async () => {
    const fetchImpl = vi.fn((_input: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
    }))
    const provider = makeProvider(snapshot(), fetchImpl as unknown as typeof globalThis.fetch)
    const controller = new AbortController()
    const pending = provider.search({ query: 'q' }, controller.signal)
    controller.abort(new DOMException('user cancelled', 'AbortError'))
    await expect(pending).rejects.toMatchObject({ code: 'SEARCH_ABORTED' })
  }, 5000)
})

describe('caching', () => {
  it('serves repeated identical queries from the in-memory cache', async () => {
    let clock = 0
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(okPayload(2)), { status: 200 }))
    const provider = makeProvider(snapshot({ cacheEnabled: true }), fetchImpl as unknown as typeof globalThis.fetch, () => clock)
    await provider.search({ query: 'same query' })
    const second = await provider.search({ query: '  same   query  ' })
    expect(second.sources).toHaveLength(2)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    // A different query bypasses the cache.
    await provider.search({ query: 'different' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('expires entries after the TTL', async () => {
    let clock = 0
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(okPayload(1)), { status: 200 }))
    const provider = makeProvider(
      snapshot({ cacheEnabled: true, cacheTtlMs: 1000 }),
      fetchImpl as unknown as typeof globalThis.fetch,
      () => clock,
    )
    await provider.search({ query: 'q' })
    clock = 1500
    await provider.search({ query: 'q' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('honors cacheBypass for reads and writes', async () => {
    let clock = 0
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(okPayload(1)), { status: 200 }))
    const provider = makeProvider(
      snapshot({ cacheEnabled: true, cacheBypass: true }),
      fetchImpl as unknown as typeof globalThis.fetch,
      () => clock,
    )
    await provider.search({ query: 'q' })
    await provider.search({ query: 'q' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('evicts the oldest entry beyond the entry cap', async () => {
    let clock = 0
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(okPayload(1)), { status: 200 }))
    const provider = makeProvider(
      snapshot({ cacheEnabled: true, cacheMaxEntries: 2 }),
      fetchImpl as unknown as typeof globalThis.fetch,
      () => clock++,
    )
    await provider.search({ query: 'a' })
    await provider.search({ query: 'b' })
    await provider.search({ query: 'c' })
    await provider.search({ query: 'a' }) // evicted -> refetch
    expect(fetchImpl).toHaveBeenCalledTimes(4)
  })
})

describe('concurrency', () => {
  it('limits concurrent SearXNG operations to maxConcurrency (1 => serialized)', async () => {
    let inFlight = 0
    let peak = 0
    const fetchImpl = vi.fn(async () => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise(resolve => setTimeout(resolve, 20))
      inFlight--
      return new Response(JSON.stringify(okPayload(1)), { status: 200 })
    })
    const provider = makeProvider(snapshot({ maxConcurrency: 1 }), fetchImpl as unknown as typeof globalThis.fetch)
    await Promise.all([
      provider.search({ query: 'a' }),
      provider.search({ query: 'b' }),
      provider.search({ query: 'c' }),
    ])
    expect(peak).toBe(1)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  }, 10000)

  it('allows up to maxConcurrency in parallel', async () => {
    let inFlight = 0
    let peak = 0
    const fetchImpl = vi.fn(async () => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise(resolve => setTimeout(resolve, 20))
      inFlight--
      return new Response(JSON.stringify(okPayload(1)), { status: 200 })
    })
    const provider = makeProvider(snapshot({ maxConcurrency: 3 }), fetchImpl as unknown as typeof globalThis.fetch)
    await Promise.all([
      provider.search({ query: 'a' }),
      provider.search({ query: 'b' }),
      provider.search({ query: 'c' }),
    ])
    expect(peak).toBe(3)
  }, 10000)
})

describe('cacheKey', () => {
  it('normalizes whitespace and includes the request bound and settings', () => {
    const a = cacheKey(snapshot(), { query: '  DeepSeek   Harness  ' })
    const b = cacheKey(snapshot(), { query: 'DeepSeek Harness' })
    expect(a).toBe(b)
    expect(cacheKey(snapshot(), { query: 'DeepSeek Harness', maxResults: 5 })).not.toBe(b)
    expect(cacheKey(snapshot({ language: 'de' }), { query: 'DeepSeek Harness' })).not.toBe(b)
  })
})
