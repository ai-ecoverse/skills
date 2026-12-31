import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

const TOKEN = 'r8_test_abcdefghijklmnopqrstuvwxyz01';
const STATE = '/home/tester/.local/state/replicate/auth.json';
const MODEL = { owner: 'acme', name: 'cat', latest_version: { id: 'v'.repeat(64) } };
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

function legacyStore(initial, { readOnly = false } = {}) {
  let current = initial;
  const writes = [];
  return {
    writes,
    current: () => current,
    config: async (updates) => {
      if (updates) {
        if (readOnly) throw new Error('EACCES: permission denied');
        writes.push(updates);
        current = { ...(current || {}), ...updates };
      }
      return current;
    },
  };
}

const failure = (message, code) =>
  Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error(message), { code }),
  });

const NETWORKS = {
  browser: {
    refuses: ['manual'],
    redirected: () => failure('net-head: ECONNREFUSED', 'ECONNREFUSED'),
  },
  linked: {
    refuses: ['manual'],
    redirected: () => failure('net-head: EACCES', 'EACCES'),
  },
  host: { refuses: [], redirected: () => failure('unexpected redirect') },
  outdated: { refuses: ['manual', 'error'] },
};

async function replicate(
  words,
  {
    routes = {},
    fs = nodeFs(),
    legacy = legacyStore(null),
    env = {},
    stored = TOKEN,
    network = 'browser',
  } = {}
) {
  if (stored && !(STATE in fs.files))
    fs.writeFileSync(STATE, `${JSON.stringify({ token: stored })}\n`);
  const calls = [];
  const { refuses, redirected } = NETWORKS[network];
  const fetch = async (url, init = {}) => {
    const { redirect = 'follow', headers, body: sent } = init;
    if (refuses.includes(redirect)) throw failure(`redirect: ${redirect}: ENOTSUP`, 'ENOTSUP');
    const { origin, pathname, searchParams } = new URL(url);
    const key = `${init.method || 'GET'} ${pathname.replace('/v1', '')}`;
    calls.push({ key, origin, redirect, query: [...searchParams], headers, body: sent });
    if (routes[key] instanceof Error) throw routes[key];
    const [status, body, location] = routes[key] || [404, { detail: `no route ${key}` }];
    if (!location) return new Response(JSON.stringify(body), { status });
    if (redirect === 'error') throw redirected();
    return fetch(new URL(location, url).href, init);
  };
  const r = await run('scripts/replicate.jsh', words, {
    env,
    fetch,
    modules: { 'sliccy:skill': { config: legacy.config }, fs },
  });
  return { ...r, calls, fs, legacy };
}

const RUNS = {
  'GET /models/acme/cat': [200, MODEL],
  'POST /predictions': [
    201,
    { id: 'p1', status: 'succeeded', output: ['https://r.example/1.png'] },
  ],
};
const posts = (r) => r.calls.filter((c) => c.key.startsWith('POST'));

test('auth login stores the token under ~/.local/state/replicate, 0600 in 0700', async () => {
  const r = await replicate(['auth', 'login', TOKEN], { stored: null });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.fs.text(STATE)), { token: TOKEN });
  is(r.fs.modes['/home/tester/.local/state/replicate'], 0o700);
  is(r.fs.modes[STATE], 0o600);
  ok(!r.fs.ops.some(([op, p]) => op === 'writeFile' && p === STATE), 'never written in place');
  is(Object.keys(r.fs.files), [STATE]);
  is(r.legacy.writes, []);
  ok(!`${r.stdout}${r.stderr}`.includes(TOKEN));
});

test('$XDG_STATE_HOME wins over ~/.local/state', async () => {
  const r = await replicate(['auth', 'login', TOKEN, '--json'], {
    stored: null,
    env: { XDG_STATE_HOME: '/xdg' },
  });
  is(JSON.parse(r.stdout), { stored: true });
  is(JSON.parse(r.fs.text('/xdg/replicate/auth.json')), { token: TOKEN });
  is(r.fs.text(STATE), undefined);
});

