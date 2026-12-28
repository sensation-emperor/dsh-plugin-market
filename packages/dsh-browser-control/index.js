/**
 * dsh-browser-control — one installable bundle for DSH's official Browser Use
 * subsystem: mounts the shared browser-use service and the experimental
 * Playwright MCP provider (both pulled in as npm dependencies of this
 * package) and registers the `browser-control` skill that teaches agents the
 * tool surface, workflow, and safety rules. The browser rows themselves are
 * contributed by this package's `cordis.patch.yml`.
 *
 * @module dsh-browser-control
 */

import { readFileSync } from 'node:fs'

export const name = 'dsh-browser-control'

/** Services consumed: the skill registry. The browser rows are patch rows. */
export const inject = ['skills']

// The official config schema is optional: without '@deepseek-ai/schemastery'
// resolvable from this package, the plugin still works with plain defaults.
let z = null
try {
  z = (await import('@deepseek-ai/schemastery')).default
} catch {
  z = null
}

let configSchema
if (z) {
  configSchema = z.object({
    /** Optional Chromium executable; omission uses upstream discovery. */
    executablePath: z.string().pattern(/\S/u),
  })
}
export const Config = configSchema

const SKILL_CONTENT = readFileSync(new URL('./skill.md', import.meta.url), 'utf8')

const SKILL_SUMMARY = {
  name: 'browser-control',
  description:
    'Drive the isolated per-session Chromium browser through the mcp__playwright-mcp__ tools: navigate, inspect page structure, click, fill forms, take screenshots, manage tabs, and keep state across turns. Load for any task that needs to see or operate a rendered website.',
  whenToUse:
    'Opening or navigating websites, reading rendered pages, filling or submitting forms (with user authorization), capturing screenshots, multi-tab comparisons, and checking what a page really renders. The browser uses an isolated profile and is visible to the user.',
  invocation: { modelInvocable: true, userInvocable: true },
  source: 'bundled',
  provider: 'browser-control',
}

const SKILL_CANDIDATE = {
  ...SKILL_SUMMARY,
  rank: 0,
  locator: 'bundled',
}

/** @param ctx - plugin context; @param config - plugin row configuration. */
export function apply(ctx, config) {
  // The executablePath config is consumed through the browseruse-playwright
  // patch row; this plugin registers only the skill. When the user sets
  // executablePath here, surface it in the skill so maintainers see it.
  if (config?.executablePath !== undefined && z) {
    ctx.logger?.info?.(`dsh-browser-control: executablePath is configured on the browseruse-playwright row (${config.executablePath})`)
  }

  const skillsProvider = {
    name: SKILL_SUMMARY.provider,
    async list() {
      return { candidates: [SKILL_CANDIDATE], complete: true }
    },
    async get(candidate) {
      if (candidate?.name !== SKILL_SUMMARY.name) return undefined
      return { ...SKILL_SUMMARY, content: SKILL_CONTENT }
    },
  }
  ctx.effect(() => ctx.skills.registerProvider(() => skillsProvider))
}
