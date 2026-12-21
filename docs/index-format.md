# DSH plugin index format 1

This document describes the official DeepSeek Harness plugin index **format 1**, as
implemented by `@deepseek-ai/dsh-plugin-market-index` **0.3.0-rc.4** — the same
validator DSH's `dsh-plugin-market` reader applies before it lists anything. It is a
practical restatement of the official
[plugin index reference](https://deepseek-harness.github.io/deepseek-harness/en/guide/plugin-market)
and the installed validator source, not a competing specification.

If this file and the installed validator ever disagree, the validator wins.

## Document shape

An index is one UTF-8 JSON file. DSH reads it with a strict (fatal) UTF-8 decoder,
requires a 2xx response **without redirects** for direct JSON addresses, and accepts
at most 128 MiB (the reader default `maxBytes` = 134217728).

Root fields:

| Field | Required | Meaning |
| --- | --- | --- |
| `format` | yes | Must be exactly `1`. |
| `title` | yes | `LocalizedText`. Index name. |
| `description` | no | `LocalizedText`. Index description. |
| `metadata` | no | Market declarations; see below. |
| `plugins` | yes | Array, **may be empty**. Plugins in the publisher's default order; clients must preserve this order for initial display and filtering unless the user sorts or searches. |

Unknown object fields are **ignored at every level**; known fields and `source.type`
are still validated strictly.

## LocalizedText

A string, or an object keyed by **lowercase** language ids:

```json
{ "en": "Foo", "zh": "甲" }
```

- A string must contain at least one non-whitespace character.
- An object must contain an `en` member.
- Language ids match `^[a-z]{2,8}(-[a-z0-9]{1,8})*$` — all lowercase, e.g. `en`,
  `zh`, `pt-br`. `pt-BR` is rejected by the official validator.

## metadata declarations

`metadata` groups optional declarations that plugin entries then reference by id:

| Field | Shape |
| --- | --- |
| `metadata.categories` | object of id → `{ "title": LocalizedText }` |
| `metadata.labels` | object of id → `{ "title": LocalizedText }` |
| `metadata.sortKeys` | object of id → `{ "title": LocalizedText, "order": "asc" \| "desc" }` |

`order` is the sort key's initial direction. Declaration ids may be any non-empty
string (an id such as `__proto__` is treated as an ordinary key). An empty `{}`
object for any group is valid.

## Plugin fields

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | yes | npm package name, unique in the index. Matches npm's lowercase rules, at most 214 chars (`@scope/name` allowed). |
| `title` | no | `LocalizedText`. The card shows `name` when absent. |
| `description` | no | `LocalizedText`. |
| `icon` | no | Inline `data:` URL or URL, see below. |
| `author` | no | Display text. |
| `homepage` | no | Absolute `https:`/`http:` URL (query and fragment allowed — npm `#readme` links are common). |
| `repository` | no | `{ "url": http(s) URL without credentials/query/fragment, "directory"?: relative package directory }`. Display only. |
| `metadata` | no | `{ category?, keywords?, labels?, sortKeys? }`; any field or the whole object may be `null` (= unavailable). |
| `versions` | yes | Non-empty array of versions, in any order (the reader sorts by descending SemVer precedence). |

Plugin `metadata` semantics:

- `category`: one declared category id.
- `labels`: array of declared label ids, no repeats.
- `keywords`: array of free-form strings.
- `sortKeys`: object of declared sort-key id → finite number, or `null` when the
  value is unavailable. **Zero is a real value** and sorts as one; missing or `null`
  values sort last in both directions.

The conventionally recommended sort keys are `github_stars` (repository star count,
non-negative integer) and `npm_weekly_downloads` (downloads over npm's `last-week`
window, not monthly). Other declared numeric keys remain supported.

## Version fields

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | Exact SemVer 2.0.0 version, unique within the plugin. |
| `publishTimestamp` | yes | Integer Unix **seconds** in `[0, 10^11)`. |
| `source` | yes | npm or git install source, see below. |
| `engines` | no | `{ "dsh"?: SemVerRange }`. Absent means any DSH version. `workspace:` ranges are rejected. |

`engines.dsh` should match the package's own `engines.dsh`, which DSH checks again at
installation time; a package without one is checked against its
`@deepseek-ai/dsh*` peer dependencies instead.

## Install sources

```json
{ "type": "npm", "registry"?: "https://registry.example.com/" }
```

- `registry` is an optional absolute `http(s)` URL without credentials, query, or
  fragment. DSH installs `name@version`, asking `registry` first.

```json
{ "type": "git", "url": "https://host.tld/owner/repo", "commit": "3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4", "path"?: "packages/foo" }
```

- `url`: canonical **https** repository URL — no credentials, query, or fragment; at
  least two path segments; must not end in `.tgz`/`.tar.gz`.
- `commit`: lowercase 40-hex-digit SHA-1. DSH installs `git+<url>.git#<commit>` (with
  `&path:/<path>` for a subdirectory package), so the server must allow fetching by
  commit id — GitHub and GitLab do (`uploadpack.allowReachableSHA1InWant`).
- `path`: relative directory of `A-Za-z0-9._@+-` segments; no `.`/`..`/empty
  segments.

## Icons

- **Inline:** `data:image/svg+xml;base64,…`, `data:image/png;base64,…`,
  `data:image/jpeg;base64,…`, or `data:image/webp;base64,…`; valid base64; at most
  **32 KiB decoded** (`MAX_INLINE_ICON_BYTES`).
- **Separate file:** any URL that resolves to `https:` **or** the index's own origin.
  A relative reference (e.g. `icons/foo.svg`) resolves against the index URL, like an
  image in a web page — publish the `icons/` directory side by side with
  `index.json`. A cross-origin icon must use `https:`. For Git-hosted indexes
  (`git+https`/`git+ssh` source), icons must be absolute HTTPS URLs or inline data
  URLs — relative references do not resolve.

## Empty catalogs

`"plugins": []` is a valid format-1 index. DSH lists it as an empty market. This
repository ships exactly that, and both `npm run validate` and the test suite
explicitly verify the empty catalog.

## What the validator does not check

The official validator verifies format, not truthfulness. It cannot confirm that a
name, version, timestamp, `engines.dsh`, or display field matches the package it
describes, or that the package really ships a DSH bundle. Index content is the
publisher's claim; see `docs/adding-plugins.md` for the verification checklist this
repository applies before listing anything.
