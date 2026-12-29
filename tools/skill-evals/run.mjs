#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { withRetry } from '../harness-evals/rubric.mjs';
import { isMain } from '../is-main.mjs';
import { judgeCost, openLedger } from './budget.mjs';
import { runPrompt } from './prompt.mjs';
import { liftMarkdown, pickupMarkdown, runsMarkdown } from './report.mjs';
import * as sevenApi from './seven.mjs';
import { changedSkills, loadTasks, schedule, trackedSkillFiles } from './tasks.mjs';
import { metricsFrom, modelsUsed, traceFrom } from './trace.mjs';

export const BENCH_COMMIT = '36f738a4e50980ae5f38e7ae8d6571f05135a688';
export const MODEL = 'amazon-bedrock/us.anthropic.claude-sonnet-5-5';
const JUDGE_PRICES = { input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25 };

export async function loadBench(dir) {
  const load = (name) => import(pathToFileURL(join(resolve(dir), 'scripts', name)));
  const [judge, format, results, html, upstream] = await Promise.all(
    ['judge.mjs', 'format.mjs', 'results.mjs', 'html.mjs', 'upstream.mjs'].map(load)
  );
  return { judge, format, results, html, upstream };
}

export function packSkill(skill, root = process.cwd()) {
  const files = trackedSkillFiles(skill, root).map((path) => path.slice('skills/'.length));
  return {
    skill,
    packaged: files.includes(`${skill}/package.json`),
    archive: execFileSync('tar', ['-czf', '-', '-C', join(root, 'skills'), ...files], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
      maxBuffer: 2 ** 28,
    }),
  };
}

export const recordPath = (out, { task, condition, repeat }) =>
  join(out, 'records', task.benchmark, task.id, `${condition}-r${repeat}.json`);

export function buildRecord({ run, model, version, metrics, stopped, bench, judged, error }) {
  const { task, condition, repeat } = run;
  return {
    benchmark: task.benchmark,
    task_id: task.id,
    repeat,
    run_id: randomUUID(),
    config: {
      harness: 'slicc-7',
      model,
      skills: condition === 'none' ? 'none' : `none+${task.skill}`,
      default_skills: true,
    },
    digests: bench.format.taskDigests({ ...task, ...task.source }),
    leader: { slicc_version: version },
    metrics,
    ...(stopped ? { stopped } : {}),
    ...(judged
      ? {
          score: judged.result.score,
          outcome: bench.format.outcome(judged.result.score),
          verdict: judged.result.verdict,
          judge: {
            model: judged.model,
            statuses: judged.result.statuses,
            usage: judged.usage,
            images: judged.imagesSent,
            cost: judgeCost(judged.usage, JUDGE_PRICES),
          },
        }
      : {}),
    ...(error ?? {}),
  };
}

export async function runOne(run, ctx) {
  const { task, condition } = run;
  const { api, prompt, bench, out, runCap, model, key, region, log } = ctx;
  let seven;
  let stage = 'boot';
  let version = null;
  let metrics = null;
  let stopped = null;
  let judged = null;
  let error = null;
  let models = [];
  const trace = { steps: [], finalResult: '', screenshots: [] };
  try {
    seven = await api.boot({ slicc: ctx.slicc, template: ctx.template, log: () => {} });
    version = await api.sliccVersion(seven);
    await api.installPackages(seven);
    if (condition !== 'none') await api.installSkill(seven, ctx.packs[task.skill]);
    const present = await api.installedSkills(seven);
    const expected = condition === 'none' ? '' : task.skill;
    if (present.join() !== expected)
      throw new Error(`skills in ${condition}: "${present.join()}", not "${expected}"`);
    await api.connectModel(seven, { model, key });
    stage = 'agent';
    const answer = await prompt(seven, task.task, {
      runCap,
      timeoutMs: (task.slicc?.timeoutSeconds ?? 900) * 1000,
    });
    stopped = answer.stopped;
    const agents = await api.conversations(seven);
    models = modelsUsed(agents);
    metrics = metricsFrom(agents, { duration: answer.seconds, skill: task.skill });
    Object.assign(trace, traceFrom(agents, answer.screenshots));
    if (answer.status !== 0 && !stopped)
      throw new Error(`slicc prompt exited ${answer.status}: ${answer.stderr.slice(-300)}`);
    if (models.join() !== model) throw new Error(`answered by ${models.join()}, not ${model}`);
    stage = 'judge';
    judged = await withRetry(
      () =>
        bench.judge.judgeWithFallback({
          spec: ctx.spec,
          task,
          trace,
          model: bench.judge.DEFAULT_JUDGE_MODEL,
          fallbackModel: bench.judge.DEFAULT_JUDGE_FALLBACK_MODEL,
          apiKey: key,
          region,
        }),
      ctx.retry
    );
  } catch (failure) {
    error = { error: String(failure.message).slice(0, 500), error_stage: stage };
  } finally {
    await seven?.close().catch(() => {});
  }
  const record = buildRecord({ run, model, version, metrics, stopped, bench, judged, error });
  const path = recordPath(out, run);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  const private_ = path.replace(join(out, 'records'), join(out, 'traces'));
  mkdirSync(join(private_, '..'), { recursive: true });
  const { screenshots, ...text } = trace;
  writeFileSync(
    private_,
    JSON.stringify(
      {
        task: task.task,
        ...text,
        shots: screenshots.map((s) => s.label),
        findings: judged?.judgement,
      },
      null,
      2
    )
  );
  log(
    `${task.id} ${record.config.skills} r${run.repeat}: score ${record.score ?? '–'}, ${metrics?.duration?.toFixed(0) ?? '–'} s, $${(metrics?.cost ?? 0).toFixed(3)} + judge $${(record.judge?.cost ?? 0).toFixed(4)}${stopped ? `, stopped: ${stopped}` : ''}${error ? `, ${error.error_stage}: ${error.error}` : ''}`
  );
  return record;
}

