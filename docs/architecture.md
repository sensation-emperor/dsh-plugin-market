# Architecture

This repository is a static, Git-based **plugin index** for DeepSeek Harness: one
authoritative JSON catalog, the minimal tooling that keeps it correct, and an
automated pipeline that publishes it over HTTPS. There is no server, no database, no
API, and no runtime component that DSH talks to — the published `index.json` file is
the entire product.

## Three responsibilities

```
sources/plugins.json ──build──▶ index.json ──GitHub Pages (HTTPS)──▶ DSH Discover
        │                          │
        └── verified, human-       └── validated by scripts/ + CI, always
            reviewed metadata          publishable as-is (empty catalog included)
```

1. **Index.** `index.json` at the repository root is the authoritative catalog in
   DSH plugin index format 1. It is the only file DSH consumes (besides optional
   icon files referenced relative to it).

2. **Management infrastructure.** `sources/plugins.json` (the human-maintained
   catalog), `schemas/index.schema.json` (structural schema), `scripts/`
   (validate/build commands), and `tests/` (the executable rule set). Everything is
   plain Node.js with two runtime dependencies; no framework.

3. **Publishing.** GitHub Actions deploy `index.json` (and any future `icons/`
   directory) to GitHub Pages over HTTPS, only after the full validation pipeline
   passes. See `docs/publishing.md`.

## How DSH consumes the index

DSH's optional **Custom plugin indexes** experimental bundle (`dsh-plugin-market`)
reads configured index sources:

- **Direct JSON address** (this repository's mode): DSH fetches the URL with
  `process.fetch`, refuses redirects, reads at most 128 MiB, decodes **strict
  UTF-8**, parses JSON in a worker thread, and validates the document with
  `@deepseek-ai/dsh-plugin-market-index` — the same validator wired into
  `scripts/lib/validate-pipeline.mjs` here. Any rule violation rejects the whole
  index, and DSH shows the reason with the JSON path under **Manage index sources…**.
- **Git address** (not used by this repository): DSH reads `index.json` from a
  partial clone; relative icons are not resolvable there, so such indexes use
  absolute HTTPS or inline data URLs.

After validation, DSH computes each plugin's recommended version (highest version
compatible with the running DSH that is not a prerelease), shows cards, and installs
a chosen version through the normal plugin manager (`name@version` for npm,
`git+https://…git#<commit>` for Git). DSH never installs anything without explicit
user confirmation.

## Catalog vs. plugin source vs. hosting

- **The catalog is a claim list.** The index states names, versions, sources, and
  display metadata. DSH checks the *format* but not the *claims* — it is the
  publisher's job to verify every entry before listing it (see
  `docs/adding-plugins.md` and `SECURITY.md`).
- **Plugin sources live elsewhere — with two exceptions.** Installation happens from
  the npm registry or Git URLs named in each version's `source`. This repository also
  **hosts two git packages in-tree** (`packages/dsh-plugin-websearch`,
  `packages/dsh-local-searxng`): their `source` entries pin exact commits of this same
  repository with a `path` into `packages/`, so an install checks out the named commit
  and installs the package directory. The catalog code is still never executed by the
  market tooling.
- **Hosting is stateless.** GitHub Pages serves files; it cannot alter them. The
  published URL must answer with 2xx and no redirect, which GitHub Pages satisfies
  for project pages served at `https://<user>.github.io/<repo>/…`.

## Data flow for a change

1. Edit `sources/plugins.json` (add/remove a plugin or version).
2. `npm run build` regenerates `index.json` deterministically (stable key order,
   versions sorted by descending SemVer precedence) and validates it with the same
   pipeline as `npm run validate` before writing.
3. `npm test` exercises the full rule set, including negative cases.
4. CI re-runs validate + build-check + tests on every push and pull request.
5. On the production branch, CI deploys to GitHub Pages.

## Deliberate non-goals

- No marketplace UI — DSH's Discover tab is the interface.
- No automatic index generation from npm/Git — facts enter the catalog only after a
  human has verified them; the build script never fetches anything.
- No signing infrastructure — DSH currently has none for indexes; commit review and
  CI gates are the integrity mechanism (see `SECURITY.md`).
- No server-side query protocol — DSH downloads whole indexes; 128 MiB and tens of
  thousands of plugins are far beyond this catalog's scale.
