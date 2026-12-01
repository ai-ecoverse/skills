import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const which = (name) =>
  spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
const BASH = which('bash');
const DIRNAME = which('dirname');

async function script(path, body) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/usr/bin/env bash\n${body}\n`);
  await chmod(path, 0o755);
}

async function sandbox(t, machine) {
  const root = await mkdtemp(join(tmpdir(), 'biome-sh-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'tools'));
  await cp(join(REPO_ROOT, 'tools/biome.sh'), join(root, 'tools/biome.sh'));
  await script(
    join(root, 'node_modules/.bin/biome'),
    `echo "launcher BIOME_BINARY=\${BIOME_BINARY:-unset} args=$*"`
  );
  await script(join(root, 'fake/uname'), `echo ${machine}`);
  await symlink(DIRNAME, join(root, 'fake/dirname'));
  return root;
}

function run(root, extraPath, env = {}) {
  const base = [join(root, 'fake'), ...extraPath];
  return spawnSync(BASH, [join(root, 'tools/biome.sh'), 'ci', 'x.json'], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: [join(root, 'node_modules/.bin'), ...base].join(':'), HOME: root, ...env },
  });
}

test('on a host it runs the launcher untouched', async (t) => {
  const root = await sandbox(t, 'x86_64');
  const r = run(root, []);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'launcher BIOME_BINARY=unset args=ci x.json');
});

test('in seven it points the launcher at the biome command, not at node_modules/.bin', async (t) => {
  const root = await sandbox(t, 'wasm32');
  const kernel = join(root, 'kernel-bin');
  await script(join(kernel, 'biome'), 'echo kernel');
  const r = run(root, [kernel]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), `launcher BIOME_BINARY=${kernel}/biome args=ci x.json`);
});

test('an explicit BIOME_BINARY wins', async (t) => {
  const root = await sandbox(t, 'wasm32');
  const r = run(root, [], { BIOME_BINARY: '/opt/biome' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'launcher BIOME_BINARY=/opt/biome args=ci x.json');
});

test('in seven without the biome command it says what to install', async (t) => {
  const root = await sandbox(t, 'wasm32');
  const r = run(root, []);
  assert.equal(r.status, 127);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /pnpm add -g @ai-ecoverse\/wasi-biome/);
});

test('npm scripts and lint-jsh go through tools/biome.sh', async () => {
  const pkg = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8'));
  for (const name of ['format', 'check', 'lint']) {
    assert.doesNotMatch(pkg.scripts[name], /(^|&& )biome /, name);
    assert.match(pkg.scripts[name], /bash tools\/biome\.sh /, name);
  }
  const lint = await readFile(join(REPO_ROOT, 'tools/lint-jsh.sh'), 'utf8');
  assert.match(lint, /export BIOME_BIN="\$\{BIOME_BIN:-\$PWD\/tools\/biome\.sh\}"/);
});
