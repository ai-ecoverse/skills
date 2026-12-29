import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { answer, away, network, REASONS } from './redirects.js';
import { run } from './run.js';

const KEY = 'pg_test_key';
const API = 'https://text.external-api.pangram.com';
const DONE = { stage: 'STAGE_SUCCESS', headline: 'Human', prediction_short: 'Human' };
const BODIES = { '/models': { models: [] }, '/task': { task_id: 'T1' }, '/task/T1': DONE };
const pangram = (words, web) =>
  run('scripts/pangram.jsh', words, {
    env: { PANGRAM_API_KEY: KEY },
    fetch: web.fetch,
    modules: { fs: nodeFs({ '/home/a.md': 'Some text' }), 'sliccy:skill': {} },
  });
const web = (moved, kind) =>
  network((url) => {
    const { pathname } = new URL(url);
    return pathname === moved ? away() : answer(BODIES[pathname]);
  }, kind);

test('every request with the key asks fetch to fail at a redirect', async () => {
  const models = web();
  await pangram(['models'], models);
  const task = web();
  const r = await pangram(['/home/a.md', '--json'], task);
  is(r.exitCode, 0, r.stderr);
  is(
    [...models.calls, ...task.calls].map((c) => [
      c.method,
      c.url,
      c.headers['x-api-key'],
      c.redirect,
    ]),
    [
      ['GET', `${API}/models`, KEY, 'error'],
      ['POST', `${API}/task`, KEY, 'error'],
      ['GET', `${API}/task/T1`, KEY, 'error'],
    ]
  );
});

test('a redirect ends every command with exit 1, and no other host is asked', async () => {
  for (const kind of Object.keys(REASONS)) {
    for (const [words, moved, asked] of [
      [['models', '--json'], '/models', ['/models']],
      [['/home/a.md', '--json'], '/task', ['/task']],
      [['/home/a.md', '--json'], '/task/T1', ['/task', '/task/T1']],
      [['review', '--path', '/home/a.md'], '/task/T1', ['/task', '/task/T1']],
    ]) {
      const w = web(moved, kind);
      const r = await pangram(words, w);
      is([r.exitCode, r.stdout], [1, ''], `${kind} ${words}`);
      is(
        w.calls.map((c) => c.url),
        asked.map((path) => `${API}${path}`)
      );
      ok(r.stderr.includes(REASONS[kind](API)), r.stderr);
      ok(r.stderr.includes('no other host got the API key'), r.stderr);
      ok(!r.stderr.includes(KEY));
    }
  }
});

test('a SLICC that cannot refuse redirects sends nothing and says to update it', async () => {
  const w = web(undefined, 'outdated');
  const r = await pangram(['models', '--json'], w);
  is([r.exitCode, r.stdout, w.calls], [1, '', []]);
  ok(r.stderr.includes('nothing was sent. Reload it'), r.stderr);
});
