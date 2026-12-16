#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';

import { isMain } from './is-main.mjs';

const NAME = 'biome-changed';
const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SHARED_HOOKS = 'node_modules/@ai-ecoverse/slicc-shared-web/lefthook.yml';
const BATCH = 200;

const literal = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

export function globRegExp(glob) {
  let out = '';
  let depth = 0;
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i];
    if (c === '\\' && i + 1 < glob.length) {
      i += 1;
      out += literal(glob[i]);
    } else if (c === '*') out += '.*';
    else if (c === '?') out += '.';
    else if (c === '[' && glob.indexOf(']', i + 2) > 0) {
      const end = glob.indexOf(']', i + 2);
      const body = glob.slice(i + 1, end).replace(/\\/g, '\\\\');
      out += body.startsWith('!') ? `[^${body.slice(1)}]` : `[${body}]`;
      i = end;
    } else if (c === '{') {
      depth += 1;
      out += '(?:';
    } else if (c === '}' && depth > 0) {
      depth -= 1;
      out += ')';
    } else if (c === ',' && depth > 0) out += '|';
    else out += literal(c);
  }
  return new RegExp(`^${out}$`, 'is');
}

function biomeJob(file, required) {
  if (!existsSync(file)) {
    if (required) throw new Error(`${file} is missing; run npm ci`);
    return undefined;
  }
  const jobs = load(readFileSync(file, 'utf8'))?.['pre-commit']?.jobs ?? [];
  return jobs.find((job) => job?.name === 'biome');
}

export function hookFilter(root) {
  const shared = biomeJob(join(root, SHARED_HOOKS), true);
  if (!shared) throw new Error(`${SHARED_HOOKS} has no pre-commit biome job to match`);
  const job = { ...shared, ...(biomeJob(join(root, 'lefthook.yml'), false) ?? {}) };
  const globs = [job.glob ?? []].flat().map(globRegExp);
  const excludes = [job.exclude ?? []].flat().map(globRegExp);
  return (file) =>
    (globs.length === 0 || globs.some((g) => g.test(file))) && !excludes.some((g) => g.test(file));
}

