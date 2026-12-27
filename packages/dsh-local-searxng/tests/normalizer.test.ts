/**
 * Unit tests for the SearXNG → DSH source normalizer.
 */
import { describe, expect, it } from 'vitest'
import {
  normalizeSearxngPayload,
  parsePublishedDate,
  parseValidUrl,
} from '../src/normalizer.ts'
import { SearchError } from '../src/errors.ts'

describe('parseValidUrl', () => {
  it('accepts http and https absolute URLs', () => {
    expect(parseValidUrl('https://example.org/docs')).toBe('https://example.org/docs')
    expect(parseValidUrl('http://127.0.0.1:17420/x')).toBe('http://127.0.0.1:17420/x')
  })

  it('trims surrounding whitespace', () => {
    expect(parseValidUrl('  https://example.org/a  ')).toBe('https://example.org/a')
  })

  it('rejects non-http(s) schemes', () => {
    expect(parseValidUrl('javascript:alert(1)')).toBeUndefined()
    expect(parseValidUrl('ftp://example.org/file')).toBeUndefined()
    expect(parseValidUrl('file:///etc/passwd')).toBeUndefined()
    expect(parseValidUrl('data:text/plain,hi')).toBeUndefined()
  })

  it('rejects malformed URLs and non-strings', () => {
    expect(parseValidUrl('not a url')).toBeUndefined()
    expect(parseValidUrl('')).toBeUndefined()
    expect(parseValidUrl('   ')).toBeUndefined()
    expect(parseValidUrl(42)).toBeUndefined()
    expect(parseValidUrl(undefined)).toBeUndefined()
    expect(parseValidUrl(null)).toBeUndefined()
  })
})

describe('parsePublishedDate', () => {
  it('normalizes YYYY-MM-DD to UTC ISO', () => {
    expect(parsePublishedDate('2026-12-10')).toBe('2026-12-10T00:00:00.000Z')
  })

  it('normalizes full timestamps', () => {
    expect(parsePublishedDate('2026-12-10T08:30:00+00:00')).toBe('2026-12-10T08:30:00.000Z')
  })

  it('omits unparseable or missing dates', () => {
    expect(parsePublishedDate('not-a-date')).toBeUndefined()
    expect(parsePublishedDate('')).toBeUndefined()
    expect(parsePublishedDate(42)).toBeUndefined()
    expect(parsePublishedDate(undefined)).toBeUndefined()
  })
})

describe('normalizeSearxngPayload', () => {
  it('maps a valid item to the DSH source shape (objective example)', () => {
    const payload = {
      results: [
        {
          title: 'Example documentation',
          url: 'https://example.org/docs',
          content: 'Documentation excerpt',
          publishedDate: '2026-12-10',
        },
      ],
    }
    const sources = normalizeSearxngPayload(payload)
    expect(sources).toEqual([
      {
        url: 'https://example.org/docs',
        title: 'Example documentation',
        snippet: 'Documentation excerpt',
        publishedAt: '2026-12-10T00:00:00.000Z',
      },
    ])
  })

  it('never invents missing titles, snippets or dates', () => {
    const sources = normalizeSearxngPayload({ results: [{ url: 'https://example.org/only-url' }] })
    expect(sources).toEqual([{ url: 'https://example.org/only-url' }])
  })

  it('trims empty strings away and drops items without usable URLs', () => {
    const sources = normalizeSearxngPayload({
      results: [
        { title: '  ', url: 'https://example.org/a', content: '   ' },
        { url: 'javascript:alert(1)' },
        { url: 'not a url' },
        { url: '' },
        { url: 123 },
      ],
    })
    expect(sources).toEqual([{ url: 'https://example.org/a' }])
  })

  it('removes duplicate URLs keeping the first occurrence', () => {
    const sources = normalizeSearxngPayload({
      results: [
        { url: 'https://example.org/dup', title: 'first' },
        { url: 'https://example.org/dup', title: 'second' },
        { url: 'https://example.org/other', title: 'third' },
      ],
    })
    expect(sources.map(s => s.title)).toEqual(['first', 'third'])
  })

  it('caps the snippet length', () => {
    const long = 'x'.repeat(1000)
    const sources = normalizeSearxngPayload(
      { results: [{ url: 'https://example.org/a', content: long }] },
      { snippetMaxChars: 100 },
    )
    expect(sources[0]!.snippet!.length).toBe(100)
  })

  it('applies the result-count limit', () => {
    const results = [1, 2, 3, 4].map(i => ({ url: `https://example.org/${i}` }))
    const sources = normalizeSearxngPayload({ results }, { maxResults: 2 })
    expect(sources).toHaveLength(2)
  })

  it('accepts an empty result set', () => {
    expect(normalizeSearxngPayload({ results: [] })).toEqual([])
  })

  it('keeps published dates only when parseable', () => {
    const sources = normalizeSearxngPayload({
      results: [
        { url: 'https://example.org/a', publishedDate: 'garbage' },
        { url: 'https://example.org/b', publishedDate: '2025-01-02' },
      ],
    })
    expect(sources[0]).not.toHaveProperty('publishedAt')
    expect(sources[1]!.publishedAt).toBe('2025-01-02T00:00:00.000Z')
  })

  it('throws SEARCH_INVALID_RESPONSE for a missing or non-array results field', () => {
    expect(() => normalizeSearxngPayload({})).toThrowError(SearchError)
    expect(() => normalizeSearxngPayload({ results: 'nope' })).toThrowError(SearchError)
    expect(() => normalizeSearxngPayload(null)).toThrowError(SearchError)
    expect(() => normalizeSearxngPayload('text')).toThrowError(SearchError)
    try {
      normalizeSearxngPayload({ results: 'nope' })
    } catch (error) {
      expect((error as SearchError).code).toBe('SEARCH_INVALID_RESPONSE')
    }
  })
})
