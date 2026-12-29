import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const MODELS = [
  { id: 'anthropic/claude-opus-5', current: true },
  { id: 'google/gemini-3-pro' },
  { id: 'anthropic/claude-haiku-4-5' },
  { id: 'google/gemini-3-flash' },
];
const RATING = {
  importance: 8,
  urgency: 7,
  summary: 'Review it',
  category: 'review',
  effort_minutes: 10,
};
const item = (id, more = {}) => ({ id, ts: '2026-01-02T00:00:00Z', title: `Item ${id}`, ...more });

function slicc({ sources = {}, models = MODELS, rate = () => RATING } = {}) {
  const spawned = [];
  const rated = [];
  const done = (stdout, exitCode = 0, stderr = '') => ({ stdout, stderr, exitCode });
  const exec = async (command) => {
    const name = /^command -v (\S+)$/.exec(command)?.[1];
    return name in sources ? done(`/usr/bin/${name}\n`) : done('', 1);
  };
  exec.spawn = async (argv) => {
    spawned.push(argv);
    if (argv[0] === 'models') return models ? done(JSON.stringify(models)) : done('', 127, 'no');
    const answer = sources[argv[0]];
    if (answer === undefined) return done('', 127, `${argv[0]}: command not found`);
    return typeof answer === 'string' ? done(answer) : done(JSON.stringify(answer));
  };
  exec.start = (argv, { stdin }) => {
    let start;
    const ended = new Promise((resolve) => {
      start = resolve;
    });
    rated.push({ argv, prompt: stdin });
    return {
      stdin: { end: () => start() },
      done: ended.then(() => {
        const rating = rate(stdin);
        return rating ? done(`${JSON.stringify(rating)}\n`) : done('', 1, 'agent: refused');
      }),
    };
  };
  return { exec, spawned, rated };
}

function home() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monday-test-'));
  const state = path.join(dir, '.local/state/monday');
  return {
    dir,
    state,
    read: (name) => JSON.parse(fs.readFileSync(path.join(state, name), 'utf8')),
    mode: (name = '') => fs.statSync(path.join(state, name)).mode & 0o777,
    remove: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

async function monday(words, { on = slicc(), at, env } = {}) {
  const own = at || home();
  try {
    const r = await run('scripts/monday.jsh', words, {
      env: { HOME: own.dir, ...env },
      modules: { fs, os, 'sliccy:exec': on.exec },
    });
    return { ...r, on };
  } finally {
    if (!at) own.remove();
  }
}

for (const words of [['-h'], ['--help'], ['done', '-h'], ['done', 'x', '--limit', '-h']]) {
  test(`monday ${words.join(' ')} prints usage and exits 0`, async () => {
    const r = await monday(words);
    is(r.exitCode, 0);
    ok(r.stdout.startsWith('monday — aggregate and rank inbox items across tools'));
    is(r.stderr, '');
  });
}

test('each source gets the protocol flags as separate words, never through a shell', async () => {
  const on = slicc({ sources: { gh: [item('a')], 'my src; rm -rf ~': [item('a'), item('b')] } });
  const words = ['gh', 'my src; rm -rf ~', '--limit', '5; id', '--date=2w', '--depth', '1'];
  const r = await monday(words, { on });
  is(r.exitCode, 0, r.stderr);
  is(on.spawned[1], [
    'my src; rm -rf ~',
    'monday',
    '--limit',
    '5; id',
    '--depth',
    '1',
    '--date',
    '2w',
  ]);
  is(
    JSON.parse(r.stdout).map((i) => i.id),
    ['a', 'b']
  );
});

test('without sources it asks the shell which known ones exist, and names the opt-in ones', async () => {
  const r = await monday([], {
    on: slicc({ sources: { gh: [item('a')], linkedin: [item('l')] } }),
  });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout).length, 1);
  ok(r.stderr.includes('[monday] discovered: gh\n'));
  ok(r.stderr.includes('name explicitly to opt in): linkedin\n'));
});

