import test, { is, ok } from 'tst';
import { reportData, reportHtml, reportMarkdown, sd } from './report.mjs';

const record = (skills, repeat, score, extra = {}) => ({
  benchmark: 'ecoverse-demo',
  task_id: 'one',
  repeat,
  config: { model: 'sonnet', skills },
  leader: { slicc_version: '3.0.0' },
  metrics: { cost: 0.1, duration: 10, steps: 2, skill_used: skills !== 'none' },
  judge: { model: 'luna', cost: 0.05 },
  score,
  ...extra,
});
const PAIR = [record('none', 1, 0.5), record('none+demo', 1, 1)];
const rows = (records, title) =>
  reportMarkdown(records).split(`## ${title}\n\n`)[1].split('\n\n')[0].trim().split('\n').slice(2);

test('the lift table compares each skill with no skill', () => {
  is(
    rows(PAIR, 'What each skill changes')[0],
    ['| demo | score | 0.50 | 1.00 | +0.50 | 1 | – | within noise |'][0]
  );
  const more = [record('none', 2, 0.4), record('none+demo', 2, 0.8)];
  const [score] = rows([...PAIR, ...more], 'What each skill changes');
  is(score, '| demo | score | 0.45 | 0.90 | +0.45 (−0.19 to +1.09) | 2 | 2 | within noise |');
});

test('the task table counts the runs that used the skill', () => {
  const unused = record('none+demo', 2, 0.4, { metrics: { cost: 0.3, duration: 20 } });
  is(rows([...PAIR, unused], 'Tasks, without and with the skill'), [
    '| demo | one | 0.50 | 0.70 | 10 s | 15 s | $0.100 | $0.200 | 1 of 2 |',
  ]);
});

test('a skill with commands is measured by its calls', () => {
  const calls = (skills, repeat, skill_calls) =>
    record(skills, repeat, 1, {
      metrics: { cost: 0.1, duration: 10, steps: 2, skill_used: skill_calls > 0, skill_calls },
    });
  const runs = [calls('none', 1, 0), calls('none+demo', 1, 9), calls('none+demo', 2, 0)];
  const [task] = rows(runs, 'Tasks, without and with the skill');
  ok(task.endsWith('| 1 of 2, 9 calls |'), task);
  is(
    rows(runs, 'Runs').map((row) => row.split(' | ').at(-2)),
    ['0', '9', '0']
  );
  const [once] = rows([calls('none+demo', 1, 1)], 'Tasks, without and with the skill');
  ok(once.endsWith('| 1 of 1, 1 call |'), once);
});

test('the run table puts the baseline first and notes failures and stops', () => {
  const failed = record('none', 2, undefined, { error: 'a|b\nc', metrics: null });
  const cut = record('none+demo', 2, 0.5, { stopped: 'cost' });
  const other = record('none', 1, 1, { task_id: 'another' });
  is(rows([cut, failed, ...PAIR.toReversed(), other], 'Runs'), [
    '| another | none | 1 | 1.00 | 10 s | $0.100 | 2 | no |  |',
    '| one | none | 1 | 0.50 | 10 s | $0.100 | 2 | no |  |',
    '| one | none | 2 | – | – | – | – | no | a\\|b c |',
    '| one | none+demo | 1 | 1.00 | 10 s | $0.100 | 2 | yes |  |',
    '| one | none+demo | 2 | 0.50 | 10 s | $0.100 | 2 | yes | stopped: cost |',
  ]);
});

test('the summary counts judge cost and failed runs', () => {
  const bare = record('none', 2, undefined, { error: 'x', judge: undefined, metrics: null });
  const data = reportData([...PAIR, bare]);
  is([data.runs, data.failed, data.cost.toFixed(2)], [3, 1, '0.30']);
  is(data.skills[0].tasks[0].none.score, 0.5);
  ok(
    reportMarkdown([...PAIR, bare]).includes(
      '3 runs, 1 failed, $0.30 in total. Agent: sonnet. Judge: luna. SLICC: 3.0.0.'
    )
  );
  const unknown = { ...bare, leader: { slicc_version: null } };
  ok(reportMarkdown([unknown]).includes('Judge: none. SLICC: none.'));
  is(reportData([unknown]).skills[0].lift.score, null);
  is(sd([1]), null);
});

test('the page escapes what a record says', () => {
  const html = reportHtml([record('none', 1, undefined, { error: '<img src="x">&' })]);
  ok(html.includes('<td>&lt;img src=&quot;x&quot;&gt;&amp;</td>'));
  ok(!html.includes('<img'));
});
