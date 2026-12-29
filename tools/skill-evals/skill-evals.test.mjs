import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { is, ok, rejects, throws } from 'tst';
import { judgeCost, openLedger } from './budget.mjs';
import { keepShots, limitHit, promptArgs, readEvents } from './prompt.mjs';
import {
  claim,
  liftMarkdown,
  pairedLift,
  pairsNeeded,
  pickupMarkdown,
  runsMarkdown,
} from './report.mjs';
import { main, recordPath, runAll, runOne } from './run.mjs';
import { attachArgs, hostEnv } from './seven.mjs';
import { loadTasks, schedule, shippedFiles, skillsToRun } from './tasks.mjs';
import { metricsFrom, modelsUsed, traceFrom } from './trace.mjs';

const MODEL = 'amazon-bedrock/us.anthropic.claude-sonnet-5-5';
const near = (a, b) => Math.abs(a - b) < 1e-9;

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'skill-evals-test-'));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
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
  slicc: { skills: ['demo'], timeoutSeconds: 5 },
};

const record = (skills, repeat, score, cost = 0.1, extra = {}) => ({
  benchmark: 'ecoverse-demo',
  task_id: 'one',
  repeat,
  config: { model: MODEL, skills, default_skills: true },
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
              rubric: 'r',
              slicc: { skills: [skill] },
            },
          ],
        })
      );
    const options = { root: dir, now: new Date('2026-12-31T10:00:00Z'), validate: () => [] };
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
    'no claim'
  );
  is(claim(pairedLift(pairs([[0, 1]]), 'score')), 'no claim');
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

test('the report names the skill and shows errors', () => {
  const records = [record('none', 1, 0.5), record('none+demo', 1, 1)];
  ok(liftMarkdown(records).includes('| demo | score | 0.50 | 1.00 | +0.50 | 1 | – | no claim |'));
  ok(runsMarkdown([record('none', 1, undefined, 0.1, { error: 'boom' })]).includes('boom'));
  const order = runsMarkdown([...records, record('none', 2, 1)].toReversed())
    .split('\n')
    .slice(2);
  is(
    order.map((row) => row.split(' | ').slice(1, 3).join(' ')),
    ['none 1', 'none 2', 'none+demo 1']
  );
  ok(order[2].endsWith('| 1.00 | 10 s | $0.100 | 2 | yes |  |'));
  const cut = { ...record('none', 1, 0.5), metrics: null, stopped: 'cost' };
  ok(runsMarkdown([cut]).endsWith('| 0.50 | – | – | – | no | stopped: cost |'));
});

test('pickup counts only runs that had the skill and splits their scores', () => {
  const unused = record('none+demo', 2, 0.4);
  unused.metrics.skill_used = false;
  const records = [record('none', 1, 1), record('none+demo', 1, 0.8), unused];
  ok(pickupMarkdown(records).endsWith('| one | 2 | 1 | 0.80 | 0.40 |'));
});

