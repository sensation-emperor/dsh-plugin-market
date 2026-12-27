/**
 * Unit tests for the SearXNG HTTP client, using an injected fetch.
 */
import { describe, expect, it, vi } from 'vitest'
import { SearxngClient, searchUrl } from '../src/client.ts'
import { SearchError } from '../src/errors.ts'
import type { FetchLike } from '../src/client.ts'

const OPTIONS = {
  endpoint: 'http://127.0.0.1:17420',
  timeoutMs: 5000,
  language: 'en',
  safesearch: 1 as const,
  categories: ['general'],
  maxResponseBytes: 1024 * 1024,
  userAgent: 'dsh-local-searxng-test/0.0.0',
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  return promise.then(
    () => undefined,
    (error: unknown) => (error instanceof SearchError ? error.code : String(error)),
  )
}

describe('searchUrl', () => {
  it('joins the fixed /search path onto the endpoint', () => {
    expect(searchUrl('http://127.0.0.1:17420').toString()).toBe('http://127.0.0.1:17420/search')
  })

  it('rejects non-http(s) endpoints', () => {
    expect(() => searchUrl('ftp://example.org')).toThrowError(SearchError)
    expect(() => searchUrl('file:///x')).toThrowError(SearchError)
  })

  it('rejects endpoints that carry credentials', () => {
    expect(() => searchUrl('http://user:pass@127.0.0.1:17420')).toThrowError(SearchError)
  })
})

describe('SearxngClient.search', () => {
  it('sends the query and settings as URLSearchParams and returns the parsed payload', async () => {
    const fetchMock = vi.fn<FetchLike>(async (input, init) => {
      const url = input instanceof URL ? input : new URL(String(input))
      const params = url.searchParams
      expect(params.get('q')).toBe('DeepSeek Harness')
      expect(params.get('format')).toBe('json')
      expect(params.get('language')).toBe('en')
      expect(params.get('safesearch')).toBe('1')
      expect(params.get('categories')).toBe('general')
      expect(init?.method).toBe('GET')
      expect(init?.redirect).toBe('manual')
      expect((init?.headers as Record<string, string>)?.['user-agent']).toContain('dsh-local-searxng')
      return jsonResponse({ results: [{ url: 'https://example.org/a', title: 'A' }] })
    })
    const client = new SearxngClient(OPTIONS, fetchMock as unknown as FetchLike)
    const payload = await client.search('DeepSeek Harness')
    expect(payload).toEqual({ results: [{ url: 'https://example.org/a', title: 'A' }] })
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/search?')
  })

  it('classifies HTTP 403 as JSON-output-not-enabled', async () => {
    const fetchMock = vi.fn<FetchLike>(async () => new Response('forbidden', { status: 403 }))
    const client = new SearxngClient(OPTIONS, fetchMock as unknown as FetchLike)
    const code = await codeOf(client.search('q'))
    expect(code).toBe('SEARCH_HTTP_ERROR')
    await expect(client.search('q')).rejects.toThrow(/JSON output may not be enabled/)
  })

  it('classifies HTTP 429 as rate limiting', async () => {
    const fetchMock = vi.fn<FetchLike>(async () => new Response('slow down', { status: 429 }))
    const client = new SearxngClient(OPTIONS, fetchMock as unknown as FetchLike)
    await expect(client.search('q')).rejects.toThrow(/rate limited/)
  })

  it('classifies HTTP 500 as an internal error', async () => {
    const fetchMock = vi.fn<FetchLike>(async () => new Response('boom', { status: 500 }))
    const client = new SearxngClient(OPTIONS, fetchMock as unknown as FetchLike)
    await expect(client.search('q')).rejects.toThrow(/internal error/)
  })

  it('fails closed on redirects', async () => {
    const fetchMock = vi.fn<FetchLike>(async () =>
      new Response(null, { status: 302, headers: { location: 'http://evil.example/search?q=x' } }),
    )
    const client = new SearxngClient(OPTIONS, fetchMock as unknown as FetchLike)
    const code = await codeOf(client.search('q'))
    expect(code).toBe('SEARCH_REDIRECT_BLOCKED')
  })

  it('reports invalid JSON', async () => {
    const fetchMock = vi.fn<FetchLike>(async () => new Response('<html>not json</html>', { status: 200 }))
    const client = new SearxngClient(OPTIONS, fetchMock as unknown as FetchLike)
    const code = await codeOf(client.search('q'))
    expect(code).toBe('SEARCH_INVALID_JSON')
  })

  it('times out with SEARCH_TIMEOUT when the service stalls', async () => {
    // Never resolves; only the abort signal ends it.
    const fetchMock = vi.fn<FetchLike>((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
    }))
    const client = new SearxngClient({ ...OPTIONS, timeoutMs: 40 }, fetchMock as unknown as FetchLike)
    const code = await codeOf(client.search('q'))
    expect(code).toBe('SEARCH_TIMEOUT')
  }, 5000)

  it('reports caller cancellation as SEARCH_ABORTED', async () => {
    const fetchMock = vi.fn<FetchLike>((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
    }))
    const client = new SearxngClient(OPTIONS, fetchMock as unknown as FetchLike)
    const controller = new AbortController()
    const pending = client.search('q', controller.signal)
    controller.abort(new DOMException('cancelled', 'AbortError'))
    const code = await codeOf(pending)
    expect(code).toBe('SEARCH_ABORTED')
  }, 5000)

  it('maps connection failures to SEARCH_SERVICE_UNREACHABLE', async () => {
    const fetchMock = vi.fn<FetchLike>(async () => {
      throw new TypeError('fetch failed: ECONNREFUSED 127.0.0.1:17420')
    })
    const client = new SearxngClient(OPTIONS, fetchMock as unknown as FetchLike)
    const code = await codeOf(client.search('q'))
    expect(code).toBe('SEARCH_SERVICE_UNREACHABLE')
    await expect(client.search('q')).rejects.toThrow(/Cannot connect to local SearXNG/)
  })

  it('rejects oversized responses (content-length fast path)', async () => {
    const fetchMock = vi.fn<FetchLike>(async () => jsonResponse({ results: [] }, 200, { 'content-length': '5000000' }))
    const client = new SearxngClient({ ...OPTIONS, maxResponseBytes: 1000 }, fetchMock as unknown as FetchLike)
    const code = await codeOf(client.search('q'))
    expect(code).toBe('SEARCH_RESPONSE_TOO_LARGE')
  })

  it('rejects oversized responses discovered while streaming', async () => {
    const bigBody = JSON.stringify({ results: Array.from({ length: 50 }, (_, i) => ({ url: `https://example.org/${i}` })) })
    expect(bigBody.length).toBeGreaterThan(200)
    const fetchMock = vi.fn<FetchLike>(async () => new Response(bigBody, { status: 200 }))
    const client = new SearxngClient({ ...OPTIONS, maxResponseBytes: 100 }, fetchMock as unknown as FetchLike)
    const code = await codeOf(client.search('q'))
    expect(code).toBe('SEARCH_RESPONSE_TOO_LARGE')
  })

  it('only contacts the configured endpoint', async () => {
    const fetchMock = vi.fn<FetchLike>(async () => jsonResponse({ results: [] }))
    const client = new SearxngClient(OPTIONS, fetchMock as unknown as FetchLike)
    await client.search('q')
    const called = String(fetchMock.mock.calls[0]![0])
    expect(called.startsWith('http://127.0.0.1:17420/search')).toBe(true)
    expect(called).not.toContain('api.')
  })
})
