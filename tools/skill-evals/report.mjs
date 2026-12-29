const mean = (values) => values.reduce((total, value) => total + value, 0) / values.length;

const T95 = [12.71, 4.3, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23, 2.2, 2.18, 2.16, 2.14];

export function sd(values) {
  if (values.length < 2) return null;
  const m = mean(values);
  return Math.sqrt(values.reduce((total, x) => total + (x - m) ** 2, 0) / (values.length - 1));
}

export function pairedLift(records, field) {
  const value = (r) => (field === 'score' ? r.score : r.metrics?.[field]);
  const usable = records.filter(
    (r) => typeof value(r) === 'number' && !(r.error && field !== 'cost')
  );
  const key = (r) => `${r.benchmark}|${r.task_id}|${r.repeat}`;
  const base = new Map(usable.filter((r) => r.config.skills === 'none').map((r) => [key(r), r]));
  const diffs = usable
    .filter((r) => r.config.skills !== 'none' && base.has(key(r)))
    .map((r) => ({ from: value(base.get(key(r))), to: value(r) }));
  if (!diffs.length) return null;
  const deltas = diffs.map(({ from, to }) => to - from);
  const spread = sd(deltas);
  const n = deltas.length;
  const half = spread === null ? null : ((T95[n - 2] ?? T95.at(-1)) * spread) / Math.sqrt(n);
  return {
    n,
    from: mean(diffs.map(({ from }) => from)),
    to: mean(diffs.map(({ to }) => to)),
    delta: mean(deltas),
    spread,
    ci95: half === null ? null : [mean(deltas) - half, mean(deltas) + half],
  };
}

export function claim(lift) {
  if (!lift?.ci95) return 'no claim';
  if (lift.ci95[0] > 0) return 'higher';
  if (lift.ci95[1] < 0) return 'lower';
  return 'no claim';
}

export const pairsNeeded = (effect, spread) =>
  effect && spread ? Math.max(2, Math.ceil((((1.96 + 0.84) * spread) / effect) ** 2)) : null;

const show = {
  score: (x) => x.toFixed(2),
  duration: (x) => `${x.toFixed(0)} s`,
  cost: (x) => `$${x.toFixed(3)}`,
};

export function liftMarkdown(records) {
  const rows = [
    '| Skill | Metric | `none` | `none+skill` | Change (95% CI) | Pairs | Pairs needed | Claim |',
  ];
  rows.push('| --- | --- | ---: | ---: | --- | ---: | ---: | --- |');
  for (const benchmark of [...new Set(records.map((r) => r.benchmark))].sort())
    for (const field of ['score', 'duration', 'cost']) {
      const lift = pairedLift(
        records.filter((r) => r.benchmark === benchmark),
        field
      );
      if (!lift) continue;
      const f = show[field];
      const signed = (x) => `${x < 0 ? '−' : '+'}${f(Math.abs(x))}`;
      const range = lift.ci95 ? ` (${signed(lift.ci95[0])} to ${signed(lift.ci95[1])})` : '';
      rows.push(
        `| ${benchmark.replace(/^ecoverse-/, '')} | ${field} | ${f(lift.from)} | ${f(lift.to)} | ${signed(lift.delta)}${range} | ${lift.n} | ${pairsNeeded(lift.delta, lift.spread) ?? '–'} | ${claim(lift)} |`
      );
    }
  return rows.join('\n');
}

export function pickupMarkdown(records) {
  const rows = ['| Task | Runs with the skill | Used it | Score when used | Score when not |'];
  rows.push('| --- | ---: | ---: | ---: | ---: |');
  const withSkill = records.filter((r) => r.config.skills !== 'none' && r.metrics && !r.error);
  for (const task of [...new Set(withSkill.map((r) => r.task_id))].sort()) {
    const runs = withSkill.filter((r) => r.task_id === task);
    const used = runs.filter((r) => r.metrics.skill_used);
    const unused = runs.filter((r) => !r.metrics.skill_used);
    const score = (rs) => (rs.length ? show.score(mean(rs.map((r) => r.score))) : '–');
    rows.push(`| ${task} | ${runs.length} | ${used.length} | ${score(used)} | ${score(unused)} |`);
  }
  return rows.join('\n');
}

export function runsMarkdown(records) {
  const rows = ['| Task | Condition | Repeat | Score | Time | Cost | Steps | Skill used | Note |'];
  rows.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |');
  const sorted = records.toSorted(
    (a, b) =>
      a.task_id.localeCompare(b.task_id) ||
      a.config.skills.length - b.config.skills.length ||
      a.repeat - b.repeat
  );
  for (const r of sorted) {
    const m = r.metrics ?? {};
    const cell = (x, f) => (typeof x === 'number' ? f(x) : '–');
    rows.push(
      `| ${r.task_id} | ${r.config.skills} | ${r.repeat} | ${cell(r.score, show.score)} | ${cell(m.duration, show.duration)} | ${cell(m.cost, show.cost)} | ${m.steps ?? '–'} | ${m.skill_used ? 'yes' : 'no'} | ${r.error ?? (r.stopped ? `stopped: ${r.stopped}` : '')} |`
    );
  }
  return rows.join('\n');
}