test('a token left in skill.config() moves once, and logout keeps it gone', async () => {
  const legacy = legacyStore({ token: TOKEN });
  const fs = nodeFs();
  const opts = { fs, legacy, stored: null };
  const first = await replicate(['account', '--json'], {
    ...opts,
    routes: { 'GET /account': [200, { username: 'ada' }] },
  });
  is(first.exitCode, 0, first.stderr);
  is(first.calls[0].headers.Authorization, `Bearer ${TOKEN}`);
  is(JSON.parse(fs.text(STATE)), { token: TOKEN });
  is(legacy.current(), { token: null });
  const out = await replicate(['auth', 'logout', '--json'], opts);
  is(JSON.parse(out.stdout), { stored: false, removed: true });
  is(JSON.parse(fs.text(STATE)), {});
  const after = await replicate(['account'], opts);
  is(after.exitCode, 1);
  is(after.stderr.split('No Replicate API token found').length, 2, after.stderr);
  is(legacy.writes.length, 1, 'the old store is written once');
});

test('a read-only old store is reported without the token, and the run goes on', async () => {
  const r = await replicate(['account', '--json'], {
    stored: null,
    legacy: legacyStore({ token: TOKEN }, { readOnly: true }),
    routes: { 'GET /account': [200, { username: 'ada' }] },
  });
  is(r.exitCode, 0, r.stderr);
  ok(r.stderr.includes('could not clear the old skill config'), r.stderr);
  ok(!r.stderr.includes(TOKEN));
});

test('a broken state file stops with its path instead of reading the old store', async () => {
  const legacy = legacyStore({ token: TOKEN });
  const r = await replicate(['account'], { fs: nodeFs({ [STATE]: '{not json' }), legacy });
  is(r.exitCode, 1);
  ok(r.stderr.includes(STATE), r.stderr);
  is(r.calls, []);
  is(legacy.writes, []);
});

test('auth and auth token answer --json without the token', async () => {
  const status = await replicate(['auth', '--json'], { env: { REPLICATE_API_TOKEN: 'r8_env' } });
  is(JSON.parse(status.stdout), { stored: true, env: true });
  const token = await replicate(['auth', 'token', '--json']);
  is(JSON.parse(token.stdout), { stored: true, token: 'r8_tes…yz01' });
  const none = await replicate(['auth', 'token', '--json'], { stored: null });
  is(JSON.parse(none.stdout), { stored: false, token: null });
});

test('run without --confirm posts nothing; --json puts the preview on stdout', async () => {
  const text = await replicate(['run', 'acme/cat', 'prompt=a cat'], { routes: RUNS });
  is(text.exitCode, 0, text.stderr);
  is(posts(text), []);
  ok(text.stdout.includes('no prediction created yet'));
  const r = await replicate(['run', 'acme/cat', 'prompt:str=007', '--json'], { routes: RUNS });
  is(r.exitCode, 0, r.stderr);
  is(posts(r), []);
  const preview = JSON.parse(r.stdout);
  is([preview.preview, preview.submitted], [true, false]);
  is(preview.body, { version: MODEL.latest_version.id, input: { prompt: '007' } });
});

test('--dry-run wins over --confirm', async () => {
  const r = await replicate(['run', 'acme/cat', 'n=2', '--confirm', '--dry-run', '--json'], {
    routes: RUNS,
  });
  is(posts(r), []);
  is(JSON.parse(r.stdout).body.input, { n: 2 });
});

test('run --confirm posts once and prints the output', async () => {
  const r = await replicate(['run', 'acme/cat', 'prompt=a cat', '--confirm'], { routes: RUNS });
  is(r.exitCode, 0, r.stderr);
  is(posts(r).length, 1);
  is(posts(r)[0].headers.Prefer, 'wait=60');
  is(r.stdout, 'https://r.example/1.png\n');
});

