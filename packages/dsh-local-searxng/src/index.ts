/**
 * Plugin entry point for `dsh-local-searxng`: constructs the local SearXNG
 * search provider, registers it with the official `ctx.web` seam, and releases
 * the registration when the plugin lifecycle ends.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-web'
import { Config, resolveConfig } from './config.ts'
import type { Config as ConfigType } from './config.ts'
import { LocalSearxngProvider } from './provider.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'dsh-local-searxng'

/** The web seam this provider registers into. */
export const inject = ['web']

export { Config }

/** Register the provider when the plugin activates. */
export function apply(ctx: Context, config: ConfigType): void {
  // Capture volatile config at search time, so endpoint or other setting
  // changes apply to the next search without rebuilding or remounting.
  const provider = new LocalSearxngProvider({
    resolveConfig: () => resolveConfig({
      endpoint: config.endpoint.get(),
      timeoutMs: config.timeoutMs.get(),
      language: config.language.get(),
      safesearch: config.safesearch.get(),
      categories: config.categories.get(),
      maxResults: config.maxResults.get(),
      maxResponseBytes: config.maxResponseBytes.get(),
      maxConcurrency: config.maxConcurrency.get(),
      cacheEnabled: config.cacheEnabled.get(),
      cacheTtlMs: config.cacheTtlMs.get(),
      cacheMaxEntries: config.cacheMaxEntries.get(),
      cacheBypass: config.cacheBypass.get(),
    }),
  })

  const dispose = ctx.web.registerSearchProvider({
    id: provider.id,
    title: provider.title,
    description: provider.description,
    available: () => provider.available(),
    search: (request, signal) => provider.search(request, signal),
  })

  // Release the registration when the plugin is disabled or unloaded, using
  // the registration's returned disposer (the official cleanup pattern).
  ctx.effect(() => dispose, 'dsh-local-searxng: unregister provider')

  ctx.logger.info(
    '[dsh-local-searxng] registered search provider "%s" ("%s") with endpoint %s; available=%s',
    provider.id,
    provider.title,
    resolveConfigSnapshot(config).endpoint,
    provider.available(),
  )
}

/** Small helper for the startup log: the endpoint without other fields. */
function resolveConfigSnapshot(config: ConfigType): { endpoint: string } {
  return { endpoint: config.endpoint.get() ?? 'http://127.0.0.1:17420' }
}
