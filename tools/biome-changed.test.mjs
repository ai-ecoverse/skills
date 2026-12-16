import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dump, load } from 'js-yaml';

import { changedFiles, globRegExp, hookFilter, run } from './biome-changed.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHARED_HOOKS = join(REPO_ROOT, 'node_modules/@ai-ecoverse/slicc-shared-web/lefthook.yml');
const COPIED = [
  'tools/biome.sh',
  'tools/biome-changed.mjs',
  'tools/expect-verdict.sh',
  'tools/is-main.mjs',
  'biome.json',
  'lefthook.yml',
];
const BAD = 'export const  x = {a:1}\n';
const GOOD = 'export const x = { a: 1 };\n';
const OLD_BAD = 'skills/old/bad.js';

function cleanEnv(home) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.startsWith('GIT_') &&
        !key.startsWith('GITHUB_') &&
        !key.startsWith('LEFTHOOK') &&
        key !== 'LINT_BASE'
    )
  );
  return {
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: home,
    GIT_CONFIG_GLOBAL: join(home, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  };
}

function git(cwd, env, ...args) {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

const gitOk = (cwd, env, ...args) => spawnSync('git', args, { cwd, env }).status === 0;

async function put(root, files) {
  for (const [path, body] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), body);
  }
}

const linkModules = (root) => symlink(join(REPO_ROOT, 'node_modules'), join(root, 'node_modules'));

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'biome-changed-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  await mkdir(home);
  await writeFile(join(home, 'gitconfig'), '');
  const env = cleanEnv(home);
  const origin = join(dir, 'origin.git');
  const work = join(dir, 'work');
  const url = pathToFileURL(origin).href;
  git(dir, env, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, env, 'init', '-q', '-b', 'main', work);
  for (const file of COPIED) {
    await mkdir(dirname(join(work, file)), { recursive: true });
    await cp(join(REPO_ROOT, file), join(work, file));
  }
  const files = {
    '.gitignore': 'node_modules\n',
    'test/ok.mjs': GOOD,
    '.releaserc.json': '{}\n',
    'renovate.json': '{}\n',
    [OLD_BAD]: BAD,
  };
  await put(work, files);
  await linkModules(work);
  git(work, env, 'add', '--', ...COPIED, ...Object.keys(files));
  git(work, env, 'commit', '-q', '-m', 'base');
  git(work, env, 'remote', 'add', 'origin', url);
  git(work, env, 'push', '-q', 'origin', 'main');
  git(work, env, 'fetch', '-q', 'origin');
  git(work, env, 'remote', 'set-head', 'origin', 'main');
  git(work, env, 'checkout', '-q', '-b', 'feature');
  return { dir, env, url, work, main: git(work, env, 'rev-parse', 'HEAD') };
}

async function commit(fx, cwd, files = {}, removed = []) {
  await put(cwd, files);
  if (Object.keys(files).length) git(cwd, fx.env, 'add', '--', ...Object.keys(files));
  if (removed.length) git(cwd, fx.env, 'rm', '-q', '--', ...removed);
  git(cwd, fx.env, 'commit', '-q', '-m', 'change');
  return git(cwd, fx.env, 'rev-parse', 'HEAD');
}

function check(root, env) {
  let output = '';
  const write = { write: (text) => (output += text) };
  const status = run({ root, env, out: write, err: write });
  return { status, output };
}

async function lintBiomeSteps() {
  const pkg = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8'));
  const steps = pkg.scripts.lint.split(' && ').filter((step) => /biome/.test(step));
  assert.ok(steps.length > 0, 'npm run lint runs biome');
  return steps.join(' && ');
}

async function runLint(fx) {
  const script = await lintBiomeSteps();
  const r = spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
    cwd: fx.work,
    env: fx.env,
    encoding: 'utf8',
  });
  return { status: r.status, output: r.stdout + r.stderr };
}

async function shallowCheckout(fx, name, ref) {
  const dir = join(fx.dir, name);
  git(fx.dir, fx.env, 'init', '-q', dir);
  git(dir, fx.env, 'remote', 'add', 'origin', fx.url);
  git(dir, fx.env, 'fetch', '-q', '--no-tags', '--depth=1', 'origin', `+${ref}:refs/remotes/ci`);
  git(dir, fx.env, 'checkout', '-q', '--detach', 'refs/remotes/ci');
  await linkModules(dir);
  assert.equal(git(dir, fx.env, 'rev-parse', '--is-shallow-repository'), 'true');
  return dir;
}

