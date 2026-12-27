# dsh-local-searxng

Self-hosted internet search for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
(DSH) through your own local [SearXNG](https://github.com/searxng/searxng)
instance. No paid search API, no API keys, no external plugin service.

This package is listed in the [Personal DSH Plugin Market](https://sensation-emperor.github.io/dsh-plugin-market/)
and installable directly from DSH (**Plugins → Discover**) as a commit-pinned
git-hosted bundle. The TypeScript source, tests, and deployment files live in
this repository under `packages/dsh-local-searxng`; the upstream project
(documentation, management scripts, verification evidence) is developed in the
DSH-Local-Web-Search workspace and will be published separately.

## Install

1. Deploy the search service first — the `deploy/` directory in this package
   carries the Docker Compose file (SearXNG core + Valkey + Cloudflare WARP
   sidecar) and the SearXNG settings template with JSON output enabled. Copy
   `deploy/.env.example` to `.env`, set `SEARXNG_SECRET` to a long random
   value, and start with `docker compose up -d`.
2. In DSH: **Plugins → Discover → Personal DSH Plugin Market → Local SearXNG
   search → Install** (or install the package directory with **Add plugin**).
3. In web search settings, choose the provider `local-searxng`.

## Compatibility

- DSH `>= 0.4.0-rc.1`
- Node `>= 18`

## Configuration

Endpoint, timeout, language, safe-search, categories, response caps,
concurrency, and an optional result cache are all configurable per plugin
config; see the detail page (**Local SearXNG search → Details**) for the full
field list. Changes apply to the next search without a restart.

## License

MIT — see [LICENSE](./LICENSE).
