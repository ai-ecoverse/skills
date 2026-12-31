import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test, { is, ok, rejects, throws } from 'tst';
import { judgeCost, openLedger } from './budget.mjs';
import { fillText, formatDate } from './dates.mjs';
import { validateTasks } from './format.mjs';
import { keepShots, limitHit, promptArgs, readEvents } from './prompt.mjs';
import { claim, pairedLift, pairsNeeded } from './report.mjs';
import { transientJudgeError, withRetry } from './retry.mjs';
import { main, readySkills, recordPath, runAll, runOne } from './run.mjs';
import { attachArgs, hostEnv } from './seven.mjs';
import { loadTasks, schedule, shippedFiles, skillsToRun, skillsWithTasks } from './tasks.mjs';
import { metricsFrom, modelsUsed, traceFrom } from './trace.mjs';

const MODEL = 'amazon-bedrock/us.anthropic.claude-sonnet-5-5';
const near = (a, b) => Math.abs(a - b) < 1e-9;

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'skill-evals-test-'));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name];

function skillRepo(dir, { packaged, setup }) {
  const envelope = {
    benchmark: 'ecoverse-demo',
    ...(setup ? { setup, gpu: true } : {}),
    tasks: [
      {
        id: 'one',
        task: 't',
        rubric: 'a — r',
        weights: { a: 100 },
        slicc: { skills: ['demo'], timeoutSeconds: 5 },
      },
      {
        id: 'asked',
        task: 't',
        rubric: 'a — r',
        weights: { a: 100 },
        slicc: { skills: ['demo'], timeoutSeconds: 5, onRequest: true },
      },
    ],
  };
  const files = {
    'skills/demo/SKILL.md': '---\nname: demo\n---\n',
    'skills/demo/evals/tasks.json': JSON.stringify(envelope),
    'skills/demo/scripts/demo.jsh': '#!/usr/bin/env jsh\n',
    ...(packaged
      ? {
          'skills/demo/package.json': JSON.stringify({
            name: 'demo',
            bin: { demo: 'scripts/demo.jsh' },
          }),
        }
      : {}),
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  git('add', ...Object.keys(files));
}

async function inRepo(dir, use) {
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    await use();
  } finally {
    process.chdir(cwd);
  }
}

const bash = (input, output, code = 0) => ({
  type: 'tool',
  tool: { name: 'bash', input, output, exit: { code } },
});
const said = (text) => ({ type: 'text', text });
const answer = (parts, usage) => ({ role: 'assistant', model: MODEL, parts, usage });
const usage = (cost) => ({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost });

const AGENTS = [
  {
    id: 'cone',
    messages: [
      { role: 'user', text: 'the task' },
      answer(
        [{ type: 'thinking', text: 'hidden' }, bash('jsh /usr/share/skills/demo/a.jsh', '42', 3)],
        usage(0.1)
      ),
      answer([said('It is 42.')], usage(0.2)),
    ],
  },
  { id: 'scoop-1', messages: [answer([bash('ls', 'x')], usage(0.3))] },
];

const TASK = {
  id: 'one',
  benchmark: 'ecoverse-demo',
  skill: 'demo',
  task: 'filled',
  rubric: 'filled',
  source: { task: 'raw', rubric: 'raw' },
  weights: { a: 100 },
  slicc: { skills: ['demo'], timeoutSeconds: 5 },
};

const record = (skills, repeat, score, cost = 0.1, extra = {}) => ({
  benchmark: 'ecoverse-demo',
  task_id: 'one',
  repeat,
  config: { model: MODEL, skills, default_skills: true },
  leader: { slicc_version: '3.0.0' },
  metrics: { cost, duration: 10, steps: 2, skill_used: skills !== 'none' },
  score,
  ...extra,
});

