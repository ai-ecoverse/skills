const T95 = [12.71, 4.3, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23, 2.2, 2.18, 2.16, 2.14];
const METRICS = ['score', 'duration', 'cost'];

const mean = (values) => values.reduce((total, value) => total + value, 0) / values.length;
const unique = (values) => [...new Set(values)].sort();

export function sd(values) {
  if (values.length < 2) return null;
  const m = mean(values);
  return Math.sqrt(values.reduce((total, x) => total + (x - m) ** 2, 0) / (values.length - 1));
}

const measured = (field) => (r) => (field === 'score' ? r.score : r.metrics?.[field]);

function usable(records, field) {
  const value = measured(field);
  return records.filter((r) => typeof value(r) === 'number' && !(r.error && field !== 'cost'));
}

export function claim({ ci95 }) {
  if (ci95?.[0] > 0) return 'higher';
  if (ci95?.[1] < 0) return 'lower';
  return 'within noise';
}

export const pairsNeeded = (effect, spread) =>
  effect && spread ? Math.max(2, Math.ceil((((1.96 + 0.84) * spread) / effect) ** 2)) : null;

export function pairedLift(records, field) {
  const value = measured(field);
  const runs = usable(records, field);
  const key = (r) => `${r.benchmark}|${r.task_id}|${r.repeat}`;
  const base = new Map(runs.filter((r) => r.config.skills === 'none').map((r) => [key(r), r]));
  const pairs = runs
    .filter((r) => r.config.skills !== 'none' && base.has(key(r)))
    .map((r) => ({ from: value(base.get(key(r))), to: value(r) }));
  if (!pairs.length) return null;
  const deltas = pairs.map(({ from, to }) => to - from);
  const n = pairs.length;
  const delta = mean(deltas);
  const spread = sd(deltas);
  const half = spread === null ? null : ((T95[n - 2] ?? T95.at(-1)) * spread) / Math.sqrt(n);
  const lift = {
    n,
    from: mean(pairs.map(({ from }) => from)),
    to: mean(pairs.map(({ to }) => to)),
    delta,
    ci95: half === null ? null : [delta - half, delta + half],
    pairs_needed: pairsNeeded(delta, spread),
  };
  return { ...lift, claim: claim(lift) };
}

function taskData(records, id) {
  const runs = records.filter((r) => r.task_id === id);
  const side = (wanted) => {
    const own = runs.filter((r) => (r.config.skills === 'none') === wanted);
    const average = (field) => {
      const values = usable(own, field).map(measured(field));
      return values.length ? mean(values) : null;
    };
    return {
      runs: own.length,
      ...Object.fromEntries(METRICS.map((field) => [field, average(field)])),
      skill_used: own.filter((r) => r.metrics?.skill_used).length,
      skill_calls: own.reduce((total, r) => total + (r.metrics?.skill_calls ?? 0), 0),
    };
  };
  return { task_id: id, none: side(true), skill: side(false) };
}

export function reportData(records) {
  const skills = unique(records.map((r) => r.benchmark)).map((benchmark) => {
    const own = records.filter((r) => r.benchmark === benchmark);
    return {
      skill: benchmark.replace(/^ecoverse-/, ''),
      lift: Object.fromEntries(METRICS.map((field) => [field, pairedLift(own, field)])),
      tasks: unique(own.map((r) => r.task_id)).map((id) => taskData(own, id)),
    };
  });
  return {
    runs: records.length,
    failed: records.filter((r) => r.error).length,
    cost: records.reduce((t, r) => t + (r.metrics?.cost ?? 0) + (r.judge?.cost ?? 0), 0),
    models: unique(records.map((r) => r.config.model)),
    judges: unique(records.flatMap((r) => r.judge?.model ?? [])),
    slicc_versions: unique(records.flatMap((r) => r.leader.slicc_version ?? [])),
    skills,
  };
}

const show = {
  score: (x) => x.toFixed(2),
  duration: (x) => `${x.toFixed(0)} s`,
  cost: (x) => `$${x.toFixed(3)}`,
};
const cell = (field, x) => (typeof x === 'number' ? show[field](x) : '–');
const signed = (field, x) => `${x < 0 ? '−' : '+'}${show[field](Math.abs(x))}`;

