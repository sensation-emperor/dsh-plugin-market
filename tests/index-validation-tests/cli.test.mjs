/**
 * CLI tests: run scripts/validate-index.mjs and scripts/build-index.mjs as child
 * processes against fixture files, checking exit codes and diagnostics exactly
 * as a contributor or CI would see them.
 *
 * The child's console output is redirected into files by a cmd.exe batch file
 * (`> file 2>&1`), and cmd itself runs with `stdio: 'ignore'`. This avoids
 * inherited pipes, which sandboxed environments commonly block, while still
 * capturing everything the command prints.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bytes,
  baseDoc,
  basePlugin,
  INDEX_PATH,
  REPO_ROOT,
} from './fixtures.mjs';

const NODE = process.execPath;
const VALIDATE_SCRIPT = join(REPO_ROOT, 'scripts', 'validate-index.mjs');
const BUILD_SCRIPT = join(REPO_ROOT, 'scripts', 'build-index.mjs');

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-market-cli-'));
}

/**
 * Run a CLI script and capture its stdout and stderr via shell redirection
 * (`> file 2> file`). `shell: true` resolves to cmd.exe on Windows and /bin/sh
 * on Linux; both accept the same redirection syntax. The shell's own stdio is
 * ignored, so the tests never rely on inherited pipes, which sandboxed
 * environments commonly block. Returns { status, stdout, stderr }.
 */
function runCli(script, args) {
  const runDir = mkdtempSync(join(tmpdir(), 'dsh-market-run-'));
  const outFile = join(runDir, 'stdout.txt');
  const errFile = join(runDir, 'stderr.txt');
  const quote = path => `"${path}"`;
  const command = [
    quote(NODE), quote(script), ...args.map(quote),
    '>', quote(outFile), '2>', quote(errFile),
  ].join(' ');
  const result = spawnSync(command, {
    cwd: REPO_ROOT,
    shell: true,
    stdio: 'ignore',
    timeout: 120_000,
  });
  return {
    status: result.status,
    stdout: readFileSync(outFile, 'utf8'),
    stderr: readFileSync(errFile, 'utf8'),
  };
}

/** Expect exit 0; returns { stdout, stderr }. */
function expectOk(script, args) {
  const { status, stdout, stderr } = runCli(script, args);
  assert.equal(status, 0, `expected exit 0, got ${status}\nstdout: ${stdout}\nstderr: ${stderr}`);
  return { stdout, stderr };
}

/** Expect a failing run; returns combined output for pattern assertions. */
function expectFail(script, args, expectedStatus = 1) {
  const { status, stdout, stderr } = runCli(script, args);
  assert.equal(status, expectedStatus, `expected exit ${expectedStatus}, got ${status}\nstdout: ${stdout}\nstderr: ${stderr}`);
  return `${stdout}\n${stderr}`;
}

