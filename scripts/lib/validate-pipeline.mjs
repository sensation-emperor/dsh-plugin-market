/**
 * Shared validation pipeline for the DSH plugin market index (format 1).
 *
 * Mirrors how DSH itself reads an index (dsh-plugin-market worker, 0.3.0-rc.4):
 *   1. size bound        — at most 128 MiB, the reader's default maxBytes
 *   2. strict UTF-8      — fatal TextDecoder, like the reader's worker
 *   3. JSON parse        — standard JSON.parse
 *   4. official rules    — parseMarketIndex() from @deepseek-ai/dsh-plugin-market-index,
 *                          the same executable rule set the DSH reader applies; its
 *                          messages are the ones DSH itself reports
 *   5. JSON Schema       — structural companion (schemas/index.schema.json), a drift
 *                          safety net for the structural rules above
 *   6. repo references   — relative icon paths must exist beside the index file
 *
 * The official validator is authoritative: this pipeline never widens or narrows
 * its rules. It never executes plugin code and never touches the network.
 */
import { readFileSync, statSync, existsSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { parseMarketIndex, MarketIndexError } from '@deepseek-ai/dsh-plugin-market-index';

/** Largest accepted index file: DSH reader default maxBytes (134217728). */
export const MAX_BYTES = 128 * 1024 * 1024;

/** A rule violation with the JSON path of the offending value. */
export class Invalid extends Error {
  constructor(location, message) {
    super(`${location}: ${message}`);
    this.name = 'Invalid';
    this.location = location;
  }
}

/** JSON pointer such as /plugins/0/name to the validator's $.plugins[0].name style. */
export function pointerToJsonPath(pointer) {
  if (pointer === '' || pointer === '/') return '$';
  const parts = pointer.split('/').slice(1).map(part => part.replace(/~1/gu, '/').replace(/~0/gu, '~'));
  let path = '$';
  for (const part of parts) path += /^\d+$/u.test(part) ? `[${part}]` : `.${part}`;
  return path;
}

/** Steps 1–2: strict UTF-8 decoding within the reader's size bound. */
export function decodeIndexBytes(bytes, source = 'index') {
  if (bytes.byteLength > MAX_BYTES) {
    throw new Invalid(source, `is ${bytes.byteLength} bytes; DSH accepts at most ${MAX_BYTES} (the reader's default maxBytes)`);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Invalid(source, 'is not valid UTF-8; DSH requires a UTF-8 index');
  }
}

/** Step 3: JSON.parse with a clear error. */
export function parseIndexJson(text, source = 'index') {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Invalid(source, `is not valid JSON: ${error.message}`);
  }
}

/** Step 4: JSON Schema structural pass. */
export function validateSchema(document, schema) {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  if (!validate(document)) {
    const details = validate.errors
      .map(error => `${pointerToJsonPath(error.instancePath ?? '')} ${error.message ?? 'is invalid'}`)
      .join('; ');
    throw new Invalid('schema', details);
  }
}

export function loadSchemaFile(schemaPath) {
  let schema;
  try {
    schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
  } catch (error) {
    throw new Invalid(schemaPath, `schema file is not readable JSON (${error.message})`);
  }
  return schema;
}

/** Step 6: relative icon references must exist beside the index file, as they must on the static host. */
export function checkIconFiles(document, indexPath) {
  const base = dirname(resolve(indexPath));
  const plugins = Array.isArray(document.plugins) ? document.plugins : [];
  for (const [position, plugin] of plugins.entries()) {
    const icon = plugin?.icon;
    if (typeof icon !== 'string' || icon.startsWith('data:') || /^[a-z][a-z0-9+.-]*:/iu.test(icon)) continue;
    const at = `$.plugins[${position}].icon`;
    if (icon.startsWith('//')) continue; // Absolute URL resolved against the index URL scheme; no local file.
    if (icon.startsWith('/')) {
      throw new Invalid(at, `root-relative path "${icon}" resolves against the site origin, not beside index.json; use a path relative to index.json (for example "icons/foo.svg")`);
    }
    if (isAbsolute(icon)) throw new Invalid(at, `absolute path "${icon}" cannot resolve on a static host`);
    const target = resolve(base, icon);
    if (!existsSync(target)) throw new Invalid(at, `reference "${icon}" does not exist beside ${indexPath} (expected ${target})`);
    if (!statSync(target).isFile()) throw new Invalid(at, `reference "${icon}" is not a file`);
  }
}

/**
 * Steps 4–5 for an in-memory document: the official validator (authoritative), then
 * the JSON Schema structural pass.
 * Throws `Invalid` whose message names the JSON path of the first violated rule.
 */
export function validateIndexDocument(document, { indexUrl, schema }) {
  try {
    parseMarketIndex(document, indexUrl);
  } catch (error) {
    if (!(error instanceof MarketIndexError)) throw error;
    throw new Invalid(error.path, `${error.reason} (official validator: @deepseek-ai/dsh-plugin-market-index)`);
  }
  validateSchema(document, schema);
}

/**
 * Steps 1–6 for raw file bytes: strict UTF-8, JSON, schema, official rules, and
 * relative icon references resolved against `indexPath`'s directory.
 */
export function validateIndexBytes(bytes, { indexUrl, schema, indexPath, source = indexPath }) {
  const text = decodeIndexBytes(bytes, source);
  const document = parseIndexJson(text, source);
  validateIndexDocument(document, { indexUrl, schema });
  checkIconFiles(document, indexPath);
  return document;
}