async function actionsEnv(fx, name, event) {
  const path = join(fx.dir, `${name}-event.json`);
  await writeFile(path, JSON.stringify(event));
  return { ...fx.env, GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: path };
}

async function pullRequest(fx, files) {
  const head = await commit(fx, fx.work, files);
  git(fx.work, fx.env, 'push', '-q', 'origin', 'feature');
  git(fx.work, fx.env, 'checkout', '-q', '-b', 'merge', 'main');
  git(fx.work, fx.env, 'merge', '-q', '--no-ff', '--no-edit', 'feature');
  git(fx.work, fx.env, 'push', '-q', 'origin', 'HEAD:refs/pull/1/merge');
  const dir = await shallowCheckout(fx, 'pr', 'refs/pull/1/merge');
  assert.equal(gitOk(dir, fx.env, 'cat-file', '-e', `${fx.main}^{commit}`), false);
  const env = await actionsEnv(fx, 'pull_request', {
    pull_request: { number: 1, head: { sha: head }, base: { sha: fx.main } },
  });
  return { dir, env };
}

test('npm run lint fails a badly formatted changed file under skills/', async (t) => {
  const fx = await fixture(t);
  await commit(fx, fx.work, { 'skills/new/bad.js': BAD });
  const r = await runLint(fx);
  assert.notEqual(r.status, 0, r.output);
  assert.match(r.output, /skills\/new\/bad\.js/);
  assert.doesNotMatch(r.output, /skills\/old\/bad\.js/);
});

test('npm run lint passes a change that leaves a failing file untouched', async (t) => {
  const fx = await fixture(t);
  assert.notEqual(spawnSync('bash', ['tools/biome.sh', 'ci', OLD_BAD], { cwd: fx.work }).status, 0);
  await commit(fx, fx.work, { 'skills/new/good.js': GOOD });
  const r = await runLint(fx);
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /biome-changed: PASS 1 changed files/);
});

test('deleted files are skipped and a renamed failing file is checked', async (t) => {
  const fx = await fixture(t);
  await commit(fx, fx.work, {}, [OLD_BAD]);
  const deleted = check(fx.work, fx.env);
  assert.equal(deleted.status, 0, deleted.output);
  assert.match(deleted.output, /PASS 0 changed files/);

  const other = await fixture(t);
  git(other.work, other.env, 'mv', OLD_BAD, 'skills/old/moved.js');
  await commit(other, other.work);
  const renamed = check(other.work, other.env);
  assert.equal(renamed.status, 1, renamed.output);
  assert.match(renamed.output, /skills\/old\/moved\.js/);
});

test('files the hook leaves to biome.json are left out', async (t) => {
  const fx = await fixture(t);
  await commit(fx, fx.work, {
    'skills/review/overlay/annotations.js': BAD,
    'skills/x/a.ts': BAD,
    'skills/x/b.jsonc': '{"a":1,\n"b":2}\n',
    'skills/x/c.jsh': BAD,
    'skills/x/README.md': '# x\n',
  });
  const r = check(fx.work, fx.env);
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /2 changed files for biome/);
});

test('the file set equals what the pre-commit biome job is given', async (t) => {
  const fx = await fixture(t);
  const shared = load(await readFile(SHARED_HOOKS, 'utf8'));
  const picked = join(fx.dir, 'picked');
  const job = shared['pre-commit'].jobs.find((entry) => entry.name === 'biome');
  assert.ok(job?.glob, 'the shared pre-commit biome job has a glob');
  await writeFile(
    join(fx.work, 'lefthook.yml'),
    dump({
      'pre-commit': {
        jobs: [{ ...job, run: `printf '%s\\n' {staged_files} > '${picked}'` }],
      },
    })
  );
  const files = [
    'a.js',
    'skills/x/b.mjs',
    'skills/x/deep/c.cjs',
    'd.ts',
    'skills/e.json',
    'f.jsonc',
    'g.css',
    'skills/h.html',
    'skills/i.shtml',
    'skills/x/j.jsh',
    'k.md',
    '.hidden.json',
    'skills/L.JSON',
    'm.mts',
    'n.js.map',
    'skills/x/o.bsh',
  ];
  await put(fx.work, Object.fromEntries(files.map((f) => [f, '{}\n'])));
  git(fx.work, fx.env, 'add', '--', ...files);
  const lefthook = spawnSync(
    join(REPO_ROOT, 'node_modules/.bin/lefthook'),
    ['run', '--no-auto-install', 'pre-commit'],
    { cwd: fx.work, env: fx.env, encoding: 'utf8' }
  );
  assert.equal(lefthook.status, 0, lefthook.stdout + lefthook.stderr);
  const hook = (await readFile(picked, 'utf8')).split('\n').filter(Boolean).sort();
  const ours = files.filter(hookFilter(REPO_ROOT)).sort();
  assert.deepEqual(ours, hook);
  assert.ok(hook.includes('skills/x/deep/c.cjs') && !hook.includes('f.jsonc'));
});

