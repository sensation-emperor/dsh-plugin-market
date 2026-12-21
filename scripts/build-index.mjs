#!/usr/bin/env node
/**
 * Build the published DSH plugin market index from verified plugin metadata.
 *
 * Input : a hand-maintained source catalog (default sources/plugins.json) whose entries
 *         carry only facts a publisher has verified: exact package names, exact SemVer
 *         versions, real publish timestamps, npm or commit-pinned Git sources, and
 *         display metadata.
 * Output: the published index (default index.json at the repository root), validated
 *         with the same pipeline as `npm run validate` before anything is written.
 *
 * Principles:
 *   - The script never invents, fetches, or infers data. Nothing is looked up from
 *     npm or Git; if a fact is not in the source file, it is not in the index.
 *   - Plugin order is the publisher's default order and is preserved exactly.
 *   - Versions are ordered by descending SemVer precedence, like DSH's reader does.
 *   - Output is deterministic: stable key order, 2-space indent, trailing newline.
 *   - Icon files are not copied or renamed: entries reference paths relative to the
 *     published index.json (for example "icons/foo.svg"), and the icon files live at
 *     the repository root, published side by side with index.json.
 *   - Plugin code is never executed; the network is never contacted.
 *
 * Usage:
 *   node scripts/build-index.mjs [source-path] [--output <path>] [--check] [--index-url <url>]
 *
 *   --check  build in memory and compare with the output file byte for byte;
 *            exit 1 with an instruction when the published index is stale.
 *
 * Exit codes: 0 built (or up to date), 1 validation or staleness failure, 2 usage or IO error.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import semver from 'semver';
import {
  Invalid,
  validateIndexDocument,
  checkIconFiles,
} from './lib/validate-pipeline.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

const DEFAULT_SOURCE = join(REPO_ROOT, 'sources', 'plugins.json');
const DEFAULT_OUTPUT = join(REPO_ROOT, 'index.json');
const DEFAULT_SCHEMA = join(REPO_ROOT, 'schemas', 'index.schema.json');
const DEFAULT_INDEX_URL = 'https://example.com/index.json';

/** Root fields the format defines; anything else in the source is reported and dropped. */
const ROOT_FIELDS = ['format', 'title', 'description', 'metadata', 'plugins'];
/** Plugin fields the format defines; anything else is reported and dropped. */
const PLUGIN_FIELDS = ['name', 'title', 'description', 'icon', 'author', 'homepage', 'repository', 'metadata', 'versions'];

function usage(code = 2) {
  console.error(`Usage: node scripts/build-index.mjs [source-path] [--output <path>] [--check] [--index-url <url>]

  source-path       verified plugin metadata (default: sources/plugins.json)
  --output <path>   published index file (default: index.json at the repository root)
  --check           verify the published index is current; do not write
  --index-url <url> absolute URL the index is published at (default: ${DEFAULT_INDEX_URL})

Exit codes: 0 built or up to date, 1 validation or staleness failure, 2 usage or IO error.`);
  process.exit(code);
}

function parseArgs(argv) {
  const positional = [];
  const options = { output: DEFAULT_OUTPUT, check: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--output' || arg === '--index-url') {
      const value = argv[++i];
      if (value === undefined) usage();
      options[arg.slice(2)] = value;
    } else if (arg === '--check') {
      options.check = true;
    } else if (arg === '--help' || arg === '-h') {
      usage(0);
    } else if (arg.startsWith('--')) {
      usage();
    } else {
      positional.push(arg);
    }
  }
  if (positional.length > 1) usage();
  options.source = positional[0] ?? DEFAULT_SOURCE;
  return options;
}

function warnUnknownFields(object, allowed, at) {
  const unknown = Object.keys(object).filter(key => !allowed.includes(key));
  if (unknown.length > 0) {
    console.warn(`warning: ${at} drops unknown field(s) ${unknown.map(key => JSON.stringify(key)).join(', ')}; DSH ignores them, and the published index carries only format fields`);
  }
  return unknown;
}

