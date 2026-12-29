import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

const STATE = '/home/tester/.local/state/firefly/auth.json';
const IMS = 'https://ims-na1.adobelogin.com/ims/token/v3';
const GENERATE = 'https://firefly-api.adobe.io/v3/images/generate-async';
const STATUS = 'https://firefly-epo853211.adobe.io/v3/status/urn:ff:jobs:abcdef1234567890';
const SECRET = 'p8e-secret-abcdefghijklmnop';
const TOKEN = 'eyJ.firefly.token';
const PNG = new Uint8Array([137, 80, 78, 71, 255, 0, 128]);
const STORED = {
  client_id: 'client-1',
  client_secret: SECRET,
  org_id: null,
  scopes: 'openid',
  access_token: TOKEN,
  token_expires_at: 32503680000000,
};
const DONE = {
  status: 'succeeded',
  jobId: 'urn:ff:jobs:abcdef1234567890',
  result: {
    size: { width: 1024, height: 1024 },
    outputs: [
      { seed: 1, image: { url: 'https://s3.example/1.png' } },
      { seed: 2, image: { url: 'https://s3.example/2.png' } },
    ],
  },
};
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const json =
  (body, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status });
const png = () => new Response(PNG);
const JOB = {
  [GENERATE]: json({ statusUrl: STATUS, jobId: DONE.jobId }),
  [STATUS]: json(DONE),
  'https://s3.example/1.png': png,
  'https://s3.example/2.png': png,
};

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

const redirectTo = (location) => () => new Response(null, { status: 307, headers: { location } });

async function firefly(
  words,
  {
    routes = JOB,
    files = {},
    legacy = legacyStore(null),
    env = {},
    stored = STORED,
    fs,
    network = 'browser',
  } = {}
) {
  const vfs = fs || nodeFs({ ...(stored ? { [STATE]: JSON.stringify(stored) } : {}), ...files });
  const calls = [];
  const { refuses, redirected } = NETWORKS[network];
  const fetch = async (url, init = {}) => {
    const { redirect = 'follow', headers, body } = init;
    if (refuses.includes(redirect)) throw failure(`redirect: ${redirect}: ENOTSUP`, 'ENOTSUP');
    calls.push({ url, headers, body, redirect });
    const route = routes[url];
    if (!route) throw new Error(`no route ${url}`);
    const res = await route();
    const location = res.headers.get('location');
    if (!location) return res;
    if (redirect === 'error') throw redirected();
    return fetch(new URL(location, url).href, init);
  };
  const r = await run('scripts/firefly.jsh', words, {
    env,
    fetch,
    modules: { 'sliccy:skill': { config: legacy.config }, fs: vfs },
  });
  return { ...r, calls, fs: vfs, legacy };
}

const LOGIN = { [IMS]: json({ access_token: TOKEN, expires_in: 86399 }) };

test('login stores the credentials under ~/.local/state/firefly, 0600 in 0700', async () => {
  const r = await firefly(['login', '--client-id', 'client-1', '--client-secret', SECRET], {
    routes: LOGIN,
    stored: null,
  });
  is(r.exitCode, 0, r.stderr);
  const state = JSON.parse(r.fs.text(STATE));
  is([state.client_id, state.client_secret, state.access_token], ['client-1', SECRET, TOKEN]);
  is(r.fs.modes['/home/tester/.local/state/firefly'], 0o700);
  is(r.fs.modes[STATE], 0o600);
  ok(!r.fs.ops.some(([op, p]) => op === 'writeFile' && p === STATE), 'never written in place');
  is(Object.keys(r.fs.files), [STATE]);
  is(r.legacy.writes, []);
  ok(!`${r.stdout}${r.stderr}`.includes(SECRET));
  ok(!`${r.stdout}${r.stderr}`.includes(TOKEN));
});

