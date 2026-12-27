# Documentation Coverage Report

Companion to the WebSearch audit deliverables. It records **what was inspected, what is
now documented, what was corrected, and what could not be verified** during a strictly
read-only inspection of this workspace.

Deliverables:
1. Complete project documentation — [ARCHITECTURE.md](./ARCHITECTURE.md),
   [API.md](./API.md), [CONFIGURATION.md](./CONFIGURATION.md) (new `docs/` folder).
2. Updated existing documentation — corrected/expanded files listed in §4.
3. Project Findings Report — [FINDINGS.md](./FINDINGS.md).
4. This coverage report.

---

## 1. Method

- **Manual, read-only inspection only.** Every project file was opened and read in full
  (line ranges covering 100% of each file's content). File discovery used directory
  globbing; content search used grep for cross-references.
- **No execution**: no builds, tests, servers, scripts, package installs, or Docker
  commands were run. No project code or configuration file was created, edited, deleted,
  or reformatted — only documentation files were written.
- Cross-verification was performed by tracing symbols across files (e.g., tool parameter
  names in `dsh-integration/dsh-plugin-websearch/index.js` against the function
  signatures in `mcp-server/server.py`; patch rows in `cordis.patch.yml` against the
  claims in the READMEs; test names/assertions against the functions they patch).
- **`.venv/` was excluded from source analysis.** It is not project code: it is a host
  virtualenv (Python 3.15.2) containing `pip 26.2.2` and `httpx 0.29.0` (+ transitive
  `anyio`, `certifi`, `h11`, `httpcore`, `idna`) created solely to run
  `mcp-server/tests/test_e2e.py` from the host, exactly as documented in `README.md:27-29`.
  It is listed here only for completeness.

## 2. Files inspected (all non-`.venv` files)

| File | Lines | Role | Inspection result |
|---|---|---|---|
| `README.md` | 62 | Project overview | Accurate on tools/ports/tests; missing env/key reference (addressed) |
| `CHANGELOG.md` | 41 | 1.0.0 release notes | Matches source for counts; live-run claims unverifiable (X-8) |
| `docker-compose.yml` | 93 | Stack definition | Fully analyzed; see ARCHITECTURE §3 |
| `.env` | 4 | Live secrets | Contains real tokens (R-1) |
| `.env.example` | 6 | Secret template | Consistent with compose variables |
| `.gitignore` | 15 | Git excludes | Correctly excludes `.env`, `.venv` |
| `searxng/settings.yml` | 40 | SearXNG config | 12 engines, limiter off, redis DB 1 |
| `mcp-server/server.py` | 1107 | Python MCP server | Read in full; all 5 tools, SSRF, pipeline, caching, auth traced |
| `mcp-server/Dockerfile` | 18 | Image build | Verified vs compose service |
| `mcp-server/requirements.txt` | 10 | Python deps | 8 unpinned (R-5) |
| `mcp-server/.dockerignore` | 8 | Build context excludes | Verified (keeps `.env`/`.venv` out) |
| `mcp-server/tests/test_unit.py` | 470 | 19 unit tests | Count/inventory cross-checked against README |
| `mcp-server/tests/test_e2e.py` | 204 | 10 live checks | PASS count matches README; live-URL dependency noted (R-10) |
| `mcp-server/tests/test_dsh_plugin.mjs` | 112 | 9 plugin checks | Contract divergence found (I-6) |
| `mcp-server-rs/Cargo.toml` | 35 | Rust manifest | Deps/features/profile analyzed |
| `mcp-server-rs/Cargo.lock` | 2510 | Lockfile v4 | Confirmed `ring`+`cc` presence (README Windows note); optional crates not compiled |
| `mcp-server-rs/Dockerfile.rust` | 14 | Rust image | Missing backend env defaults (M-1) |
| `mcp-server-rs/src/main.rs` | 485 | Rust entry/routes | JSON-RPC, auth, stdio, routes, 3 unit tests analyzed |
| `mcp-server-rs/src/tools.rs` | 954 | Rust tools | All 5 tools, tier1/tier2, singleflight, ranking analyzed |
| `mcp-server-rs/src/cache.rs` | 108 | Rust cache/cooldown | Key ops and cooldown loop verified |
| `mcp-server-rs/src/extract.rs` | 278 | Rust extraction | Canonicalization, cleaning, BM25, pagination verified |
| `mcp-server-rs/src/ssrf.rs` | 153 | Rust SSRF policy | Range analysis documented (R-3) |
| `dsh-integration/README.md` | 76 | Bundle README | Verified vs `cordis.patch.yml`/`index.js`; profile-state claims marked (X-9) |
| `dsh-integration/dsh-plugin-websearch/index.js` | 709 | Plugin entry | Read in full; client, tools, providers, skill, apply traced |
| `dsh-integration/dsh-plugin-websearch/package.json` | 29 | Bundle manifest | `engines.dsh ^0.3.0-rc.1`, exports, files verified |
| `dsh-integration/dsh-plugin-websearch/cordis.patch.yml` | 27 | Profile patch | 3 rows; seam row uses bare `id: web` (basis of X-1 fix) |
| `dsh-integration/dsh-plugin-websearch/skill.md` | 47 | Skill content | Verified vs server behavior; error list extended |
| `dsh-integration/dsh-plugin-websearch/locale/en.json` | 7 | Catalog copy | Consistent with DETAIL.md |
| `dsh-integration/dsh-plugin-websearch/docs/DETAIL.md` | 61 | Bundle detail page | Found `include:web` error (X-1) — corrected |
| `dsh-integration/dsh-plugin-websearch/icon.svg` | 18 | Plugin icon | Decorative; no functional impact |

**Total: 30 files inspected, 0 skipped (excluding `.venv/`).** The only files not opened
line-by-line are bundled third-party artifacts inside `.venv/` (pip vendored libraries),
which are outside the project's source.

## 3. Areas documented

| Area | Where | Basis |
|---|---|---|
| Overall architecture, topology, networks, ports, healthchecks | ARCHITECTURE §2–4 | `docker-compose.yml`, Dockerfiles, `server.py`, `main.rs` |
| Per-tool data flows (search, fetch 3-tier, batch, navigate, deep research) | ARCHITECTURE §5 | `server.py:594-1067`, `tools.rs` |
| Caching, cooldown, singleflight, canonicalization, BM25, pagination | ARCHITECTURE §6, CONFIGURATION §2–3 | constants + key helpers in both servers |
| Error model / typed codes | ARCHITECTURE §7, API §5 | every `TypedFetchError`/`json!({"error"...})` site |
| DSH integration (patch rows, plugin internals, providers, skill) | ARCHITECTURE §8, CONFIGURATION §4 | `cordis.patch.yml`, `index.js`, `package.json` |
| Python vs Rust parity | ARCHITECTURE §9, FINDINGS §4 | side-by-side source reading |
| Tool APIs (parameters, defaults, constraints, response fields) | API §1–5 | plugin schemas + server signatures |
| Client usage examples | API §4 | `test_e2e.py` reference client |
| Configuration (env, compose, SearXNG, constants, Valkey keys, builds, tests) | CONFIGURATION §1–7 | `.env*`, compose, settings, Dockerfiles, constants |
| Security boundaries and findings | FINDINGS | static analysis |

## 4. Existing documentation updated in this audit

1. **`README.md` (root)** — added a documentation index pointing to the new `docs/`
   pages, an environment-variable table for the MCP server, the SearXNG engine list, the
   Rust-server caveat that it is not part of the compose stack, and a pointer to the
   findings report. All previously accurate statements (tool table, ports, test counts)
   were preserved.
2. **`dsh-integration/dsh-plugin-websearch/docs/DETAIL.md`** — corrected the seam-override
   row from `include:web` to the actual bare `id: web` row (finding X-1) and aligned the
   wording with `cordis.patch.yml`.
3. **`dsh-integration/dsh-plugin-websearch/skill.md`** — extended the typed-error list
   with the codes the servers actually emit (`fetch_error`, `crawl4ai_error`,
   `network_error`, `pdf_error`, `invalid_input`) and pointed to the consolidated API
   reference (finding C-6).
4. **`dsh-integration/README.md`** — added a "Further documentation" pointer to the new
   `docs/` set; no factual content changed (it was already consistent with source).

No code, configuration, image, lockfile, or test file was touched.

## 5. Items that could not be verified from this repository

These are recorded as **unverifiable from the workspace** (static inspection only):

1. **Live-run results**: README/CHANGELOG validation claims (19 unit tests passed,
   10/10 E2E, 9/9 plugin contract, Rust `/health` OK, "verified live in the desktop
   profile"). The counts match the test files, but the runs themselves could not be
   reproduced here (execution is out of scope).
2. **DSH runtime behavior**: how the host actually loads the patch rows (the
   "silently skipped `include:web`" loader behavior, Cordis `inject` semantics, the
   `ctx.web` provider contract shape). Only the plugin side is in this repository; DSH
   itself is external (`%USERPROFILE%\.dsh\...`).
3. **Host profile state**: the `web-researcher-mcp` / `dsh-plugin-websearch` / `web` rows
   described in `dsh-integration/README.md` and the stale `antigravity-suite` row note —
   these describe the operator's DSH profile, not repository content.
4. **Third-party service behavior**: SearXNG engine availability/quotas, Crawl4AI API
   response shapes beyond what the code consumes, PyMuPDF/pymupdf4llm output fidelity,
   `ipaddress.is_global` semantics across Python versions (relevant to R-3).
5. **Docker/runtime facts**: image build success, healthcheck timing, Valkey memory
   behavior under load.
6. **Cargo.lock optional crates** (e.g. `quinn`): listed in the lock graph but not
   compiled under the selected features; no claim is made about their build impact.

## 6. Residual gaps (intentionally left as-is)

- No license decision was made for the project (M-2 is a recommendation only).
- No code changes were proposed in-repository for any finding; all fixes remain advisory
  in [FINDINGS.md](./FINDINGS.md).
- The Rust-vs-Python behavioral deltas are **documented**, not harmonized (X-2…X-7).