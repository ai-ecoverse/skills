import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

const TOKEN = 'pf_live_abcdefghijklmnopqrstuvwxyz0123456789';
const HOME_FILE = '/home/tester/.local/state/printful/auth.json';
const STORES = { code: 200, result: [{ id: 101, name: 'Personal orders', type: 'native' }] };

function legacyStore(initial) {
  let current = initial;
  const writes = [];
  return {
    writes,
    current: () => current,
    config: async (updates) => {
      if (updates) {
        writes.push(updates);
        current = { ...(current || {}), ...updates };
      }
      return current;
    },
  };
}

function stores() {
  return async (url) => {
    if (url !== 'https://api.printful.com/stores') throw new Error(`unexpected fetch ${url}`);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => JSON.stringify(STORES),
    };
  };
}

async function printful(words, { fs = nodeFs(), legacy = legacyStore(null), env, fetch } = {}) {
  const r = await run('scripts/printful.jsh', words, {
    env,
    fetch,
    modules: {
      'sliccy:skill': { config: legacy.config },
      'sliccy:browser': {},
      'sliccy:exec': {},
      fs,
    },
  });
  return { ...r, fs, legacy };
}

const stateOf = (fs, file = HOME_FILE) => JSON.parse(fs.text(file));

test('auth login --token stores the token under ~/.local/state/printful, not in skill.config()', async () => {
  const r = await printful(['auth', 'login', '--token', TOKEN], { fetch: stores() });
  is(r.exitCode, 0, r.stderr);
  is(stateOf(r.fs).token, TOKEN);
  is(stateOf(r.fs).token_source, 'private-token');
  is(stateOf(r.fs).store_id, 101);
  ok(!r.legacy.writes.some((w) => w.token), 'skill.config() never receives the token');
  ok(!r.stdout.includes(TOKEN));
});

test('$XDG_STATE_HOME wins over ~/.local/state', async () => {
  const r = await printful(['auth', 'login', '--token', TOKEN], {
    fetch: stores(),
    env: { XDG_STATE_HOME: '/xdg' },
  });
  is(r.exitCode, 0, r.stderr);
  is(stateOf(r.fs, '/xdg/printful/auth.json').token, TOKEN);
  is(r.fs.text(HOME_FILE), undefined);
});

test('the state directory is 0700 and the token file 0600, written by temp file and rename', async () => {
  const fs = nodeFs({ [HOME_FILE]: '{}' });
  fs.modes[HOME_FILE] = 0o644;
  const r = await printful(['auth', 'login', '--token', TOKEN], { fs, fetch: stores() });
  is(r.exitCode, 0, r.stderr);
  is(fs.modes['/home/tester/.local/state/printful'], 0o700);
  is(fs.modes[HOME_FILE], 0o600);
  ok(!fs.ops.some(([op, p]) => op === 'writeFile' && p === HOME_FILE), 'never written in place');
  const rename = fs.ops.find(([op, , to]) => op === 'rename' && to === HOME_FILE);
  ok(rename, 'renamed into place');
  ok(rename[1].startsWith('/home/tester/.local/state/printful/'), rename[1]);
  is(
    Object.keys(fs.files).filter((p) => p.includes('/printful/')),
    [HOME_FILE]
  );
});

test('auth token prints the token from the state file', async () => {
  const fs = nodeFs({
    [HOME_FILE]: JSON.stringify({ token: TOKEN, token_source: 'private-token' }),
  });
  const r = await printful(['auth', 'token'], { fs });
  is(r.exitCode, 0, r.stderr);
  is(r.stdout, `${TOKEN}\n`);
});

test('a token left in skill.config() moves to the state file once and leaves the old store', async () => {
  const legacy = legacyStore({
    token: TOKEN,
    token_source: 'graphql-mint',
    token_expires_at: '2999-01-01T00:00:00Z',
    token_id: 'tok-1',
    store_id: 101,
  });
  const fs = nodeFs();
  const first = await printful(['auth', 'token'], { fs, legacy });
  is(first.exitCode, 0, first.stderr);
  is(first.stdout, `${TOKEN}\n`);
  is(stateOf(fs), {
    token: TOKEN,
    token_source: 'graphql-mint',
    token_expires_at: '2999-01-01T00:00:00Z',
    token_id: 'tok-1',
    store_id: 101,
  });
  is(fs.modes[HOME_FILE], 0o600);
  is(legacy.current().token, null);
  is(legacy.current().token_id, null);
  const writes = legacy.writes.length;
  const second = await printful(['auth', 'token'], { fs, legacy });
  is(second.stdout, `${TOKEN}\n`);
  is(legacy.writes.length, writes, 'the old store is not touched again');
});

test('logout clears the state file and the old token does not come back', async () => {
  const legacy = legacyStore({ token: TOKEN, token_source: 'private-token' });
  const fs = nodeFs();
  const out = await printful(['auth', 'logout'], { fs, legacy });
  is(out.exitCode, 0, out.stderr);
  is(stateOf(fs).token, null);
  is(legacy.current().token, null);
  const after = await printful(['auth', 'token'], { fs, legacy });
  is(after.exitCode, 3);
  ok(!`${after.stdout}${after.stderr}`.includes(TOKEN));
});

test('auth token with nothing stored exits 3 and never echoes --token', async () => {
  const r = await printful(['auth', 'token', '--token', 'pf_someone_else']);
  is(r.exitCode, 3);
  ok(!`${r.stdout}${r.stderr}`.includes('pf_someone_else'));
});

test('an expired token in the state file exits 3 without printing it', async () => {
  const fs = nodeFs({
    [HOME_FILE]: JSON.stringify({ token: TOKEN, token_expires_at: '2020-01-01T00:00:00Z' }),
  });
  const r = await printful(['auth', 'token'], { fs });
  is(r.exitCode, 3);
  ok(r.stderr.includes('expired at 2020-01-01T00:00:00Z'));
  ok(!`${r.stdout}${r.stderr}`.includes(TOKEN));
});

test('an unreadable state file stops with where it is, instead of reading the old store', async () => {
  const legacy = legacyStore({ token: TOKEN });
  const fs = nodeFs({ [HOME_FILE]: '{not json' });
  const r = await printful(['auth', 'token'], { fs, legacy });
  ok(r.exitCode !== 0);
  ok(r.stderr.includes(HOME_FILE), r.stderr);
  ok(!`${r.stdout}${r.stderr}`.includes(TOKEN));
  is(legacy.writes, []);
});
