import asyncio
import hashlib
import hmac
import ipaddress
import json
import logging
import math
import os
import re
import socket
import time
import uuid
from collections import Counter
from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse, urlunparse

import fitz  # PyMuPDF
import httpx
import pymupdf4llm
import redis.asyncio as aioredis
import trafilatura
from bs4 import BeautifulSoup
from curl_cffi.requests import AsyncSession as CurlAsyncSession
from fastmcp import Context, FastMCP

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("web-researcher")

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
SEARXNG_URL = os.getenv("SEARXNG_URL", "http://searxng:8080").rstrip("/")
CRAWL4AI_URL = os.getenv("CRAWL4AI_URL", "http://crawl4ai:11235").rstrip("/")
CRAWL4AI_API_TOKEN = os.getenv("CRAWL4AI_API_TOKEN", "")
VALKEY_URL = os.getenv("VALKEY_URL", os.getenv("REDIS_URL", "redis://valkey:6379/0"))
MCP_TRANSPORT = os.getenv("MCP_TRANSPORT", "http").lower()
MCP_HOST = os.getenv("MCP_HOST", "0.0.0.0")
MCP_PORT = int(os.getenv("MCP_PORT", "8000"))
PROXY_URL = os.getenv("PROXY_URL") or None
MCP_AUTH_TOKEN = os.getenv("MCP_AUTH_TOKEN") or None

SEARCH_CACHE_TTL = 900        # 15 minutes
FETCH_CACHE_TTL = 3600        # 1 hour
DOMAIN_COOLDOWN_SECONDS = 1.5
CRAWL4AI_CONCURRENCY = 4
MAX_REDIRECTS = 5
MAX_RESPONSE_BYTES = 20 * 1024 * 1024  # 20 MB
TRACKING_PARAMS = {"fbclid", "ref", "gclid", "mc_cid", "mc_eid"}

# ---------------------------------------------------------------------------
# Global runtime state
# ---------------------------------------------------------------------------
_valkey_client: aioredis.Redis | None = None
_http_client: httpx.AsyncClient | None = None
_crawl4ai_semaphore = asyncio.Semaphore(CRAWL4AI_CONCURRENCY)
_inflight_fetches: dict[str, asyncio.Future] = {}
_inflight_lock = asyncio.Lock()
_domain_locks: dict[str, asyncio.Lock] = {}
_domain_last_seen: dict[str, float] = {}