test('a switch in front of an input never swallows it', async () => {
  const input = { prompt: 'a cat', n: 2 };
  for (const words of [
    ['acme/cat', '--confirm', 'prompt=a cat', 'n=2'],
    ['--confirm', 'acme/cat', 'prompt=a cat', 'n=2'],
    ['acme/cat', '--no-wait', 'prompt=a cat', '--confirm', 'n=2'],
    ['acme/cat', '--json', 'prompt=a cat', '--confirm', 'n=2'],
    ['acme/cat', '--confirm', 'true', 'prompt=a cat', 'n=2'],
    ['acme/cat', '--confirm=true', 'prompt=a cat', 'n=2'],
    ['acme/cat', '--confirm', '--', 'prompt=a cat', 'n=2'],
  ]) {
    const r = await replicate(['run', ...words], { routes: RUNS });
    is(r.exitCode, 0, r.stderr);
    is(posts(r).length, 1, words.join(' '));
    is(JSON.parse(posts(r)[0].body).input, input, words.join(' '));
    is('Prefer' in posts(r)[0].headers, !words.includes('--no-wait'));
  }
  const dry = await replicate(['run', 'acme/cat', '--dry-run', 'prompt=a cat', 'n=2', '--json'], {
    routes: RUNS,
  });
  is(posts(dry), []);
  is(JSON.parse(dry.stdout).body.input, input);
});

test('--confirm=false and --confirm false submit nothing', async () => {
  for (const words of [
    ['--confirm=false'],
    ['--confirm', 'false'],
    ['--confirm', '--confirm=false'],
  ]) {
    const r = await replicate(['run', 'acme/cat', 'prompt=a cat', ...words, '--json'], {
      routes: RUNS,
    });
    is(r.exitCode, 0, r.stderr);
    is(posts(r), [], words.join(' '));
    is(JSON.parse(r.stdout).submitted, false);
  }
});

test('a switch with any other value stops before anything is sent', async () => {
  for (const flag of ['--confirm=prompt=a cat', '--confirm=yes', '--dry-run=n=2', '--no-wait=1']) {
    const r = await replicate(['run', 'acme/cat', '--confirm', flag, '--json'], { routes: RUNS });
    is(r.exitCode, 1, flag);
    is(r.calls, [], flag);
    is(r.stdout, '');
    ok(r.stderr.includes(`${flag.split('=')[0]} takes no value`), r.stderr);
  }
});

test('an input written as a flag stops the run before anything is sent', async () => {
  for (const [stray, named] of [
    [['--prompt', 'a cat'], '--prompt'],
    [['--prompt=a cat'], '--prompt'],
    [['--prompt'], '--prompt'],
    [['-p', 'prompt=a cat'], '-p'],
    [['n=2', '--num_outputs', '2'], '--num_outputs'],
  ]) {
    for (const words of [
      ['acme/cat', ...stray, '--confirm'],
      ['acme/cat', '--confirm', '--json', ...stray],
      ['acme/cat', ...stray],
    ]) {
      const r = await replicate(['run', ...words], { routes: RUNS });
      is(r.exitCode, 1, words.join(' '));
      is(r.calls, [], words.join(' '));
      is(r.stdout, '');
      ok(r.stderr.includes(`does not know ${named}. Nothing was sent`), r.stderr);
    }
  }
});

test('run still takes --version and --token', async () => {
  const words = ['acme/cat', 'n=2', '--version', 'v9', '--token', TOKEN, '--confirm'];
  const r = await replicate(['run', ...words], { routes: RUNS });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(posts(r)[0].body), { version: 'v9', input: { n: 2 } });
});