test('globRegExp follows lefthook globs: * spans directories, braces and classes', () => {
  assert.ok(globRegExp('*.{js,json}').test('a/b/c.json'));
  assert.ok(!globRegExp('*.{js,json}').test('a/b/c.jsonc'));
  assert.ok(globRegExp('skills/?.[jt]s').test('skills/a.ts'));
  assert.ok(!globRegExp('*.[!j]s').test('x.js'));
  assert.ok(globRegExp('a\\*.(x)').test('a*.(x)'));
  assert.ok(globRegExp('a}b,c[').test('a}b,c['));
});

test('a missing shared hook config fails loudly', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'biome-changed-hooks-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.throws(() => hookFilter(root), /lefthook\.yml is missing; run npm ci/);
  await put(root, {
    'node_modules/@ai-ecoverse/slicc-shared-web/lefthook.yml': 'pre-commit: {}\n',
  });
  assert.throws(() => hookFilter(root), /has no pre-commit biome job/);

  await put(root, {
    'node_modules/@ai-ecoverse/slicc-shared-web/lefthook.yml':
      'pre-commit:\n  jobs:\n    - name: biome\n      glob: "*.js"\n',
  });
  assert.equal(hookFilter(root)('a/b.js'), true);
  assert.equal(hookFilter(root)('a/b.json'), false);

  await put(root, {
    'lefthook.yml':
      'pre-commit:\n  jobs:\n    - name: biome\n      glob: ["*.json"]\n      exclude: ["skip/*"]\n',
  });
  assert.equal(hookFilter(root)('a/b.js'), false);
  assert.equal(hookFilter(root)('a/b.json'), true);
  assert.equal(hookFilter(root)('skip/b.json'), false);
});

test('pull_request: a shallow merge checkout compares with the fetched first parent', async (t) => {
  const fx = await fixture(t);
  const bad = await pullRequest(fx, { 'skills/new/bad.js': BAD });
  const r = check(bad.dir, bad.env);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, new RegExp(`comparing with ${fx.main} \\(first parent`));
  assert.match(r.output, /skills\/new\/bad\.js/);
  assert.doesNotMatch(r.output, /skills\/old\/bad\.js/);

  const other = await fixture(t);
  const good = await pullRequest(other, { 'skills/new/good.js': GOOD });
  const ok = check(good.dir, good.env);
  assert.equal(ok.status, 0, ok.output);
  assert.match(ok.output, /PASS 1 changed files/);
});

test('pull_request: a head checkout uses the merge base with the event base', async (t) => {
  const fx = await fixture(t);
  const head = await commit(fx, fx.work, { 'skills/new/bad.js': BAD });
  git(fx.work, fx.env, 'checkout', '-q', 'main');
  const moved = await commit(fx, fx.work, { 'skills/other/bad.js': BAD });
  git(fx.work, fx.env, 'push', '-q', 'origin', 'main', 'feature');
  const dir = await shallowCheckout(fx, 'head', 'refs/heads/feature');
  const env = await actionsEnv(fx, 'pull_request', {
    pull_request: { head: { sha: head }, base: { sha: moved } },
  });
  const r = check(dir, env);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, new RegExp(`comparing with ${fx.main}`));
  assert.match(r.output, /skills\/new\/bad\.js/);
  assert.doesNotMatch(r.output, /skills\/other\/bad\.js/);
});

test('merge_group: compares the queue commit with base_sha', async (t) => {
  const fx = await fixture(t);
  await commit(fx, fx.work, { 'skills/new/bad.js': BAD });
  git(fx.work, fx.env, 'push', '-q', 'origin', 'HEAD:refs/heads/gh-readonly-queue/main/pr-1');
  const dir = await shallowCheckout(fx, 'queue', 'refs/heads/gh-readonly-queue/main/pr-1');
  const env = await actionsEnv(fx, 'merge_group', { merge_group: { base_sha: fx.main } });
  const r = check(dir, env);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /merge_group base_sha/);
  assert.match(r.output, /skills\/new\/bad\.js/);
});

