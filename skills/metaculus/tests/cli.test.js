import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

const HOME = '/home/tester';
const STATE = `${HOME}/.local/state/metaculus/auth.json`;
const TOKEN = 'mtc-0123456789abcdefghijklmnopqrstuvwxyz';
const API = 'https://www.metaculus.com/api';

function reply(status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status < 400,
    status,
    statusText: '',
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

function api(routes) {
  const calls = [];
  return {
    calls,
    fetch: async (url, init = {}) => {
      calls.push({
        method: init.method || 'GET',
        url,
        auth: init.headers.Authorization,
        ...(init.body ? { body: JSON.parse(init.body) } : {}),
      });
      const found = Object.entries(routes).find(([path]) => url.startsWith(API + path));
      return found ? reply(200, found[1]) : reply(404, { detail: 'Not found.' });
    },
  };
}

function oldConfig(initial = null) {
  let value = initial;
  return {
    get value() {
      return value;
    },
    config: async (updates) => {
      if (updates) value = { ...(value || {}), ...updates };
      return value;
    },
  };
}

async function metaculus(
  words,
  { files = {}, env, legacy = oldConfig(), net = api({}), browser = {}, script = 'metaculus' } = {}
) {
  const fs = nodeFs(files);
  const r = await run(`scripts/${script}.jsh`, words, {
    env,
    fetch: net.fetch,
    modules: {
      fs,
      os: { homedir: () => HOME },
      'sliccy:skill': legacy,
      'sliccy:browser': browser,
      'sliccy:fmt': {
        trunc: (s) => s,
        table: (rows) => rows.map((row) => row.join(' | ')).join('\n'),
      },
    },
  });
  return { ...r, fs, legacy, net };
}

const saved = (token) => ({ [STATE]: JSON.stringify({ token }) });
const help = {
  metaculus: 'metaculus — Metaculus forecasting API',
  'metaculus-ext': 'metaculus-ext — SLICC-only extensions to the metaculus skill (not public API).',
};

for (const [script, words] of [
  ['metaculus', ['--help']],
  ['metaculus', ['me', '-h']],
  ['metaculus-ext', ['-h']],
  ['metaculus-ext', ['cp', '--help']],
]) {
  test(`${script} ${words.join(' ')} prints usage and exits 0`, async () => {
    const r = await metaculus(words, { script });
    is(r.exitCode, 0);
    ok(r.stdout.startsWith(help[script]));
    is(r.stderr, '');
  });
}

test('auth stores the token in a private state file, not in skill.config()', async () => {
  const r = await metaculus(['auth', TOKEN]);
  is(r.exitCode, 0, r.stderr);
  is(r.stdout, `API token saved to ${STATE}.\n`);
  is(JSON.parse(r.fs.text(STATE)), { token: TOKEN });
  is(r.fs.modes[STATE], 0o600);
  is(r.fs.modes[`${HOME}/.local/state/metaculus`], 0o700);
  is(Object.keys(r.fs.files), [STATE]);
  is(r.legacy.value, null);
});

test('auth tightens a state folder and file that already exist', async () => {
  const r = await metaculus(['auth', TOKEN, '--json'], {
    files: { '/xdg/metaculus/auth.json': '{"token":"old"}' },
    env: { XDG_STATE_HOME: '/xdg' },
  });
  is(JSON.parse(r.stdout), { stored: true, file: '/xdg/metaculus/auth.json' });
  is(JSON.parse(r.fs.text('/xdg/metaculus/auth.json')), { token: TOKEN });
  is(r.fs.modes['/xdg/metaculus'], 0o700);
  is(r.fs.modes['/xdg/metaculus/auth.json'], 0o600);
});

test('auth --show masks the token, as JSON too', async () => {
  const text = await metaculus(['auth', '--show'], { files: saved(TOKEN) });
  is(text.stdout, 'Stored token: mtc-01…wxyz\n');
  const r = await metaculus(['auth', '--show', '--json'], { files: saved(TOKEN) });
  is(JSON.parse(r.stdout), { stored: true, token: 'mtc-01…wxyz' });
  const none = await metaculus(['auth', '--show', '--json']);
  is(JSON.parse(none.stdout), { stored: false, token: null });
});

test('a token in the old skill.config() moves to the state file once', async () => {
  const legacy = oldConfig({ token: TOKEN });
  const net = api({ '/users/me/': { id: 7 } });
  const r = await metaculus(['me', '--json'], { legacy, net });
  is(r.exitCode, 0, r.stderr);
  is(net.calls[0].auth, `Token ${TOKEN}`);
  is(JSON.parse(r.fs.text(STATE)), { token: TOKEN });
  is(r.fs.modes[STATE], 0o600);
  is(legacy.value, { token: null });
  is(r.stderr, `metaculus: moved the API token to ${STATE}\n`);
});

test('the token order is --token, METACULUS_TOKEN, then the stored one', async () => {
  const net = api({ '/users/me/': { id: 7 } });
  const env = { METACULUS_TOKEN: 'from-env' };
  await metaculus(['me', '--token', 'from-flag'], { files: saved('stored'), env, net });
  await metaculus(['me'], { files: saved('stored'), env, net });
  await metaculus(['me'], { files: saved('stored'), net });
  is(
    net.calls.map((c) => c.auth),
    ['Token from-flag', 'Token from-env', 'Token stored']
  );
});

test('without a token every command exits 1 once, and calls nothing', async () => {
  const r = await metaculus(['me', '--json']);
  is(r.exitCode, 1);
  is(r.stdout, '');
  ok(r.stderr.startsWith('Error: No API token. Run `metaculus auth <token>`'), r.stderr);
  is(r.stderr.split('No API token').length, 2);
  is(r.net.calls, []);
});

test('a broken state file is reported', async () => {
  const r = await metaculus(['me'], { files: { [STATE]: '{nope' } });
  is(r.exitCode, 1);
  is(
    r.stderr,
    `metaculus: ${STATE} is not valid JSON. Delete it and run: metaculus auth <token>\n`
  );
});

test('an API error exits 1 with its status, with --json too', async () => {
  const r = await metaculus(['question', '9', '--json'], { files: saved(TOKEN) });
  is(r.exitCode, 1);
  is(r.stdout, '');
  is(r.stderr, 'metaculus: Not found. (HTTP 404)\n');
});

test('forecast previews without --confirm and posts the question id with it', async () => {
  const net = api({ '/questions/forecast/': { ok: 1 } });
  const preview = await metaculus(['forecast', '44', '0.65'], { files: saved(TOKEN), net });
  is(JSON.parse(preview.stdout).preview, { question: 44, probability_yes: 0.65 });
  is(net.calls, []);
  const r = await metaculus(['forecast', '44', '0.65', '--confirm'], { files: saved(TOKEN), net });
  is(r.exitCode, 0, r.stderr);
  is(net.calls, [
    {
      method: 'POST',
      url: `${API}/questions/forecast/`,
      auth: `Token ${TOKEN}`,
      body: [{ question: 44, probability_yes: 0.65 }],
    },
  ]);
});

test('api refuses to send the token to another host', async () => {
  const r = await metaculus(['api', 'GET', 'https://evil.test/x'], { files: saved(TOKEN) });
  is(r.exitCode, 1);
  is(r.stderr, 'metaculus: refusing to send credentials to non-Metaculus host: evil.test\n');
  is(r.net.calls, []);
});

function questionTab(pages) {
  return {
    findTab: async () => ({ targetId: 'T1' }),
    evalAsync: async (_tab, source) =>
      new Function('fetch', `return ${source.trim()}`)(async (path) => ({
        text: async () => pages[path] ?? '',
      })),
  };
}

const page = (centers, count) =>
  `<script>self.__next_f.push([1,"\\"recency_weighted\\":{\\"history\\":[],\\"latest\\":{\\"forecaster_count\\":${count},\\"centers\\":[${centers}]}}"])</script>`;

test('metaculus-ext cp reads the community prediction from the tab', async () => {
  const net = api({ '/posts/5/': { question: { type: 'binary' } }, '/posts/6/': { question: {} } });
  const r = await metaculus(['cp', '5', '6', '--json'], {
    script: 'metaculus-ext',
    files: saved(TOKEN),
    net,
    browser: questionTab({ '/questions/5/': page('0.42', 31) }),
  });
  is(r.exitCode, 0, r.stderr);
  const cp = JSON.parse(r.stdout);
  is(cp['5'], { type: 'binary', centers: [0.42], forecaster_count: 31, formatted: '42.0%' });
  is(cp['6'].formatted, 'n/a');
  is(net.calls[0].auth, `Token ${TOKEN}`);
});

test('metaculus-ext without a metaculus.com tab exits 1 once with what to open', async () => {
  const r = await metaculus(['cp', '5'], {
    script: 'metaculus-ext',
    files: saved(TOKEN),
    net: api({ '/posts/5/': { question: { type: 'binary' } } }),
    browser: { findTab: async () => null },
  });
  is(r.exitCode, 1);
  is(
    r.stderr,
    'metaculus-ext: No logged-in metaculus.com tab found.\nOpen https://www.metaculus.com (signed in) and retry.\n'
  );
});
