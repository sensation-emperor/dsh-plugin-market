# Adding a plugin

The catalog now lists real plugins (two git-hosted packages plus npm bundles). Follow
this checklist when adding the next one — nothing here invents data; every field must
come from a source you have actually verified. The workflow supports npm-hosted bundles,
Git-hosted bundles, Git monorepo packages, multiple versions, pinned commits, DSH
compatibility ranges, localized text, icons, categories, labels, and numeric sort keys.

> The infrastructure is implemented, tested, and **exercised end-to-end**: the git-hosted
> packages `dsh-plugin-websearch` and `dsh-local-searxng` were listed, installed from this
> index by commit pin, and their tools verified in live DSH sessions.

## 0. Before you list anything

Verify all of this against the real package/repo. The validator checks *format*, not
*truth*:

- The package is published and **not** npm-deprecated, **not** `"private": true`.
- It installs as a DSH bundle (it declares a DSH bundle in its package manifest) —
  DSH runs normal installation checks again at install time, but a listing that
  cannot install is a broken card.
- The exact version numbers, publish dates, and `engines.dsh` come from the package
  metadata you can see (npm registry page, `package.json` at the tagged commit).
- You trust the source: you are the publisher, and installation flows straight to
  the npm package or Git commit you name here.

## 1. Edit the source catalog

Edit `sources/plugins.json` — never `index.json` by hand. It starts as:

```json
{
  "title": { "en": "Personal DSH Plugin Market" },
  "description": { "en": "A personal collection of DeepSeek Harness plugins." },
  "plugins": []
}
```

### npm-hosted plugin

```json
{
  "name": "dsh-plugin-foo",
  "title": { "en": "Foo" },
  "description": { "en": "Adds the foo tool." },
  "icon": "icons/foo.svg",
  "author": "Your Name",
  "homepage": "https://github.com/you/dsh-plugin-foo#readme",
  "repository": { "url": "https://github.com/you/dsh-plugin-foo" },
  "metadata": { "category": "tools", "labels": ["featured"], "keywords": ["foo"] },
  "versions": [
    { "version": "1.1.0", "publishTimestamp": 1790476800, "source": { "type": "npm" }, "engines": { "dsh": ">=0.2.0-rc.2" } },
    { "version": "1.0.0", "publishTimestamp": 1788000000, "source": { "type": "npm" } }
  ]
}
```

`publishTimestamp` is Unix **seconds** (`Date.parse("2026-05-26T00:00:00Z") / 1000`
— the field must be an integer). Omit `registry` unless you deliberately publish to
a non-default registry.

### Git-hosted plugin (single repo)

```json
{
  "versions": [
    {
      "version": "0.3.0",
      "publishTimestamp": 1789000000,
      "source": {
        "type": "git",
        "url": "https://github.com/you/dsh-plugin-bar",
        "commit": "3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4",
        "path": "packages/bar"
      }
    }
  ]
}
```

- `commit` is the **full lowercase 40-hex SHA** of the release commit — a pinned,
  immutable snapshot. Find it with `git rev-parse vX.Y.Z` in the plugin repo. Never
  list a branch name; the format has no field for one.
- Omit `path` when the package sits at the repository root; for a **monorepo**, set
  it to the package directory (letters, digits, `._@+-` segments only).
- The Git server must allow fetching by commit id (GitHub and GitLab do).

### Multiple versions, prereleases, and compatibility

- List all versions you want visible, in any order — build sorts them by descending
  SemVer precedence, and DSH picks the highest compatible non-prerelease as the
  recommended version.
- Set `engines.dsh` per version to a real SemVer range matching the package's own
  `engines.dsh` (`" absent"` means any DSH version). Use prerelease-aware ranges
  like `">=0.2.0-rc.2"` when targeting RC builds.
- Prereleases (`1.2.0-rc.1`) are listed normally; DSH only recommends them when no
  stable compatible version exists.

### Icons

Put the file at `icons/<name>.svg` (PNG/JPEG/WebP/SVG work in DSH), reference it as
`"icon": "icons/<name>.svg"`, and the icon publishes side by side with
`index.json`. Inline `data:` URLs are also valid (≤ 32 KiB decoded) but bloat the
index. Keep icons small and square (DSH's cards render around 64 px).

### Categories, labels, sort keys

Declare them once at the root, then reference the ids per plugin:

```json
"metadata": {
  "categories": { "tools": { "title": { "en": "Tools" } } },
  "labels": { "featured": { "title": { "en": "Featured" } } },
  "sortKeys": { "github_stars": { "title": { "en": "GitHub stars" }, "order": "desc" } }
}
```

Plugin `metadata.sortKeys` values are finite numbers or `null` (unavailable); `0` is
a real value. `github_stars` and `npm_weekly_downloads` are the conventionally
recommended keys. Update sort values when you notice drift — the catalog does not
refresh them automatically.

## 2. Build and validate

```sh
npm run build     # regenerates index.json from sources/plugins.json, validates before write
npm run validate  # independent check of the published file
npm test          # full rule set, including negative cases
```

`npm run build` never invents or fetches anything: a fact missing from the source is
missing from the index. It warns about and drops unknown fields, and refuses to
write anything if the built index would not pass validation.

## 3. Review and publish

- Review the `git diff` of `index.json` — it is generated, deterministic, and should
  contain exactly the intended change.
- Commit both files (`sources/plugins.json` and `index.json`) and the icon files,
  push to the production branch, and let CI validate. The deploy workflow publishes
  on success; DSH picks the change up on its next index read (within its 10-minute
  cache, or immediately with Discover's refresh).

## Removing or deprecating a listing

- **Remove a version:** delete its entry from `versions` and rebuild. Clients that
  already installed it are unaffected; DSH only offers versions the index lists.
- **Remove a plugin:** delete the whole plugin object and rebuild.
- **Deprecate instead of removing** when users should migrate: DSH shows the
  recommended version (highest compatible non-prerelease). If you publish a final
  release that notes the deprecation and remove older versions, the card steers
  users to it. There is currently no dedicated "deprecated" flag in format 1.
- Removal is immediate on the next index read; be careful when removing versions
  users still depend on.
