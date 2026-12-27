# Publishing

The published product is the repository's `index.json`, served at the site root of a
GitHub Pages deployment:

```
https://<username>.github.io/<repo>/index.json
```

This URL is what you add in DSH → Plugins → Discover → **Add index source**. It must
answer with a 2xx status and no redirect; GitHub Pages satisfies both. `<username>`
and `<repo>` depend on where you publish — no username is hard-coded anywhere in
this repository.

## One-time repository configuration

1. **Create the repository on GitHub** (or push this directory to it) and make the
   default branch the production branch. All workflow files below use
   `main`; if your production branch differs, change the branches in
   `.github/workflows/deploy.yml`.

2. **Enable GitHub Pages via Actions** (once, in the web UI):
   *Settings* → *Pages* → *Build and deployment* → *Source*: **GitHub Actions**.
   This is the only setting the GitHub API cannot set programmatically.

3. **Visibility note:** GitHub Pages on free plans requires the repository to be
   **public**. A private repository works only with paid plans. Since the index is
   meant to be consumed by DSH, a public repository is the normal choice.

4. Nothing else is required: no secrets for the standard deployment
   (`permissions: pages: write, id-token: write` uses the built-in `GITHUB_TOKEN`).

## CI/CD pipeline

Two workflows live in `.github/workflows/`:

- **`validate.yml`** — on every push to `main`, every pull request, and manual
  dispatch: install pinned dependencies, `npm run validate` (JSON + schema +
  official validator), `npm run build --check` (published index is current),
  `npm test` (52 automated tests). Any failure fails the workflow.

- **`deploy.yml`** — on pushes to `main` that touch publishable files only
  (`index.json`, `icons/**`, `docs/**`, the workflow itself), or manual dispatch:
  re-runs the full validation pipeline as its first job, then deploys `index.json`
  (+ `icons/`, `docs/`) with the official `actions/upload-pages-artifact` +
  `actions/deploy-pages` actions. The deploy job is gated on the validation job
  (`needs: validate`), so an invalid index can never reach Pages. There is no build
  step that could diverge from the repository: the exact validated `index.json`
  file is published byte for byte.

The artifact layout mirrors the repository root so that relative icon references
(`icons/foo.svg`) resolve against the published `index.json` without editing:

```
_site/
├── index.json
├── icons/          (published side by side, when present)
└── docs/           (documentation pages for humans)
```

## Avoiding unnecessary rebuilds

`deploy.yml` runs only on pushes to the production branch that touched publishable
files (`index.json`, `icons/**`, `docs/**`, the workflows themselves) — not on
README or script-only changes. Concurrency is set to `group: pages` with
`cancel-in-progress`, so rapid pushes replace pending deployments instead of
queueing them.

## Verifying the published index

After a successful deploy (Actions tab → *Deploy to GitHub Pages* → green), check:

1. **Direct JSON, no redirect:**

   ```sh
   curl -sS -o /dev/null -w "%{http_code} %{url_effective} %{num_redirects}\n" \
     https://<username>.github.io/<repo>/index.json
   ```

   Expect `200 … 0`.

2. **Content is the validated catalog:**

   ```sh
   curl -sS https://<username>.github.io/<repo>/index.json | head -20
   ```

   Or point the local validator at the live URL (validates structure and the
   official rules against what is actually served):

   ```sh
   npm run validate -- <(curl -sS https://<username>.github.io/<repo>/index.json) \
     --index-url https://<username>.github.io/<repo>/index.json
   ```

   (On Windows PowerShell, save the response to a file first.)

3. **In DSH:** enable the *Custom plugin indexes* experimental bundle, add the URL
   under Discover → **Add index source…**, and confirm the market title
   "Personal DSH Plugin Market" appears with its plugin cards
   (`dsh-plugin-websearch`, `dsh-local-searxng`, `@liustack/modlens`,
   `@nanmicoder/dsh-agent-teams`).

## Custom domains

A custom domain is optional. If you use one, serve `index.json` at the root of that
domain (or any stable path), keep HTTPS on, and update the URL in DSH; no file in
this repository embeds the public URL, so no code change is required.
