import asyncio
import sys
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

# Allow importing server.py from parent directory
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import server


def test_is_public_ip():
    assert server._is_public_ip("8.8.8.8") is True
    assert server._is_public_ip("1.1.1.1") is True
    assert server._is_public_ip("127.0.0.1") is False
    assert server._is_public_ip("10.0.0.1") is False
    assert server._is_public_ip("172.16.0.1") is False
    assert server._is_public_ip("192.168.1.1") is False
    assert server._is_public_ip("169.254.169.254") is False
    assert server._is_public_ip("0.0.0.0") is False
    assert server._is_public_ip("::1") is False
    assert server._is_public_ip("fc00::1") is False
    assert server._is_public_ip("fe80::1") is False
    assert server._is_public_ip("2606:4700:4700::1111") is True


def test_assert_public_url_blocks_private_and_loopback():
    for bad_url in [
        "http://127.0.0.1:8080/admin",
        "http://localhost/secret",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5/",
        "http://192.168.1.1/",
        "http://[::1]:8000/",
        "http://[fc00::1]/",
        "http://0.0.0.0/",
        "http://2130706433/",
        "http://0x7f000001/",
        "ftp://example.com/file",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "",
    ]:
        with pytest.raises(server.TypedFetchError) as exc_info:
            server.assert_public_url(bad_url)
        assert exc_info.value.code == "blocked_private_ip"


def test_canonicalize_url():
    assert (
        server._canonicalize_url("https://example.com/path/?utm_source=x&fbclid=123&ref=abc&keep=1")
        == "https://example.com/path?keep=1"
    )
    assert server._canonicalize_url("https://example.com/foo/") == "https://example.com/foo"


def test_strip_hidden_dom_nodes():
    html = """
    <html><body>
      <p>Visible text</p>
      <div style="display: none">Hidden 1</div>
      <div style="opacity:0">Hidden 2</div>
      <div style="visibility: hidden">Hidden 3</div>
      <div aria-hidden="true">Hidden 4<span style="color:red">Nested hidden</span></div>
    </body></html>
    """
    cleaned = server._strip_hidden_dom_nodes(html)
    assert "Visible text" in cleaned
    for h in ["Hidden 1", "Hidden 2", "Hidden 3", "Hidden 4", "Nested hidden"]:
        assert h not in cleaned


def test_rank_sections_bm25():
    md = (
        "# Intro\nGeneral overview of cooking.\n\n"
        "# Quantum Computing\nQubits and quantum entanglement are core to quantum computing.\n\n"
        "# Gardening\nTomatoes need sunlight and water."
    )
    ranked = server._rank_sections_bm25(md, "quantum qubits")
    assert ranked.startswith("# Quantum Computing")


def test_detect_challenge_or_paywall():
    assert server._detect_challenge_or_paywall(403, "cf-browser-verification") == "bot_challenge"
    assert server._detect_challenge_or_paywall(402, "subscribe to continue reading") == "paywall"
    assert server._detect_challenge_or_paywall(200, "normal article content") is None


def test_build_crawl4ai_js():
    js = server._build_crawl4ai_js([
        {"type": "click", "selector": "#btn"},
        {"type": "fill", "selector": "#q", "value": "openai"},
        {"type": "scroll", "value": "700"},
        {"type": "scroll", "pixels": 300, "direction": "up"},
        {"type": "wait", "ms": 250},
        {"type": "wait_for_selector", "selector": ".results"},
        {"type": "extract_links"},
    ])
    assert "document.querySelector(\"#btn\")?.click()" in js
    assert "window.scrollBy(0, 700)" in js
    assert "window.scrollBy(0, -300)" in js
    assert "setTimeout(r, 250)" in js

    with pytest.raises(ValueError):
        server._build_crawl4ai_js([{"type": "click"}])
    with pytest.raises(ValueError):
        server._build_crawl4ai_js([{"type": "unknown_op"}])
    with pytest.raises(ValueError):
        server._build_crawl4ai_js([{"type": "scroll", "direction": "sideways"}])

    clamped_js = server._build_crawl4ai_js([
        {"type": "wait", "ms": -50},
        {"type": "wait", "ms": 99999},
    ])
    assert "setTimeout(r, 0)" in clamped_js
    assert "setTimeout(r, 30000)" in clamped_js


