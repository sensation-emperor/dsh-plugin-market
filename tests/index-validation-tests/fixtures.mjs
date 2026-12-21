/**
 * Shared helpers for the index validation tests.
 * Documents are built in memory; `bytes()` encodes them exactly as they would
 * be served, and `writeTemp()` materializes files for icon and CLI checks.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(TEST_DIR, '..', '..');
export const SCHEMA_PATH = join(REPO_ROOT, 'schemas', 'index.schema.json');
export const INDEX_PATH = join(REPO_ROOT, 'index.json');
export const INDEX_URL = 'https://example.com/index.json';

/** A minimal valid format-1 document. `overrides` are shallow-merged at the root. */
export function baseDoc(overrides = {}) {
  return {
    format: 1,
    title: { en: 'Test market' },
    plugins: [],
    ...overrides,
  };
}

/** A minimal valid plugin entry. */
export function basePlugin(overrides = {}) {
  return {
    name: 'dsh-plugin-test',
    versions: [
      { version: '1.0.0', publishTimestamp: 1767225600, source: { type: 'npm' } },
    ],
    ...overrides,
  };
}

/** Encode a document (or raw string) the way a static host would deliver it. */
export function bytes(document) {
  return Buffer.from(typeof document === 'string' ? document : JSON.stringify(document), 'utf8');
}

/** A fresh writable directory for fixture files. */
export function tempDir(prefix = 'dsh-market-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Write a file into a temp dir; returns its absolute path. */
export function writeTemp(dir, name, content) {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

export async function loadPipeline() {
  return import(pathToFileURL(join(REPO_ROOT, 'scripts', 'lib', 'validate-pipeline.mjs')).href);
}

export async function loadSchema() {
  return JSON.parse(await import('node:fs').then(fs => fs.readFileSync(SCHEMA_PATH, 'utf8')));
}
