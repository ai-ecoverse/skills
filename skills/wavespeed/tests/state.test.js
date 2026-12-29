import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { KEY, legacyStore, STATE, wavespeed } from './world.js';

const TASK = { 'GET /predictions/t1/result': { data: { id: 't1', status: 'processing' } } };

test('auth stores the key under ~/.local/state/wavespeed, 0600 in 0700', async () => {
  const r = await wavespeed(['auth', KEY], { env: {} });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.fs.text(STATE)), { apiKey: KEY });
  is(r.fs.modes['/home/tester/.local/state/wavespeed'], 0o700);
  is(r.fs.modes[STATE], 0o600);
  ok(!r.fs.ops.some(([op, p]) => op === 'writeFile' && p === STATE), 'never written in place');
  is(Object.keys(r.fs.files), [STATE]);
  is(r.legacy.writes, []);
  ok(!r.stdout.includes(KEY));
});

test('$XDG_STATE_HOME wins over ~/.local/state', async () => {
  const r = await wavespeed(['auth', KEY, '--json'], { env: { XDG_STATE_HOME: '/xdg' } });
  is(JSON.parse(r.stdout), { stored: true });
  is(JSON.parse(r.fs.text('/xdg/wavespeed/auth.json')), { apiKey: KEY });
  is(r.fs.text(STATE), undefined);
});

test('auth --show masks the key', async () => {
  const fs = nodeFs({ [STATE]: JSON.stringify({ apiKey: KEY }) });
  const text = await wavespeed(['auth', '--show'], { fs, env: {} });
  is(text.stdout, 'Stored key: ws_test_…0123\n');
  const none = await wavespeed(['auth', '--show', '--json'], { env: {} });
  is(JSON.parse(none.stdout), { stored: false, key: null });
});

test('a key left in skill.config() moves to the state file once', async () => {
  const legacy = legacyStore({ apiKey: KEY });
  const fs = nodeFs();
  const first = await wavespeed(['status', 't1'], { fs, legacy, env: {}, routes: TASK });
  is(first.exitCode, 0, first.stderr);
  is(first.calls[0].auth, `Bearer ${KEY}`);
  is(JSON.parse(fs.text(STATE)), { apiKey: KEY });
  is(legacy.current(), { apiKey: null });
  await wavespeed(['status', 't1'], { fs, legacy, env: {}, routes: TASK });
  is(legacy.writes.length, 1, 'the old store is written once');
});

test('a read-only old store is reported without the key, and the run goes on', async () => {
  const legacy = legacyStore({ apiKey: KEY }, { readOnly: true });
  const r = await wavespeed(['status', 't1'], { legacy, env: {}, routes: TASK });
  is(r.exitCode, 0, r.stderr);
  ok(r.stderr.includes('could not clear the old skill config'), r.stderr);
  ok(!r.stderr.includes(KEY));
});

test('without a key it says how to set one, and reads no /shared file', async () => {
  const fs = nodeFs({ '/shared/.secrets/wavespeed-api-key': `${KEY}\n` });
  const r = await wavespeed(['models'], { fs, env: {} });
  is(r.exitCode, 1);
  ok(r.stderr.startsWith('wavespeed: No WaveSpeed API key.'), r.stderr);
  ok(!r.stderr.includes('/shared'));
  is(r.calls, []);
});

test('a broken state file stops with its path instead of reading the old store', async () => {
  const legacy = legacyStore({ apiKey: KEY });
  const r = await wavespeed(['status', 't1'], {
    fs: nodeFs({ [STATE]: '{not json' }),
    legacy,
    env: {},
  });
  is(r.exitCode, 1);
  ok(r.stderr.includes(STATE), r.stderr);
  is(r.calls, []);
  is(legacy.writes, []);
});