test('push: compares with the commit before the push', async (t) => {
  const fx = await fixture(t);
  await commit(fx, fx.work, { 'skills/new/good.js': GOOD });
  git(fx.work, fx.env, 'push', '-q', 'origin', 'HEAD:main');
  const dir = await shallowCheckout(fx, 'push', 'refs/heads/main');
  const env = await actionsEnv(fx, 'push', { before: fx.main });
  const r = check(dir, env);
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /the commit before the push/);
  assert.match(r.output, /PASS 1 changed files/);

  const created = await actionsEnv(fx, 'push', { before: '0'.repeat(40) });
  const none = check(dir, created);
  assert.equal(none.status, 1);
  assert.match(none.output, /biome-changed: FAIL the push event has no previous commit/);
});

test('a base that cannot be resolved fails loudly', async (t) => {
  const fx = await fixture(t);
  const dir = await shallowCheckout(fx, 'lost', 'refs/heads/main');
  const gone = await actionsEnv(fx, 'merge_group', { merge_group: { base_sha: 'f'.repeat(40) } });
  const r = check(dir, gone);
  assert.equal(r.status, 1);
  assert.match(r.output, /biome-changed: FAIL commit f{40} is not in this checkout/);

  git(dir, fx.env, 'remote', 'remove', 'origin');
  const local = check(dir, fx.env);
  assert.equal(local.status, 1);
  assert.match(local.output, /biome-changed: FAIL no origin\/main to compare with/);

  const bogus = check(dir, { ...fx.env, LINT_BASE: 'nope' });
  assert.equal(bogus.status, 1);
  assert.match(bogus.output, /LINT_BASE nope is not a commit/);
});

test('LINT_BASE overrides the base', async (t) => {
  const fx = await fixture(t);
  const first = await commit(fx, fx.work, { 'skills/new/bad.js': BAD });
  await commit(fx, fx.work, { 'skills/new/good.js': GOOD });
  const r = check(fx.work, { ...fx.env, LINT_BASE: first });
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /LINT_BASE/);
});

test('other Actions events use the merge base with origin/main', async (t) => {
  const fx = await fixture(t);
  await commit(fx, fx.work, { 'skills/new/bad.js': BAD });
  const env = await actionsEnv(fx, 'workflow_dispatch', {});
  const r = check(fx.work, env);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /merge base of HEAD and origin\/HEAD/);
});

test('a git failure while listing files says which command failed', async (t) => {
  const fx = await fixture(t);
  assert.throws(() => changedFiles(fx.work, fx.env, 'f'.repeat(40)), /git diff .* failed: /);
});

test('a git worktree compares with origin/main of its repository', async (t) => {
  const fx = await fixture(t);
  await commit(fx, fx.work, { 'skills/new/bad.js': BAD });
  const wt = join(fx.dir, 'wt');
  git(fx.work, fx.env, 'worktree', 'add', '-q', '-b', 'wt', wt, 'feature');
  await linkModules(wt);
  const r = check(wt, fx.env);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /merge base of HEAD and origin\/HEAD/);
  assert.match(r.output, /skills\/new\/bad\.js/);
});

test('a shallow clone is deepened until the merge base is found', async (t) => {
  const fx = await fixture(t);
  await commit(fx, fx.work, { 'skills/new/bad.js': BAD });
  git(fx.work, fx.env, 'push', '-q', 'origin', 'feature');
  git(fx.work, fx.env, 'checkout', '-q', 'main');
  await commit(fx, fx.work, { 'skills/main/good.js': GOOD });
  git(fx.work, fx.env, 'push', '-q', 'origin', 'main');
  const dir = join(fx.dir, 'shallow');
  git(
    fx.dir,
    fx.env,
    'clone',
    '-q',
    '--depth=1',
    '--no-single-branch',
    '-b',
    'feature',
    fx.url,
    dir
  );
  await linkModules(dir);
  assert.equal(git(dir, fx.env, 'rev-parse', '--is-shallow-repository'), 'true');
  const r = check(dir, fx.env);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, new RegExp(`comparing with ${fx.main}`));
  assert.match(r.output, /skills\/new\/bad\.js/);
  assert.doesNotMatch(r.output, /skills\/main\/good\.js/);
});