test('a trace keeps tool output, exit codes and scoops, and drops thinking', () => {
  const { steps, finalResult } = traceFrom(AGENTS);
  is(steps, [
    'bash: jsh /usr/share/skills/demo/a.jsh\n→ (exit 3) 42',
    'It is 42.',
    '[scoop-1] bash: ls\n→ x',
  ]);
  is(finalResult, 'It is 42.');
  const odd = { type: 'tool', tool: { name: 'read', input: { path: 'a' } } };
  const bare = { type: 'tool', tool: { name: 'wait' } };
  is(traceFrom([{ id: 'cone', messages: [answer([odd, bare]), answer()] }]).steps, [
    'read: {"path":"a"}\n→ null',
    'wait: null\n→ null',
  ]);
});

test('the final result is the last answer with text, not a later bare tool call', () => {
  const agents = [{ id: 'cone', messages: [answer([said('Done.')]), answer([bash('ls', '')])] }];
  is(traceFrom(agents).finalResult, 'Done.');
});

test('metrics add up every agent and notice the skill', () => {
  const metrics = metricsFrom(AGENTS, { duration: 7, skill: 'demo' });
  ok(near(metrics.cost, 0.6));
  is(metrics.tokens, { input: 3, output: 6, cache_read: 9, cache_write: 12 });
  is([metrics.steps, metrics.tool_calls, metrics.agents], [3, 2, 2]);
  is(metrics.skill_used, true);
  is(metricsFrom(AGENTS, { duration: 7, skill: 'other' }).skill_used, false);
  const ran = (commands) => {
    const { skill_opened, skill_used, skill_calls } = metricsFrom(AGENTS, {
      duration: 7,
      skill: 'demo',
      commands,
    });
    return [skill_opened, skill_used, skill_calls];
  };
  is(ran([]), [true, true, null]);
  is(ran(['demo', 'demo.jsh']), [true, false, 0]);
  is(ran(['demo', 'a.jsh']), [true, true, 1]);
  const browsing = [
    { id: 'cone', messages: [answer([bash('playwright-cli open x; curlwright y', '')])] },
  ];
  is(metricsFrom(browsing, { duration: 7, skill: 'demo' }).browser_calls, 2);
  is(modelsUsed(AGENTS), [MODEL]);
});

test('the ledger holds each running run at its cap and survives a restart', () => {
  const { dir, remove } = scratch();
  try {
    const file = join(dir, 'ledger.jsonl');
    const ledger = openLedger(file, { budget: 3, runCap: 1 });
    is([ledger.reserve(), ledger.reserve(), ledger.reserve()], [true, true, true]);
    is(ledger.reserve(), false);
    ledger.settle({ run_id: 'a', cost: 0.5 });
    is(ledger.reserve(), false);
    ledger.settle({ run_id: 'b', cost: 0.25 });
    is(ledger.reserve(), true);
    is(openLedger(file, { budget: 3, runCap: 1 }).spent(), 0.75);
  } finally {
    remove();
  }
});

test('judge tokens are priced per million', () => {
  const prices = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
  const spent = {
    inputTokens: 1e6,
    outputTokens: 1e6,
    cacheReadInputTokens: 1e6,
    cacheWriteInputTokens: 1e6,
  };
  is(judgeCost(spent, prices), 10);
  is(judgeCost(null, prices), 0);
});

test('conditions alternate their order between repeats', () => {
  const order = schedule([TASK], { repeats: 2 }).map((run) => `${run.condition}${run.repeat}`);
  is(order, ['none1', 'skill1', 'skill2', 'none2']);
  const alone = schedule([TASK], { repeats: 2, conditions: ['none'] });
  is(
    alone.map((run) => `${run.condition}${run.repeat}`),
    ['none1', 'none2']
  );
  throws(() => schedule([TASK], { repeats: 1, conditions: ['non'] }), /none and skill, not non/);
});

test('the agent never gets the evals or tests of a skill', () => {
  is(
    shippedFiles(
      ['skills/a/SKILL.md', 'skills/a/evals/tasks.json', 'skills/a/tests/a.test.js', 'skills/ab/x'],
      'a'
    ),
    ['skills/a/SKILL.md']
  );
});

