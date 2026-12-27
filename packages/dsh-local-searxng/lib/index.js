import z from "@deepseek-ai/schemastery";
import { WebError } from "@deepseek-ai/dsh-web";
// src/config.ts
/**
* Plugin configuration for `dsh-local-searxng`, declared with the DSH schema
* library (`@deepseek-ai/schemastery`) so the configuration surface validates
* every field. All fields are `volatile`: they are captured per search, so
* changing the endpoint (or any other value) applies to the next search
* without rebuilding or remounting the plugin.
* @module
*/
const DEFAULT_ENDPOINT = "http://127.0.0.1:17420";
const DEFAULT_TIMEOUT_MS = 15e3;
const DEFAULT_CATEGORIES = ["general"];
const DEFAULT_MAX_RESPONSE_BYTES = 2097152;
const DEFAULT_CACHE_TTL_MS = 3e5;
const Config = z.object({
	endpoint: z.string().default(DEFAULT_ENDPOINT).volatile(),
	timeoutMs: z.number().step(1).min(1e3).max(12e4).default(DEFAULT_TIMEOUT_MS).volatile(),
	language: z.string().default("en").volatile(),
	safesearch: z.number().step(1).min(0).max(2).default(1).volatile(),
	categories: z.array(z.string()).default([...DEFAULT_CATEGORIES]).volatile(),
	maxResults: z.number().step(1).min(1).volatile(),
	maxResponseBytes: z.number().step(1).min(65536).default(DEFAULT_MAX_RESPONSE_BYTES).volatile(),
	maxConcurrency: z.number().step(1).min(1).max(10).default(3).volatile(),
	cacheEnabled: z.boolean().default(false).volatile(),
	cacheTtlMs: z.number().step(1).min(1e3).default(DEFAULT_CACHE_TTL_MS).volatile(),
	cacheMaxEntries: z.number().step(1).min(1).default(100).volatile(),
	cacheBypass: z.boolean().default(false).volatile()
});
/** Capture the current volatile values into an immutable snapshot. */
function resolveConfig(config) {
	return {
		endpoint: config.endpoint ?? "http://127.0.0.1:17420",
		timeoutMs: config.timeoutMs ?? 15e3,
		language: config.language ?? "en",
		safesearch: config.safesearch ?? 1,
		categories: config.categories?.length ? config.categories : DEFAULT_CATEGORIES,
		maxResults: config.maxResults,
		maxResponseBytes: config.maxResponseBytes ?? 2097152,
		maxConcurrency: config.maxConcurrency ?? 3,
		cacheEnabled: config.cacheEnabled ?? false,
		cacheTtlMs: config.cacheTtlMs ?? 3e5,
		cacheMaxEntries: config.cacheMaxEntries ?? 100,
		cacheBypass: config.cacheBypass ?? false
	};
}
/** Safest valid safe-search level for the caller's numeric value. */
function isSafesearch(value) {
	return value === 0 || value === 1 || value === 2;
}
// src/errors.ts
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
/**
* A web search failure with a stable code, mapped onto DSH's error handling
* conventions: thrown through {@link @deepseek-ai/dsh-web!WebError} so tool
* execution surfaces `code` in structured error metadata.
*/
var SearchError = class extends WebError {
	constructor(code, message, cause) {
		super(message, code, cause === void 0 ? void 0 : { cause });
	}
};
/** Build the “service unreachable” diagnostic for a transport-level failure. */
function serviceUnreachable(cause, detail) {
	return new SearchError("SEARCH_SERVICE_UNREACHABLE", `Cannot connect to local SearXNG${detail === void 0 || detail.length === 0 ? "" : `: ${detail}`}`, cause);
}
/** Build the timeout diagnostic naming the configured budget. */
function searchTimeout(timeoutMs, cause) {
	return new SearchError("SEARCH_TIMEOUT", `Search exceeded the configured timeout of ${timeoutMs} ms; the SearXNG service may be overloaded or unreachable`, cause);
}
/** Classify a non-2xx SearXNG response into the diagnostic the objective requires. */
function httpError(status, cause) {
	let hint;
	if (status === 403) hint = "SearXNG rejected the search (HTTP 403). JSON output may not be enabled: check `search.formats` in core-config/settings.yml (must include json).";
	else if (status === 429) hint = "SearXNG or an upstream search engine is rate limited (HTTP 429). Wait and retry.";
	else if (status >= 500) hint = "SearXNG reported an internal error (HTTP " + status + "). Check the container logs.";
	else hint = `SearXNG answered with HTTP ${status}.`;
	return new SearchError("SEARCH_HTTP_ERROR", hint, cause);
}
/** Build the invalid-JSON diagnostic. */
function invalidJson(cause) {
	return new SearchError("SEARCH_INVALID_JSON", "SearXNG returned an unexpected API response: the body is not valid JSON", cause);
}
/** Build the invalid-response-shape diagnostic. */
function invalidResponse(detail, cause) {
	return new SearchError("SEARCH_INVALID_RESPONSE", `SearXNG returned an unexpected API response: ${detail}`, cause);
}
/** Build the aborted-search diagnostic (caller cancellation, not provider failure). */
function aborted(cause) {
	return new SearchError("SEARCH_ABORTED", "Search aborted by the caller", cause);
}
/** Build the invalid-configuration diagnostic. */
function invalidConfig(detail) {
	return new SearchError("SEARCH_INVALID_CONFIG", `Search endpoint configuration is invalid: ${detail}`);
}
/** Build the oversized-response diagnostic. */
function responseTooLarge(limitBytes) {
	return new SearchError("SEARCH_RESPONSE_TOO_LARGE", `SearXNG response exceeded the configured maximum of ${limitBytes} bytes and was rejected`);
}
/** Build the redirect diagnostic; redirects fail closed for this provider. */
function redirectBlocked(status, location) {
	return new SearchError("SEARCH_REDIRECT_BLOCKED", `SearXNG answered with a redirect (HTTP ${status}) ${location === null ? "without a Location header" : `to "${location}"`}; redirects are not followed`);
}
// src/client.ts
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
/** The `User-Agent` sent with every request. */
const DEFAULT_USER_AGENT = "dsh-local-searxng/0.1.0 (DSH local search provider)";
/** Get the absolute `/search` URL for this endpoint. */
function searchUrl(endpoint) {
	const base = new URL(endpoint);
	if (base.protocol !== "http:" && base.protocol !== "https:") throw invalidConfig(`unsupported protocol "${base.protocol}" in endpoint "${endpoint}"`);
	if (base.username !== "" || base.password !== "") throw invalidConfig("the endpoint must not carry userinfo (username or password)");
	base.pathname = "/search";
	base.search = "";
	base.hash = "";
	return base;
}
/** One search through the local SearXNG JSON API. */
var SearxngClient = class {
	base;
	options;
	fetchImpl;
	constructor(options, fetchImpl = globalThis.fetch) {
		this.base = searchUrl(options.endpoint);
		this.options = options;
		this.fetchImpl = fetchImpl;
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
	async search(query, signal) {
		if (signal?.aborted) throw aborted();
		const params = new URLSearchParams();
		params.set("q", query);
		params.set("format", "json");
		params.set("language", this.options.language);
		params.set("safesearch", String(this.options.safesearch));
		params.set("categories", this.options.categories.join(","));
		params.set("pageno", "1");
		const url = new URL(this.base);
		url.search = params.toString();
		const controller = new AbortController();
		let timedOut = false;
		const forwardAbort = () => {
			controller.abort(signal?.reason);
		};
		signal?.addEventListener("abort", forwardAbort, { once: true });
		const timer = setTimeout(() => {
			timedOut = true;
			controller.abort(new DOMException("Search timed out", "TimeoutError"));
		}, this.options.timeoutMs);
		let response;
		try {
			response = await this.fetchImpl(url, {
				method: "GET",
				redirect: "manual",
				headers: {
					"accept": "application/json",
					"user-agent": this.options.userAgent
				},
				signal: controller.signal
			});
		} catch (error) {
			throw this.translateTransport(error, signal, timedOut, controller);
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener("abort", forwardAbort);
		}
		if (response.status >= 300 && response.status < 400) throw redirectBlocked(response.status, response.headers.get("location"));
		if (response.status < 200 || response.status >= 300) throw httpError(response.status);
		const body = await this.readCappedBody(response);
		try {
			return JSON.parse(body);
		} catch (error) {
			throw invalidJson(error);
		}
	}
	/** Read the response body up to `maxResponseBytes`; beyond that, fail closed. */
	async readCappedBody(response) {
		const declared = response.headers.get("content-length");
		if (declared !== null) {
			const length = Number(declared);
			if (Number.isFinite(length) && length > this.options.maxResponseBytes) {
				await response.body?.cancel().catch(() => {});
				throw responseTooLarge(this.options.maxResponseBytes);
			}
		}
		if (response.body === null) return "";
		const reader = response.body.getReader();
		const encoder = new TextDecoder();
		const chunks = [];
		let total = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			const remaining = this.options.maxResponseBytes - total;
			if (value.byteLength > remaining) {
				await reader.cancel().catch(() => {});
				throw responseTooLarge(this.options.maxResponseBytes);
			}
			chunks.push(value);
			total += value.byteLength;
		}
		await reader.cancel().catch(() => {});
		return encoder.decode(concatBytes(chunks));
	}
	/** Classify a request-phase failure into the taxonomy. */
	translateTransport(error, callerSignal, timedOut, controller) {
		if (timedOut) return searchTimeout(this.options.timeoutMs, error);
		if (callerSignal?.aborted || controller.signal.aborted) return aborted(error);
		return serviceUnreachable(error, error instanceof Error ? error.message : String(error));
	}
};
/** Concatenate collected chunks into one Uint8Array. */
function concatBytes(chunks) {
	let total = 0;
	for (const chunk of chunks) total += chunk.byteLength;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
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
function normalizeSearxngPayload(payload, options = {}) {
	if (typeof payload !== "object" || payload === null || !("results" in payload)) throw invalidResponse("the JSON payload has no `results` field");
	const results = payload.results;
	if (!Array.isArray(results)) throw invalidResponse("the `results` field is not an array");
	const snippetMaxChars = options.snippetMaxChars ?? 500;
	const seen = /* @__PURE__ */ new Set();
	const sources = [];
	for (const item of results) {
		const source = normalizeItem(item, snippetMaxChars);
		if (source === void 0) continue;
		if (seen.has(source.url)) continue;
		seen.add(source.url);
		sources.push(source);
	}
	return options.maxResults === void 0 ? sources : sources.slice(0, options.maxResults);
}
/**
* Normalize one raw SearXNG result item, or return `undefined` when the item
* is unusable (not an object, invalid URL, non-http(s) scheme).
*/
function normalizeItem(item, snippetMaxChars) {
	if (typeof item !== "object" || item === null) return void 0;
	const record = item;
	const url = parseValidUrl(record.url);
	if (url === void 0) return void 0;
	const title = trimString(record.title);
	const content = trimString(record.content);
	const publishedAt = parsePublishedDate(record.publishedDate);
	return {
		url,
		...title !== void 0 ? { title } : {},
		...content !== void 0 ? { snippet: content.length > snippetMaxChars ? content.slice(0, snippetMaxChars) : content } : {},
		...publishedAt !== void 0 ? { publishedAt } : {}
	};
}
/**
* Accept `http:` and `https:` absolute URLs only; anything else is discarded.
* The result is the canonical string form of the parsed URL.
*/
function parseValidUrl(value) {
	if (typeof value !== "string") return void 0;
	const trimmed = value.trim();
	if (trimmed.length === 0) return void 0;
	let parsed;
	try {
		parsed = new URL(trimmed);
	} catch {
		return;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return void 0;
	return parsed.toString();
}
/**
* Normalize a SearXNG `publishedDate` to an ISO-8601 string when it parses
* reliably, otherwise omit it. SearXNG commonly supplies `YYYY-MM-DD` or a
* full timestamp; garbage must never leak through.
*/
function parsePublishedDate(value) {
	if (typeof value !== "string") return void 0;
	const trimmed = value.trim();
	if (trimmed.length === 0) return void 0;
	const time = Date.parse(trimmed);
	if (Number.isNaN(time)) return void 0;
	return new Date(time).toISOString();
}
/** Trim a string field; `undefined` when the field is absent or empty after trimming. */
function trimString(value) {
	if (typeof value !== "string") return void 0;
	const trimmed = value.trim();
	return trimmed.length === 0 ? void 0 : trimmed;
}
// src/provider.ts
/** Stable provider id this provider registers under. */
const LOCAL_SEARXNG_PROVIDER_ID = "local-searxng";
/** Display name shown in the DSH search-provider picker. */
const LOCAL_SEARXNG_TITLE = "Local SearXNG Search";
/** Picker description: what the provider suits and what it costs or cannot do. */
const LOCAL_SEARXNG_DESCRIPTION = { en: "Self-hosted internet search through your local SearXNG instance. No paid search API, no search credentials, no external plugin service." };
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
var LocalSearxngProvider = class {
	id = LOCAL_SEARXNG_PROVIDER_ID;
	title = LOCAL_SEARXNG_TITLE;
	description = LOCAL_SEARXNG_DESCRIPTION;
	resolveConfig;
	fetchImpl;
	now;
	/** Bounded-concurrency gate shared by every search. */
	gate;
	/** Optional in-memory result cache (disabled by default). */
	cache = /* @__PURE__ */ new Map();
	constructor(options) {
		this.resolveConfig = options.resolveConfig;
		this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
		this.now = options.now ?? Date.now;
		this.gate = new Semaphore(this.resolveConfig().maxConcurrency);
	}
	/**
	* Cheap local usability check: a valid configured http(s) endpoint means the
	* provider is available. Must not make network calls — the running-service
	* health check belongs to the health-check script and tests.
	*/
	available() {
		const endpoint = this.resolveConfig().endpoint;
		let parsed;
		try {
			parsed = new URL(endpoint);
		} catch {
			return false;
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
		if (parsed.username !== "" || parsed.password !== "") return false;
		return true;
	}
	/**
	* Run one search. `request.maxResults` is capped locally as a latency/cache
	* optimization; the DSH seam enforces the bound regardless.
	*/
	async search(request, signal) {
		const config = this.resolveConfig();
		const key = cacheKey(config, request);
		if (config.cacheEnabled && !config.cacheBypass) {
			const hit = this.cache.get(key);
			if (hit !== void 0 && this.now() - hit.at < config.cacheTtlMs) return hit.value;
		}
		const result = await this.gate.run(() => this.doSearch(request, signal, config));
		if (config.cacheEnabled && !config.cacheBypass) {
			this.cache.set(key, {
				at: this.now(),
				value: result
			});
			this.evictOverflow(config.cacheMaxEntries);
		}
		return result;
	}
	/** One uncached, gated search execution. */
	async doSearch(request, signal, config) {
		if (signal?.aborted) throw aborted();
		return {
			sources: normalizeSearxngPayload(await new SearxngClient({
				endpoint: config.endpoint,
				timeoutMs: config.timeoutMs,
				language: config.language,
				safesearch: isSafesearch(config.safesearch) ? config.safesearch : 1,
				categories: config.categories,
				maxResponseBytes: config.maxResponseBytes,
				userAgent: DEFAULT_USER_AGENT
			}, this.fetchImpl).search(request.query, signal), { maxResults: request.maxResults }),
			truncated: false
		};
	}
	/** Evict the oldest entries past the entry cap. */
	evictOverflow(maxEntries) {
		while (this.cache.size > maxEntries) {
			let oldestKey;
			let oldestAt = 1e400;
			for (const [key, entry] of this.cache) if (entry.at < oldestAt) {
				oldestAt = entry.at;
				oldestKey = key;
			}
			if (oldestKey === void 0) break;
			this.cache.delete(oldestKey);
		}
	}
};
/**
* A tiny bounded semaphore limiting concurrent critical sections. At most
* `limit` tasks run at once; waiters run FIFO.
*/
var Semaphore = class {
	limit;
	active = 0;
	queue = [];
	constructor(limit) {
		this.limit = limit;
		if (!(limit >= 1)) throw invalidConfig(`maxConcurrency must be at least 1, got ${limit}`);
	}
	async run(task) {
		await this.acquire();
		try {
			return await task();
		} finally {
			this.release();
		}
	}
	acquire() {
		if (this.active < this.limit) {
			this.active++;
			return Promise.resolve();
		}
		return new Promise((resolve) => {
			this.queue.push(resolve);
		});
	}
	release() {
		const next = this.queue.shift();
		if (next !== void 0) next();
		else this.active--;
	}
};
/** Deterministic cache key: normalized query + search settings + request bound. */
function cacheKey(config, request) {
	const query = request.query.trim().replace(/\s+/g, " ");
	return [
		config.endpoint,
		config.language,
		config.safesearch,
		config.categories.join(","),
		request.maxResults ?? "",
		query
	].join("|");
}
// src/index.ts
/** Cordis plugin name used by loader diagnostics. */
const name = "dsh-local-searxng";
/** The web seam this provider registers into. */
const inject = ["web"];
/** Register the provider when the plugin activates. */
function apply(ctx, config) {
	const provider = new LocalSearxngProvider({ resolveConfig: () => resolveConfig({
		endpoint: config.endpoint.get(),
		timeoutMs: config.timeoutMs.get(),
		language: config.language.get(),
		safesearch: config.safesearch.get(),
		categories: config.categories.get(),
		maxResults: config.maxResults.get(),
		maxResponseBytes: config.maxResponseBytes.get(),
		maxConcurrency: config.maxConcurrency.get(),
		cacheEnabled: config.cacheEnabled.get(),
		cacheTtlMs: config.cacheTtlMs.get(),
		cacheMaxEntries: config.cacheMaxEntries.get(),
		cacheBypass: config.cacheBypass.get()
	}) });
	const dispose = ctx.web.registerSearchProvider({
		id: provider.id,
		title: provider.title,
		description: provider.description,
		available: () => provider.available(),
		search: (request, signal) => provider.search(request, signal)
	});
	ctx.effect(() => dispose, "dsh-local-searxng: unregister provider");
	ctx.logger.info("[dsh-local-searxng] registered search provider \"%s\" (\"%s\") with endpoint %s; available=%s", provider.id, provider.title, resolveConfigSnapshot(config).endpoint, provider.available());
}
/** Small helper for the startup log: the endpoint without other fields. */
function resolveConfigSnapshot(config) {
	return { endpoint: config.endpoint.get() ?? "http://127.0.0.1:17420" };
}
export { Config, apply, inject, name };

//# sourceMappingURL=index.js.map