@pytest.mark.asyncio
async def test_redirect_hop_ssrf_blocked():
    """Verify _tier1_curl_fetch blocks redirects to private IPs."""
    mock_resp = MagicMock()
    mock_resp.status_code = 302
    mock_resp.headers = {"location": "http://127.0.0.1:8080/internal"}

    with patch("curl_cffi.requests.session.AsyncSession.get", AsyncMock(return_value=mock_resp)):
        with pytest.raises(server.TypedFetchError) as exc_info:
            await server._tier1_curl_fetch("https://93.184.216.34/start")
        assert exc_info.value.code == "blocked_private_ip"


@pytest.mark.asyncio
async def test_unsupported_binary_and_paywall_errors():
    with (
        patch("server._cache_get", AsyncMock(return_value=None)),
        patch("server._cache_set", AsyncMock()),
        patch(
            "server._tier1_curl_fetch",
            AsyncMock(return_value=("https://example.com/archive.zip", b"PK\x03\x04", "application/zip", 200)),
        ),
    ):
        res = await server.fetch_page("https://93.184.216.34/archive.zip")
        assert res["error"] == "unsupported_binary"

    with (
        patch("server._cache_get", AsyncMock(return_value=None)),
        patch("server._cache_set", AsyncMock()),
        patch(
            "server._tier1_curl_fetch",
            AsyncMock(return_value=("https://example.com/paid", b"<html>subscribe to read</html>", "text/html", 402)),
        ),
    ):
        res = await server.fetch_page("https://93.184.216.34/paid")
        assert res["error"] == "paywall"


@pytest.mark.asyncio
async def test_tier2_fallback_on_short_tier1_and_singleflight():
    calls = 0

    async def fake_tier2(url: str):
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.05)
        return {"url": url, "title": "SPA", "markdown": "Rendered SPA " * 40, "links": []}

    with (
        patch("server._cache_get", AsyncMock(return_value=None)),
        patch("server._cache_set", AsyncMock()),
        patch(
            "server._tier1_curl_fetch",
            AsyncMock(return_value=("https://93.184.216.34/spa", b"<html><body>Loading...</body></html>", "text/html", 200)),
        ),
        patch("server._tier2_crawl4ai_fetch", side_effect=fake_tier2),
    ):
        r1, r2 = await asyncio.gather(
            server.fetch_page("https://93.184.216.34/spa"),
            server.fetch_page("https://93.184.216.34/spa"),
        )
        assert calls == 1
        assert "Rendered SPA" in r1["content"]
        assert "Rendered SPA" in r2["content"]


@pytest.mark.asyncio
async def test_web_search_max_per_domain():
    """Verify web_search enforces max_per_domain=2 and deduplicates canonical URLs."""
    fake_searxng_payload = {
        "results": [
            {"url": "https://example.com/a?utm_source=1", "title": "A", "content": "a", "engine": "google"},
            {"url": "https://example.com/a", "title": "A dup", "content": "a", "engine": "bing"},
            {"url": "https://example.com/b", "title": "B", "content": "b", "engine": "google"},
            {"url": "https://example.com/c", "title": "C", "content": "c", "engine": "google"},
            {"url": "https://other.org/1", "title": "O1", "content": "o1", "engine": "brave"},
        ],
        "unresponsive_engines": [["duckduckgo", "timeout"]],
    }
    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = fake_searxng_payload
    mock_resp.raise_for_status = MagicMock()

    mock_client = AsyncMock()
    mock_client.get = AsyncMock(return_value=mock_resp)

    with (
        patch("server._cache_get", AsyncMock(return_value=None)),
        patch("server._cache_set", AsyncMock()),
        patch("server._get_http_client", AsyncMock(return_value=mock_client)),
    ):
        res = await server.web_search(query="test", num_results=10, max_per_domain=2)

    urls = [r["url"] for r in res["results"]]
    assert len([u for u in urls if "example.com" in u]) == 2
    assert "https://other.org/1" in urls


@pytest.mark.asyncio
async def test_tier1_curl_fetch_30x_without_location():
    """Verify _tier1_curl_fetch returns 30x response when Location header is missing."""
    mock_resp = MagicMock()
    mock_resp.status_code = 302
    mock_resp.headers = {"content-type": "text/html"}
    mock_resp.content = b"<html>Redirect without location</html>"

    with (
        patch("server._enforce_domain_cooldown", AsyncMock()),
        patch("curl_cffi.requests.session.AsyncSession.get", AsyncMock(return_value=mock_resp)),
    ):
        final_url, raw, content_type, status_code = await server._tier1_curl_fetch("https://93.184.216.34/redir")

    assert final_url == "https://93.184.216.34/redir"
    assert status_code == 302
    assert content_type == "text/html"
    assert b"Redirect without location" in raw