const BENCH = {
  format: { taskDigests: (task) => ({ task: task.task }), outcome: () => 'pass' },
  judge: {
    judgeWithFallback: async ({ trace }) => ({
      model: 'judge',
      imagesSent: false,
      usage: { inputTokens: 1e6, outputTokens: 0 },
      result: { score: 1, verdict: true, statuses: { a: 'met' } },
      judgement: { findings: [{ item: 'a', evidence: trace.finalResult }] },
    }),
  },
};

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
  bench = BENCH,
  { task = TASK, log = () => {} } = {}
) {
  const { dir, remove } = scratch();
  try {
    const run = { task, condition, repeat: 1 };
    const result = await runOne(run, {
      api: fake,
      prompt,
      bench,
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
  is(result.digests, { task: 'raw' });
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
  const flaky = {
    ...BENCH,
    judge: {
      judgeWithFallback: async (request) => {
        asked += 1;
        if (asked < 3) throw new Error('judge request failed: fetch failed');
        return BENCH.judge.judgeWithFallback(request);
      },
    },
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

const BENCH_FILES = {
  'judge.mjs': `export const DEFAULT_JUDGE_MODEL = 'judge';
export const DEFAULT_JUDGE_FALLBACK_MODEL = 'judge-2';
export const judgeWithFallback = async ({ model }) => ({ model, usage: null, imagesSent: false, judgement: {}, result: { score: 1, verdict: true, statuses: {} } });`,
  'format.mjs': `export const validateEnvelope = () => [];
export const taskDigests = () => ({});
export const outcome = () => 'pass';`,
  'results.mjs': `export const reportMarkdown = (records) => 'bench report of ' + records.length;
export const reportData = (records) => ({ n: records.length });`,
  'html.mjs': `import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
export const readRecordsDir = (dir) => existsSync(join(dir, 'records')) ? readdirSync(join(dir, 'records'), { recursive: true }).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, 'records', f), 'utf8'))) : [];
export const reportHtml = () => '<!doctype html>';`,
  'upstream.mjs': `export const loadFindingsSpec = async () => ({});`,
};

function fakeBench() {
  const { dir, remove } = scratch();
  mkdirSync(join(dir, 'bench/scripts'), { recursive: true });
  for (const [name, text] of Object.entries(BENCH_FILES))
    writeFileSync(join(dir, 'bench/scripts', name), text);
  return { bench: join(dir, 'bench'), out: join(dir, 'out'), remove };
}

test('the whole command runs a real skill both ways and writes every report', async () => {
  const { bench, out, remove } = fakeBench();
  const removed = [];
  let installed = null;
  const api = {
    ...fakeSeven({ present: [] }),
    prepare: async () => ({ dir: 'template', remove: async () => removed.push('template') }),
    boot: async () => {
      installed = null;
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
  const args = ['--bench', bench, '--out', out, '--skills', 'gmaps', '--tasks', 'airport-by-train'];
  const once = [...args, '--repeats', '1', '--lanes', '1'];
  const env = { AWS_BEARER_TOKEN_BEDROCK: 'k' };
  try {
    is(await main(once, env, { api, prompt }), 0);
    is(removed, ['template']);
    is([installed.packaged, installed.archive.length > 1000], [false, true]);
    ok(readFileSync(join(out, 'report.md'), 'utf8').startsWith('bench report of 2'));
    is(JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')), { n: 2 });
    const traces = join(out, 'traces/ecoverse-gmaps/airport-by-train/none-r1.json');
    is(JSON.parse(readFileSync(traces, 'utf8')).shots, ['1 s']);
    is(await main(['--bench', bench, '--out', out, '--report'], {}), 0);
    const poor = [...args, '--repeats', '2', '--lanes', '1', '--budget', '1', '--run-cap', '2'];
    is(await main(poor, env, { api, prompt }), 1);
    await rejects(() => main(once, {}, { api, prompt }), /AWS_BEARER_TOKEN_BEDROCK/);
    await rejects(() => main(once.toSpliced(2, 2), env, { api, prompt }), /--out/);
  } finally {
    remove();
  }
});

test('the command line checks task files without a key and explains a missing bench', () => {
  const { bench, remove } = fakeBench();
  const run = (...args) =>
    spawnSync(process.execPath, ['tools/skill-evals/run.mjs', ...args], {
      encoding: 'utf8',
      env: { ...process.env, BENCH_DIR: '', AWS_BEARER_TOKEN_BEDROCK: '' },
    });
  try {
    const all = run('--bench', bench, '--check');
    is(all.status, 0);
    ok(all.stdout.includes('domain-hoarding, gmaps'));
    const none = run('--bench', bench, '--changed', 'HEAD', '--check');
    is([none.status, none.stdout.trim()], [0, '0 task(s), 0 run(s): none']);
    const missing = run('--check');
    is(missing.status, 1);
    ok(missing.stderr.includes('--bench'));
  } finally {
    remove();
  }
});

test('a run stopped at its cap is still judged and says so', async () => {
  const lines = [];
  const prompt = async (_seven, _text, limits) => {
    lines.push(limits.timeoutMs);
    return { status: 1, stopped: 'cost', seconds: 1, screenshots: [], stderr: 'aborted' };
  };
  const task = { ...TASK, slicc: undefined };
  const { result } = await runFake('none', fakeSeven({ present: [] }), prompt, BENCH, {
    task,
    log: (line) => lines.push(line),
  });
  is([result.stopped, result.score], ['cost', 1]);
  is(lines[0], 900_000);
  ok(lines[1].endsWith(', stopped: cost'));
});
