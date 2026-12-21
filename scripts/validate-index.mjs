#!/usr/bin/env node
/**
 * Validate a DSH plugin market index (format 1).
 *
 * Runs the shared validation pipeline in scripts/lib/validate-pipeline.mjs, which
 * mirrors how DSH itself reads an index: strict UTF-8, size bound, JSON parse,
 * the official @deepseek-ai/dsh-plugin-market-index rules (authoritative; the
 * messages DSH reports), the JSON Schema structural pass, and repository
 * icon-reference checks. It never executes plugin code and never touches the
 * network.
 *
 * Usage:
 *   node scripts/validate-index.mjs [index-path] [--index-url <url>] [--schema <path>]
 *
 * Exit codes: 0 valid, 1 invalid, 2 usage or IO error.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { readFileSync } from 'node:fs';
import {
  Invalid,
  loadSchemaFile,
  validateIndexBytes,
} from './lib/validate-pipeline.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

/** URL context used to resolve relative icon references during local validation. */
const DEFAULT_INDEX_URL = 'https://example.com/index.json';

function usage(code = 2) {
  console.error(`Usage: node scripts/validate-index.mjs [index-path] [--index-url <url>] [--schema <path>]

  index-path        path to the index JSON file (default: index.json at the repository root)
  --index-url <url> absolute URL the index is published at; relative icon references
                    resolve against it (default: ${DEFAULT_INDEX_URL})
  --schema <path>   JSON Schema used for the structural pass (default: schemas/index.schema.json)

Exit codes: 0 valid, 1 invalid, 2 usage or IO error.`);
  process.exit(code);
}

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--index-url' || arg === '--schema') {
      const value = argv[++i];
      if (value === undefined) usage();
      options[arg.slice(2)] = value;
    } else if (arg === '--help' || arg === '-h') {
      usage(0);
    } else if (arg.startsWith('--')) {
      usage();
    } else {
      positional.push(arg);
    }
  }
  if (positional.length > 1) usage();
  return {
    indexPath: positional[0] ?? join(REPO_ROOT, 'index.json'),
    indexUrl: options['index-url'] ?? DEFAULT_INDEX_URL,
    schemaPath: options.schema ?? join(REPO_ROOT, 'schemas', 'index.schema.json'),
  };
}

function main() {
  const { indexUrl, indexPath, schemaPath } = parseArgs(process.argv.slice(2));

  if (!URL.canParse(indexUrl)) {
    console.error(`error: --index-url must be an absolute URL, got ${JSON.stringify(indexUrl)}`);
    process.exit(2);
  }
  if (!existsSync(indexPath)) {
    console.error(`error: index file not found: ${indexPath}`);
    process.exit(2);
  }
  if (!existsSync(schemaPath)) {
    console.error(`error: schema file not found: ${schemaPath}`);
    process.exit(2);
  }

  let bytes;
  try {
    bytes = readFileSync(indexPath);
  } catch (error) {
    console.error(`error: cannot read ${indexPath}: ${error.message}`);
    process.exit(2);
  }

  let schema;
  try {
    schema = loadSchemaFile(schemaPath);
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(2);
  }

  try {
    const document = validateIndexBytes(bytes, {
      indexUrl,
      schema,
      indexPath: resolve(indexPath),
    });
    const pluginCount = Array.isArray(document.plugins) ? document.plugins.length : 0;
    console.log(`${indexPath}: valid — DSH plugin market index format 1, ${pluginCount} plugin${pluginCount === 1 ? '' : 's'}${pluginCount === 0 ? ' (empty catalog)' : ''}`);
    process.exit(0);
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;
    console.error(`${indexPath}: INVALID — ${error.message}`);
    console.error('  (rules: schemas/index.schema.json and @deepseek-ai/dsh-plugin-market-index, the validator DSH applies)');
    process.exit(1);
  }
}

main();