test('only touched skills with tasks are planned', () => {
  const paths = ['skills/b/SKILL.md', 'skills/a/x', 'skills/a/y', 'skills/c/x', 'README.md'];
  is(
    skillsToRun(paths, (skill) => skill !== 'c'),
    ['a', 'b']
  );
});

test('packaging, docs and unit tests alone do not start evals, but the evals themselves do', () => {
  const plan = (...files) =>
    skillsToRun(
      files.map((file) => `skills/a/${file}`),
      () => true
    );
  const inert = ['package.json', 'package-lock.json', 'README.md', 'LICENSE', '.gitignore'];
  is(plan(...inert, 'build/package.json', 'tests/a.test.js', 'tests/fixtures/SKILL.md'), []);
  for (const file of ['SKILL.md', 'scripts/a.jsh', 'references/a.md', 'assets/a.json'])
    is(plan('package.json', file), ['a']);
  is(plan('evals/tasks.json'), ['a']);
});

test('loading fills dates, keeps the source text and refuses a foreign benchmark', () => {
  const { dir, remove } = scratch();
  try {
    mkdirSync(join(dir, 'skills/demo/evals'), { recursive: true });
    const write = (benchmark, skill = 'demo') =>
      writeFileSync(
        join(dir, 'skills/demo/evals/tasks.json'),
        JSON.stringify({
          benchmark,
          tasks: [
            {
              id: 'one',
              task: 'on {{date:+1:YYYY-MM-DD}}',
              rubric: 'a — r',
              weights: { a: 100 },
              slicc: { skills: [skill], timeoutSeconds: 5 },
            },
          ],
        })
      );
    const options = { root: dir, now: new Date('2026-12-31T10:00:00Z') };
    write('ecoverse-demo');
    const [task] = loadTasks('demo', options);
    is(task.task, 'on 2027-01-01');
    is(task.source.task, 'on {{date:+1:YYYY-MM-DD}}');
    write('slicc-bench');
    throws(() => loadTasks('demo', options), /benchmark must be ecoverse-demo/);
    write('ecoverse-demo', 'other');
    throws(() => loadTasks('demo', options), /one: slicc.skills must be \["demo"\]/);
  } finally {
    remove();
  }
});

test('a task file names its setup, its GPU and its tasks on request in the right types', () => {
  const [task] = [{ ...TASK, rubric: 'a — r' }];
  const problems = (more, slicc) =>
    validateTasks(
      {
        benchmark: 'ecoverse-demo',
        tasks: [{ ...task, slicc: { ...task.slicc, ...slicc } }],
        ...more,
      },
      'demo'
    );
  is(problems({ setup: 'demo pull', gpu: true }, { onRequest: true }), []);
  is(problems({ setup: ' ', gpu: 'yes' }, { onRequest: 1 }), [
    'one: slicc.onRequest must be true or false',
    'setup must be a shell command',
    'gpu must be true or false',
  ]);
});

test('dates fill relative to now, across month ends, in every format', () => {
  const now = new Date(Date.UTC(2026, 9, 1));
  is(formatDate(now, 'YYYY-MM-DD'), '2026-10-01');
  is(formatDate(now, 'MMMM D, YYYY'), 'October 1, 2026');
  is(formatDate(now, 'M/D'), '10/1');
  is(fillText('{{date:+7:MMM D}} to {{date:+31:MMM D}}', { now }), 'Oct 8 to Nov 1');
  is(fillText('{{date:-1:YYYY-MM-DD}}', { now }), '2026-09-30');
  throws(() => fillText('{{hn:top}}', { now }), /placeholder \{\{hn:top\}\} has no value/);
});

