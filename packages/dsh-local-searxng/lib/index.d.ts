/**
 * Plugin entry point for `dsh-local-searxng`: constructs the local SearXNG
 * search provider, registers it with the official `ctx.web` seam, and releases
 * the registration when the plugin lifecycle ends.
 * @module
 */
import { Context, Volatile } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
/**
 * Configurable fields of this plugin. The interface matches the schema: each
 * field is a `Volatile<T>` reference the plugin reads at search time.
 */
export interface Config {
  /** Base URL of the local SearXNG instance (protocol http/https, no trailing path). */
  endpoint: Volatile<string>;
  /** Per-search timeout in milliseconds. */
  timeoutMs: Volatile<number>;
  /** SearXNG `language` parameter, e.g. `en`. */
  language: Volatile<string>;
  /** SearXNG safe-search level: 0 = none, 1 = moderate, 2 = strict. */
  safesearch: Volatile<number>;
  /** SearXNG categories (comma-separated on the wire), e.g. general, science, news. */
  categories: Volatile<readonly string[]>;
  /**
   * Optional local cap on returned sources (the DSH seam enforces the request's
   * `maxResults` regardless); unset = follow the DSH request limit.
   */
  maxResults: Volatile<number | undefined>;
  /** Maximum response body size in bytes; larger responses are rejected. */
  maxResponseBytes: Volatile<number>;
  /** Maximum number of concurrent SearXNG operations from this plugin. */
  maxConcurrency: Volatile<number>;
  /** Enable the in-memory result cache (disabled by default). */
  cacheEnabled: Volatile<boolean>;
  /** Cache entry lifetime in milliseconds. */
  cacheTtlMs: Volatile<number>;
  /** Maximum number of cache entries (oldest evicted first). */
  cacheMaxEntries: Volatile<number>;
  /** Bypass the cache for both reads and writes on the next searches. */
  cacheBypass: Volatile<boolean>;
}
export declare const Config: z<Schemastery.ObjectS<NoInfer<{
  endpoint: z<string, string, "volatile-defined">;
  timeoutMs: z<number, number, "volatile-defined">;
  language: z<string, string, "volatile-defined">;
  safesearch: z<number, number, "volatile-defined">;
  categories: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  maxResults: z<number, number, "volatile">;
  maxResponseBytes: z<number, number, "volatile-defined">;
  maxConcurrency: z<number, number, "volatile-defined">;
  cacheEnabled: z<boolean, boolean, "volatile-defined">;
  cacheTtlMs: z<number, number, "volatile-defined">;
  cacheMaxEntries: z<number, number, "volatile-defined">;
  cacheBypass: z<boolean, boolean, "volatile-defined">;
}>>, Schemastery.ObjectT<NoInfer<{
  endpoint: z<string, string, "volatile-defined">;
  timeoutMs: z<number, number, "volatile-defined">;
  language: z<string, string, "volatile-defined">;
  safesearch: z<number, number, "volatile-defined">;
  categories: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
  maxResults: z<number, number, "volatile">;
  maxResponseBytes: z<number, number, "volatile-defined">;
  maxConcurrency: z<number, number, "volatile-defined">;
  cacheEnabled: z<boolean, boolean, "volatile-defined">;
  cacheTtlMs: z<number, number, "volatile-defined">;
  cacheMaxEntries: z<number, number, "volatile-defined">;
  cacheBypass: z<boolean, boolean, "volatile-defined">;
}>>, "plain">;
/** Cordis plugin name used by loader diagnostics. */
export declare const name = "dsh-local-searxng";
/** The web seam this provider registers into. */
export declare const inject: string[];
/** Register the provider when the plugin activates. */
export declare function apply(ctx: Context, config: Config): void;