test('one failed source is a warning, all failed is exit 1 with []', async () => {
  const on = slicc({ sources: { gh: [item('a')], slack: 'not json' } });
  const some = await monday(['gh', 'slack', 'nope'], { on });
  is(some.exitCode, 0);
  is(JSON.parse(some.stdout).length, 1);
  ok(some.stderr.includes('"nope monday --limit 50 --depth 5 --date 7d" exited 127'));
  const all = await monday(['slack', 'nope'], { on });
  is(all.exitCode, 1);
  is(JSON.parse(all.stdout), []);
  const empty = await monday(['quiet'], { on: slicc({ sources: { quiet: [] } }) });
  is(empty.exitCode, 0, 'an empty inbox is no failure');
});

test('a boolean flag does not swallow the source after it', async () => {
  const on = slicc({ sources: { gh: [item('a')] } });
  const r = await monday(['--no-cache', 'gh'], { on });
  is(r.exitCode, 0, r.stderr);
  is(on.spawned[0][0], 'gh');
});

const RATE = ['--rate-importance', '9-1', '--rate-urgency', '9-1', '--rate-effort'];
const inbox = (items) => slicc({ sources: { gh: items } });

test('rating runs one tool-less agent per item, with the item on stdin', async () => {
  const on = inbox([item('a', { body: "$(id) 'quoted'" })]);
  const r = await monday(['gh', ...RATE], { on });
  is(r.exitCode, 0, r.stderr);
  is(on.rated[0].argv, [
    'agent',
    '--name',
    'monday-rating',
    '--model',
    'anthropic/claude-haiku-4-5',
    '--no-persist-session',
    '--tools',
    '',
    '-',
  ]);
  ok(on.rated[0].prompt.includes(`"body": "$(id) 'quoted'"`));
  const [got] = JSON.parse(r.stdout);
  is([got.importance, got.category, got.effort_band], [8, 'review', 'quick']);
});

test('--rate-context lets the agent read that folder, by its absolute path', async () => {
  const on = inbox([item('a')]);
  await monday(['gh', ...RATE, '--rate-context', 'kb'], { on });
  const { argv, prompt } = on.rated[0];
  is(argv.slice(-5), ['--tools', 'read,bash', '--read-only', path.resolve('kb'), '-']);
  ok(prompt.includes(`knowledge base at ${path.resolve('kb')}.`));
});

test('--rate-model takes an id or a unique fragment, and anything else stops before a call', async () => {
  const model = async (words, models = MODELS) => {
    const on = slicc({ sources: { gh: [item('a')] }, models });
    const r = await monday(['gh', ...RATE, ...words], { on });
    return [r.exitCode, on.rated[0]?.argv[4]];
  };
  is(await model(['--rate-model', 'google/gemini-3-pro']), [0, 'google/gemini-3-pro']);
  is(await model(['--rate-model', 'OPUS']), [0, 'anthropic/claude-opus-5']);
  is(await model(['--rate-model', 'gemini']), [1, undefined]);
  is(await model(['--rate-model', 'gpt']), [1, undefined]);
  is(await model([], [MODELS[0], MODELS[1], MODELS[3]]), [0, 'google/gemini-3-flash']);
  is(await model([], [MODELS[1], MODELS[0]]), [0, 'anthropic/claude-opus-5']);
  is(await model([], null), [1, undefined]);
});

test('a refused rating leaves the item unrated', async () => {
  const on = slicc({ sources: { gh: [item('a')] }, rate: () => null });
  const r = await monday(['gh', ...RATE], { on });
  is(r.exitCode, 0);
  is(JSON.parse(r.stdout)[0].importance, undefined);
  ok(r.stderr.includes('rating agent failed for item a\n  stderr: agent: refused\n'));
});

