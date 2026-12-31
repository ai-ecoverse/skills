import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test, { is, ok } from 'tst';
import { planJobs } from './plan.mjs';

const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

const task = (skill) => ({
  benchmark: `ecoverse-${skill}`,
  tasks: [
    {
      id: 'one',
      task: 't',
      rubric: 'a — r',
      weights: { a: 100 },
      slicc: { skills: [skill], timeoutSeconds: 5 },
    },
  ],
});

function commit(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const git = (...args) => execFileSync('git', args, { cwd: dir, env: ENV, stdio: 'pipe' });
  if (!existsSync(join(dir, '.git'))) git('init', '-q', '-b', 'main');
  git('add', ...Object.keys(files));
  git('commit', '-qm', 'x');
}

let start = null;
function firstCommit() {
  if (start) return start;
  start = mkdtempSync(join(tmpdir(), 'skill-evals-plan-'));
  process.on('exit', () => rmSync(start, { recursive: true, force: true }));
  commit(start, {
    'skills/a/SKILL.md': 'a',
    'skills/a/evals/tasks.json': JSON.stringify(task('a')),
    'skills/b/SKILL.md': 'b',
    'skills/b/evals/tasks.json': JSON.stringify(task('b')),
    'skills/c/SKILL.md': 'c',
    'tools/skill-evals/run.mjs': '1',
  });
  cpSync(join(start, '.git/refs/heads/main'), join(start, '.git/refs/heads/base'));
  return start;
}

function repo(use) {
  const dir = mkdtempSync(join(tmpdir(), 'skill-evals-plan-'));
  const plan = (...args) => {
    const done = spawnSync(process.execPath, [resolve('tools/skill-evals/plan.mjs'), ...args], {
      cwd: dir,
      env: ENV,
      encoding: 'utf8',
    });
    return { ...done, jobs: done.status === 0 ? JSON.parse(done.stdout).include : null };
  };
  try {
    cpSync(firstCommit(), dir, { recursive: true });
    use({ commit: (files) => commit(dir, files), plan });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the budget is shared between skills and never over the cap per skill', () => {
  const budgets = (count) =>
    planJobs(Array(count).fill('a'), { total: 6, perSkill: 2, key: () => 'k' });
  is(budgets(1), [{ skill: 'a', budget: 2, key: 'k', runner: 'ubuntu-latest', lanes: 2 }]);
  is(budgets(4)[0].budget, 1.5);
  const many = budgets(7);
  ok(many.reduce((sum, { budget }) => sum + budget, 0) <= 6);
  is(budgets(0), []);
});

test('a pull request plans only the skills it changes in effect', () => {
  repo(({ commit, plan }) => {
    is(plan('--changed', 'base').jobs, []);
    commit({ 'skills/a/package.json': '{}', 'skills/c/SKILL.md': 'c2', 'README.md': 'r' });
    is(plan('--changed', 'base').jobs, []);
    commit({ 'skills/b/scripts/b.jsh': '1' });
    is(
      plan('--changed', 'base').jobs.map(({ skill, budget }) => [skill, budget]),
      [['b', 2]]
    );
  });
});

test('a skill whose tasks need a GPU gets the GPU runner, one run at a time', () => {
  repo(({ commit, plan }) => {
    commit({ 'skills/b/evals/tasks.json': JSON.stringify({ ...task('b'), gpu: true }) });
    is(
      plan().jobs.map(({ skill, runner, lanes }) => [skill, runner, lanes]),
      [
        ['a', 'ubuntu-latest', 2],
        ['b', 'cloud-run-gpu', 1],
      ]
    );
  });
});

test('a pull request starts no job for a skill whose tasks all run on request', () => {
  repo(({ commit, plan }) => {
    const tasks = (...onRequest) => {
      const [one] = task('b').tasks;
      const list = onRequest.map((asked, i) => ({
        ...one,
        id: `t${i}`,
        slicc: { ...one.slicc, onRequest: asked },
      }));
      return { 'skills/b/evals/tasks.json': JSON.stringify({ ...task('b'), tasks: list }) };
    };
    const planned = (...args) => plan(...args).jobs.map(({ skill }) => skill);
    commit(tasks(true, true));
    is(planned('--changed', 'base'), []);
    is(planned('--skills', 'b'), ['b']);
    commit(tasks(true, false));
    is(planned('--changed', 'base'), ['b']);
  });
});

test('a skill keeps its key until something that affects its evals changes', () => {
  repo(({ commit, plan }) => {
    const keys = () => plan().jobs.map(({ key }) => key);
    const first = keys();
    commit({ 'skills/a/README.md': 'r', 'tools/skill-evals/run.test.mjs': 't' });
    is(keys(), first);
    commit({ 'skills/a/SKILL.md': 'a2' });
    const second = keys();
    is([second[0] === first[0], second[1] === first[1]], [false, true]);
    commit({ 'tools/skill-evals/run.mjs': '2' });
    ok(keys()[1] !== second[1]);
  });
});

test('a package counts only when its commands change', () => {
  repo(({ commit, plan }) => {
    const pack = (more) => ({ 'skills/a/package.json': JSON.stringify({ name: 'a', ...more }) });
    const key = () => plan('--skills', 'a').jobs[0].key;
    const first = key();
    commit(pack({ version: '2', dependencies: { x: '1' } }));
    is([plan('--changed', 'base').jobs, key()], [[], first]);
    commit(pack({ bin: { a: 'a.jsh' } }));
    const [job] = plan('--changed', 'base').jobs;
    is([job.skill, job.key === first], ['a', false]);
  });
});

test('an unknown skill or a broken task file fails the plan', () => {
  repo(({ commit, plan }) => {
    is(
      plan('--skills', 'b').jobs.map(({ skill }) => skill),
      ['b']
    );
    const unknown = plan('--skills', 'a,c');
    is([unknown.status, unknown.stderr.trim()], [1, 'skill-evals plan: no evals/tasks.json in: c']);
    commit({ 'skills/a/evals/tasks.json': JSON.stringify(task('b')) });
    const broken = plan('--changed', 'base');
    is(broken.status, 1);
    ok(broken.stderr.includes('benchmark must be ecoverse-a'));
  });
});
