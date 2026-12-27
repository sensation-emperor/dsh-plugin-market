/**
 * Internal error taxonomy for the local SearXNG provider.
 *
 * Every failure is thrown as a {@link SearchError}, which extends
 * `@deepseek-ai/dsh-web`'s `WebError` (itself a `HarnessError`), so the DSH
 * tool layer receives the machine-routable `code` and a useful `message`,
 * exactly like the shipped DeepSeek providers. These codes are provider-specific
 * WebError codes; `ctx.web` deliberately tolerates them.
 * @module
 */

import { WebError } from '@deepseek-ai/dsh-web'

/**
 * Machine-routable failure classes emitted by this provider. The diagnostic in
 * each message is written for a human or a model reading the tool result; it
 * never includes secrets or whole internal response bodies.
 */
export type SearchErrorCode =
  /** The configured SearXNG endpoint could not be reached (service stopped, wrong port, DNS …). */
  | 'SEARCH_SERVICE_UNREACHABLE'
  /** The request exceeded the configured timeout. */
  | 'SEARCH_TIMEOUT'
  /** SearXNG answered with a non-2xx HTTP status; the message classifies it (403/429/5xx…). */
  | 'SEARCH_HTTP_ERROR'
  /** The response body was not valid JSON. */
  | 'SEARCH_INVALID_JSON'
  /** The JSON payload did not match the expected SearXNG response shape. */
  | 'SEARCH_INVALID_RESPONSE'
  /**
   * SearXNG returned no results. Kept in the taxonomy for diagnostics;
   * `search()` returns an empty `sources` list instead of throwing, so callers
   * can distinguish “no matches” from a transport failure.
   */
  | 'SEARCH_EMPTY_RESULTS'
  /** The caller cancelled the search. */
  | 'SEARCH_ABORTED'
  /** The endpoint configuration is not a usable http(s) URL. */
  | 'SEARCH_INVALID_CONFIG'
  /** The response exceeded the configured maximum size and was rejected. */
  | 'SEARCH_RESPONSE_TOO_LARGE'
  /** An HTTP redirect was encountered; redirects fail closed. */
  | 'SEARCH_REDIRECT_BLOCKED'

/**
 * A web search failure with a stable code, mapped onto DSH's error handling
 * conventions: thrown through {@link @deepseek-ai/dsh-web!WebError} so tool
 * execution surfaces `code` in structured error metadata.
 */
export class SearchError extends WebError {
  constructor(code: SearchErrorCode, message: string, cause?: unknown) {
    super(message, code, cause === undefined ? undefined : { cause })
  }
}

/** Build the “service unreachable” diagnostic for a transport-level failure. */
export function serviceUnreachable(cause: unknown, detail?: string): SearchError {
  const suffix = detail === undefined || detail.length === 0 ? '' : `: ${detail}`
  return new SearchError(
    'SEARCH_SERVICE_UNREACHABLE',
    `Cannot connect to local SearXNG${suffix}`,
    cause,
  )
}

/** Build the timeout diagnostic naming the configured budget. */
export function searchTimeout(timeoutMs: number, cause: unknown): SearchError {
  return new SearchError(
    'SEARCH_TIMEOUT',
    `Search exceeded the configured timeout of ${timeoutMs} ms; the SearXNG service may be overloaded or unreachable`,
    cause,
  )
}

/** Classify a non-2xx SearXNG response into the diagnostic the objective requires. */
export function httpError(status: number, cause?: unknown): SearchError {
  let hint: string
  if (status === 403) {
    hint = 'SearXNG rejected the search (HTTP 403). JSON output may not be enabled: check `search.formats` in core-config/settings.yml (must include json).'
  } else if (status === 429) {
    hint = 'SearXNG or an upstream search engine is rate limited (HTTP 429). Wait and retry.'
  } else if (status >= 500) {
    hint = 'SearXNG reported an internal error (HTTP ' + status + '). Check the container logs.'
  } else {
    hint = `SearXNG answered with HTTP ${status}.`
  }
  return new SearchError('SEARCH_HTTP_ERROR', hint, cause)
}

/** Build the invalid-JSON diagnostic. */
export function invalidJson(cause: unknown): SearchError {
  return new SearchError(
    'SEARCH_INVALID_JSON',
    'SearXNG returned an unexpected API response: the body is not valid JSON',
    cause,
  )
}

/** Build the invalid-response-shape diagnostic. */
export function invalidResponse(detail: string, cause?: unknown): SearchError {
  return new SearchError(
    'SEARCH_INVALID_RESPONSE',
    `SearXNG returned an unexpected API response: ${detail}`,
    cause,
  )
}

/** Build the aborted-search diagnostic (caller cancellation, not provider failure). */
export function aborted(cause?: unknown): SearchError {
  return new SearchError('SEARCH_ABORTED', 'Search aborted by the caller', cause)
}

/** Build the invalid-configuration diagnostic. */
export function invalidConfig(detail: string): SearchError {
  return new SearchError('SEARCH_INVALID_CONFIG', `Search endpoint configuration is invalid: ${detail}`)
}

/** Build the oversized-response diagnostic. */
export function responseTooLarge(limitBytes: number): SearchError {
  return new SearchError(
    'SEARCH_RESPONSE_TOO_LARGE',
    `SearXNG response exceeded the configured maximum of ${limitBytes} bytes and was rejected`,
  )
}

/** Build the redirect diagnostic; redirects fail closed for this provider. */
export function redirectBlocked(status: number, location: string | null): SearchError {
  const where = location === null ? 'without a Location header' : `to "${location}"`
  return new SearchError(
    'SEARCH_REDIRECT_BLOCKED',
    `SearXNG answered with a redirect (HTTP ${status}) ${where}; redirects are not followed`,
  )
}