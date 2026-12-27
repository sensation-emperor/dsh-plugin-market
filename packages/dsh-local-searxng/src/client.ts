/**
 * Dedicated HTTP client for the local SearXNG JSON API.
 *
 * The client only ever contacts the configured SearXNG base endpoint: the
 * request URL is built by joining the endpoint with the fixed `/search` path
 * and `URLSearchParams`, never from user-supplied URLs. It enforces a timeout,
 * fails closed on redirects, caps the response size, validates the HTTP status,
 * and distinguishes caller cancellation from its own timeout.
 * @module
 */

import { invalidConfig, serviceUnreachable, searchTimeout, httpError, invalidJson, responseTooLarge, redirectBlocked, aborted } from './errors.ts'
import type { SearchError } from './errors.ts'

/** A `fetch`-compatible implementation; defaulted to the global fetch. */
export type FetchLike = typeof globalThis.fetch

/** Resolved transport options for one client instance. */
export interface SearxngClientOptions {
  /** Base URL of the SearXNG instance, e.g. `http://127.0.0.1:17420`. */
  readonly endpoint: string
  readonly timeoutMs: number
  readonly language: string
  readonly safesearch: 0 | 1 | 2
  readonly categories: readonly string[]
  readonly maxResponseBytes: number
  readonly userAgent: string
}

/** The `User-Agent` sent with every request. */
export const DEFAULT_USER_AGENT = 'dsh-local-searxng/0.1.0 (DSH local search provider)'

/** Get the absolute `/search` URL for this endpoint. */
export function searchUrl(endpoint: string): URL {
  const base = new URL(endpoint)
  // Enforce http(s) and no userinfo/credentials in the configured endpoint.
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw invalidConfig(`unsupported protocol "${base.protocol}" in endpoint "${endpoint}"`)
  }
  if (base.username !== '' || base.password !== '') {
    throw invalidConfig('the endpoint must not carry userinfo (username or password)')
  }
  base.pathname = '/search'
  base.search = ''
  base.hash = ''
  return base
}

/** One search through the local SearXNG JSON API. */
export class SearxngClient {
  private readonly base: URL
  private readonly options: SearxngClientOptions
  private readonly fetchImpl: FetchLike

  constructor(options: SearxngClientOptions, fetchImpl: FetchLike = globalThis.fetch) {
    this.base = searchUrl(options.endpoint)
    this.options = options
    this.fetchImpl = fetchImpl
  }

  /**
   * Execute one search. Resolves with the parsed JSON payload (validated only
   * for transport-level shape: an object with a `results` array is checked by
   * the normalizer upstream). Rejects with a {@link SearchError} carrying one
   * of the taxonomy codes.
   *
   * @param query - the search query text.
   * @param signal - caller cancellation signal, forwarded to the request.
   */
  async search(query: string, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw aborted()

    const params = new URLSearchParams()
    params.set('q', query)
    params.set('format', 'json')
    params.set('language', this.options.language)
    params.set('safesearch', String(this.options.safesearch))
    params.set('categories', this.options.categories.join(','))
    params.set('pageno', '1')
    const url = new URL(this.base)
    url.search = params.toString()

    // Own deadline: our timer aborts `controller`; the caller's signal aborts
    // it too. `timedOut` distinguishes the two after the fact.
    const controller = new AbortController()
    let timedOut = false
    const forwardAbort = (): void => { controller.abort(signal?.reason) }
    signal?.addEventListener('abort', forwardAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new DOMException('Search timed out', 'TimeoutError'))
    }, this.options.timeoutMs)

    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'accept': 'application/json',
          'user-agent': this.options.userAgent,
        },
        signal: controller.signal,
      })
    } catch (error: unknown) {
      throw this.translateTransport(error, signal, timedOut, controller)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', forwardAbort)
    }

    // Redirects fail closed: a 3xx means the endpoint misbehaved, and following
    // it could route the query (and future credentials) elsewhere.
    if (response.status >= 300 && response.status < 400) {
      throw redirectBlocked(response.status, response.headers.get('location'))
    }
    if (response.status < 200 || response.status >= 300) {
      throw httpError(response.status)
    }

    const body = await this.readCappedBody(response)
    try {
      return JSON.parse(body)
    } catch (error: unknown) {
      throw invalidJson(error)
    }
  }

  /** Read the response body up to `maxResponseBytes`; beyond that, fail closed. */
  private async readCappedBody(response: Response): Promise<string> {
    const declared = response.headers.get('content-length')
    if (declared !== null) {
      const length = Number(declared)
      if (Number.isFinite(length) && length > this.options.maxResponseBytes) {
        await response.body?.cancel().catch(() => {})
        throw responseTooLarge(this.options.maxResponseBytes)
      }
    }
    if (response.body === null) return ''
    const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>
    const encoder = new TextDecoder()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const remaining = this.options.maxResponseBytes - total
      if (value.byteLength > remaining) {
        await reader.cancel().catch(() => {})
        throw responseTooLarge(this.options.maxResponseBytes)
      }
      chunks.push(value)
      total += value.byteLength
    }
    // Best-effort release of the stream after a clean read.
    await reader.cancel().catch(() => {})
    return encoder.decode(concatBytes(chunks))
  }

  /** Classify a request-phase failure into the taxonomy. */
  private translateTransport(error: unknown, callerSignal: AbortSignal | undefined, timedOut: boolean, controller: AbortController): SearchError {
    if (timedOut) return searchTimeout(this.options.timeoutMs, error)
    if (callerSignal?.aborted || controller.signal.aborted) return aborted(error)
    // Anything else is a connection-level failure (ECONNREFUSED, DNS, TLS…).
    return serviceUnreachable(error, error instanceof Error ? error.message : String(error))
  }
}

/** Concatenate collected chunks into one Uint8Array. */
function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0
  for (const chunk of chunks) total += chunk.byteLength
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}