function writeFixture(dir, name, content) {
  const path = join(dir, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

function dirname(path) {
  return path.replace(/[\\/][^\\/]+$/u, '');
}

test('validate accepts the shipped catalog', () => {
  const { stdout } = expectOk(VALIDATE_SCRIPT, [INDEX_PATH]);
  assert.match(stdout, /valid/u);
  // The shipped index is the live catalog; assert the count it actually has.
  const count = JSON.parse(readFileSync(INDEX_PATH, 'utf8')).plugins.length;
  assert.match(stdout, new RegExp(`${count} plugin`));
});

test('validate rejects invalid JSON', () => {
  const dir = tempDir();
  const path = writeFixture(dir, 'index.json', '{ "format": 1,');
  const output = expectFail(VALIDATE_SCRIPT, [path]);
  assert.match(output, /not valid JSON/u);
});

test('validate rejects invalid UTF-8', () => {
  const dir = tempDir();
  const path = writeFixture(dir, 'index.json', Buffer.from([0x7b, 0xff, 0x7d]));
  const output = expectFail(VALIDATE_SCRIPT, [path]);
  assert.match(output, /not valid UTF-8/u);
});

test('validate rejects missing required properties', () => {
  const dir = tempDir();
  const path = writeFixture(dir, 'index.json', bytes({ format: 1, plugins: [] }));
  const output = expectFail(VALIDATE_SCRIPT, [path]);
  assert.match(output, /\$\.title/u);
});

test('validate rejects unsupported format versions', () => {
  const dir = tempDir();
  const path = writeFixture(dir, 'index.json', bytes({ format: 2, title: { en: 'x' }, plugins: [] }));
  const output = expectFail(VALIDATE_SCRIPT, [path]);
  assert.match(output, /format/u);
});

test('validate rejects duplicate plugin names', () => {
  const dir = tempDir();
  const path = writeFixture(dir, 'index.json', bytes(baseDoc({ plugins: [basePlugin(), basePlugin()] })));
  const output = expectFail(VALIDATE_SCRIPT, [path]);
  assert.match(output, /duplicates/u);
});

test('validate rejects invalid SemVer versions', () => {
  const dir = tempDir();
  const document = baseDoc({
    plugins: [basePlugin({ versions: [{ version: '1.0', publishTimestamp: 1767225600, source: { type: 'npm' } }] })],
  });
  const path = writeFixture(dir, 'index.json', bytes(document));
  const output = expectFail(VALIDATE_SCRIPT, [path]);
  assert.match(output, /exact SemVer/u);
});

test('validate rejects invalid Git commit hashes', () => {
  const dir = tempDir();
  const document = baseDoc({
    plugins: [basePlugin({
      versions: [{
        version: '1.0.0',
        publishTimestamp: 1767225600,
        source: { type: 'git', url: 'https://host.tld/repo', commit: 'zzz9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4' },
      }],
    })],
  });
  const path = writeFixture(dir, 'index.json', bytes(document));
  const output = expectFail(VALIDATE_SCRIPT, [path]);
  assert.match(output, /commit SHA/u);
});

test('validate rejects malformed installation sources', () => {
  const dir = tempDir();
  const document = baseDoc({
    plugins: [basePlugin({
      versions: [{
        version: '1.0.0',
        publishTimestamp: 1767225600,
        source: { type: 'git', url: 'ftp://host.tld/repo', commit: '3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4' },
      }],
    })],
  });
  const path = writeFixture(dir, 'index.json', bytes(document));
  const output = expectFail(VALIDATE_SCRIPT, [path]);
  assert.match(output, /https/u);
});

test('validate rejects invalid compatibility ranges', () => {
  const dir = tempDir();
  const document = baseDoc({
    plugins: [basePlugin({
      versions: [{
        version: '1.0.0',
        publishTimestamp: 1767225600,
        source: { type: 'npm' },
        engines: { dsh: 'workspace:*' },
      }],
    })],
  });
  const path = writeFixture(dir, 'index.json', bytes(document));
  const output = expectFail(VALIDATE_SCRIPT, [path]);
  assert.match(output, /workspace/u);
});

test('validate accepts a catalog with an existing relative icon', () => {
  const dir = tempDir();
  const path = writeFixture(dir, 'index.json', bytes(baseDoc({ plugins: [basePlugin({ icon: 'icons/ok.svg' })] })));
  writeFixture(dir, 'icons/ok.svg', '<svg/>');
  const { stdout } = expectOk(VALIDATE_SCRIPT, [path]);
  assert.match(stdout, /valid/u);
});

test('validate rejects broken relative icon references', () => {
  const dir = tempDir();
  const path = writeFixture(dir, 'index.json', bytes(baseDoc({ plugins: [basePlugin({ icon: 'icons/missing.svg' })] })));
  const output = expectFail(VALIDATE_SCRIPT, [path]);
  assert.match(output, /does not exist beside/u);
});

test('validate reports usage errors with exit 2', () => {
  const missing = join(tempDir(), 'nope.json');
  let output = expectFail(VALIDATE_SCRIPT, [missing], 2);
  assert.match(output, /not found/u);
  output = expectFail(VALIDATE_SCRIPT, [INDEX_PATH, '--bogus'], 2);
  output = expectFail(VALIDATE_SCRIPT, [INDEX_PATH, '--index-url', 'not-a-url'], 2);
  assert.match(output, /absolute URL/u);
});

test('build regenerates the catalog deterministically', () => {
  const dir = tempDir();
  const source = writeFixture(dir, 'plugins.json', bytes(baseDoc()));
  const output = join(dir, 'index.json');
  expectOk(BUILD_SCRIPT, [source, '--output', output]);
  const first = readFileSync(output, 'utf8');
  expectOk(BUILD_SCRIPT, [source, '--output', output]);
  assert.equal(readFileSync(output, 'utf8'), first);
  expectOk(BUILD_SCRIPT, [source, '--output', output, '--check']);
});

test('build --check reports a stale published index', () => {
  const dir = tempDir();
  const source = writeFixture(dir, 'plugins.json', bytes(baseDoc({ plugins: [basePlugin()] })));
  const output = writeFixture(dir, 'index.json', bytes(baseDoc()));
  const message = expectFail(BUILD_SCRIPT, [source, '--output', output, '--check']);
  assert.match(message, /Run "npm run build"/u);
});

test('build refuses unverified metadata and writes nothing', () => {
  const dir = tempDir();
  const source = writeFixture(dir, 'plugins.json', bytes(baseDoc({
    plugins: [basePlugin({ versions: [{ version: 'banana', publishTimestamp: 1767225600, source: { type: 'npm' } }] })],
  })));
  const output = join(dir, 'index.json');
  const message = expectFail(BUILD_SCRIPT, [source, '--output', output]);
  assert.match(message, /SemVer|banana/u);
  assert.throws(() => readFileSync(output), /ENOENT/u, 'nothing should be written on failure');
});

test('build warns about and drops unknown fields', () => {
  const dir = tempDir();
  const source = writeFixture(dir, 'plugins.json', bytes(baseDoc({
    someday: 'maybe',
    plugins: [basePlugin({ internalNote: 'drop me' })],
  })));
  const output = join(dir, 'index.json');
  expectOk(BUILD_SCRIPT, [source, '--output', output]);
  const document = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(document.someday, undefined);
  assert.equal(document.plugins[0].internalNote, undefined);
});

test('build --check passes when the shipped catalog is current', () => {
  expectOk(BUILD_SCRIPT, ['--check']);
});