test('ratings are cached in the private state folder, and a rerun pays for none', async () => {
  const at = home();
  try {
    const on = inbox([item('a'), item('b')]);
    await monday(['gh', ...RATE], { on, at });
    is(on.rated.length, 2);
    is(Object.keys(at.read('rating-cache.json')).length, 2);
    is([at.mode(), at.mode('rating-cache.json')], [0o700, 0o600]);
    const again = await monday(['gh', ...RATE], { on, at });
    is(on.rated.length, 2);
    is(JSON.parse(again.stdout)[0].importance, 8);
    await monday(['gh', ...RATE, '--no-cache'], { on, at });
    is(on.rated.length, 4);
    const cleared = await monday(['cache-clear', '--json'], { at });
    is(JSON.parse(cleared.stdout), { action: 'cache-clear' });
    is(at.read('rating-cache.json'), {});
  } finally {
    at.remove();
  }
});

test('done hides an item until restore, and --json says what changed', async () => {
  const at = home();
  try {
    const on = inbox([item('a'), item('b')]);
    const ids = async (...words) =>
      JSON.parse((await monday(['gh', ...words], { on, at })).stdout).map((i) => i.id);
    const done = await monday(['done', '--json', 'a', '--title', 'First'], { at });
    is(JSON.parse(done.stdout), { action: 'done', ids: ['a'] });
    is([at.mode(), at.mode('suppress.json')], [0o700, 0o600]);
    is(await ids(), ['b']);
    is(await ids('--include-ignored'), ['a', 'b']);
    const listed = JSON.parse((await monday(['ignored'], { at })).stdout);
    is([listed[0].id, listed[0].action, listed[0].title], ['a', 'done', 'First']);
    const undone = await monday(['restore', 'a', 'never', '--json'], { at });
    is(JSON.parse(undone.stdout), { action: 'restore', ids: ['a'] });
    is(await ids(), ['a', 'b']);
    is((await monday(['done'], { at })).exitCode, 2);
  } finally {
    at.remove();
  }
});

test('state in ~/.monday moves to the state folder once, and never over newer state', async () => {
  const at = home();
  try {
    const old = path.join(at.dir, '.monday');
    fs.mkdirSync(old);
    fs.writeFileSync(path.join(old, 'suppress.json'), '{"items":{"a":{"action":"mute"}}}');
    const listed = await monday(['ignored'], { at });
    is(JSON.parse(listed.stdout), [{ id: 'a', action: 'mute' }]);
    is(at.mode('suppress.json'), 0o600);
    is(fs.readdirSync(old), []);
    fs.writeFileSync(path.join(old, 'suppress.json'), '{"items":{}}');
    is(JSON.parse((await monday(['ignored'], { at })).stdout).length, 1);
  } finally {
    at.remove();
  }
});

test('MONDAY_HOME wins over XDG_STATE_HOME, which wins over ~/.local/state', async () => {
  const at = home();
  try {
    const [own, xdg] = [path.join(at.dir, 'own'), path.join(at.dir, 'xdg')];
    await monday(['mute', 'a'], { at, env: { XDG_STATE_HOME: xdg } });
    ok(fs.existsSync(path.join(xdg, 'monday/suppress.json')));
    fs.mkdirSync(own, { mode: 0o755 });
    await monday(['mute', 'a'], { at, env: { XDG_STATE_HOME: xdg, MONDAY_HOME: own } });
    ok(fs.existsSync(path.join(own, 'suppress.json')));
    is(fs.statSync(own).mode & 0o777, 0o700, 'an open folder is tightened');
    is(fs.existsSync(at.state), false);
  } finally {
    at.remove();
  }
});

test('--budget packs the plan, and --focus caps it', async () => {
  const minutes = { a: 5, b: 60, c: 5 };
  const on = slicc({
    sources: { gh: [item('a'), item('b'), item('c')] },
    rate: (prompt) => ({ ...RATING, effort_minutes: minutes[/"id": "(\w)"/.exec(prompt)[1]] }),
  });
  const plan = async (...words) =>
    Object.fromEntries(
      JSON.parse((await monday(['gh', ...RATE, ...words], { on })).stdout).map((i) => [
        i.id,
        i.bucket,
      ])
    );
  is(await plan('--budget', '15m'), { a: 'now', c: 'now', b: 'later' });
  is(await plan('--focus', '1'), { a: 'now', c: 'later', b: 'later' });
});
