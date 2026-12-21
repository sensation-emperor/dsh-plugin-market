/**
 * Validation pipeline tests: strict UTF-8, JSON, JSON Schema, official validator
 * rules, and repository icon-reference checks.
 * The official @deepseek-ai/dsh-plugin-market-index rules are exercised through
 * the same pipeline the validate and build commands run.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  bytes,
  baseDoc,
  basePlugin,
  loadPipeline,
  loadSchema,
  INDEX_PATH,
} from './fixtures.mjs';

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-market-icon-'));
}

const pipeline = await loadPipeline();
const schema = await loadSchema();

function validateDoc(document) {
  pipeline.validateIndexDocument(document, { indexUrl: 'https://example.com/index.json', schema });
}

test('empty catalog passes the full pipeline', () => {
  const document = baseDoc();
  validateDoc(document);
});

test('empty catalog with metadata declarations passes', () => {
  validateDoc(baseDoc({
    description: { en: 'desc', zh: '描述' },
    metadata: {
      categories: { tools: { title: { en: 'Tools' } } },
      labels: { featured: { title: { en: 'Featured' } } },
      sortKeys: { github_stars: { title: { en: 'GitHub stars' }, order: 'desc' } },
    },
  }));
});

test('catalog with one plugin with npm and git versions passes', () => {
  validateDoc(baseDoc({
    plugins: [basePlugin({
      title: 'Test plugin',
      description: 'A plugin used only by tests.',
      versions: [
        { version: '1.1.0', publishTimestamp: 1767225600, source: { type: 'npm' }, engines: { dsh: '>=0.3.0-rc.2' } },
        { version: '1.0.0', publishTimestamp: 1767139200, source: { type: 'npm' } },
      ],
    })],
  }));
});

test('catalog with monorepo git plugin passes', () => {
  validateDoc(baseDoc({
    plugins: [basePlugin({
      name: '@scope/dsh-monorepo',
      versions: [
        {
          version: '0.3.0',
          publishTimestamp: 1767225600,
          source: {
            type: 'git',
            url: 'https://gitlab.example.com/team/dsh-plugins',
            commit: '3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4',
            path: 'packages/bar',
          },
        },
      ],
    })],
  }));
});

test('index with relative icon passes when the file exists beside the index', () => {
  const dir = tempDir();
  mkdirSync(join(dir, 'icons'), { recursive: true });
  writeFileSync(join(dir, 'icons', 'foo.svg'), '<svg/>');
  const document = baseDoc({ plugins: [basePlugin({ icon: 'icons/foo.svg' })] });
  pipeline.checkIconFiles(document, join(dir, 'index.json'));
});

test('invalid JSON text fails with a clear message', () => {
  assert.throws(
    () => pipeline.parseIndexJson('{ "format": 1,'),
    error => error instanceof pipeline.Invalid && /not valid JSON/u.test(error.message),
  );
});

test('invalid UTF-8 fails', () => {
  assert.throws(
    () => pipeline.decodeIndexBytes(Buffer.from([0xff, 0xfe])),
    error => error instanceof pipeline.Invalid && /not valid UTF-8/u.test(error.message),
  );
});

test('oversized payload fails the size bound', () => {
  const big = Buffer.alloc(pipeline.MAX_BYTES + 1, 0x20);
  assert.throws(
    () => pipeline.decodeIndexBytes(big),
    error => error instanceof pipeline.Invalid && /at most/u.test(error.message),
  );
});

test('exactly MAX_BYTES of valid JSON is accepted', () => {
  const filler = ' '.repeat(pipeline.MAX_BYTES - 53);
  const text = `{"format":1,"title":{"en":"x"},"plugins":[],"pad":"${filler}"}`;
  assert.equal(text.length, pipeline.MAX_BYTES);
  const document = pipeline.parseIndexJson(pipeline.decodeIndexBytes(bytes(text)));
  pipeline.validateIndexDocument(document, { indexUrl: 'https://example.com/index.json', schema });
});

test('missing required root property fails', () => {
  assert.throws(() => validateDoc({ format: 1, plugins: [] }), /\$\.title/u);
  assert.throws(() => validateDoc({ format: 1, title: { en: 'x' } }), /\$\.plugins/u);
});

test('unsupported format version fails', () => {
  assert.throws(() => validateDoc({ format: 2, title: { en: 'x' }, plugins: [] }), /format/u);
  assert.throws(() => validateDoc({ format: '1', title: { en: 'x' }, plugins: [] }), /format/u);
  assert.throws(() => validateDoc({ title: { en: 'x' }, plugins: [] }), /format/u);
});

test('invalid localized text fails', () => {
  assert.throws(() => validateDoc(baseDoc({ title: { de: 'Nein' } })), /en/u);
  assert.throws(() => validateDoc(baseDoc({ title: '' })), /non-whitespace/u);
  assert.throws(() => validateDoc(baseDoc({ title: { en: '   ' } })), /non-whitespace/u);
  assert.throws(() => validateDoc(baseDoc({ title: { 'EN': 'x' } })), /language id/u);
  assert.throws(() => validateDoc(baseDoc({ title: { 'en-US-x': 'x' } })), /language id/u);
  assert.throws(() => validateDoc(baseDoc({ title: { en: 5 } })), /string/u);
});

test('valid language ids pass', () => {
  validateDoc(baseDoc({ title: { en: 'x', zh: '甲', 'pt-br': 'x', 'zh-hant': 'x' } }));
});

test('duplicate plugin names fail', () => {
  assert.throws(
    () => validateDoc(baseDoc({ plugins: [basePlugin(), basePlugin()] })),
    error => error instanceof pipeline.Invalid && /duplicates/u.test(error.message),
  );
});

test('invalid npm package names fail', () => {
  for (const name of ['Dsh-Plugin', '@Scope/plugin', 'has space', '@scope/', './escape']) {
    assert.throws(
      () => validateDoc(baseDoc({ plugins: [basePlugin({ name })] })),
      () => true,
      `expected rejection for name ${JSON.stringify(name)}`,
    );
  }
});

test('plugin with empty versions array fails', () => {
  assert.throws(
    () => validateDoc(baseDoc({ plugins: [basePlugin({ versions: [] })] })),
    /non-empty/u,
  );
});

test('duplicate plugin versions fail', () => {
  assert.throws(
    () => validateDoc(baseDoc({
      plugins: [basePlugin({
        versions: [
          { version: '1.0.0', publishTimestamp: 1767225600, source: { type: 'npm' } },
          { version: '1.0.0', publishTimestamp: 1767225601, source: { type: 'npm' } },
        ],
      })],
    })),
    /duplicates/u,
  );
});

test('invalid SemVer versions fail', () => {
  for (const version of ['1.0', 'v1.0.0', '1.0.0.0', '01.0.0', '1.0.0-', '1.0.0+', '1.0.0-01', 'not-a-version']) {
    assert.throws(
      () => validateDoc(baseDoc({
        plugins: [basePlugin({
          versions: [{ version, publishTimestamp: 1767225600, source: { type: 'npm' } }],
        })],
      })),
      () => true,
      `expected rejection for version ${JSON.stringify(version)}`,
    );
  }
});

test('valid prerelease and build versions pass', () => {
  validateDoc(baseDoc({
    plugins: [basePlugin({
      versions: [
        { version: '1.0.0-rc.1', publishTimestamp: 1767225600, source: { type: 'npm' } },
        { version: '0.2.0-rc.2', publishTimestamp: 1767139200, source: { type: 'npm' } },
        { version: '0.1.0+build.5', publishTimestamp: 1767052800, source: { type: 'npm' } },
      ],
    })],
  }));
});

test('invalid publish timestamps fail', () => {
  const make = timestamp => baseDoc({
    plugins: [basePlugin({ versions: [{ version: '1.0.0', publishTimestamp: timestamp, source: { type: 'npm' } }] })],
  });
  assert.throws(() => validateDoc(make(-1)), /publishTimestamp/u);
  assert.throws(() => validateDoc(make(1e11)), /publishTimestamp/u);
  assert.throws(() => validateDoc(make(1.5)), /publishTimestamp/u);
  assert.throws(() => validateDoc(make('1767225600')), /publishTimestamp/u);
  assert.throws(() => validateDoc(make(Number.MAX_SAFE_INTEGER + 1)), /publishTimestamp/u);
  validateDoc(make(0));
  validateDoc(make(1767225600));
});

test('malformed install sources fail', () => {
  const make = source => baseDoc({
    plugins: [basePlugin({ versions: [{ version: '1.0.0', publishTimestamp: 1767225600, source }] })],
  });
  assert.throws(() => validateDoc(make({ type: 'tarball' })), /npm.*git/u);
  assert.throws(() => validateDoc(make({ type: 'git', url: 'https://host.tld/repo', commit: 'nothex' })), /commit/u);
  assert.throws(() => validateDoc(make({ type: 'git', url: 'https://host.tld/repo', commit: '3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4'.toUpperCase() })), /commit/u);
  assert.throws(() => validateDoc(make({ type: 'git', url: 'https://host.tld/repo', commit: '3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b' })), /commit/u);
  assert.throws(() => validateDoc(make({ type: 'git', url: 'https://host.tld/repo' })), /commit/u);
  assert.throws(() => validateDoc(make({ type: 'git', url: 'http://host.tld/repo', commit: '3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4' })), /https/u);
  assert.throws(() => validateDoc(make({ type: 'git', url: 'https://user:pass@host.tld/repo', commit: '3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4' })), /credentials/u);
  assert.throws(() => validateDoc(make({ type: 'git', url: 'https://host.tld/repo?ref=main', commit: '3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4' })), /query/u);
  assert.throws(() => validateDoc(make({ type: 'git', url: 'https://host.tld/repo#main', commit: '3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4' })), /fragment/u);
  assert.throws(() => validateDoc(make({ type: 'git', url: 'https://host.tld/files/plugin.tgz', commit: '3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4' })), /tarball/u);
  assert.throws(() => validateDoc(make({ type: 'git', url: 'https://host.tld/repo', commit: '3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4', path: '../escape' })), /path/u);
  assert.throws(() => validateDoc(make({ type: 'git', url: 'https://host.tld/repo', commit: '3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4', path: 'a//b' })), /path/u);
  assert.throws(() => validateDoc(make({ type: 'npm', registry: 'notaurl' })), /absolute URL/u);
  assert.throws(() => validateDoc(make({ type: 'npm', registry: 'ftp://host.tld' })), /https/u);
  assert.throws(() => validateDoc(baseDoc({ plugins: [basePlugin({ versions: [{ version: '1.0.0', publishTimestamp: 1767225600 }] })] })), /source/u);
  assert.throws(() => validateDoc(make(null)), /object/u);
});

test('git install targets pin commit and path', async () => {
  const { marketInstallTarget } = await import('@deepseek-ai/dsh-plugin-market-index');
  assert.deepEqual(
    marketInstallTarget('dsh-plugin-test', { version: '1.0.0', source: { type: 'git', url: 'https://host.tld/repo', commit: '3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4' } }),
    { spec: 'git+https://host.tld/repo.git#3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4' },
  );
  assert.deepEqual(
    marketInstallTarget('dsh-plugin-test', { version: '1.0.0', source: { type: 'git', url: 'https://host.tld/repo', commit: '3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4', path: 'packages/foo' } }),
    { spec: 'git+https://host.tld/repo.git#3f9c2e1d8a4b6c0e7f1a2b3c4d5e6f708192a3b4&path:/packages/foo' },
  );
});

test('invalid compatibility ranges fail', () => {
  const make = dsh => baseDoc({
    plugins: [basePlugin({
      versions: [{ version: '1.0.0', publishTimestamp: 1767225600, source: { type: 'npm' }, engines: { dsh } }],
    })],
  });
  assert.throws(() => validateDoc(make('workspace:*')), /workspace/u);
  assert.throws(() => validateDoc(make('not a range')), /SemVer/u);
  assert.throws(() => validateDoc(make(5)), /string/u);
  validateDoc(make('>=0.2.0-rc.2'));
  validateDoc(make('^0.3.0-rc.2'));
  validateDoc(make('*'));
  validateDoc(make('>=0.2.0-rc.2 <0.4.0'));
});

test('undeclared category, label, and sort key fail', () => {
  const withMeta = plugin => baseDoc({
    metadata: { categories: { tools: { title: { en: 'Tools' } } } },
    plugins: [plugin],
  });
  assert.throws(
    () => validateDoc(withMeta(basePlugin({ metadata: { category: 'undeclared' } }))),
    /undeclared id/u,
  );
  assert.throws(
    () => validateDoc(withMeta(basePlugin({ metadata: { labels: ['nope'] } }))),
    /undeclared id/u,
  );
  assert.throws(
    () => validateDoc(withMeta(basePlugin({ metadata: { sortKeys: { stars: 5 } } }))),
    /undeclared id/u,
  );
});

test('null sort values pass and zero is retained; non-finite numbers fail', () => {
  const document = baseDoc({
    metadata: { sortKeys: { github_stars: { title: { en: 'GitHub stars' }, order: 'desc' } } },
    plugins: [basePlugin({ metadata: { sortKeys: { github_stars: 0 }, keywords: null, labels: null } })],
  });
  validateDoc(document);
  assert.throws(
    () => validateDoc(baseDoc({
      metadata: { sortKeys: { github_stars: { title: { en: 's' }, order: 'desc' } } },
      plugins: [basePlugin({ metadata: { sortKeys: { github_stars: Number.NaN } } })],
    })),
    /finite/u,
  );
});

test('repeated labels fail', () => {
  assert.throws(
    () => validateDoc(baseDoc({
      metadata: { labels: { a: { title: { en: 'A' } } } },
      plugins: [basePlugin({ metadata: { labels: ['a', 'a'] } })],
    })),
    /duplicate|repeat/u,
  );
});

test('broken relative icon references fail', () => {
  const document = baseDoc({ plugins: [basePlugin({ icon: 'icons/missing.svg' })] });
  assert.throws(
    () => pipeline.checkIconFiles(document, INDEX_PATH),
    error => error instanceof pipeline.Invalid && /does not exist/u.test(error.message),
  );
});

test('root-relative icon references are rejected by the repo check', () => {
  const document = baseDoc({ plugins: [basePlugin({ icon: '/icons/foo.svg' })] });
  assert.throws(
    () => pipeline.checkIconFiles(document, INDEX_PATH),
    error => error instanceof pipeline.Invalid && /root-relative/u.test(error.message),
  );
});

test('inline data icon passes the icon file check', () => {
  const document = baseDoc({
    plugins: [basePlugin({ icon: 'data:image/svg+xml;base64,PHN2Zy8+' })],
  });
  pipeline.checkIconFiles(document, '/anywhere/index.json');
});

test('oversized inline icons fail', () => {
  const big = Buffer.alloc(33 * 1024, 0x41).toString('base64');
  assert.throws(
    () => validateDoc(baseDoc({ plugins: [basePlugin({ icon: `data:image/png;base64,${big}` })] })),
    /32 KiB/u,
  );
});

test('bad icon media types fail', () => {
  for (const icon of ['data:text/plain;base64,AAAA', 'data:image/png,AAAA', 'data:image/png;base64,!!!!', 'data:image/png;base64,', 'data:image/png;base64,A']) {
    assert.throws(
      () => validateDoc(baseDoc({ plugins: [basePlugin({ icon })] })),
      () => true,
      `expected rejection for icon ${JSON.stringify(icon)}`,
    );
  }
});

test('cross-origin icons must be https', () => {
  assert.throws(
    () => validateDoc(baseDoc({ plugins: [basePlugin({ icon: 'http://cdn.example.com/x.png' })] })),
    /https/u,
  );
  validateDoc(baseDoc({ plugins: [basePlugin({ icon: 'https://cdn.example.com/x.png' })] }));
  validateDoc(baseDoc({ plugins: [basePlugin({ icon: '//cdn.example.com/x.png' })] }));
});

test('invalid homepage and repository URLs fail', () => {
  assert.throws(() => validateDoc(baseDoc({ plugins: [basePlugin({ homepage: 'notaurl' })] })), /absolute URL/u);
  assert.throws(() => validateDoc(baseDoc({ plugins: [basePlugin({ homepage: 'ftp://host.tld/x' })] })), /https.*http/u);
  assert.throws(() => validateDoc(baseDoc({ plugins: [basePlugin({ repository: { url: 'notaurl' } })] })), /absolute URL/u);
  assert.throws(() => validateDoc(baseDoc({ plugins: [basePlugin({ repository: { url: 'https://host.tld/x?a=b' } })] })), /query/u);
});

test('unknown root and plugin fields are ignored, like DSH', () => {
  validateDoc(baseDoc({ customFutureField: { ok: true }, plugins: [basePlugin({ futureThing: 1 })] }));
});
