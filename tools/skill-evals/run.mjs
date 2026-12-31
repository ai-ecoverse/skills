#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isMain } from '../is-main.mjs';
import { judgeCost, openLedger } from './budget.mjs';
import { outcome, taskDigests } from './format.mjs';
import { judgeWithFallback } from './judge.mjs';
import { loadFindingsSpec } from './judge-spec.mjs';
import { runPrompt } from './prompt.mjs';
import { reportData, reportHtml, reportMarkdown } from './report.mjs';
import { withRetry } from './retry.mjs';
import * as sevenApi from './seven.mjs';
import {
  CONDITIONS,
  changedSkills,
  commandNames,
  loadTasks,
  schedule,
  skillsWithTasks,
  trackedSkillFiles,
} from './tasks.mjs';
import { metricsFrom, modelsUsed, traceFrom } from './trace.mjs';

export const MODEL = 'amazon-bedrock/us.anthropic.claude-sonnet-5-5';
const JUDGE_PRICES = { input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25 };

export function packSkill(skill, root = process.cwd()) {
  const files = trackedSkillFiles(skill, root).map((path) => path.slice('skills/'.length));
  return {
    skill,
    commands: commandNames(skill, root),
    packaged: files.includes(`${skill}/package.json`),
    archive: execFileSync('tar', ['-czf', '-', '-C', join(root, 'skills'), ...files], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
      maxBuffer: 2 ** 28,
    }),
  };
}

export const recordPath = (out, { task, condition, repeat }) =>
  join(out, 'records', task.benchmark, task.id, `${condition}-r${repeat}.json`);