test('run refuses --version and --token without one clear value, before anything is sent', async () => {
  for (const name of ['--version', '--token']) {
    for (const [given, why] of [
      [[name], 'none was given'],
      [[`${name}=`], 'none was given'],
      [[name, 'v8', name, 'v9'], 'more than once'],
      [[name, 'v9', name], 'more than once'],
    ]) {
      for (const extra of [['--confirm'], ['--confirm', '--json'], ['--dry-run'], []]) {
        const words = ['run', 'acme/cat', 'n=2', ...extra, ...given];
        const r = await replicate(words, { routes: RUNS });
        is(r.exitCode, 1, words.join(' '));
        is(r.calls, [], words.join(' '));
        is(r.stdout, '');
        ok(r.stderr.startsWith(`replicate: ${name} takes one value`), r.stderr);
        ok(r.stderr.includes(why), r.stderr);
      }
    }
  }
});

const SUBMITS = [
  ['/predictions', 'POST /predictions'],
  ['predictions/?x=1', 'POST /predictions/'],
  ['https://api.replicate.com/v1/predictions', 'POST /predictions'],
  ['/models/acme/cat/predictions', 'POST /models/acme/cat/predictions'],
  ['/deployments/acme/cat/predictions', 'POST /deployments/acme/cat/predictions'],
];

test('an unclear api POST of a prediction is sent once and gives the hint of run', async () => {
  for (const [path, route] of SUBMITS) {
    for (const [answer, said] of [
      [[503, { detail: 'busy' }], 'busy (HTTP 503)'],
      [new TypeError('fetch failed'), 'fetch failed'],
    ]) {
      const r = await replicate(['api', 'post', path, '--data', '{}'], {
        routes: { [route]: answer },
      });
      const run = await replicate(['run', 'acme/cat', '--confirm'], {
        routes: { ...RUNS, 'POST /predictions': answer },
      });
      is(r.exitCode, 1, path);
      is(posts(r).length, 1, path);
      is(r.stdout, '');
      ok(r.stderr.startsWith(`replicate: ${said}\n`), r.stderr);
      ok(r.stderr.includes('`replicate prediction list`'), r.stderr);
      ok(run.stderr.endsWith(r.stderr), run.stderr);
    }
  }
});

test('api gives no hint when no prediction can have been made, and prints a good answer', async () => {
  for (const [words, routes] of [
    [['POST', '/predictions'], { 'POST /predictions': [422, { detail: 'busy' }] }],
    [['POST', '/predictions/p1/cancel'], { 'POST /predictions/p1/cancel': [503, {}] }],
    [['GET', '/predictions'], { 'GET /predictions': [503, { detail: 'busy' }] }],
    [['POST', 'https://evil.example/v1/predictions'], {}],
    [['POST', 'http//predictions'], {}],
  ]) {
    const r = await replicate(['api', ...words], { routes });
    is(r.exitCode, 1, words.join(' '));
    is(
      r.calls.map((c) => c.key),
      Object.keys(routes)
    );
    ok(!r.stderr.includes('prediction list'), r.stderr);
  }
  const old = await replicate(['api', 'POST', '/predictions'], { network: 'outdated' });
  is(old.calls, []);
  ok(!old.stderr.includes('prediction list'), old.stderr);
  const good = await replicate(['api', 'POST', '/predictions', '--data', '{"input":{}}'], {
    routes: RUNS,
  });
  is(good.exitCode, 0, good.stderr);
  is(JSON.parse(good.stdout), RUNS['POST /predictions'][1]);
  is(JSON.parse(posts(good)[0].body), { input: {} });
});

test('an unclear submit is sent once and points to the prediction list', async () => {
  for (const [answer, said] of [
    [[500, { detail: 'upstream' }], 'upstream (HTTP 500)'],
    [[502, {}], '(HTTP 502)'],
    [[503, { detail: 'busy' }], 'busy (HTTP 503)'],
    [new TypeError('fetch failed'), 'fetch failed'],
    [[201, {}], 'without a prediction id'],
  ]) {
    for (const extra of [[], ['--json'], ['--no-wait']]) {
      const r = await replicate(['run', 'acme/cat', 'n=2', '--confirm', ...extra], {
        routes: { ...RUNS, 'POST /predictions': answer },
      });
      is(r.exitCode, 1, said);
      is(posts(r).length, 1, said);
      is(r.stdout, '');
      ok(r.stderr.includes(said), r.stderr);
      ok(r.stderr.includes('may still have been created and billed'), r.stderr);
      ok(r.stderr.includes('`replicate prediction list`'), r.stderr);
    }
  }
});