/** Sort one plugin's versions by descending SemVer precedence; fail early on unusable input. */
function orderVersions(entry, position) {
  const versions = entry.versions;
  const at = `$.plugins[${position}].versions`;
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new Invalid(at, 'must be a non-empty array');
  }
  for (const [index, version] of versions.entries()) {
    const versionAt = `${at}[${index}].version`;
    if (version === null || typeof version !== 'object' || Array.isArray(version)) {
      throw new Invalid(`${at}[${index}]`, 'must be an object');
    }
    if (typeof version.version !== 'string' || semver.valid(version.version, { loose: false }) === null) {
      throw new Invalid(versionAt, 'must be an exact SemVer version');
    }
  }
  return [...versions].sort((left, right) => semver.rcompare(left.version, right.version));
}

/** Build the published document from the source catalog without inventing anything. */
function buildDocument(source, sourcePath) {
  if (source === null || typeof source !== 'object' || Array.isArray(source)) {
    throw new Invalid(sourcePath, 'source catalog must be a JSON object');
  }
  warnUnknownFields(source, ROOT_FIELDS, sourcePath);

  const document = { format: 1 };
  if (source.title !== undefined) document.title = source.title;
  if (source.description !== undefined) document.description = source.description;
  if (source.metadata !== undefined) document.metadata = source.metadata;

  const entries = source.plugins ?? [];
  if (!Array.isArray(entries)) throw new Invalid(`${sourcePath}: $.plugins`, 'must be an array');
  const plugins = entries.map((entry, position) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Invalid(`$.plugins[${position}]`, 'must be an object');
    }
    warnUnknownFields(entry, PLUGIN_FIELDS, `$.plugins[${position}]`);
    const plugin = {};
    for (const field of PLUGIN_FIELDS) {
      if (entry[field] === undefined) continue;
      plugin[field] = field === 'versions' ? orderVersions(entry, position) : entry[field];
    }
    return plugin;
  });
  document.plugins = plugins;
  return document;
}

function serialize(document) {
  return `${JSON.stringify(document, null, 2)}\n`;
}

function main() {
  const { source: sourcePath, output, check, indexUrl = DEFAULT_INDEX_URL } = parseArgs(process.argv.slice(2));

  if (!URL.canParse(indexUrl)) {
    console.error(`error: --index-url must be an absolute URL, got ${JSON.stringify(indexUrl)}`);
    process.exit(2);
  }
  if (!existsSync(sourcePath)) {
    console.error(`error: source catalog not found: ${sourcePath}`);
    console.error('       create it as described in docs/adding-plugins.md, or pass a source path.');
    process.exit(2);
  }

  let source;
  try {
    source = JSON.parse(readFileSync(sourcePath, 'utf8'));
  } catch (error) {
    console.error(`${sourcePath}: not readable JSON: ${error.message}`);
    process.exit(1);
  }

  let document;
  let text;
  try {
    document = buildDocument(source, sourcePath);
    text = serialize(document);
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;
    console.error(`${sourcePath}: INVALID — ${error.message}`);
    process.exit(1);
  }

  const schema = JSON.parse(readFileSync(DEFAULT_SCHEMA, 'utf8'));
  try {
    validateIndexDocument(document, { indexUrl, schema });
    checkIconFiles(document, output);
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;
    console.error(`${output}: built index is INVALID — ${error.message}`);
    console.error('       nothing was written; fix the source catalog and run again.');
    process.exit(1);
  }

  if (check) {
    if (!existsSync(output)) {
      console.error(`${output}: missing. Run "npm run build" to publish the index from ${sourcePath}.`);
      process.exit(1);
    }
    const current = readFileSync(output);
    if (current.equals(Buffer.from(text, 'utf8'))) {
      console.log(`${output}: up to date with ${sourcePath} (${document.plugins.length} plugin${document.plugins.length === 1 ? '' : 's'}).`);
      process.exit(0);
    }
    console.error(`${output}: differs from what ${sourcePath} produces. Run "npm run build" to regenerate it.`);
    process.exit(1);
  }

  writeFileSync(output, text, 'utf8');
  console.log(`${output}: built from ${sourcePath} — format 1, ${document.plugins.length} plugin${document.plugins.length === 1 ? '' : 's'}, validated before write.`);
  process.exit(0);
}

main();
