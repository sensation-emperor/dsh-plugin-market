# Browser control (Playwright)

The official DeepSeek Harness Browser Use subsystem, pre-wired as **one
installable bundle**: installing this package pulls the shared
`@deepseek-ai/dsh-browser-use` service and the experimental
`@deepseek-ai/dsh-experimental-browser-use-playwright-mcp` provider as npm
dependencies, mounts both rows in the profile composition, and registers the
`browser-control` skill that teaches agents the tool surface, workflow, and
safety rules.

## What a session gets

Each live session owns its own **isolated Chromium** (launched from system
Google Chrome with an in-memory profile — the user's personal browser is
never touched), exposed through the normal tool pipeline as
`mcp__playwright-mcp__*`:

| Capability | Tools |
|---|---|
| Navigate | `browser_navigate`, `browser_navigate_back` |
| Inspect | `browser_snapshot`, `browser_find`, `browser_evaluate`, `browser_console_messages`, `browser_network_requests` |
| Interact | `browser_click`, `browser_type`, `browser_fill_form`, `browser_select_option`, `browser_press_key`, `browser_hover`, `browser_drag` |
| Capture | `browser_take_screenshot` |
| Tabs | `browser_tabs` (create / list / select / close) |
| Lifecycle | `browser_wait_for`, `browser_file_upload`, `browser_handle_dialog`, `browser_close` |

Browser state (tabs, page, history) persists across turns within the same
live session. The window is visible (`headless: false`) so the user can watch.

## Requirements

- DSH `>= 0.4.0-rc.1`
- Node `>= 22.19`
- Google Chrome installed at the default location (or set `executablePath` on
  the `browseruse-playwright` row)

## Install

1. In DSH: **Plugins → Discover → Personal DSH Plugin Market → Browser
   control (Playwright) → Install**. The npm dependencies come with the
   package; a profile restart (or HMR recomposition) mounts the rows.
2. Start a new session and ask it to open a website — existing sessions keep
   working without browser tools by design (only sessions created after the
   mount get a browser).

## Skill

The `browser-control` skill is model- and user-invocable. It documents the
observe-act workflow (snapshot → act → verify), the tool surface, the safety
rules (isolated profile, authorization before consequential actions), and the
maintainer runbook: executable discovery, session-failure handling, the
Windows multi-session issue #7007 status, the one-provider-per-service rule,
attach mode, and rollback.

## Config

| Field | Default | Meaning |
|---|---|---|
| `executablePath` | upstream discovery | Chromium executable for launch; prefer the commented `executablePath` on the `browseruse-playwright` row in the profile patch |

## Verification

Verified end-to-end on Windows 11 with DSH 0.4.0-rc.1: fresh-profile install
from this market's git source, tool registration (24 `mcp__playwright-mcp__`
tools), navigation, DOM snapshots, form filling, multi-tab, model-visible
screenshots, state across turns, and two concurrent sessions plus a resumed
session (the upstream #7007 failure mode did not reproduce).

## License

MIT — see [LICENSE](./LICENSE).
