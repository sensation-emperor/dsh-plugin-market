/**
 * Translation of raw SearXNG JSON API responses into DSH's normalized
 * {@link @deepseek-ai/dsh-web!WebSearchSource} shape. Pure functions: no I/O,
 * no invented data — a source only ever carries fields the provider supplied.
 * @module
 */

import type { WebSearchSource } from '@deepseek-ai/dsh-web'
import { invalidResponse } from './errors.ts'

/** Default cap on a source's `snippet` length (characters). */
export const DEFAULT_SNIPPET_MAX_CHARS = 500

/** Optional knobs for one normalization pass. */
export interface NormalizeOptions {
  /** Upper bound on returned sources; extra results are dropped. */
  readonly maxResults?: number
  /** Maximum snippet length in characters. */
  readonly snippetMaxChars?: number
}

/**
 * Validates the parsed SearXNG JSON payload and maps every usable result to a
 * DSH source, applying the objective's rules:
 *
 * 1. the payload must be an object whose `results` is an array;
 * 2. only `http:` / `https:` URLs survive URL validation;
 * 3. empty strings are trimmed away; malformed items are discarded;
 * 4. duplicate URLs keep only the first occurrence;
 * 5. `title` and `content` are preserved only when present and non-empty;
 * 6. `publishedDate` is emitted as `publishedAt` only when it parses reliably;
 * 7. snooze: missing titles/snippets/dates are never invented;
 * 8. `maxResults` and the snippet cap are applied last.
 *
 * @param payload - the parsed JSON response body.
 * @param options - normalization knobs.
 * @returns normalized sources in provider order.
 * @throws {@link SearchError} `SEARCH_INVALID_RESPONSE` for a missing or
 * non-array `results` field.
 */
export function normalizeSearxngPayload(
  payload: unknown,
  options: NormalizeOptions = {},
): WebSearchSource[] {
  if (typeof payload !== 'object' || payload === null || !('results' in payload)) {
    throw invalidResponse('the JSON payload has no `results` field')
  }
  const results = (payload as { results: unknown }).results
  if (!Array.isArray(results)) {
    throw invalidResponse('the `results` field is not an array')
  }

  const snippetMaxChars = options.snippetMaxChars ?? DEFAULT_SNIPPET_MAX_CHARS
  const seen = new Set<string>()
  const sources: WebSearchSource[] = []
  for (const item of results) {
    const source = normalizeItem(item, snippetMaxChars)
    if (source === undefined) continue
    if (seen.has(source.url)) continue
    seen.add(source.url)
    sources.push(source)
  }
  return options.maxResults === undefined ? sources : sources.slice(0, options.maxResults)
}

/**
 * Normalize one raw SearXNG result item, or return `undefined` when the item
 * is unusable (not an object, invalid URL, non-http(s) scheme).
 */
export function normalizeItem(item: unknown, snippetMaxChars: number): WebSearchSource | undefined {
  if (typeof item !== 'object' || item === null) return undefined
  const record = item as Record<string, unknown>

  const url = parseValidUrl(record.url)
  if (url === undefined) return undefined

  const title = trimString(record.title)
  const content = trimString(record.content)
  const publishedAt = parsePublishedDate(record.publishedDate)
  return {
    url,
    ...(title !== undefined ? { title } : {}),
    ...(content !== undefined ? { snippet: content.length > snippetMaxChars ? content.slice(0, snippetMaxChars) : content } : {}),
    ...(publishedAt !== undefined ? { publishedAt } : {}),
  }
}

/**
 * Accept `http:` and `https:` absolute URLs only; anything else is discarded.
 * The result is the canonical string form of the parsed URL.
 */
export function parseValidUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  return parsed.toString()
}

/**
 * Normalize a SearXNG `publishedDate` to an ISO-8601 string when it parses
 * reliably, otherwise omit it. SearXNG commonly supplies `YYYY-MM-DD` or a
 * full timestamp; garbage must never leak through.
 */
export function parsePublishedDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  // Dates like "2026-12-10" parse as UTC midnight in JavaScript, which is the
  // documented behavior of the illustrational mapping in the project spec.
  const time = Date.parse(trimmed)
  if (Number.isNaN(time)) return undefined
  return new Date(time).toISOString()
}

/** Trim a string field; `undefined` when the field is absent or empty after trimming. */
function trimString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length === 0 ? undefined : trimmed
}