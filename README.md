# dsh-plugin-market

A personal **plugin index for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH)**:
one static JSON catalog in the official DSH plugin index format 1, validated with the
official DSH validator, and published over HTTPS via GitHub Pages for DSH's
*Custom plugin indexes* feature (the **Discover** tab).

**Marketplace status: live with 4 plugins.** The catalog lists `dsh-plugin-websearch`
(complete local web-research suite — SearXNG + Crawl4AI + Valkey + FastMCP stack with five
tools, git-hosted in `packages/dsh-plugin-websearch`), `dsh-local-searxng` (self-hosted
SearXNG search, git-hosted in `packages/dsh-local-searxng`), plus the npm packages
`@liustack/modlens` and `@nanmicoder/dsh-agent-teams`. Every listing was verified against
the real package/repo before being added and the git-hosted packages were installed and
exercised end-to-end from this index; see `docs/adding-plugins.md`.

## Repository overview

```
dsh-plugin-market/
├── index.json                      # THE product: DSH format 1 index
├── sources/plugins.json            # human-maintained source catalog (build input)
├── schemas/index.schema.json       # structural JSON Schema companion
├── packages/dsh-plugin-websearch/  # git-hosted plugin package (installable by commit)
├── packages/dsh-local-searxng/     # git-hosted plugin package (installable by commit)
├── scripts/
│   ├── validate-index.mjs          # npm run validate
│   ├── build-index.mjs             # npm run build
│   └── lib/validate-pipeline.mjs   # shared validation pipeline
├── tests/index-validation-tests/   # 52 automated tests (Node test runner)
├── icons/                          # plugin icons (one file per listed icon)
├── docs/                           # architecture, format, publishing, adding plugins
└── .github/workflows/              # validate.yml (CI) + deploy.yml (GitHub Pages)
```

| File | Purpose |
| --- | --- |
| `index.json` | The authoritative catalog DSH consumes. Generated; do not hand-edit. |
| `sources/plugins.json` | The verified, human-edited input for the build. |
| `scripts/` | Deterministic validate/build commands. Never execute plugin code; never touch the network. |
| `schemas/index.schema.json` | Structural schema mirroring the official validator's rules. |
| `tests/` | The format rules as executable tests, including negative cases. |
| `docs/` | `architecture.md`, `index-format.md`, `publishing.md`, `adding-plugins.md`. |

## Local validation

Requires Node.js 20+.

```sh
npm install        # pinned dependencies: official DSH validator + semver + ajv
npm run validate   # validate index.json (UTF-8, schema, official DSH rules, icon refs)
npm test           # 52 tests: format rules, edge cases, CLI behavior
npm run build      # regenerate index.json from sources/plugins.json (validated before write)
npm run check      # all of the above gates in one command
```

Validation mirrors how DSH itself reads an index: strict UTF-8 decode, 128 MiB
bound, JSON parse, JSON Schema, then `parseMarketIndex()` from
`@deepseek-ai/dsh-plugin-market-index` 0.3.0-rc.4 — the same executable rule set the
DSH reader applies. The empty catalog is explicitly validated and tested.
## Published index URL

The index is deployed and verified (2xx, zero redirects):

```
https://sensation-emperor.github.io/dsh-plugin-market/index.json
```

**Deployment status: deployed.** GitHub Pages (workflow source) was enabled via the
API, and the deploy workflow completed successfully; the live URL was verified to
return this exact JSON with status `200` and no redirects, and the served bytes pass
`npm run validate` against the official DSH rules. Pushes that touch publishable
files re-deploy automatically after validation. See `docs/publishing.md`.

## Deployment

1. Push this repository to GitHub (default branch `main`).
2. In the repository settings: *Settings* → *Pages* → *Build and deployment* →
   *Source*: **GitHub Actions** (the one setting the API cannot set).
3. Every push and pull request runs validation and tests; pushes to `main` that
   touch publishable files (`index.json`, `icons/`, `docs/`) then deploy to GitHub
   Pages after their own validation gate passes.
4. Verify: `curl -sS -o /dev/null -w "%{http_code} %{num_redirects}\n" https://<username>.github.io/<repo>/index.json`
   should print `200 0`.

Full details, including custom domains and how CI enforces "never deploy an invalid
index": `docs/publishing.md`.

## Using the index in DSH

1. Open DSH → **Plugins** → enable the **Custom plugin indexes** experimental bundle.
2. Switch to **Discover** → **Add index source** → enter the published URL above.
3. The market "Personal DSH Plugin Market" appears with its plugin catalog.

## Documentation

- `docs/architecture.md` — how the pieces fit and how DSH consumes the index.
- `docs/index-format.md` — the format 1 reference as implemented by the official validator.
- `docs/adding-plugins.md` — the step-by-step workflow for the first real plugin.
- `docs/publishing.md` — GitHub Pages configuration and verification.
- `CONTRIBUTING.md` / `SECURITY.md` — workflow rules and the security model.

## License

[MIT](LICENSE).