test('a refused submit does not claim that a prediction may exist', async () => {
  for (const status of [401, 402, 422, 429]) {
    const r = await replicate(['run', 'acme/cat', 'n=2', '--confirm'], {
      routes: { ...RUNS, 'POST /predictions': [status, { detail: 'refused' }] },
    });
    is(r.exitCode, 1);
    is(posts(r).length, 1);
    ok(r.stderr.includes(`refused (HTTP ${status})`), r.stderr);
    ok(!r.stderr.includes('may still have been created'), r.stderr);
  }
});

test('a failure while waiting names the prediction that was already created', async () => {
  for (const [answer, said] of [
    [[503, { detail: 'busy' }], 'busy (HTTP 503)'],
    [new TypeError('fetch failed'), 'fetch failed'],
  ]) {
    const r = await replicate(['run', 'acme/cat', 'n=2', '--confirm'], {
      routes: {
        ...RUNS,
        'POST /predictions': [201, { id: 'p1', status: 'starting' }],
        'GET /predictions/p1': answer,
      },
    });
    is(r.exitCode, 1);
    is(posts(r).length, 1);
    ok(r.stderr.includes(said), r.stderr);
    ok(r.stderr.includes('`replicate prediction get p1`'), r.stderr);
  }
});

test('a failed prediction exits 1, and --json still prints it', async () => {
  const routes = {
    ...RUNS,
    'POST /predictions': [201, { id: 'p1', status: 'failed', error: 'NSFW' }],
  };
  const text = await replicate(['run', 'acme/cat', '--confirm'], { routes });
  is(text.exitCode, 1);
  ok(text.stderr.includes('Prediction failed: NSFW'));
  const r = await replicate(['run', 'acme/cat', '--confirm', '--json'], { routes });
  is(r.exitCode, 1);
  is(JSON.parse(r.stdout).status, 'failed');
});

test('an API error exits 1 with its message once, in --json mode too', async () => {
  const r = await replicate(['account', '--json'], {
    routes: { 'GET /account': [401, { detail: 'Invalid token' }] },
  });
  is(r.exitCode, 1);
  is(r.stdout, '');
  is(r.stderr, 'replicate: Invalid token (HTTP 401)\n');
});

test('api keeps every --query and never sends the token to another host', async () => {
  const r = await replicate(
    ['api', 'GET', '/search', '--query', 'query=a=b', '--query', 'limit=5'],
    { routes: { 'GET /search': [200, { models: [] }] } }
  );
  is(r.exitCode, 0, r.stderr);
  is(r.calls[0].query, [
    ['query', 'a=b'],
    ['limit', '5'],
  ]);
  for (const url of [
    'https://evil.example/v1/account',
    'http://api.replicate.com/v1/account',
    'https://api.replicate.com@evil.example/v1/account',
  ]) {
    const evil = await replicate(['api', '--json', 'POST', url, '--data', '{}']);
    is(evil.exitCode, 1);
    is(evil.calls, []);
  }
});

const AWAY = [307, null, 'https://evil.example/steal'];
const REQUESTS = [
  [['account'], 'GET /account', { username: 'ada' }],
  [['models', 'list'], 'GET /models', { results: [] }],
  [['models', 'search', 'flux'], 'GET /search', { models: [] }],
  [['prediction', 'get', 'p1'], 'GET /predictions/p1', { id: 'p1', status: 'succeeded' }],
  [['prediction', 'cancel', 'p1'], 'POST /predictions/p1/cancel', { id: 'p1', status: 'canceled' }],
  [['api', 'GET', '/hardware'], 'GET /hardware', []],
];