test('the judge is retried on transient Bedrock errors, not on invalid judgements', async () => {
  const http500 = new Error('judge HTTP 500: {"message":"unexpected error"}');
  const invalid = new Error('judge output is invalid: x');
  is([http500, invalid].map(transientJudgeError), [true, false]);
  const waits = [];
  const sleep = async (ms) => waits.push(ms);
  let calls = 0;
  const failing = (error, times) => async () => {
    calls += 1;
    if (calls <= times) throw error;
    return 'judged';
  };
  is(await withRetry(failing(http500, 2), { sleep }), 'judged');
  is([calls, waits], [3, [15_000, 45_000]]);
  calls = 0;
  await rejects(() => withRetry(failing(invalid, 9), { sleep }), /invalid/);
  is(calls, 1);
  await rejects(() => withRetry(failing(http500, 9), { sleep }), /HTTP 500/);
  is(calls, 4);
});

test('slicc links without jerk, the host kernel or private addresses', () => {
  const args = attachArgs(5);
  ok(args.includes('--no-jerk') && args.includes('--no-kernel'));
  ok(args.join(' ').includes('--deny 127.0.0.0/8'));
  is(promptArgs(5, '15s').at(-1), '-');
  is(Object.keys(hostEnv('/h', { PATH: 'p', AWS_BEARER_TOKEN_BEDROCK: 'x' })).sort(), [
    'HOME',
    'NO_COLOR',
    'PATH',
    'SLICC_NO_TELEMETRY',
    'XDG_CONFIG_HOME',
  ]);
});

test('a run stops at its cost cap or its timeout', () => {
  const limits = { runCap: 1, timeoutMs: 1000 };
  is(limitHit({ cost: 1, elapsed: 0 }, limits), 'cost');
  is(limitHit({ cost: 0, elapsed: 1000 }, limits), 'time');
  is(limitHit({ cost: 0.9, elapsed: 999 }, limits), null);
});

test('events skip lines that are not whole JSON', () => {
  is(readEvents('{"t":"end"}\nnoise\n{"t":'), [{ t: 'end' }]);
});

test('screenshots drop repeats and keep the first and last within the limit', () => {
  const shots = [1, 1, 2, 3, 4, 5].map((n) => ({ base64: String(n) }));
  is(
    keepShots(shots, 3).map((shot) => shot.base64),
    ['1', '3', '5']
  );
});

test('lift pairs by task and repeat and claims only outside the noise', () => {
  const pairs = (scores) =>
    scores.flatMap(([a, b], i) => [record('none', i + 1, a), record('none+demo', i + 1, b)]);
  const clear = pairedLift(
    pairs([
      [0.2, 0.8],
      [0.3, 0.9],
      [0.2, 0.9],
    ]),
    'score'
  );
  is(clear.n, 3);
  is(claim(clear), 'higher');
  is(
    claim(
      pairedLift(
        pairs([
          [0.2, 0.9],
          [0.9, 0.3],
          [0.5, 0.6],
        ]),
        'score'
      )
    ),
    'within noise'
  );
  is(claim(pairedLift(pairs([[0, 1]]), 'score')), 'within noise');
  is(pairedLift([record('none', 1, 1), record('none+demo', 2, 1)], 'score'), null);
});

test('a failed run has no score or time in the lift but its cost counts', () => {
  const records = [
    record('none', 1, undefined, 0.5, { error: 'boom' }),
    record('none+demo', 1, 1, 0.1),
  ];
  is(pairedLift(records, 'score'), null);
  is(pairedLift(records, 'duration'), null);
  ok(near(pairedLift(records, 'cost').delta, -0.4));
});

test('a smaller effect needs more pairs', () => {
  is(pairsNeeded(0.27, 0.27), 8);
  is(pairsNeeded(0.1, 0.27), 58);
  is([pairsNeeded(0, 0.2), pairsNeeded(0.2, null)], [null, null]);
});

const JUDGED = {
  model: 'judge',
  imagesSent: false,
  usage: { inputTokens: 1e6, outputTokens: 0 },
  result: { score: 1, verdict: true, statuses: { a: 'met' } },
};
const judgeFake = async ({ trace }) => ({
  ...JUDGED,
  judgement: { findings: [{ item: 'a', evidence: trace.finalResult }] },
});