class TypedFetchError(Exception):
    """Error carrying a machine-readable typed error code."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


# ---------------------------------------------------------------------------
# SSRF Protection
# ---------------------------------------------------------------------------
def _is_public_ip(ip_str: str) -> bool:
    """Return True only if ip_str is a globally routable public IP address."""
    try:
        ip_obj = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    if (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_reserved
        or ip_obj.is_multicast
        or ip_obj.is_unspecified
        or not ip_obj.is_global
    ):
        return False
    return True


def assert_public_url(url: str) -> str:
    """Validate that a URL uses http/https and resolves only to public IPv4/IPv6 addresses.

    Raises TypedFetchError('blocked_private_ip', ...) on any SSRF violation.
    """
    if not isinstance(url, str) or not url.strip():
        raise TypedFetchError("blocked_private_ip", "URL must be a non-empty string.")

    parsed = urlparse(url.strip())
    if parsed.scheme.lower() not in ("http", "https"):
        raise TypedFetchError(
            "blocked_private_ip",
            f"Blocked URL scheme '{parsed.scheme}': only http and https are allowed.",
        )

    hostname = parsed.hostname
    if not hostname:
        raise TypedFetchError("blocked_private_ip", "URL is missing a valid hostname.")

    # Direct IP literal check
    try:
        ipaddress.ip_address(hostname)
        if not _is_public_ip(hostname):
            raise TypedFetchError(
                "blocked_private_ip", f"Blocked non-public IP address: {hostname}"
            )
        return url.strip()
    except ValueError:
        pass

    # DNS resolution check (IPv4 + IPv6)
    try:
        addr_info = socket.getaddrinfo(hostname, None)
    except socket.gaierror as exc:
        raise TypedFetchError(
            "blocked_private_ip", f"Failed to resolve hostname '{hostname}': {exc}"
        ) from exc

    if not addr_info:
        raise TypedFetchError(
            "blocked_private_ip", f"No DNS records found for hostname '{hostname}'."
        )

    for entry in addr_info:
        ip_str = entry[4][0]
        if not _is_public_ip(ip_str):
            raise TypedFetchError(
                "blocked_private_ip",
                f"Blocked hostname '{hostname}' resolving to non-public IP '{ip_str}'.",
            )

    return url.strip()


async def async_assert_public_url(url: str) -> str:
    """Async wrapper for assert_public_url that offloads blocking DNS resolution."""
    return await asyncio.to_thread(assert_public_url, url)


# ---------------------------------------------------------------------------
# Helpers: URL Canonicalization, Valkey Cache, Cooldowns, BM25
# ---------------------------------------------------------------------------
def _canonicalize_url(url: str) -> str:
    parsed = urlparse(url.strip())
    filtered_qs = [
        (k, v)
        for k, v in parse_qsl(parsed.query, keep_blank_values=True)
        if not k.lower().startswith("utm_") and k.lower() not in TRACKING_PARAMS
    ]
    path = parsed.path.rstrip("/") or "/"
    return urlunparse(
        (
            parsed.scheme.lower(),
            parsed.netloc.lower(),
            path,
            "",
            urlencode(filtered_qs),
            "",
        )
    )


def _make_cache_key(prefix: str, *parts: Any) -> str:
    raw = json.dumps(parts, sort_keys=True, default=str)
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    return f"web_researcher:{prefix}:{digest}"


async def _get_valkey() -> aioredis.Redis | None:
    global _valkey_client
    if _valkey_client is None:
        try:
            _valkey_client = aioredis.from_url(VALKEY_URL, decode_responses=True)
        except Exception as exc:
            logger.warning("Failed to initialize Valkey client: %s", exc)
            return None
    return _valkey_client


async def _cache_get(key: str) -> Any | None:
    client = await _get_valkey()
    if client is None:
        return None
    try:
        data = await client.get(key)
        return json.loads(data) if data is not None else None
    except Exception as exc:
        logger.debug("Valkey GET failed for %s: %s", key, exc)
        return None


async def _cache_set(key: str, value: Any, ttl: int) -> None:
    client = await _get_valkey()
    if client is None:
        return
    try:
        await client.set(key, json.dumps(value), ex=ttl)
    except Exception as exc:
        logger.debug("Valkey SET failed for %s: %s", key, exc)


async def _enforce_domain_cooldown(url: str) -> None:
    """Enforce a polite 1.5s per-domain cooldown atomically per domain."""
    domain = (urlparse(url).hostname or "").lower()
    if not domain:
        return
    lock = _domain_locks.setdefault(domain, asyncio.Lock())
    async with lock:
        client = await _get_valkey()
        if client is None:
            now = time.monotonic()
            last = _domain_last_seen.get(domain)
            if last is not None and (now - last) < DOMAIN_COOLDOWN_SECONDS:
                await asyncio.sleep(DOMAIN_COOLDOWN_SECONDS - (now - last))
            _domain_last_seen[domain] = time.monotonic()
            return

        key = f"web_researcher:cooldown:{domain}"
        cooldown_ms = max(1, int(DOMAIN_COOLDOWN_SECONDS * 1000))
        try:
            for _ in range(10):
                acquired = await client.set(key, "1", nx=True, px=cooldown_ms)
                if acquired:
                    _domain_last_seen[domain] = time.monotonic()
                    return
                pttl = await client.pttl(key)
                if isinstance(pttl, (int, float)) and pttl > 0:
                    wait_sec = min(pttl / 1000.0, DOMAIN_COOLDOWN_SECONDS)
                elif pttl == -2:
                    await asyncio.sleep(0.01)
                    continue
                else:
                    wait_sec = DOMAIN_COOLDOWN_SECONDS
                await asyncio.sleep(wait_sec)
        except Exception as exc:
            logger.debug("Domain cooldown check failed for %s: %s", domain, exc)


async def _get_http_client() -> httpx.AsyncClient:
    global _http_client
    if _http_client is None or _http_client.is_closed:
        _http_client = httpx.AsyncClient(
            timeout=httpx.Timeout(60.0, connect=15.0),
            proxy=PROXY_URL,
            follow_redirects=True,
        )
    return _http_client


def _rank_sections_bm25(markdown: str, query_focus: str) -> str:
    """Score Markdown sections with BM25 against query_focus and return top sections first."""
    sections = [s.strip() for s in re.split(r"\n(?=#{1,6}\s)", markdown) if s.strip()]
    if len(sections) <= 1:
        sections = [s.strip() for s in markdown.split("\n\n") if s.strip()]
    if len(sections) <= 1:
        return markdown

    query_terms = re.findall(r"\w+", query_focus.lower())
    if not query_terms:
        return markdown

    tokenized = [re.findall(r"\w+", sec.lower()) for sec in sections]
    N = len(tokenized)
    avgdl = sum(len(doc) for doc in tokenized) / max(N, 1)
    k1 = 1.5
    b = 0.75

    df: Counter[str] = Counter()
    for doc in tokenized:
        for term in set(doc):
            df[term] += 1

    scored: list[tuple[float, int, str]] = []
    for idx, (sec, doc) in enumerate(zip(sections, tokenized)):
        tf = Counter(doc)
        doc_len = len(doc)
        score = 0.0
        for term in query_terms:
            if term not in tf:
                continue
            idf = math.log((N - df[term] + 0.5) / (df[term] + 0.5) + 1.0)
            freq = tf[term]
            denom = freq + k1 * (1 - b + b * (doc_len / max(avgdl, 1.0)))
            score += idf * (freq * (k1 + 1)) / max(denom, 1e-9)
        scored.append((score, idx, sec))

    scored.sort(key=lambda x: (-x[0], x[1]))
    return "\n\n".join(item[2] for item in scored)


# ---------------------------------------------------------------------------
# HTML Cleaning & Error Detection
# ---------------------------------------------------------------------------
def _strip_hidden_dom_nodes(html: str) -> str:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup.find_all(attrs={"aria-hidden": "true"}):
        tag.decompose()
    for tag in soup.find_all(style=True):
        if tag.attrs is None:
            continue
        style = (tag.get("style") or "").lower().replace(" ", "")
        if "display:none" in style or "visibility:hidden" in style or "opacity:0" in style:
            tag.decompose()
    return str(soup)


def _detect_challenge_or_paywall(status_code: int, text_lower: str) -> str | None:
    if status_code in (403, 429, 503):
        if any(
            marker in text_lower
            for marker in (
                "cf-browser-verification",
                "checking your browser",
                "cloudflare",
                "captcha",
                "access denied",
                "bot detection",
            )
        ):
            return "bot_challenge"
    if status_code == 402 or any(
        marker in text_lower
        for marker in ("subscribe to read", "subscription required", "paywall")
    ):
        return "paywall"
    return None


def _needs_js_fallback(markdown: str) -> bool:
    stripped = (markdown or "").strip()
    if len(stripped) < 300:
        return True
    lower = stripped.lower()
    return any(
        phrase in lower
        for phrase in (
            "enable javascript",
            "please turn on javascript",
            "javascript is required",
            "requires javascript",
        )
    )


# ---------------------------------------------------------------------------
# Three-Tier Fetch Pipeline + Singleflight
# ---------------------------------------------------------------------------
async def _tier1_curl_fetch(url: str) -> tuple[str, bytes, str, int]:
    """Fetch URL with curl_cffi, validating every redirect hop against SSRF."""
    current_url = url
    proxies = {"http": PROXY_URL, "https": PROXY_URL} if PROXY_URL else None

    async with CurlAsyncSession(impersonate="chrome", proxies=proxies, timeout=30) as session:
        for _ in range(MAX_REDIRECTS + 1):
            await async_assert_public_url(current_url)
            await _enforce_domain_cooldown(current_url)
            resp = await session.get(current_url, allow_redirects=False)
            if resp.status_code in (301, 302, 303, 307, 308):
                location = resp.headers.get("location")
                if location:
                    current_url = urljoin(current_url, location)
                    await async_assert_public_url(current_url)
                    continue
            content_type = (resp.headers.get("content-type") or "").lower()
            raw = resp.content
            if len(raw) > MAX_RESPONSE_BYTES:
                raise TypedFetchError(
                    "too_large",
                    f"Response exceeded {MAX_RESPONSE_BYTES} bytes at {current_url}",
                )
            return current_url, raw, content_type, resp.status_code

    raise TypedFetchError("timeout", f"Too many redirects fetching {url}")


async def _tier2_crawl4ai_fetch(url: str) -> dict[str, Any]:
    """Fallback fetch via Crawl4AI /crawl protected by Semaphore(4)."""
    await async_assert_public_url(url)
    await _enforce_domain_cooldown(url)

    async with _crawl4ai_semaphore:
        client = await _get_http_client()
        headers: dict[str, str] = {"Content-Type": "application/json"}
        if CRAWL4AI_API_TOKEN:
            headers["Authorization"] = f"Bearer {CRAWL4AI_API_TOKEN}"

        body: dict[str, Any] = {"urls": [url], "priority": 10}
        try:
            resp = await client.post(f"{CRAWL4AI_URL}/crawl", headers=headers, json=body)
            resp.raise_for_status()
            data = resp.json()
        except httpx.TimeoutException as exc:
            raise TypedFetchError("timeout", f"Crawl4AI timed out for {url}: {exc}") from exc
        except httpx.HTTPStatusError as exc:
            raise TypedFetchError(
                "bot_challenge",
                f"Crawl4AI HTTP {exc.response.status_code} for {url}",
            ) from exc
        except httpx.RequestError as exc:
            raise TypedFetchError("timeout", f"Crawl4AI request error for {url}: {exc}") from exc

    results = data.get("results") or []
    if not results:
        raise TypedFetchError("timeout", f"Crawl4AI returned no results for {url}")

    page_data = results[0]
    if not page_data.get("success", True):
        err_msg = page_data.get("error_message", "unknown error")
        raise TypedFetchError("bot_challenge", f"Crawl4AI failed for {url}: {err_msg}")

    markdown = page_data.get("markdown") or page_data.get("cleaned_html") or ""
    if isinstance(markdown, dict):
        markdown = markdown.get("fit_markdown") or markdown.get("raw_markdown") or ""

    links_data: list[dict[str, Any]] = []
    raw_links = page_data.get("links") or {}
    if isinstance(raw_links, dict):
        for group in ("internal", "external"):
            for link in raw_links.get(group, []):
                if isinstance(link, dict) and link.get("href"):
                    links_data.append(
                        {
                            "href": link["href"],
                            "text": (link.get("text") or "").strip(),
                            "type": group,
                        }
                    )
    elif isinstance(raw_links, list):
        links_data = raw_links

    return {
        "url": page_data.get("url", url),
        "title": (page_data.get("metadata") or {}).get("title", ""),
        "markdown": markdown,
        "links": links_data[:100],
    }


async def _fetch_full_document(url: str) -> dict[str, Any]:
    """Execute the 3-tier fetch pipeline (PDF -> Tier 1 curl_cffi+trafilatura -> Tier 2 Crawl4AI)."""
    safe_url = await async_assert_public_url(url)
    cache_key = _make_cache_key("fetch_v2", _canonicalize_url(safe_url))
    cached = await _cache_get(cache_key)
    if cached is not None:
        cached["_from_cache"] = True
        return cached

    # Singleflight coalescing
    async with _inflight_lock:
        existing_future = _inflight_fetches.get(cache_key)
        if existing_future is None:
            loop = asyncio.get_running_loop()
            existing_future = loop.create_future()
            existing_future.add_done_callback(
                lambda f: f.exception() if not f.cancelled() else None
            )
            _inflight_fetches[cache_key] = existing_future
            is_owner = True
        else:
            is_owner = False

    if not is_owner:
        return await existing_future

    try:
        doc: dict[str, Any]
        try:
            final_url, raw_bytes, content_type, status_code = await _tier1_curl_fetch(safe_url)
        except TypedFetchError:
            raise
        except TimeoutError as exc:
            raise TypedFetchError("timeout", f"Timed out fetching {safe_url}: {exc}") from exc
        except Exception as exc:
            logger.debug("Tier 1 failed for %s (%s); falling back to Crawl4AI", safe_url, exc)
            doc = await _tier2_crawl4ai_fetch(safe_url)
            if doc.get("markdown", "").strip():
                await _cache_set(cache_key, doc, FETCH_CACHE_TTL)
            doc["_from_cache"] = False
            existing_future.set_result(doc)
            return doc

        # PDF handling
        if "application/pdf" in content_type or urlparse(final_url).path.lower().endswith(".pdf"):
            def _extract_pdf() -> str:
                with fitz.open(stream=raw_bytes, filetype="pdf") as pdf_doc:
                    return pymupdf4llm.to_markdown(pdf_doc)

            md_text = await asyncio.to_thread(_extract_pdf)
            doc = {
                "url": final_url,
                "title": urlparse(final_url).path.split("/")[-1] or "PDF Document",
                "markdown": md_text,
                "links": [],
            }
            await _cache_set(cache_key, doc, FETCH_CACHE_TTL)
            doc["_from_cache"] = False
            existing_future.set_result(doc)
            return doc

        # Reject unsupported binary types
        if content_type and not any(
            t in content_type for t in ("text/", "application/xhtml", "application/json", "xml")
        ):
            raise TypedFetchError(
                "unsupported_binary",
                f"Unsupported binary Content-Type '{content_type}' at {final_url}",
            )

        html_text = raw_bytes.decode("utf-8", errors="replace")
        err_code = _detect_challenge_or_paywall(status_code, html_text.lower())
        if err_code == "paywall":
            raise TypedFetchError("paywall", f"Paywall detected at {final_url}")

        def _parse_html() -> tuple[str, str, list[dict[str, str]]]:
            cleaned_html = _strip_hidden_dom_nodes(html_text)
            md = trafilatura.extract(cleaned_html, output_format="markdown", include_links=True) or ""
            soup = BeautifulSoup(cleaned_html, "html.parser")
            page_title = soup.title.string.strip() if soup.title and soup.title.string else ""
            page_links = [
                {"href": urljoin(final_url, a["href"]), "text": a.get_text(strip=True)}
                for a in soup.find_all("a", href=True)[:100]
            ]
            return md, page_title, page_links

        extracted_md, title, links = await asyncio.to_thread(_parse_html)

        if err_code == "bot_challenge" or _needs_js_fallback(extracted_md):
            doc = await _tier2_crawl4ai_fetch(final_url)
        else:
            doc = {
                "url": final_url,
                "title": title,
                "markdown": extracted_md,
                "links": links,
            }

        if doc.get("markdown", "").strip():
            await _cache_set(cache_key, doc, FETCH_CACHE_TTL)
        doc["_from_cache"] = False
        existing_future.set_result(doc)
        return doc
    except Exception as exc:
        if not existing_future.done():
            existing_future.set_exception(exc)
        raise
    finally:
        async with _inflight_lock:
            _inflight_fetches.pop(cache_key, None)


# ---------------------------------------------------------------------------
# Lifespan
# ---------------------------------------------------------------------------
@asynccontextmanager
async def _lifespan(_server: FastMCP):
    try:
        yield
    finally:
        if _http_client is not None and not _http_client.is_closed:
            await _http_client.aclose()
        if _valkey_client is not None:
            await _valkey_client.aclose()


mcp = FastMCP("web-researcher", lifespan=_lifespan)


@mcp.custom_route("/health", methods=["GET"])
async def health_check(_request):
    from starlette.responses import JSONResponse

    return JSONResponse({"status": "ok"})


# ---------------------------------------------------------------------------
# Tool 1: web_search
# ---------------------------------------------------------------------------
@mcp.tool()
async def web_search(
    query: str,
    num_results: int = 20,
    category: str = "general",
    time_range: str | None = None,
    max_per_domain: int = 2,
) -> dict[str, Any]:
    """Search the web via SearXNG JSON API with canonical deduplication, per-domain cap, and 15-min Valkey cache."""
    if not query or not query.strip():
        raise ValueError("query must be a non-empty string.")
    num_results = max(1, min(num_results, 100))
    max_per_domain = max(1, max_per_domain)

    cache_key = _make_cache_key(
        "search_v2", query.strip(), num_results, category, time_range, max_per_domain
    )
    cached = await _cache_get(cache_key)
    if cached is not None:
        cached["cached"] = True
        return cached

    client = await _get_http_client()
    seen_urls: set[str] = set()
    domain_counts: Counter[str] = Counter()
    collected: list[dict[str, Any]] = []
    max_pages = 5
    partial_error: str | None = None

    for pageno in range(1, max_pages + 1):
        params: dict[str, Any] = {
            "q": query.strip(),
            "format": "json",
            "categories": category,
            "pageno": pageno,
        }
        if time_range in {"day", "week", "month", "year"}:
            params["time_range"] = time_range

        try:
            resp = await client.get(f"{SEARXNG_URL}/search", params=params)
            resp.raise_for_status()
            payload = resp.json()
        except httpx.TimeoutException as exc:
            msg = f"SearXNG timed out: {exc}"
            if collected:
                logger.warning("SearXNG timed out on page %d for '%s'; returning %d partial results", pageno, query.strip(), len(collected))
                partial_error = msg
                break
            return {"error": "timeout", "message": msg, "query": query.strip(), "results": []}
        except httpx.HTTPStatusError as exc:
            msg = f"SearXNG HTTP {exc.response.status_code}"
            if collected:
                logger.warning("SearXNG HTTP %s on page %d for '%s'; returning %d partial results", exc.response.status_code, pageno, query.strip(), len(collected))
                partial_error = msg
                break
            return {"error": "search_backend_error", "message": msg, "query": query.strip(), "results": []}
        except httpx.RequestError as exc:
            msg = f"SearXNG request error: {exc}"
            if collected:
                logger.warning("SearXNG request error on page %d for '%s': %s; returning %d partial results", pageno, query.strip(), exc, len(collected))
                partial_error = msg
                break
            return {"error": "search_backend_error", "message": msg, "query": query.strip(), "results": []}
        except json.JSONDecodeError as exc:
            msg = f"SearXNG returned invalid JSON: {exc}"
            if collected:
                logger.warning("SearXNG invalid JSON on page %d for '%s': %s; returning %d partial results", pageno, query.strip(), exc, len(collected))
                partial_error = msg
                break
            return {"error": "search_backend_error", "message": msg, "query": query.strip(), "results": []}

        unresponsive = payload.get("unresponsive_engines")
        if unresponsive:
            logger.warning("SearXNG unresponsive_engines for '%s': %s", query.strip(), unresponsive)

        page_results = payload.get("results", [])
        if not page_results:
            break

        added_this_page = 0
        for item in page_results:
            raw_url = item.get("url")
            if not raw_url:
                continue
            canon = _canonicalize_url(raw_url)
            if canon in seen_urls:
                continue
            domain = (urlparse(canon).hostname or "").lower()
            if domain_counts[domain] >= max_per_domain:
                continue

            seen_urls.add(canon)
            domain_counts[domain] += 1
            collected.append(
                {
                    "title": item.get("title", ""),
                    "url": raw_url,
                    "content": item.get("content", ""),
                    "engine": item.get("engine", ""),
                    "engines": item.get("engines", []),
                    "score": item.get("score", 0.0),
                    "publishedDate": item.get("publishedDate"),
                }
            )
            added_this_page += 1
            if len(collected) >= num_results:
                break

        if len(collected) >= num_results or added_this_page == 0:
            break

    result: dict[str, Any] = {
        "query": query.strip(),
        "category": category,
        "time_range": time_range,
        "total_results": len(collected),
        "results": collected,
        "cached": False,
    }
    if partial_error:
        result["warning"] = partial_error
    else:
        await _cache_set(cache_key, result, SEARCH_CACHE_TTL)
    return result


# ---------------------------------------------------------------------------
# Tool 2: fetch_page
# ---------------------------------------------------------------------------
@mcp.tool()
async def fetch_page(
    url: str,
    max_chars: int = 18000,
    offset: int = 0,
    include_links: bool = True,
    query_focus: str | None = None,
) -> dict[str, Any]:
    """Fetch a public URL via the 3-tier pipeline with BM25 query_focus, pagination, and untrusted_content marker."""
    max_chars = max(500, min(max_chars, 100000))
    offset = max(0, offset)

    try:
        doc = await _fetch_full_document(url)
    except TypedFetchError as exc:
        return {"error": exc.code, "message": exc.message, "url": url}
    except Exception as exc:
        logger.exception("Unexpected error fetching %s", url)
        return {"error": "fetch_error", "message": str(exc), "url": url}

    full_text: str = doc["markdown"]
    if query_focus and query_focus.strip():
        full_text = _rank_sections_bm25(full_text, query_focus.strip())

    total_chars = len(full_text)
    sliced = full_text[offset : offset + max_chars]
    end_pos = offset + len(sliced)
    has_more = end_pos < total_chars

    response: dict[str, Any] = {
        "url": doc["url"],
        "title": doc["title"],
        "content": sliced,
        "untrusted_content": True,
        "offset": offset,
        "total_chars": total_chars,
        "has_more": has_more,
        "next_offset": end_pos if has_more else None,
        "cached": doc.get("_from_cache", False),
    }
    if include_links and offset == 0:
        response["links"] = doc["links"]
    return response


# ---------------------------------------------------------------------------
# Tool 3: fetch_pages_batch
# ---------------------------------------------------------------------------
@mcp.tool()
async def fetch_pages_batch(
    urls: list[str],
    max_chars: int = 12000,
    query_focus: str | None = None,
    ctx: Context = None,
) -> dict[str, Any]:
    """Concurrently fetch multiple public URLs, reporting progress via MCP Context."""
    if not urls:
        return {"total": 0, "results": []}

    capped_urls = urls[:20]
    total = len(capped_urls)
    completed = 0
    lock = asyncio.Lock()

    async def _fetch_one(target_url: str) -> dict[str, Any]:
        nonlocal completed
        res = await fetch_page(
            url=target_url,
            max_chars=max_chars,
            offset=0,
            include_links=False,
            query_focus=query_focus,
        )
        async with lock:
            completed += 1
            if ctx is not None:
                await ctx.report_progress(completed, total)
        return res

    results = await asyncio.gather(*[_fetch_one(u) for u in capped_urls])
    return {"total": total, "results": results}


# ---------------------------------------------------------------------------
# Tool 4: navigate_page (proxied through Crawl4AI /crawl)
# ---------------------------------------------------------------------------
def _build_crawl4ai_js(actions: list[dict[str, Any]]) -> str:
    snippets: list[str] = []
    for action in actions:
        if not isinstance(action, dict):
            raise ValueError("Each action must be an object.")
        act_type = (action.get("type") or "").lower()
        if act_type == "click":
            if not action.get("selector"):
                raise ValueError("Action 'click' requires a 'selector' field.")
            sel = json.dumps(action["selector"])
            snippets.append(f"document.querySelector({sel})?.click();")
        elif act_type == "fill":
            if not action.get("selector"):
                raise ValueError("Action 'fill' requires a 'selector' field.")
            sel = json.dumps(action["selector"])
            val = json.dumps(str(action.get("value", "")))
            snippets.append(
                f"(() => {{ const el = document.querySelector({sel}); "
                f"if (el) {{ el.value = {val}; el.dispatchEvent(new Event('input', {{bubbles: true}})); }} }})();"
            )
        elif act_type == "scroll":
            direction = (action.get("direction") or "down").lower()
            if direction not in ("down", "up"):
                raise ValueError(f"Invalid scroll direction '{direction}': must be 'down' or 'up'.")
            raw_amt = action.get("amount", action.get("pixels", action.get("value", 500)))
            amount = int(raw_amt)
            dy = amount if direction == "down" else -amount
            snippets.append(f"window.scrollBy(0, {dy});")
        elif act_type == "wait":
            ms = max(0, min(int(action.get("ms", action.get("seconds", 1) * 1000)), 30000))
            snippets.append(f"await new Promise(r => setTimeout(r, {ms}));")
        elif act_type == "wait_for_selector":
            if not action.get("selector"):
                raise ValueError("Action 'wait_for_selector' requires a 'selector' field.")
            sel = json.dumps(action["selector"])
            snippets.append(
                f"await new Promise(r => {{ const i = setInterval(() => {{ "
                f"if (document.querySelector({sel})) {{ clearInterval(i); r(); }} }}, 100); "
                f"setTimeout(() => {{ clearInterval(i); r(); }}, 10000); }});"
            )
        elif act_type == "extract_links":
            pass
        else:
            raise ValueError(f"Unsupported action type: '{act_type}'")
    return "(async () => {\n" + "\n".join(snippets) + "\n})();"


@mcp.tool()
async def navigate_page(
    url: str,
    actions: list[dict[str, Any]] | None = None,
    session_id: str | None = None,
    max_chars: int = 15000,
) -> dict[str, Any]:
    """Proxy interactive page actions through Crawl4AI /crawl (js_code + session_id) without local Playwright."""
    try:
        safe_url = await async_assert_public_url(url)
    except TypedFetchError as exc:
        return {"error": exc.code, "message": exc.message, "url": url}

    max_chars = max(500, min(max_chars, 100000))
    sid = session_id or str(uuid.uuid4())
    action_list = actions or []
    try:
        js_code = _build_crawl4ai_js(action_list) if action_list else None
    except (ValueError, TypeError) as exc:
        return {"error": "invalid_action", "message": str(exc), "url": safe_url}
    wants_links = any(isinstance(a, dict) and (a.get("type") or "").lower() == "extract_links" for a in action_list)

    await _enforce_domain_cooldown(safe_url)
    async with _crawl4ai_semaphore:
        client = await _get_http_client()
        headers: dict[str, str] = {"Content-Type": "application/json"}
        if CRAWL4AI_API_TOKEN:
            headers["Authorization"] = f"Bearer {CRAWL4AI_API_TOKEN}"

        body: dict[str, Any] = {
            "urls": [safe_url],
            "session_id": sid,
            "priority": 10,
        }
        if js_code:
            body["js_code"] = js_code

        try:
            resp = await client.post(f"{CRAWL4AI_URL}/crawl", headers=headers, json=body)
            resp.raise_for_status()
            data = resp.json()
        except httpx.TimeoutException as exc:
            return {"error": "timeout", "message": f"Crawl4AI timed out: {exc}", "url": safe_url}
        except httpx.HTTPStatusError as exc:
            return {"error": "bot_challenge", "message": f"Crawl4AI HTTP {exc.response.status_code}", "url": safe_url}
        except httpx.RequestError as exc:
            return {"error": "timeout", "message": f"Crawl4AI request error: {exc}", "url": safe_url}
        except json.JSONDecodeError as exc:
            return {"error": "crawl4ai_error", "message": f"Crawl4AI returned invalid JSON: {exc}", "url": safe_url}

    results = data.get("results") or []
    if not results:
        return {"error": "timeout", "message": f"Crawl4AI returned no results for {safe_url}", "url": safe_url}

    page_data = results[0]
    if not page_data.get("success", True):
        err_msg = page_data.get("error_message", "unknown error")
        return {"error": "bot_challenge", "message": f"Crawl4AI failed for {safe_url}: {err_msg}", "url": safe_url}
    markdown = page_data.get("markdown") or page_data.get("cleaned_html") or ""
    if isinstance(markdown, dict):
        markdown = markdown.get("fit_markdown") or markdown.get("raw_markdown") or ""

    result: dict[str, Any] = {
        "session_id": sid,
        "url": page_data.get("url", safe_url),
        "title": (page_data.get("metadata") or {}).get("title", ""),
        "content": markdown[:max_chars],
        "untrusted_content": True,
        "total_chars": len(markdown),
        "truncated": len(markdown) > max_chars,
    }
    if wants_links:
        result["links"] = page_data.get("links") or []
    return result


# ---------------------------------------------------------------------------
# Tool 5: deep_research
# ---------------------------------------------------------------------------
@mcp.tool()
async def deep_research(
    topic: str,
    sub_queries: list[str] | None = None,
    results_per_query: int = 20,
    max_pages_to_read: int = 8,
    ctx: Context = None,
) -> dict[str, Any]:
    """Run parallel web_search calls, rank URLs by cross-engine/query frequency, and concurrently fetch top pages."""
    if not topic or not topic.strip():
        raise ValueError("topic must be a non-empty string.")

    queries = [q.strip() for q in (sub_queries or []) if q and q.strip()][:10]
    max_pages_to_read = max(1, min(max_pages_to_read, 20))
    if not queries:
        t = topic.strip()
        queries = [
            t,
            f"{t} overview",
            f"{t} technical details",
            f"{t} latest developments",
        ]

    if ctx is not None:
        await ctx.report_progress(0, 2)

    search_tasks = [web_search(query=q, num_results=results_per_query) for q in queries]
    search_responses = await asyncio.gather(*search_tasks, return_exceptions=True)

    if ctx is not None:
        await ctx.report_progress(1, 2)

    url_stats: dict[str, dict[str, Any]] = {}
    search_errors: list[dict[str, Any]] = []
    for q, resp in zip(queries, search_responses):
        if isinstance(resp, Exception):
            logger.warning("deep_research search failed for '%s': %s", q, resp)
            search_errors.append({"query": q, "error": "exception", "message": str(resp)})
            continue
        if not isinstance(resp, dict):
            logger.warning("deep_research search failed for '%s': %s", q, resp)
            search_errors.append({"query": q, "error": "invalid_response", "message": str(resp)})
            continue
        if resp.get("error"):
            logger.warning("deep_research search error for '%s': %s", q, resp.get("error"))
            search_errors.append(
                {
                    "query": q,
                    "error": resp["error"],
                    "message": resp.get("message", ""),
                }
            )
            continue
        if resp.get("warning"):
            search_errors.append(
                {
                    "query": q,
                    "error": "partial_results",
                    "message": resp["warning"],
                }
            )
        for rank_idx, item in enumerate(resp.get("results") or []):
            if not isinstance(item, dict):
                continue
            raw_url = item.get("url")
            if not raw_url:
                continue
            canon = _canonicalize_url(raw_url)
            entry = url_stats.setdefault(
                canon,
                {
                    "url": raw_url,
                    "title": item.get("title", ""),
                    "snippets": [],
                    "queries": set(),
                    "engines": set(),
                    "rank_score": 0.0,
                },
            )
            entry["queries"].add(q)
            for eng in item.get("engines") or ([item["engine"]] if item.get("engine") else []):
                entry["engines"].add(eng)
            entry["rank_score"] += 1.0 / (rank_idx + 1)
            if item.get("content") and len(entry["snippets"]) < 3:
                entry["snippets"].append(item["content"])

    ranked = sorted(
        url_stats.values(),
        key=lambda e: (len(e["queries"]), len(e["engines"]), e["rank_score"]),
        reverse=True,
    )
    top_candidates = ranked[: max(1, max_pages_to_read)]

    async def _safe_fetch(candidate: dict[str, Any]) -> dict[str, Any]:
        page_res = await fetch_page(
            url=candidate["url"], include_links=False, query_focus=topic.strip()
        )
        if not isinstance(page_res, dict) or "error" in page_res:
            err_val = page_res.get("error", "unknown") if isinstance(page_res, dict) else "empty_response"
            return {
                "url": candidate["url"],
                "title": candidate["title"],
                "query_hits": len(candidate["queries"]),
                "engine_hits": len(candidate["engines"]),
                "content": "",
                "has_more": False,
                "error": err_val,
            }
        return {
            "url": candidate["url"],
            "title": page_res.get("title") or candidate["title"],
            "query_hits": len(candidate["queries"]),
            "engine_hits": len(candidate["engines"]),
            "content": page_res.get("content", ""),
            "untrusted_content": True,
            "has_more": page_res.get("has_more", False),
            "error": None,
        }

    pages = await asyncio.gather(*[_safe_fetch(c) for c in top_candidates])

    if ctx is not None:
        await ctx.report_progress(2, 2)

    return {
        "topic": topic.strip(),
        "sub_queries": queries,
        "total_unique_urls": len(url_stats),
        "pages_fetched": len(pages),
        "pages": pages,
        "warnings": search_errors,
    }


# ---------------------------------------------------------------------------
# Entrypoint & Optional Bearer Auth
# ---------------------------------------------------------------------------
def create_http_app():
    from starlette.middleware.base import BaseHTTPMiddleware
    from starlette.responses import JSONResponse

    app = mcp.http_app()
    if MCP_AUTH_TOKEN:
        class BearerAuthMiddleware(BaseHTTPMiddleware):
            async def dispatch(self, request, call_next):
                if request.url.path == "/health":
                    return await call_next(request)
                auth_header = request.headers.get("Authorization", "")
                expected = f"Bearer {MCP_AUTH_TOKEN}"
                if not hmac.compare_digest(auth_header.encode("utf-8"), expected.encode("utf-8")):
                    return JSONResponse({"error": "Unauthorized"}, status_code=401)
                return await call_next(request)

        app.add_middleware(BearerAuthMiddleware)
    return app


def main() -> None:
    if MCP_TRANSPORT == "stdio":
        mcp.run(transport="stdio")
        return

    if MCP_AUTH_TOKEN:
        import uvicorn

        uvicorn.run(create_http_app(), host=MCP_HOST, port=MCP_PORT)
    else:
        mcp.run(transport="http", host=MCP_HOST, port=MCP_PORT)


if __name__ == "__main__":
    main()