@pytest.mark.asyncio
async def test_web_search_request_error_and_partial_results():
    """Verify web_search handles RequestError on page 1 and returns partial results if page 2 fails."""
    mock_client_fail = AsyncMock()
    mock_client_fail.get = AsyncMock(side_effect=httpx.ConnectError("connection refused"))

    with (
        patch("server._cache_get", AsyncMock(return_value=None)),
        patch("server._cache_set", AsyncMock()),
        patch("server._get_http_client", AsyncMock(return_value=mock_client_fail)),
    ):
        err_res = await server.web_search(query="fail first", num_results=10)
    assert err_res["error"] == "search_backend_error"
    assert err_res["results"] == []

    page1_resp = MagicMock()
    page1_resp.status_code = 200
    page1_resp.raise_for_status = MagicMock()
    page1_resp.json.return_value = {
        "results": [
            {"url": "https://example.com/1", "title": "One", "content": "c1", "engine": "google"},
        ]
    }
    mock_client_partial = AsyncMock()
    mock_client_partial.get = AsyncMock(
        side_effect=[page1_resp, httpx.ConnectError("page 2 dropped")]
    )
    mock_cache_set = AsyncMock()

    with (
        patch("server._cache_get", AsyncMock(return_value=None)),
        patch("server._cache_set", mock_cache_set),
        patch("server._get_http_client", AsyncMock(return_value=mock_client_partial)),
    ):
        partial_res = await server.web_search(query="partial query", num_results=5)

    assert partial_res["total_results"] == 1
    assert partial_res["results"][0]["url"] == "https://example.com/1"
    assert "warning" in partial_res
    mock_cache_set.assert_not_awaited()


@pytest.mark.asyncio
async def test_fetch_page_pagination_and_unexpected_error():
    """Verify fetch_page pagination fields and structured error on unexpected exception."""
    doc = {
        "url": "https://93.184.216.34/doc",
        "title": "Long Doc",
        "markdown": "A" * 1200,
        "links": [{"href": "https://93.184.216.34/next", "text": "Next"}],
        "_from_cache": False,
    }
    with patch("server._fetch_full_document", AsyncMock(return_value=doc)):
        page1 = await server.fetch_page("https://93.184.216.34/doc", max_chars=500, offset=0)
        page2 = await server.fetch_page("https://93.184.216.34/doc", max_chars=500, offset=500)
        page3 = await server.fetch_page("https://93.184.216.34/doc", max_chars=500, offset=1000)

    assert page1["offset"] == 0
    assert page1["has_more"] is True
    assert page1["next_offset"] == 500
    assert len(page1["content"]) == 500
    assert "links" in page1

    assert page2["offset"] == 500
    assert page2["has_more"] is True
    assert page2["next_offset"] == 1000
    assert "links" not in page2

    assert page3["offset"] == 1000
    assert page3["has_more"] is False
    assert page3["next_offset"] is None
    assert len(page3["content"]) == 200

    with patch("server._fetch_full_document", AsyncMock(side_effect=RuntimeError("boom"))):
        err_res = await server.fetch_page("https://93.184.216.34/doc")
    assert err_res["error"] == "fetch_error"
    assert "boom" in err_res["message"]


@pytest.mark.asyncio
async def test_fetch_pages_batch():
    """Verify fetch_pages_batch fetches concurrently and reports progress."""
    empty_res = await server.fetch_pages_batch([])
    assert empty_res == {"total": 0, "results": []}

    mock_ctx = AsyncMock()
    with patch(
        "server.fetch_page",
        AsyncMock(side_effect=[{"url": "https://a.com", "content": "A"}, {"url": "https://b.com", "content": "B"}]),
    ):
        batch_res = await server.fetch_pages_batch(
            ["https://a.com", "https://b.com"], max_chars=1000, ctx=mock_ctx
        )

    assert batch_res["total"] == 2
    assert len(batch_res["results"]) == 2
    assert mock_ctx.report_progress.await_count == 2


