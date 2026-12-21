# Icons

Plugin icons referenced by the index live in this directory, published side by side
with `index.json` on the static host.

- Reference an icon from a plugin entry as `"icon": "icons/<filename>.svg"` — a path
  relative to `index.json`, which DSH resolves against the index URL.
- Supported formats in DSH: SVG, PNG, JPEG, WebP (inline `data:` icons are also
  valid and are limited to 32 KiB decoded).
- Keep files small (a few KiB) and square; DSH renders them as card icons.

This directory currently contains no icon files because the catalog is empty — the
first real plugin added per `docs/adding-plugins.md` should place its icon here.

Note: `npm run validate` additionally checks that every relative icon referenced by
`index.json` exists beside it, so a broken reference cannot be published.