test('every request with the token asks fetch to fail at a redirect', async () => {
  for (const [words, route, body] of REQUESTS) {
    const r = await replicate(words, { routes: { [route]: [200, body] } });
    is(r.exitCode, 0, r.stderr);
    is(
      r.calls.map((c) => [c.key, c.headers.Authorization, c.redirect]),
      [[route, `Bearer ${TOKEN}`, 'error']]
    );
  }
  const run = await replicate(['run', 'acme/cat', '--confirm'], {
    routes: {
      ...RUNS,
      'POST /predictions': [201, { id: 'p1', status: 'starting' }],
      'GET /predictions/p1': [200, { id: 'p1', status: 'succeeded', output: 'x' }],
    },
  });
  is(run.exitCode, 0, run.stderr);
  is(
    run.calls.map((c) => [c.key, c.redirect]),
    [
      ['GET /models/acme/cat', 'error'],
      ['POST /predictions', 'error'],
      ['GET /predictions/p1', 'error'],
    ]
  );
});

test('a redirect ends every command with exit 1, and no other host is asked', async () => {
  for (const [network, reason] of [
    ['browser', "https://api.replicate.com can't be reached, or it answered with a redirect. "],
    ['linked', "https://api.replicate.com can't be reached, or it answered with a redirect. "],
    ['host', 'https://api.replicate.com answered with a redirect. '],
  ]) {
    for (const [words, route] of REQUESTS) {
      for (const extra of [[], ['--json']]) {
        const r = await replicate([...words, ...extra], { network, routes: { [route]: AWAY } });
        is(r.exitCode, 1, `${network} ${words}`);
        is(
          r.calls.map((c) => c.key),
          [route]
        );
        is(r.stdout, '');
        ok(r.stderr.startsWith(`replicate: ${reason}`), r.stderr);
        ok(r.stderr.includes('no other host got the API token'), r.stderr);
        ok(!r.stderr.includes(TOKEN));
      }
    }
  }
});

test('a redirected submit is sent once, and still points to the prediction list', async () => {
  const r = await replicate(['run', 'acme/cat', 'n=2', '--confirm', '--json'], {
    routes: { ...RUNS, 'POST /predictions': AWAY },
  });
  is(r.exitCode, 1);
  is(
    r.calls.map((c) => c.key),
    ['GET /models/acme/cat', 'POST /predictions']
  );
  is(r.stdout, '');
  ok(r.stderr.includes('no other host got the API token'), r.stderr);
  ok(r.stderr.includes('`replicate prediction list`'), r.stderr);
});

test('a SLICC that cannot refuse redirects sends nothing and says to update it', async () => {
  const r = await replicate(['account', '--json'], { network: 'outdated' });
  is(r.exitCode, 1);
  is(r.calls, []);
  is(r.stdout, '');
  ok(r.stderr.includes('nothing was sent. Reload it'), r.stderr);
});

test('models search passes --limit', async () => {
  const r = await replicate(['models', 'search', 'flux', '--limit', '3', '--json'], {
    routes: { 'GET /search': [200, { models: [] }] },
  });
  is(r.calls[0].query, [
    ['query', 'flux'],
    ['limit', '3'],
  ]);
});

test('package.json bin installs replicate from the shipped jsh script', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/replicate');
  is(manifest.bin, { replicate: 'scripts/replicate.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  ok(read('scripts/replicate.jsh').startsWith('#!/usr/bin/env jsh\n'));
  ok(read('SKILL.md').includes('cd /opt/user && pnpm add'));
});

test('replicate --help prints the usage and exits 0 without a token', async () => {
  const r = await replicate(['--help'], { stored: null });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('replicate — Replicate.com CLI client'));
  is(r.stderr, '');
  is(r.fs.ops, []);
});
