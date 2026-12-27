import json
import os
import sys
import uuid

import httpx

MCP_URL = os.environ.get("MCP_URL", "http://127.0.0.1:8001/mcp")
HEADERS = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
}


def _parse_mcp_response(resp: httpx.Response) -> dict:
    ct = resp.headers.get("content-type", "")
    if "text/event-stream" in ct:
        for line in resp.text.splitlines():
            if line.startswith("data:"):
                data = line[5:].strip()
                if data:
                    return json.loads(data)
        raise AssertionError(f"No data in SSE response: {resp.text[:300]}")
    return resp.json()


def _rpc(client: httpx.Client, session_id: str | None, method: str, params: dict, req_id: int) -> tuple[dict, str | None]:
    headers = dict(HEADERS)
    if session_id:
        headers["mcp-session-id"] = session_id
    payload = {"jsonrpc": "2.0", "id": req_id, "method": method, "params": params}
    resp = client.post(MCP_URL, headers=headers, json=payload, timeout=120.0)
    resp.raise_for_status()
    new_sid = resp.headers.get("mcp-session-id", session_id)
    return _parse_mcp_response(resp), new_sid


def _call_tool(client: httpx.Client, session_id: str, name: str, arguments: dict, req_id: int) -> dict:
    res, _ = _rpc(client, session_id, "tools/call", {"name": name, "arguments": arguments}, req_id)
    assert "result" in res, f"Tool {name} failed: {res}"
    assert not res["result"].get("isError"), f"Tool {name} returned isError: {res}"
    content = res["result"].get("content", [])
    assert content, f"Tool {name} returned empty content: {res}"
    text = content[0].get("text", "")
    return json.loads(text)