export function writeReport(out, bench) {
  const records = bench.html.readRecordsDir(out);
  const text = [
    bench.results.reportMarkdown(records, { title: 'Skill evals' }),
    '## Lift with noise',
    liftMarkdown(records),
    '## Did the agent use the skill?',
    pickupMarkdown(records),
    '## Runs',
    runsMarkdown(records),
    '',
  ].join('\n\n');
  writeFileSync(join(out, 'report.md'), text);
  writeFileSync(
    join(out, 'report.json'),
    `${JSON.stringify(bench.results.reportData(records), null, 2)}\n`
  );
  writeFileSync(join(out, 'report.html'), bench.html.reportHtml(records, { title: 'Skill evals' }));
  return text;
}

export const finished = (path) => existsSync(path) && !JSON.parse(readFileSync(path, 'utf8')).error;

export async function runAll(runs, ctx) {
  const queue = runs.filter((run) => !finished(recordPath(ctx.out, run)));
  const ledger = openLedger(join(ctx.out, 'ledger.jsonl'), ctx);
  let halted = null;
  const lane = async () => {
    while (queue.length && !halted) {
      if (!ledger.reserve()) {
        halted = `budget: $${ledger.spent().toFixed(2)} of $${ctx.budget} spent, ${queue.length} run(s) left`;
        return;
      }
      const run = queue.shift();
      const record = await (ctx.runOne ?? runOne)(run, ctx);
      const cost = (record.metrics?.cost ?? 0) + (record.judge?.cost ?? 0);
      ledger.settle({ run_id: record.run_id, cost });
      if (cost > ctx.stopLine) halted = `a run cost $${cost.toFixed(2)}, over $${ctx.stopLine}`;
    }
  };
  await Promise.all(Array.from({ length: ctx.lanes }, lane));
  return { halted, spent: ledger.spent() };
}

const OPTIONS = {
  skills: { type: 'string' },
  changed: { type: 'string' },
  tasks: { type: 'string' },
  bench: { type: 'string', default: process.env.BENCH_DIR },
  out: { type: 'string' },
  repeats: { type: 'string', default: '3' },
  lanes: { type: 'string', default: '2' },
  budget: { type: 'string', default: '10' },
  'run-cap': { type: 'string', default: '2' },
  model: { type: 'string', default: MODEL },
  slicc: { type: 'string', default: 'slicc' },
  check: { type: 'boolean', default: false },
  report: { type: 'boolean', default: false },
};

export async function main(
  argv = process.argv.slice(2),
  env = process.env,
  { api = sevenApi, prompt = runPrompt } = {}
) {
  const { values } = parseArgs({ args: argv, options: OPTIONS });
  if (!values.bench) throw new Error(`--bench: slicc's packages/bench at ${BENCH_COMMIT}`);
  const bench = await loadBench(values.bench);
  const out = values.out && resolve(values.out);
  if (values.report) {
    console.log(writeReport(out, bench));
    return 0;
  }
  const all = readdirSync('skills').filter((name) =>
    existsSync(join('skills', name, 'evals/tasks.json'))
  );
  const skills = values.changed
    ? changedSkills(values.changed)
    : (values.skills?.split(',') ?? all);
  const wanted = values.tasks?.split(',');
  const tasks = skills
    .flatMap((skill) => loadTasks(skill, { validate: bench.format.validateEnvelope }))
    .filter((task) => !wanted || wanted.includes(task.id));
  const runs = schedule(tasks, { repeats: Number(values.repeats) });
  console.log(`${tasks.length} task(s), ${runs.length} run(s): ${skills.join(', ') || 'none'}`);
  if (values.check || !runs.length) return 0;
  if (!out) throw new Error('--out: a folder for records, traces and the report');
  const key = env.AWS_BEARER_TOKEN_BEDROCK;
  if (!key) throw new Error('AWS_BEARER_TOKEN_BEDROCK is not set');
  mkdirSync(out, { recursive: true });
  const spec = await bench.upstream.loadFindingsSpec();
  const packs = Object.fromEntries(skills.map((skill) => [skill, packSkill(skill)]));
  const template = await api.prepare({ slicc: values.slicc });
  try {
    const { halted, spent } = await runAll(runs, {
      api,
      prompt,
      bench,
      spec,
      packs,
      out,
      key,
      region: env.AWS_REGION,
      template: template.dir,
      slicc: values.slicc,
      model: values.model,
      lanes: Number(values.lanes),
      budget: Number(values.budget),
      runCap: Number(values['run-cap']),
      stopLine: 8,
      log: console.log,
    });
    writeReport(out, bench);
    console.log(`spent $${spent.toFixed(2)}${halted ? `; stopped: ${halted}` : ''}`);
    return halted ? 1 : 0;
  } finally {
    await template.remove();
  }
}

if (isMain(import.meta.url)) {
  try {
    process.exit(await main());
  } catch (error) {
    console.error(`skill-evals: ${error.message}`);
    process.exit(1);
  }
}