function fakeSeven({ present, agents = AGENTS }) {
  const calls = [];
  return {
    calls,
    boot: async () => ({ close: async () => calls.push('close') }),
    sliccVersion: async () => '3.0.0',
    installPackages: async () => calls.push('packages'),
    installSkill: async () => calls.push('skill'),
    installedSkills: async () => present,
    connectModel: async () => calls.push('model'),
    conversations: async () => agents,
  };
}

async function runFake(
  condition,
  fake,
  prompt = async () => ({ status: 0, seconds: 7, screenshots: [] }),
  judge = judgeFake,
  { task = TASK, log = () => {} } = {}
) {
  const { dir, remove } = scratch();
  try {
    const run = { task, condition, repeat: 1 };
    const result = await runOne(run, {
      api: fake,
      prompt,
      judge,
      retry: { delays: [0, 0] },
      out: dir,
      packs: { demo: {} },
      model: MODEL,
      key: 'k',
      runCap: 1,
      log,
    });
    const saved = readFileSync(recordPath(dir, run), 'utf8');
    return { result, saved };
  } finally {
    remove();
  }
}

test('a run records scores and metrics without task or answer text', async () => {
  const fake = fakeSeven({ present: ['demo'] });
  const { result, saved } = await runFake('skill', fake);
  is(fake.calls, ['packages', 'skill', 'model', 'close']);
  is(result.score, 1);
  is(result.config.skills, 'none+demo');
  is(result.digests.task_sha, createHash('sha256').update('raw').digest('hex'));
  ok(near(result.judge.cost, 0.2));
  ok(!saved.includes('filled') && !saved.includes('It is 42'));
});

test('the none condition gets no skill and refuses one that is there', async () => {
  const clean = fakeSeven({ present: [] });
  const { result } = await runFake('none', clean);
  is(clean.calls, ['packages', 'model', 'close']);
  is(result.config.skills, 'none');
  const dirty = await runFake('none', fakeSeven({ present: ['demo'] }));
  is(dirty.result.error_stage, 'boot');
  is(dirty.result.score, undefined);
});

test('a run answered by another model or a failed prompt gets no score', async () => {
  const other = [
    { id: 'cone', messages: [{ ...answer([said('x')], usage(0.1)), model: 'haiku' }] },
  ];
  const swapped = await runFake('none', fakeSeven({ present: [], agents: other }));
  is(swapped.result.error_stage, 'agent');
  const failed = await runFake('none', fakeSeven({ present: [] }), async () => ({
    status: 1,
    seconds: 1,
    screenshots: [],
    stderr: 'lost link',
  }));
  is(failed.result.score, undefined);
  ok(near(failed.result.metrics.cost, 0.6));
});

test('a dropped judge request is asked again, so a paid run keeps its score', async () => {
  let asked = 0;
  const flaky = async (request) => {
    asked += 1;
    if (asked < 3) throw new Error('judge request failed: fetch failed');
    return judgeFake(request);
  };
  const { result } = await runFake('none', fakeSeven({ present: [] }), undefined, flaky);
  is([asked, result.score], [3, 1]);
});

test('a resumed job runs only what is missing or failed', async () => {
  const { dir, remove } = scratch();
  try {
    const runs = schedule([TASK], { repeats: 2 });
    const save = (run, body) => {
      mkdirSync(join(recordPath(dir, run), '..'), { recursive: true });
      writeFileSync(recordPath(dir, run), JSON.stringify(body));
    };
    save(runs[0], { score: 1 });
    save(runs[1], { error: 'boot' });
    const again = [];
    const runOne = async (run) => {
      again.push(`${run.condition}${run.repeat}`);
      return { run_id: 'x', metrics: { cost: 0 } };
    };
    await runAll(runs, { out: dir, lanes: 1, budget: 9, runCap: 1, stopLine: 8, runOne });
    is(again, ['skill1', 'skill2', 'none2']);
  } finally {
    remove();
  }
});