function liftRow(skill, field, lift) {
  const range = lift.ci95?.map((x) => signed(field, x)).join(' to ');
  return [
    skill,
    field,
    cell(field, lift.from),
    cell(field, lift.to),
    `${signed(field, lift.delta)}${range ? ` (${range})` : ''}`,
    lift.n,
    lift.pairs_needed ?? '–',
    lift.claim,
  ];
}

function runRow(r) {
  const m = r.metrics ?? {};
  return [
    r.task_id,
    r.config.skills,
    r.repeat,
    cell('score', r.score),
    cell('duration', m.duration),
    cell('cost', m.cost),
    m.steps ?? '–',
    m.skill_calls ?? (m.skill_used ? 'yes' : 'no'),
    r.error ?? (r.stopped ? `stopped: ${r.stopped}` : ''),
  ];
}

const usedSkill = ({ skill_used, skill_calls, runs }) =>
  `${skill_used} of ${runs}${skill_calls ? `, ${skill_calls} call${skill_calls > 1 ? 's' : ''}` : ''}`;

export function reportTables(records) {
  const { skills } = reportData(records);
  const both = (task, field) => [cell(field, task.none[field]), cell(field, task.skill[field])];
  const sorted = records.toSorted(
    (a, b) =>
      a.task_id.localeCompare(b.task_id) ||
      a.config.skills.length - b.config.skills.length ||
      a.repeat - b.repeat
  );
  return [
    {
      title: 'What each skill changes',
      head: ['Skill', '', 'Without', 'With', 'Change (95% CI)', 'Pairs', 'Pairs needed', 'Verdict'],
      rows: skills.flatMap(({ skill, lift }) =>
        METRICS.filter((field) => lift[field]).map((field) => liftRow(skill, field, lift[field]))
      ),
    },
    {
      title: 'Tasks, without and with the skill',
      head: ['Skill', 'Task', 'Score', '', 'Time', '', 'Cost', '', 'Used the skill'],
      rows: skills.flatMap(({ skill, tasks }) =>
        tasks.map((task) => [
          skill,
          task.task_id,
          ...METRICS.flatMap((field) => both(task, field)),
          usedSkill(task.skill),
        ])
      ),
    },
    {
      title: 'Runs',
      head: [
        'Task',
        'Condition',
        'Repeat',
        'Score',
        'Time',
        'Cost',
        'Steps',
        'Skill calls',
        'Note',
      ],
      rows: sorted.map(runRow),
    },
  ];
}

function summaryLine(records) {
  const { runs, failed, cost, models, judges, slicc_versions } = reportData(records);
  const list = (values) => values.join(', ') || 'none';
  return `${runs} runs, ${failed} failed, $${cost.toFixed(2)} in total. Agent: ${list(models)}. Judge: ${list(judges)}. SLICC: ${list(slicc_versions)}.`;
}

export function reportMarkdown(records) {
  const text = (value) => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
  const line = (cells) => `| ${cells.map(text).join(' | ')} |`;
  const table = ({ title, head, rows }) =>
    [`## ${title}`, '', line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
  return `${['# Skill evals', summaryLine(records), ...reportTables(records).map(table)].join('\n\n')}\n`;
}

export function reportHtml(records) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
  const text = (value) => String(value).replace(/[&<>"]/g, (c) => entities[c]);
  const row = (cells, tag) =>
    `<tr>${cells.map((c) => `<${tag}>${text(c)}</${tag}>`).join('')}</tr>`;
  const table = ({ title, head, rows }) =>
    `<h2>${text(title)}</h2><div><table><thead>${row(head, 'th')}</thead><tbody>${rows.map((cells) => row(cells, 'td')).join('')}</tbody></table></div>`;
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Skill evals</title>
<style>
:root { color-scheme: light dark; font: 15px/1.5 system-ui, sans-serif }
body { margin: 2rem auto; max-width: 72rem; padding: 0 1rem }
div { overflow-x: auto }
table { border-collapse: collapse; font-variant-numeric: tabular-nums }
th, td { border-bottom: 1px solid color-mix(in srgb, currentColor 20%, transparent); padding: .35rem .75rem .35rem 0; text-align: left; vertical-align: top }
</style>
<h1>Skill evals</h1>
<p>${text(summaryLine(records))}</p>
${reportTables(records).map(table).join('\n')}
</html>
`;
}