def main() -> int:
    with httpx.Client() as client:
        # 1. Initialize
        init_res, sid = _rpc(
            client,
            None,
            "initialize",
            {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "e2e-verifier", "version": "1.0"},
            },
            1,
        )
        assert "result" in init_res and sid, f"Initialize failed: {init_res}"
        print("[PASS] initialize")

        client.post(
            MCP_URL,
            headers={**HEADERS, "mcp-session-id": sid},
            json={"jsonrpc": "2.0", "method": "notifications/initialized"},
            timeout=10.0,
        )

        # 2. tools/list
        tools_res, _ = _rpc(client, sid, "tools/list", {}, 2)
        tool_names = {t["name"] for t in tools_res["result"]["tools"]}
        expected = {"web_search", "fetch_page", "fetch_pages_batch", "navigate_page", "deep_research"}
        assert expected.issubset(tool_names), f"Missing tools: {expected - tool_names}"
        print(f"[PASS] tools/list ({sorted(tool_names)})")

        # 3. SSRF block tests (IPv4, IPv6, metadata, bad scheme)
        for bad in [
            "http://127.0.0.1:8080/",
            "http://[::1]:8000/",
            "http://169.254.169.254/latest/meta-data/",
            "file:///etc/passwd",
        ]:
            ssrf_res = _call_tool(client, sid, "fetch_page", {"url": bad}, 3)
            assert ssrf_res.get("error") == "blocked_private_ip", f"SSRF not blocked for {bad}: {ssrf_res}"
        print("[PASS] fetch_page SSRF block (IPv4, IPv6, metadata, file://)")

        # 4. Live open-internet web_search + Valkey cache hit
        unique_q = f"OpenAI latest updates {uuid.uuid4().hex[:6]}"
        ws_res = _call_tool(client, sid, "web_search", {"query": unique_q, "num_results": 8, "time_range": "month"}, 4)
        assert len(ws_res.get("results", [])) > 0, f"web_search empty: {ws_res}"
        ws_cached = _call_tool(client, sid, "web_search", {"query": unique_q, "num_results": 8, "time_range": "month"}, 5)
        assert ws_cached.get("cached") is True, f"Expected Valkey cache hit: {ws_cached}"
        print(f"[PASS] web_search open-internet + Valkey cache ({len(ws_res['results'])} results)")

        # 5. fetch_page HTML + untrusted_content + query_focus + offset>0 omits links + Valkey cache
        fp_res = _call_tool(
            client,
            sid,
            "fetch_page",
            {"url": "https://example.com", "max_chars": 2000, "query_focus": "Example Domain"},
            6,
        )
        assert fp_res.get("untrusted_content") is True, f"Missing untrusted_content: {fp_res}"
        assert "links" in fp_res, f"Missing links at offset 0: {fp_res}"
        fp_off = _call_tool(
            client,
            sid,
            "fetch_page",
            {"url": "https://example.com", "offset": 10, "max_chars": 500},
            7,
        )
        assert "links" not in fp_off, f"links should be omitted when offset > 0: {fp_off}"
        assert fp_off.get("cached") is True, f"Expected page Valkey cache hit: {fp_off}"
        print("[PASS] fetch_page HTML + untrusted_content + query_focus + offset>0 + cache")

        # 6. fetch_page PDF (ArXiv)
        pdf_res = _call_tool(
            client,
            sid,
            "fetch_page",
            {"url": "https://arxiv.org/pdf/1706.03762", "max_chars": 2000},
            8,
        )
        assert "Attention Is All You Need" in pdf_res.get("content", ""), f"PDF fetch failed: {pdf_res}"
        assert pdf_res.get("has_more") is True, f"Expected paginated PDF: {pdf_res}"
        print("[PASS] fetch_page PDF (arxiv.org)")

        # 7. fetch_pages_batch (mixed live + SSRF)
        batch_res = _call_tool(
            client,
            sid,
            "fetch_pages_batch",
            {"urls": ["https://example.com", "https://httpbin.org/html", "http://127.0.0.1/"], "max_chars": 1000},
            9,
        )
        results = batch_res.get("results", [])
        assert len(results) == 3, f"batch failed: {batch_res}"
        assert results[2].get("error") == "blocked_private_ip", f"SSRF in batch not blocked: {results[2]}"
        print("[PASS] fetch_pages_batch (mixed live + SSRF)")

        # 8. navigate_page (scroll + wait + extract_links + session reuse + invalid action check)
        nav_res = _call_tool(
            client,
            sid,
            "navigate_page",
            {"url": "https://example.com", "actions": [{"type": "scroll", "value": 400}, {"type": "wait", "ms": 200}, {"type": "extract_links"}]},
            10,
        )
        assert "content" in nav_res and "session_id" in nav_res, f"navigate_page failed: {nav_res}"
        assert "links" in nav_res, f"extract_links missing: {nav_res}"
        nav_reuse = _call_tool(
            client,
            sid,
            "navigate_page",
            {"url": "https://example.com", "session_id": nav_res["session_id"], "actions": [{"type": "wait", "ms": 100}]},
            11,
        )
        assert nav_reuse.get("session_id") == nav_res["session_id"] and "documentation examples" in nav_reuse.get("content", "")
        nav_bad = _call_tool(
            client,
            sid,
            "navigate_page",
            {"url": "https://example.com", "actions": [{"type": "click"}]},
            12,
        )
        assert nav_bad.get("error") == "invalid_action", f"Expected invalid_action error: {nav_bad}"
        print("[PASS] navigate_page (scroll/wait/extract_links + session reuse + invalid_action)")

        # 8b. fetch_page Tier 2 Crawl4AI JS-rendered SPA fallback
        spa_res = _call_tool(
            client,
            sid,
            "fetch_page",
            {"url": "https://quotes.toscrape.com/js/", "max_chars": 3000},
            13,
        )
        assert "Albert Einstein" in spa_res.get("content", "") or "world as we have created it" in spa_res.get("content", ""), f"JS SPA Tier 2 fallback failed: {spa_res}"
        print("[PASS] fetch_page Tier 2 Crawl4AI JS-SPA fallback (quotes.toscrape.com/js)")

        # 9. deep_research (open-internet multi-query)
        dr_res = _call_tool(
            client,
            sid,
            "deep_research",
            {
                "topic": "OpenAI GPT updates",
                "sub_queries": ["OpenAI latest news", "OpenAI release notes"],
                "results_per_query": 5,
                "max_pages_to_read": 3,
            },
            14,
        )
        assert "pages" in dr_res and len(dr_res["pages"]) > 0, f"deep_research failed: {dr_res}"
        assert dr_res.get("total_unique_urls", 0) > 0
        print(f"[PASS] deep_research ({len(dr_res['pages'])} pages, {dr_res['total_unique_urls']} unique URLs)")

    return 0


if __name__ == "__main__":
    sys.exit(main())