test('runs stop at the budget and after a run over the stop line', async () => {
  const { dir, remove } = scratch();
  try {
    const started = [];
    const go = (name, cost, more) => {
      const out = join(dir, name);
      mkdirSync(out);
      return runAll(schedule([TASK], { repeats: 5 }), {
        out,
        lanes: 1,
        budget: 3,
        runCap: 1,
        stopLine: 8,
        runOne: async () => {
          started.push(name);
          return { run_id: 'x', metrics: { cost } };
        },
        ...more,
      });
    };
    const capped = await go('budget', 0.9);
    is(started.length, 3);
    ok(near(capped.spent, 2.7) && /budget/.test(capped.halted));
    const line = await go('line', 9, { budget: 100 });
    is(started.length, 4);
    ok(/over \$8/.test(line.halted));
  } finally {
    remove();
  }
});

test('a lane waits for money that another run only holds', async () => {
  const { dir, remove } = scratch();
  try {
    let most = 0;
    let now = 0;
    const runOne = async () => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((done) => setTimeout(done, 5));
      now -= 1;
      return { run_id: 'x', metrics: { cost: 0.1 } };
    };
    const limits = { lanes: 2, budget: 1, runCap: 0.5, stopLine: 8 };
    const done = await runAll(schedule([TASK], { repeats: 2 }), { out: dir, ...limits, runOne });
    is([done.halted, most], [null, 2]);
    ok(near(done.spent, 0.4));
  } finally {
    remove();
  }
});

