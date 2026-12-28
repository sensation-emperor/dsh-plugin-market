# Browser control (Playwright) — details

Installs DeepSeek Harness's official **Browser Use** subsystem as a single
bundle: the shared `dsh-browser-use` service plus the experimental
**Playwright MCP provider**, with the `browser-control` skill registered for
agents.

## What this bundle installs

| Piece | Type | Effect |
|---|---|---|
| `browseruse` | patch row | The shared Browser Use service (one provider slot) |
| `browseruse-playwright` | patch row | Per-session Playwright MCP provider: `mode: launch`, `headless: false`, isolated in-memory Chromium profile |
| `browser-control` skill | skills provider | Tool surface, observe-act workflow, safety rules, maintainer runbook |

The two upstream npm packages (`@deepseek-ai/dsh-browser-use`,
`@deepseek-ai/dsh-experimental-browser-use-playwright-mcp` — which brings the
pinned `@playwright/mcp` server and Playwright runtime) are **dependencies of
this package**, so one install pulls the whole integration. They declare no
`dsh.bundle` themselves, which is why they cannot be installed through the
graphical Add-plugin interface alone — this bundle is the installable form.

## Session model

- A launched browser belongs to the exact live session that opened it; calls
  across turns reuse that browser; disposing the session closes it.
- Startup failure or cancellation rejects that session's creation or resume
  and cleans up; a disconnected client is never retried (fix the cause, then
  create a new session).
- Reloading the provider does not adopt already-active sessions.
- Only sessions created after the mount get browser tools.

## Configuration

The provider runs the pinned `@playwright/mcp` server with `--browser chromium
--isolated` and `--headless` only when `headless: true`. Fields on the
`browseruse-playwright` row:

| Field | Default | Meaning |
|---|---|---|
| `mode` | required | `launch` or `attach`, fixed per activation |
| `headless` | `true` | This bundle pins `false` so the window is visible |
| `executablePath` | upstream discovery | Chromium executable; set only if discovery fails |
| `endpoint` | required for attach | Existing browser debugging endpoint (localhost only) |
| `toolCallTimeoutMs` | MCP client default | Per-call timeout in milliseconds |

## Attach mode (opt-in)

`mode: attach` + `endpoint` lets one session drive an existing browser with
its real tabs and login state. The attachment is exclusive to that session;
cleanup disconnects and leaves the external browser running. Use localhost
endpoints only — never expose Chrome remote debugging to the LAN or internet.

## Security

Isolated profile (no user cookies or logins), visible window, localhost-only
defaults. Consequential external actions (purchases, submissions, deletions,
account changes) require explicit user authorization for the specific action.

## Troubleshooting

- **Chrome not found** — set `executablePath` on the `browseruse-playwright`
  row (e.g. `C:\Program Files\Google\Chrome\Application\chrome.exe`).
- **Session creation fails** — the provider initialization rejects creation;
  fix the cause and create a new session (no retry of a disconnected client).
- **Windows multi-session (#7007)** — reported against 0.1.6-alpha; verified
  NOT reproducing on 0.4.0-rc.1 (two concurrent sessions + resume).
- **Rollback** — remove the two insert rows from the profile
  `cordis.patch.yml`; HMR recomposes immediately without a restart.