export function buildRecord({ run, model, version, metrics, stopped, judged, error }) {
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
    digests: taskDigests({ ...task, ...task.source }),
    leader: { slicc_version: version },
    metrics,
    ...(stopped ? { stopped } : {}),
    ...(judged
      ? {
          score: judged.result.score,
          outcome: outcome(judged.result.score),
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
  const { api, prompt, judge, out, runCap, model, key, region, log } = ctx;
  const readied = condition !== 'none' && ctx.readied?.[task.skill];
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
    const from = { slicc: ctx.slicc, template: readied || ctx.template, gpu: task.gpu };
    seven = await api.boot({ ...from, log: () => {} });
    version = await api.sliccVersion(seven);
    await api.installPackages(seven);
    if (condition !== 'none' && !readied) await api.installSkill(seven, ctx.packs[task.skill]);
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
    const { commands } = ctx.packs[task.skill] ?? {};
    metrics = metricsFrom(agents, { duration: answer.seconds, skill: task.skill, commands });
    Object.assign(trace, traceFrom(agents, answer.screenshots));
    if (answer.status !== 0 && !stopped)
      throw new Error(`slicc prompt exited ${answer.status}: ${answer.stderr.slice(-300)}`);
    if (models.join() !== model) throw new Error(`answered by ${models.join()}, not ${model}`);
    stage = 'judge';
    judged = await withRetry(
      () => judge({ spec: ctx.spec, task, trace, apiKey: key, region }),
      ctx.retry
    );
  } catch (failure) {
    const message = String(failure.message).replaceAll(key, '<key>').slice(0, 500);
    error = { error: message, error_stage: stage };
  } finally {
    await seven?.close().catch(() => {});
  }
  const record = buildRecord({ run, model, version, metrics, stopped, judged, error });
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

const files = (dir) => readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.json'));

export function writeReport(out) {
  const dir = join(out, 'records');
  const records = files(dir).map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')));
  const data = reportData(records);
  writeFileSync(join(out, 'report.md'), reportMarkdown(records));
  writeFileSync(join(out, 'report.json'), `${JSON.stringify(data, null, 2)}\n`);
  writeFileSync(join(out, 'report.html'), reportHtml(records));
  return data;
}

export const finished = (path) => existsSync(path) && !JSON.parse(readFileSync(path, 'utf8')).error;

export async function runAll(runs, ctx) {
  const queue = runs.filter((run) => !finished(recordPath(ctx.out, run)));
  const ledger = openLedger(join(ctx.out, 'ledger.jsonl'), ctx);
  const running = new Set();
  let halted = null;
  const start = async (run) => {
    const record = await (ctx.runOne ?? runOne)(run, ctx);
    const cost = (record.metrics?.cost ?? 0) + (record.judge?.cost ?? 0);
    ledger.settle({ run_id: record.run_id, cost });
    if (cost > ctx.stopLine) halted = `a run cost $${cost.toFixed(2)}, over $${ctx.stopLine}`;
  };
  const lane = async () => {
    while (queue.length && !halted) {
      if (ledger.reserve()) {
        const work = start(queue.shift()).finally(() => running.delete(work));
        running.add(work);
        await work;
      } else if (running.size) await Promise.race(running);
      else
        halted = `budget: $${ledger.spent().toFixed(2)} of $${ctx.budget} spent, ${queue.length} run(s) left`;
    }
  };
  await Promise.all(Array.from({ length: ctx.lanes }, lane));
  return { halted, spent: ledger.spent() };
}

export async function readySkills(tasks, { api, slicc, template, packs, log }) {
  const folders = [];
  for (const { skill, setup, gpu } of new Map(tasks.map((task) => [task.skill, task])).values()) {
    if (!setup && !gpu) continue;
    const at = Date.now();
    let said = '';
    const ready = async (seven) => {
      await api.installSkill(seven, packs[skill]);
      said = await api.setUpSkill(seven, { skill, setup, gpu });
    };
    folders.push([skill, await api.prepare({ slicc, template, gpu, ready })]);
    const seconds = Math.round((Date.now() - at) / 1000);
    log([`${skill} is set up after ${seconds} s`, said.trim()].filter(Boolean).join(':\n'));
  }
  return {
    dirs: Object.fromEntries(folders.map(([skill, { dir }]) => [skill, dir])),
    remove: () => Promise.all(folders.map(([, folder]) => folder.remove())),
  };
}

const OPTIONS = {
  skills: { type: 'string' },
  changed: { type: 'string' },
  tasks: { type: 'string' },
  out: { type: 'string' },
  repeats: { type: 'string', default: '3' },
  conditions: { type: 'string', default: CONDITIONS.join() },
  lanes: { type: 'string', default: '2' },
  budget: { type: 'string', default: '10' },
  'run-cap': { type: 'string', default: '2' },
  model: { type: 'string', default: MODEL },
  slicc: { type: 'string', default: resolve('node_modules/.bin/slicc') },
  check: { type: 'boolean', default: false },
  report: { type: 'boolean', default: false },
};

export async function main(
  argv = process.argv.slice(2),
  env = process.env,
  { api = sevenApi, prompt = runPrompt, judge = judgeWithFallback, spec = loadFindingsSpec } = {}
) {
  const { values } = parseArgs({ args: argv, options: OPTIONS });
  const out = values.out && resolve(values.out);
  if (values.report) {
    writeReport(out);
    return 0;
  }
  const skills = values.changed
    ? changedSkills(values.changed)
    : (values.skills?.split(',') ?? skillsWithTasks());
  const wanted = values.tasks?.split(',');
  const tasks = skills
    .flatMap((skill) => loadTasks(skill))
    .filter((task) => (wanted ? wanted.includes(task.id) : !task.slicc.onRequest));
  const conditions = values.conditions.split(',');
  const runs = schedule(tasks, { repeats: Number(values.repeats), conditions });
  console.log(`${tasks.length} task(s), ${runs.length} run(s): ${skills.join(', ') || 'none'}`);
  if (values.check || !runs.length) return 0;
  if (!out) throw new Error('--out: a folder for records, traces and the report');
  const key = env.AWS_BEARER_TOKEN_BEDROCK;
  if (!key) throw new Error('AWS_BEARER_TOKEN_BEDROCK is not set');
  mkdirSync(out, { recursive: true });
  const packs = Object.fromEntries(skills.map((skill) => [skill, packSkill(skill)]));
  const { slicc } = values;
  const template = await api.prepare({ slicc });
  let readied;
  try {
    readied = await readySkills(conditions.includes('skill') ? tasks : [], {
      api,
      slicc,
      template: template.dir,
      packs,
      log: console.log,
    });
    const { halted, spent } = await runAll(runs, {
      api,
      readied: readied.dirs,
      prompt,
      judge,
      spec: await spec(),
      packs,
      out,
      key,
      region: env.AWS_REGION,
      template: template.dir,
      slicc,
      model: values.model,
      lanes: Number(values.lanes),
      budget: Number(values.budget),
      runCap: Number(values['run-cap']),
      stopLine: 8,
      log: console.log,
    });
    const { failed } = writeReport(out);
    console.log(
      `spent $${spent.toFixed(2)}, ${failed} failed${halted ? `; stopped: ${halted}` : ''}`
    );
    return halted || failed ? 1 : 0;
  } finally {
    await readied?.remove();
    await template.remove();
  }
}

function exitOnSignals(end) {
  let signalled = null;
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ])
    process.once(signal, () => {
      signalled ??= end().finally(() => process.exit(code));
    });
  return async (code) => {
    await signalled;
    process.exit(code);
  };
}

if (isMain(import.meta.url)) {
  const exit = exitOnSignals(sevenApi.endAll);
  const failed = (error) => {
    console.error(`skill-evals: ${error.message}`);
    return 1;
  };
  await exit(await main().catch(failed));
}