async function wholeCommand({ packaged, shipped, setup }) {
  const { dir, remove } = scratch();
  const out = join(dir, 'out');
  const root = join(dir, 'repo');
  skillRepo(root, { packaged, setup });
  const removed = [];
  const booted = [];
  let installed = null;
  let readied = null;
  const api = {
    ...fakeSeven({ present: [] }),
    prepare: async ({ ready, template, gpu }) => {
      if (!ready) return { dir: 'template', remove: async () => removed.push('template') };
      await ready({ from: template, gpu });
      readied = installed;
      return { dir: 'demo template', remove: async () => removed.push('demo template') };
    },
    setUpSkill: async (seven, { skill, setup, gpu }) => {
      booted.push([seven, skill, setup, gpu]);
      return 'pulled\n';
    },
    boot: async ({ template, gpu }) => {
      booted.push([template, gpu]);
      installed = template === 'demo template' ? readied : null;
      return { close: async () => {} };
    },
    installSkill: async (_seven, pack) => {
      installed = pack;
    },
    installedSkills: async () => (installed ? [installed.skill] : []),
  };
  const prompt = async () => ({
    status: 0,
    seconds: 7,
    screenshots: [{ label: '1 s', base64: 'x' }],
  });
  const args = ['--out', out, '--skills', 'demo', '--tasks', 'one'];
  const once = [...args, '--repeats', '1', '--lanes', '1'];
  const env = { AWS_BEARER_TOKEN_BEDROCK: 'k' };
  const fakes = { api, prompt, judge: judgeFake, spec: async () => ({}) };
  try {
    await inRepo(root, async () => {
      is(await main(once, env, fakes), 0);
      is(removed, setup ? ['demo template', 'template'] : ['template']);
      is(
        booted,
        setup
          ? [
              [{ from: 'template', gpu: true }, 'demo', setup, true],
              ['template', true],
              ['demo template', true],
            ]
          : [
              ['template', false],
              ['template', false],
            ]
      );
      const listed = execFileSync('tar', ['-tzf', '-'], {
        input: installed.archive,
        encoding: 'utf8',
      });
      is([installed.packaged, listed.trim().split('\n').sort()], [packaged, shipped]);
      is(installed.commands, packaged ? ['demo', 'demo.jsh'] : []);
      ok(readFileSync(join(out, 'report.md'), 'utf8').includes('2 runs, 0 failed, $1.60 in total'));
      is(JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')).runs, 2);
      ok(readFileSync(join(out, 'report.html'), 'utf8').startsWith('<!doctype html>'));
      const traces = join(out, 'traces/ecoverse-demo/one/none-r1.json');
      is(JSON.parse(readFileSync(traces, 'utf8')).shots, ['1 s']);
      is(await main(['--out', out, '--report'], {}), 0);
      booted.length = 0;
      const alone = ['--out', join(dir, 'alone'), ...once.slice(2), '--conditions', 'none'];
      is(await main(alone, env, fakes), 0);
      is(booted, [['template', Boolean(setup)]]);
      const poor = [...args, '--repeats', '2', '--lanes', '1', '--budget', '1', '--run-cap', '2'];
      is(await main(poor, env, fakes), 1);
      await rejects(() => main(once, {}, fakes), /AWS_BEARER_TOKEN_BEDROCK/);
      await rejects(() => main(once.toSpliced(0, 2), env, fakes), /--out/);
    });
  } finally {
    remove();
  }
}

test('the whole command runs an unpackaged skill both ways and writes every report', () =>
  wholeCommand({ packaged: false, shipped: ['demo/SKILL.md', 'demo/scripts/demo.jsh'] }));

test('the whole command runs a packaged skill both ways and writes every report', () =>
  wholeCommand({
    packaged: true,
    shipped: ['demo/SKILL.md', 'demo/package.json', 'demo/scripts/demo.jsh'],
  }));

test('a skill with a setup is set up once, and every run with the skill starts from there', () =>
  wholeCommand({
    packaged: false,
    setup: 'demo pull',
    shipped: ['demo/SKILL.md', 'demo/scripts/demo.jsh'],
  }));

test('the log shows what a setup said', async () => {
  const said = [];
  const api = {
    installSkill: async () => {},
    setUpSkill: async () => 'pulled\nthe model answered\n',
    prepare: async ({ ready }) => {
      await ready({});
      return { dir: 'ready', remove: async () => {} };
    },
  };
  const task = { skill: 'demo', setup: 'demo pull', gpu: true };
  const ready = await readySkills([task], { api, packs: {}, log: (line) => said.push(line) });
  is(ready.dirs, { demo: 'ready' });
  is(said, ['demo is set up after 0 s:\npulled\nthe model answered']);
});

test('a skill that needs a GPU is checked before its runs, with or without a setup', async () => {
  const checked = [];
  const said = [];
  const api = {
    installSkill: async () => {},
    setUpSkill: async (_seven, { skill, setup, gpu }) => {
      checked.push([skill, setup, gpu]);
      if (skill === 'no-gpu-here') throw new Error('no-gpu-here needs a GPU');
      return '';
    },
    prepare: async ({ ready }) => {
      await ready({});
      return { dir: 'ready', remove: async () => {} };
    },
  };
  const ctx = { api, packs: {}, log: (line) => said.push(line) };
  const plain = { skill: 'plain', gpu: false };
  const { dirs } = await readySkills([plain, { skill: 'demo', gpu: true }], ctx);
  is(dirs, { demo: 'ready' });
  is(checked, [['demo', undefined, true]]);
  is(said, ['demo is set up after 0 s']);
  await rejects(() => readySkills([{ skill: 'no-gpu-here', gpu: true }], ctx), /needs a GPU/);
});

test('the command line checks task files without a key and says what is missing', () => {
  const run = (...args) =>
    spawnSync(process.execPath, ['tools/skill-evals/run.mjs', ...args], {
      encoding: 'utf8',
      env: { ...process.env, AWS_BEARER_TOKEN_BEDROCK: '' },
    });
  const all = run('--check');
  is(all.status, 0);
  ok(all.stdout.trim().endsWith(`: ${skillsWithTasks().join(', ')}`));
  const none = run('--changed', 'HEAD', '--check');
  is([none.status, none.stdout.trim()], [0, '0 task(s), 0 run(s): none']);
  const { dir, remove } = scratch();
  try {
    skillRepo(dir, { packaged: false });
    const inFixture = (...args) =>
      spawnSync(process.execPath, [resolve('tools/skill-evals/run.mjs'), ...args], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, AWS_BEARER_TOKEN_BEDROCK: '' },
      });
    is(inFixture('--check').stdout, '1 task(s), 6 run(s): demo\n');
    is(inFixture('--check', '--tasks', 'asked').stdout, '1 task(s), 6 run(s): demo\n');
    is(inFixture('--check', '--tasks', 'one,asked').stdout, '2 task(s), 12 run(s): demo\n');
    const missing = inFixture('--skills', 'demo');
    is(missing.status, 1);
    ok(missing.stderr.startsWith('skill-evals: --out'));
  } finally {
    remove();
  }
});