function gitRunner(root, env) {
  const call = (args) =>
    spawnSync('git', args, { cwd: root, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const git = (args) => {
    const r = call(args);
    if (r.error) throw r.error;
    if (r.status !== 0) {
      const why = (r.stderr ?? '').trim().split('\n')[0];
      throw new Error(`git ${args.join(' ')} failed${why ? `: ${why}` : ''}`);
    }
    return r.stdout;
  };
  const tryGit = (args) => {
    const r = call(args);
    return r.status === 0 ? r.stdout : null;
  };
  return { git, tryGit };
}

function commits(g) {
  const has = (sha) => g.tryGit(['cat-file', '-e', `${sha}^{commit}`]) !== null;
  const shallow = () => g.tryGit(['rev-parse', '--is-shallow-repository'])?.trim() === 'true';
  const ensure = (sha) => {
    if (has(sha)) return sha;
    const depth = shallow() ? ['--depth=1'] : [];
    g.tryGit(['fetch', '--no-tags', '--quiet', ...depth, 'origin', sha]);
    if (!has(sha))
      throw new Error(`commit ${sha} is not in this checkout and origin did not send it`);
    return sha;
  };
  const parents = (rev) =>
    g
      .git(['cat-file', '-p', rev])
      .split('\n\n')[0]
      .split('\n')
      .filter((line) => line.startsWith('parent '))
      .map((line) => line.slice('parent '.length));
  const mergeBase = (rev) => {
    const found = () => g.tryGit(['merge-base', rev, 'HEAD'])?.trim() || null;
    let base = found();
    if (!base && shallow()) {
      g.tryGit(['fetch', '--no-tags', '--quiet', '--unshallow', 'origin']);
      base = found();
    }
    if (!base) throw new Error(`HEAD and ${rev} have no common commit in this checkout`);
    return base;
  };
  return { ensure, parents, mergeBase };
}

const isSha = (value) => typeof value === 'string' && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(value);

function fromEvent(c, env) {
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const name = env.GITHUB_EVENT_NAME;
  if (name === 'pull_request') {
    const pr = event.pull_request ?? {};
    const [first, second, ...rest] = c.parents('HEAD');
    if (first && second && rest.length === 0 && second === pr.head?.sha) {
      return { base: c.ensure(first), how: `first parent of the pull request's merge commit` };
    }
    if (!isSha(pr.base?.sha)) throw new Error('the pull_request event has no base sha');
    c.ensure(pr.base.sha);
    return {
      base: c.mergeBase(pr.base.sha),
      how: `merge base with pull_request base ${pr.base.sha}`,
    };
  }
  if (name === 'merge_group') {
    const sha = event.merge_group?.base_sha;
    if (!isSha(sha)) throw new Error('the merge_group event has no base_sha');
    return { base: c.ensure(sha), how: 'merge_group base_sha' };
  }
  if (name === 'push') {
    const sha = event.before;
    if (!isSha(sha) || /^0+$/.test(sha)) {
      throw new Error('the push event has no previous commit; set LINT_BASE to compare with');
    }
    return { base: c.ensure(sha), how: 'the commit before the push' };
  }
  return null;
}

export function resolveBase(root, env) {
  const g = gitRunner(root, env);
  const c = commits(g);
  if (env.LINT_BASE) {
    const sha = g.tryGit(['rev-parse', '--verify', '--quiet', `${env.LINT_BASE}^{commit}`])?.trim();
    const base = sha || (isSha(env.LINT_BASE) ? c.ensure(env.LINT_BASE) : null);
    if (!base) throw new Error(`LINT_BASE ${env.LINT_BASE} is not a commit in this checkout`);
    return { base, how: `LINT_BASE ${env.LINT_BASE}` };
  }
  if (env.GITHUB_ACTIONS === 'true' && env.GITHUB_EVENT_PATH) {
    const found = fromEvent(c, env);
    if (found) return found;
  }
  for (const ref of ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main']) {
    const sha = g.tryGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])?.trim();
    if (sha) {
      const short = ref.replace('refs/remotes/', '');
      return { base: c.mergeBase(sha), how: `merge base of HEAD and ${short}` };
    }
  }
  throw new Error('no origin/main to compare with; run git fetch origin main, or set LINT_BASE');
}

export function changedFiles(root, env, base) {
  const { git } = gitRunner(root, env);
  return git(['diff', '--name-only', '--no-renames', '--diff-filter=d', '-z', base, '--'])
    .split('\0')
    .filter(Boolean);
}

export function run({
  root = REPO_ROOT,
  env = process.env,
  out = process.stdout,
  err = process.stderr,
} = {}) {
  let base;
  let how;
  let files;
  try {
    ({ base, how } = resolveBase(root, env));
    const matches = hookFilter(root);
    files = changedFiles(root, env, base).filter(matches);
  } catch (error) {
    err.write(`${NAME}: FAIL ${error.message}\n`);
    return 1;
  }
  err.write(`${NAME}: comparing with ${base} (${how}): ${files.length} changed files for biome\n`);
  for (let i = 0; i < files.length; i += BATCH) {
    const r = spawnSync(
      'bash',
      [
        join(root, 'tools/biome.sh'),
        'ci',
        '--no-errors-on-unmatched',
        '--files-ignore-unknown=true',
        ...files.slice(i, i + BATCH),
      ],
      { cwd: root, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }
    );
    out.write(r.stdout ?? '');
    err.write(r.stderr ?? '');
    if (r.error || r.status !== 0) {
      err.write(`${NAME}: FAIL biome found problems in the files this change touches\n`);
      return r.status || 1;
    }
  }
  err.write(`${NAME}: PASS ${files.length} changed files since ${base.slice(0, 12)}\n`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = run();