test('login --from reads a JSON file, and $XDG_STATE_HOME wins', async () => {
  const r = await firefly(['login', '--from', '/home/tester/creds.json', '--json'], {
    routes: LOGIN,
    stored: null,
    env: { XDG_STATE_HOME: '/xdg' },
    files: {
      '/home/tester/creds.json': JSON.stringify({ client_id: 'c2', client_secret: SECRET }),
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.fs.text('/xdg/firefly/auth.json')).client_id, 'c2');
  is(JSON.parse(r.stdout), { ok: true, verified: true, expires_in: 86399 });
});

test('rejected credentials end login once, with exit 1, and store nothing', async () => {
  const r = await firefly(['login', '--client-id', 'x', '--client-secret', SECRET, '--json'], {
    routes: { [IMS]: json({ error: 'invalid_client' }, 400) },
    stored: null,
  });
  is(r.exitCode, 1);
  is(r.stdout, '');
  is(
    r.stderr,
    'firefly: Credential verification failed. IMS token exchange failed (400): invalid_client\n'
  );
  is(r.fs.files, {});
});

test('credentials left in skill.config() move to the state file once', async () => {
  const legacy = legacyStore({ ...STORED });
  const fs = nodeFs();
  const models = { 'https://firefly-api.adobe.io/v3/custom-models': json({ customModels: [] }) };
  const first = await firefly(['models', '--json'], { fs, legacy, routes: models });
  is(first.exitCode, 0, first.stderr);
  is(first.calls[0].headers.Authorization, `Bearer ${TOKEN}`);
  is(JSON.parse(fs.text(STATE)), STORED);
  is(legacy.current().client_secret, null);
  is(legacy.current().access_token, null);
  await firefly(['models', '--json'], { fs, legacy, routes: models });
  is(legacy.writes.length, 1, 'the old store is written once');
});

test('a read-only old store is reported without the secret, and the run goes on', async () => {
  const r = await firefly(['models', '--json'], {
    stored: null,
    legacy: legacyStore({ ...STORED }, { readOnly: true }),
    routes: { 'https://firefly-api.adobe.io/v3/custom-models': json({ customModels: [] }) },
  });
  is(r.exitCode, 0, r.stderr);
  ok(r.stderr.includes('could not clear the old skill config'), r.stderr);
  ok(!r.stderr.includes(SECRET));
});

test('an expired token is refreshed and stored', async () => {
  const r = await firefly(['models', '--json'], {
    stored: { ...STORED, access_token: 'old', token_expires_at: 1 },
    routes: {
      ...LOGIN,
      'https://firefly-api.adobe.io/v3/custom-models': json({ customModels: [] }),
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(r.calls[1].headers.Authorization, `Bearer ${TOKEN}`);
  is(JSON.parse(r.fs.text(STATE)).access_token, TOKEN);
});

test('not logged in dies once, with how to log in', async () => {
  const r = await firefly(['generate', 'a cat'], { stored: null });
  is(r.exitCode, 1);
  is(r.stderr.split('\n').length, 2, r.stderr);
  ok(r.stderr.startsWith('firefly: Not logged in. Run: firefly login'));
  is(r.calls, []);
});

test('--download saves to ~/firefly-images by default', async () => {
  const r = await firefly(['generate', 'a cat', '--n', '2', '--download']);
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.calls[0].body), {
    prompt: 'a cat',
    numVariations: 2,
    size: { width: 1024, height: 1024 },
  });
  is(
    Object.keys(r.fs.files).filter((p) => p.endsWith('.png')),
    [
      '/home/tester/firefly-images/firefly-abcdef123456-1.png',
      '/home/tester/firefly-images/firefly-abcdef123456-2.png',
    ]
  );
  is(
    Array.from(r.fs.files['/home/tester/firefly-images/firefly-abcdef123456-1.png']),
    Array.from(PNG)
  );
});

test('--json with --download saves the images and names them', async () => {
  const r = await firefly(['status', STATUS, '--download', '/home/tester/art/', '--json']);
  is(r.exitCode, 0, r.stderr);
  const body = JSON.parse(r.stdout);
  is(body.result, DONE.result);
  is(body.saved, [
    '/home/tester/art/firefly-abcdef123456-1.png',
    '/home/tester/art/firefly-abcdef123456-2.png',
  ]);
  ok(body.saved.every((file) => file in r.fs.files));
  const plain = await firefly(['status', STATUS, '--json']);
  is(JSON.parse(plain.stdout), DONE);
});

test('an image that cannot be saved is named, the rest is kept, and the exit is 1', async () => {
  const routes = {
    ...JOB,
    'https://s3.example/1.png': () => new Response('gone', { status: 403 }),
  };
  const r = await firefly(['generate', 'a cat', '--download', '/home/tester/art', '--json'], {
    routes,
  });
  is(r.exitCode, 1);
  is(JSON.parse(r.stdout).saved, [null, '/home/tester/art/firefly-abcdef123456-2.png']);
  ok(r.stderr.includes('could not save output 1: HTTP 403'), r.stderr);
  ok(r.stderr.includes(`firefly status "${STATUS}" --download`), r.stderr);
  const text = await firefly(['generate', 'a cat', '--download', '/home/tester/art'], { routes });
  is(text.exitCode, 1);
  ok(text.stdout.includes('https://s3.example/1.png'));
  ok(/#2[^#]*✓ \/home\/tester\/art\/firefly-abcdef123456-2\.png/.test(text.stdout), text.stdout);
});

test('a failed job exits 1 with its message, in --json mode too', async () => {
  const r = await firefly(['status', STATUS, '--json'], {
    routes: { [STATUS]: json({ status: 'failed', message: 'content policy' }) },
  });
  is(r.exitCode, 1);
  is(r.stdout, '');
  is(r.stderr, 'firefly: Job failed: content policy\n');
});

test('status never sends the credentials to another host', async () => {
  for (const url of ['https://firefly.evil.example/v3/status/1', 'http://firefly-api.adobe.io/x']) {
    const r = await firefly(['status', url]);
    is(r.exitCode, 1);
    is(r.calls, []);
  }
});

test('generate never polls a status URL on another host, and names the job it paid for', async () => {
  for (const statusUrl of ['https://evil.example/v3/status/1', 'http://firefly-api.adobe.io/1']) {
    for (const extra of [[], ['--json']]) {
      const r = await firefly(['generate', 'a cat', ...extra], {
        routes: { [GENERATE]: json({ statusUrl, jobId: 'urn:ff:jobs:paid-1' }) },
      });
      is(r.exitCode, 1);
      is(r.stdout, '');
      is(
        r.calls.map((c) => c.url),
        [GENERATE]
      );
      ok(r.stderr.includes('refusing to send credentials'), r.stderr);
      ok(r.stderr.includes('urn:ff:jobs:paid-1'), r.stderr);
      ok(!r.stderr.includes(TOKEN));
    }
  }
});

const EVIL = 'https://evil.example/steal';
const MODELS = 'https://firefly-api.adobe.io/v3/custom-models';
const REFUSED = [
  ['browser', (origin) => `${origin} can't be reached, or it answered with a redirect. `],
  ['linked', (origin) => `${origin} can't be reached, or it answered with a redirect. `],
  ['host', (origin) => `${origin} answered with a redirect. `],
];

test('every request with credentials asks fetch to fail at a redirect, image downloads do not', async () => {
  const r = await firefly(['generate', 'a cat', '--download', '/home/tester/out'], {
    stored: { ...STORED, access_token: null },
    routes: {
      ...JOB,
      ...LOGIN,
      'https://s3.example/1.png': redirectTo('https://s3.example/moved.png'),
      'https://s3.example/moved.png': png,
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(
    r.calls.map((c) => [c.url, c.redirect, Boolean(c.headers)]),
    [
      [IMS, 'error', true],
      [GENERATE, 'error', true],
      [STATUS, 'error', true],
      ['https://s3.example/1.png', 'follow', false],
      ['https://s3.example/moved.png', 'follow', false],
      ['https://s3.example/2.png', 'follow', false],
    ]
  );
  const models = await firefly(['models'], { routes: { [MODELS]: json([]) } });
  is(
    models.calls.map((c) => [c.url, c.redirect]),
    [[MODELS, 'error']]
  );
});

test('a redirect ends every command with exit 1, and no other host is asked', async () => {
  for (const [network, reason] of REFUSED) {
    for (const [words, urls] of [
      [['login', '--client-id', 'c', '--client-secret', SECRET], [IMS]],
      [['generate', 'a cat'], [GENERATE]],
      [['status', STATUS], [STATUS]],
      [['models'], [MODELS]],
    ]) {
      for (const extra of [[], ['--json']]) {
        const r = await firefly([...words, ...extra], {
          network,
          routes: { [urls[0]]: redirectTo(EVIL), [EVIL]: json({}) },
        });
        is(r.exitCode, 1, `${network} ${words}`);
        is(
          r.calls.map((c) => c.url),
          urls
        );
        is(r.stdout, '');
        ok(r.stderr.includes(reason(new URL(urls[0]).origin)), r.stderr);
        ok(r.stderr.includes('no other host got the credentials'), r.stderr);
        ok(![TOKEN, SECRET].some((s) => r.stderr.includes(s)));
      }
    }
  }
});

test('a redirect while waiting for a job ends generate, and says how to check the job', async () => {
  const r = await firefly(['generate', 'a cat', '--json'], {
    routes: { ...JOB, [STATUS]: redirectTo(EVIL), [EVIL]: json(DONE) },
  });
  is(r.exitCode, 1);
  is(
    r.calls.map((c) => c.url),
    [GENERATE, STATUS]
  );
  is(r.stdout, '');
  ok(r.stderr.includes(`firefly status "${STATUS}"`), r.stderr);
});

test('a SLICC that cannot refuse redirects sends nothing and says to update it', async () => {
  const r = await firefly(['models', '--json'], { network: 'outdated' });
  is(r.exitCode, 1);
  is(r.calls, []);
  is(r.stdout, '');
  ok(r.stderr.includes('nothing was sent. Reload it'), r.stderr);
});

test('package.json bin installs firefly from the shipped jsh script', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/firefly');
  is(manifest.bin, { firefly: 'scripts/firefly.jsh' });
  is(manifest.files, ['scripts', 'SKILL.md']);
  ok(read('scripts/firefly.jsh').startsWith('#!/usr/bin/env jsh\n'));
  ok(read('SKILL.md').includes('cd /opt/user && pnpm add'));
});

test('firefly --help prints the usage and exits 0 without credentials', async () => {
  const r = await firefly(['--help'], { stored: null });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('firefly — Adobe Firefly Services image generation'));
  ok(r.stdout.includes('~/firefly-images'));
  is(r.stderr, '');
  is(r.fs.ops, []);
});