const CHROME = `#!/usr/bin/env node
const { mkdirSync, writeFileSync } = require('node:fs');
const profile = process.argv.find((arg) => arg.startsWith('--user-data-dir=')).slice(16);
mkdirSync(profile, { recursive: true });
const server = require('node:http').createServer(() => {});
server.listen(0, '127.0.0.1', () => {
  writeFileSync(process.env.PID_FILE, String(process.pid));
  writeFileSync(profile + '/DevToolsActivePort', server.address().port + '\\n/devtools/browser/x');
});
`;

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function interrupted(signal) {
  const { dir, remove } = scratch();
  const temp = join(dir, 'tmp');
  const pidFile = join(dir, 'pid');
  const chrome = join(dir, 'chrome');
  mkdirSync(temp);
  writeFileSync(chrome, CHROME, { mode: 0o755 });
  skillRepo(join(dir, 'repo'), { packaged: false });
  const env = {
    ...process.env,
    TMPDIR: temp,
    PID_FILE: pidFile,
    CHROME_PATH: chrome,
    AWS_BEARER_TOKEN_BEDROCK: 'k',
  };
  const args = [
    resolve('tools/skill-evals/run.mjs'),
    '--skills',
    'demo',
    '--out',
    join(dir, 'out'),
  ];
  const child = spawn(process.execPath, args, { cwd: join(dir, 'repo'), env, stdio: 'ignore' });
  const ended = once(child, 'exit');
  let pid = 0;
  try {
    for (let i = 0; i < 200 && !pid; i += 1) {
      await new Promise((done) => setTimeout(done, 50));
      pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0;
    }
    const profiles = () => readdirSync(temp).filter((name) => name.startsWith('skill-evals-'));
    const before = profiles().length;
    child.kill(signal);
    const [code] = await ended;
    return { before, code, after: profiles().length, chrome: alive(pid) };
  } finally {
    child.kill('SIGKILL');
    if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
    remove();
  }
}

test('Ctrl-C and a kill stop the browser, remove its profile and exit 130 and 143', async () => {
  is(await interrupted('SIGINT'), { before: 1, code: 130, after: 0, chrome: false });
  is(await interrupted('SIGTERM'), { before: 1, code: 143, after: 0, chrome: false });
});

test('a run stopped at its cap is still judged and says so', async () => {
  const lines = [];
  const prompt = async (_seven, _text, limits) => {
    lines.push(limits.timeoutMs);
    return { status: 1, stopped: 'cost', seconds: 1, screenshots: [], stderr: 'aborted' };
  };
  const task = { ...TASK, slicc: undefined };
  const { result } = await runFake('none', fakeSeven({ present: [] }), prompt, judgeFake, {
    task,
    log: (line) => lines.push(line),
  });
  is([result.stopped, result.score], ['cost', 1]);
  is(lines[0], 900_000);
  ok(lines[1].endsWith(', stopped: cost'));
});

test('a key in an error never reaches the record', async () => {
  const leak = async () => {
    throw new Error('bad header Bearer secret-key');
  };
  const { dir, remove } = scratch();
  try {
    const run = { task: TASK, condition: 'none', repeat: 1 };
    const api = fakeSeven({ present: [] });
    const ctx = { api, prompt: leak, out: dir, packs: {}, model: MODEL, runCap: 1, log: () => {} };
    const { error } = await runOne(run, { ...ctx, key: 'secret-key' });
    is(error, 'bad header Bearer <key>');
    ok(!readFileSync(recordPath(dir, run), 'utf8').includes('secret-key'));
  } finally {
    remove();
  }
});
