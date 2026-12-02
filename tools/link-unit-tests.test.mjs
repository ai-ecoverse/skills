import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { LINK_DIR, linkUnitTests, toolTests, wrapperFor } from './link-unit-tests.mjs';

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'link-unit-tests-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test('every tools/**/*.test.mjs is found, outside node_modules', () => {
  const root = tree({
    'tools/a.mjs': '',
    'tools/a.test.mjs': '',
    'tools/harness-evals/b.test.mjs': '',
    'tools/node_modules/x/c.test.mjs': '',
    'tools/d.test.js': '',
  });
  try {
    assert.deepEqual(toolTests(root), ['tools/a.test.mjs', 'tools/harness-evals/b.test.mjs']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a wrapper mirrors the test path under test/unit/tools and imports it relatively', () => {
  assert.deepEqual(wrapperFor('tools/a.test.mjs'), {
    wrapper: join(LINK_DIR, 'a.test.mjs'),
    text: "import '../../../tools/a.test.mjs';\n",
  });
  assert.deepEqual(wrapperFor('tools/harness-evals/b.test.mjs'), {
    wrapper: join(LINK_DIR, 'harness-evals', 'b.test.mjs'),
    text: "import '../../../../tools/harness-evals/b.test.mjs';\n",
  });
});

test('linking replaces stale wrappers and leaves the rest of test/unit alone', () => {
  const root = tree({
    'tools/a.test.mjs': '',
    'test/unit/tools/gone.test.mjs': "import '../../../tools/gone.test.mjs';\n",
    'test/unit/mine.test.mjs': 'keep\n',
  });
  try {
    assert.equal(linkUnitTests(root), 1);
    assert.equal(existsSync(join(root, 'test/unit/tools/gone.test.mjs')), false);
    assert.equal(
      readFileSync(join(root, 'test/unit/tools/a.test.mjs'), 'utf8'),
      "import '../../../tools/a.test.mjs';\n"
    );
    assert.equal(readFileSync(join(root, 'test/unit/mine.test.mjs'), 'utf8'), 'keep\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a linked wrapper runs the tools test it points at', () => {
  const root = tree({
    'tools/ok.test.mjs':
      "import test from 'node:test';\ntest('ran through the wrapper', () => {});\n",
  });
  try {
    linkUnitTests(root);
    const env = { ...process.env };
    for (const name of [
      'NODE_TEST_CONTEXT',
      'NODE_OPTIONS',
      'NODE_V8_COVERAGE',
      'SLICC_UNIT_TESTS',
    ])
      delete env[name];
    const run = spawnSync('node', ['--test', join(root, 'test/unit/tools/ok.test.mjs')], {
      encoding: 'utf8',
      env,
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /ran through the wrapper/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the CLI links the tools tests under the given root and prints a PASS verdict', () => {
  const tool = fileURLToPath(new URL('./link-unit-tests.mjs', import.meta.url));
  const root = tree({ 'tools/a.test.mjs': '' });
  try {
    const run = spawnSync('node', [tool, root], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(
      run.stderr,
      /^link-unit-tests: PASS 1 tools tests linked into test\/unit\/tools$/m
    );
    assert.equal(existsSync(join(root, 'test/unit/tools/a.test.mjs')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