@pytest.mark.asyncio
async def test_navigate_page_success_and_errors():
    """Verify navigate_page handles success, Crawl4AI failure flags, and RequestError."""
    ok_resp = MagicMock()
    ok_resp.raise_for_status = MagicMock()
    ok_resp.json.return_value = {
        "results": [
            {
                "success": True,
                "url": "https://93.184.216.34/app",
                "metadata": {"title": "App"},
                "markdown": "Hello App",
                "links": [{"href": "https://93.184.216.34/about", "text": "About"}],
            }
        ]
    }
    mock_client = AsyncMock()
    mock_client.post = AsyncMock(return_value=ok_resp)

    with (
        patch("server._enforce_domain_cooldown", AsyncMock()),
        patch("server._get_http_client", AsyncMock(return_value=mock_client)),
    ):
        res = await server.navigate_page(
            "https://93.184.216.34/app",
            actions=[{"type": "click", "selector": "#go"}, {"type": "extract_links"}],
            session_id="sess-1",
        )
    assert res["session_id"] == "sess-1"
    assert res["content"] == "Hello App"
    assert len(res["links"]) == 1

    fail_resp = MagicMock()
    fail_resp.raise_for_status = MagicMock()
    fail_resp.json.return_value = {
        "results": [{"success": False, "error_message": "Navigation blocked"}]
    }
    mock_client.post = AsyncMock(return_value=fail_resp)
    with (
        patch("server._enforce_domain_cooldown", AsyncMock()),
        patch("server._get_http_client", AsyncMock(return_value=mock_client)),
    ):
        res_fail = await server.navigate_page("https://93.184.216.34/app")
    assert res_fail["error"] == "bot_challenge"
    assert "Navigation blocked" in res_fail["message"]

    mock_client.post = AsyncMock(side_effect=httpx.ConnectError("crawl4ai down"))
    with (
        patch("server._enforce_domain_cooldown", AsyncMock()),
        patch("server._get_http_client", AsyncMock(return_value=mock_client)),
    ):
        res_req_err = await server.navigate_page("https://93.184.216.34/app")
    assert res_req_err["error"] == "timeout"


@pytest.mark.asyncio
async def test_deep_research_records_search_errors():
    """Verify deep_research records web_search errors in warnings while still processing valid queries."""
    search_side_effects = [
        {"error": "timeout", "message": "SearXNG timed out", "query": "q1", "results": []},
        {
            "query": "q2",
            "results": [
                {"url": "https://93.184.216.34/article", "title": "Article", "content": "snippet", "engine": "google"}
            ],
        },
    ]
    with (
        patch("server.web_search", AsyncMock(side_effect=search_side_effects)),
        patch(
            "server.fetch_page",
            AsyncMock(return_value={"url": "https://93.184.216.34/article", "title": "Article", "content": "Full body", "has_more": False}),
        ),
    ):
        res = await server.deep_research(topic="quantum", sub_queries=["q1", "q2"], max_pages_to_read=5)

    assert res["total_unique_urls"] == 1
    assert res["pages_fetched"] == 1
    assert len(res["warnings"]) == 1
    assert res["warnings"][0]["query"] == "q1"
    assert res["warnings"][0]["error"] == "timeout"


@pytest.mark.asyncio
async def test_enforce_domain_cooldown_atomic_and_serialized():
    """Verify _enforce_domain_cooldown uses atomic SET NX PX and serializes concurrent calls."""
    server._domain_locks.clear()
    server._domain_last_seen.clear()

    fake_valkey = AsyncMock()
    # First call acquires immediately; second call sees NX=False once, sleeps, then acquires.
    fake_valkey.set = AsyncMock(side_effect=[True, False, True])
    fake_valkey.pttl = AsyncMock(return_value=10)

    with (
        patch("server._get_valkey", AsyncMock(return_value=fake_valkey)),
        patch("server.asyncio.sleep", AsyncMock()) as mock_sleep,
    ):
        await asyncio.gather(
            server._enforce_domain_cooldown("https://example.com/a"),
            server._enforce_domain_cooldown("https://example.com/b"),
        )

    assert fake_valkey.set.await_count == 3
    mock_sleep.assert_awaited()


@pytest.mark.asyncio
async def test_bearer_auth_middleware_and_health_route():
    """Verify /health bypasses auth and BearerAuthMiddleware enforces token on other routes."""
    with patch.object(server, "MCP_AUTH_TOKEN", "secret-token-123"):
        app = server.create_http_app()
        async with app.router.lifespan_context(app):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
                health_resp = await client.get("/health")
                assert health_resp.status_code == 200
                assert health_resp.json() == {"status": "ok"}

                unauth_resp = await client.post("/mcp", json={})
                assert unauth_resp.status_code == 401

                wrong_resp = await client.post(
                    "/mcp", headers={"Authorization": "Bearer wrong"}, json={}
                )
                assert wrong_resp.status_code == 401

                auth_resp = await client.post(
                    "/mcp", headers={"Authorization": "Bearer secret-token-123"}, json={}
                )
                assert auth_resp.status_code != 401
