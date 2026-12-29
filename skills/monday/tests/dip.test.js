import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const ITEMS = [
  {
    id: 'gh-1',
    title: 'Fix <b>"it\'s"</b> ```',
    url: "https://x.test/?a='&b=1",
    bucket: 'now',
    importance: 9,
    urgency: 8,
    effort_minutes: 20,
  },
  { id: 'gh-2', title: 'Later one', url: 'javascript:alert(1)', bucket: 'later' },
  { id: 'gh-3', title: 'Chase', url: 'https://x.test/3', bucket: 'followup' },
  { id: 'gh-4', title: 'Merged', url: 'https://x.test/4', bucket: 'fyi' },
];

async function dip(plan, ...words) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monday-test-'));
  const file = path.join(dir, 'plan.json');
  fs.writeFileSync(file, typeof plan === 'string' ? plan : JSON.stringify(plan));
  const r = await run('scripts/monday-dip.jsh', [file, ...words], { modules: { fs } });
  fs.rmSync(dir, { recursive: true });
  return r;
}

const decode = (text) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#96;/g, '`')
    .replace(/&amp;/g, '&');

function actions(html) {
  return [
    ...html.matchAll(/data-action="(\w+)"(?: data-action-data=(?:"([^"]*)"|'([^']*)'))?/g),
  ].map(([, action, quoted, plain]) => [action, JSON.parse(decode(quoted ?? plain ?? 'null'))]);
}

for (const words of [['--help'], ['-h']]) {
  test(`monday-dip ${words[0]} prints usage and exits 0`, async () => {
    const r = await run('scripts/monday-dip.jsh', words, { modules: { fs } });
    is(r.exitCode, 0);
    ok(r.stdout.startsWith('monday-dip — render a `monday` JSON plan as a dip'));
    is(r.stderr, '');
  });
}

test('every control is a data-action lick with the item it belongs to', async () => {
  const r = await dip(ITEMS);
  is(r.exitCode, 0, r.stderr);
  const [{ id, title, url }] = ITEMS;
  is(actions(r.stdout), [
    ['open', { id, title, url }],
    ['open', { id, title, url }],
    ['done', { id, title }],
    ['defer', { id }],
    ['open', { id: 'gh-3', title: 'Chase', url: 'https://x.test/3' }],
    ['nudge', { id: 'gh-3', title: 'Chase' }],
    ['open', { id: 'gh-4', title: 'Merged', url: 'https://x.test/4' }],
    ['replan', { budget: '120m' }],
    ['start', null],
  ]);
});

test('the card runs no script, opens no window and cannot break out of its code block', async () => {
  const { stdout } = await dip(ITEMS);
  ok(!/<script|onclick|window\.open|target=|javascript:/.test(stdout));
  ok(!stdout.includes('```'));
  ok(!stdout.includes('<b>'));
  ok(stdout.startsWith('<title>Your plan</title>\n<div class="sprinkle-action-card">'));
});

test('--json prints the lists the card shows', async () => {
  const lists = JSON.parse((await dip(ITEMS, '--json')).stdout);
  is(Object.fromEntries(Object.entries(lists).map(([name, all]) => [name, all.map((i) => i.id)])), {
    now: ['gh-1'],
    later: ['gh-2'],
    followup: ['gh-3'],
    fyi: ['gh-4'],
  });
});

test('no file, a broken file and an object exit non-zero', async () => {
  is((await run('scripts/monday-dip.jsh', [], { modules: { fs } })).exitCode, 2);
  is((await dip('{nope')).exitCode, 1);
  is((await dip('{}', '--json')).exitCode, 1);
});
