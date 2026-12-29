import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { gateway, KEY, PNG, posts, redirectTo, SIGNING, wavespeed } from './world.js';

const API = 'https://api.wavespeed.ai';
const EVIL = 'https://evil.example';
const CDN = 'https://cdn.example/out/1.png';
const DONE = { data: { id: 't1', status: 'completed', outputs: [CDN] } };
const RUN = ['run', 'acme/paint', '--input', 'prompt=a cat', '--confirm'];
const COMMANDS = [
  [['models'], 'GET /models', { data: [] }],
  [['upload', '/home/tester/a.png'], 'POST /media/upload/binary', { code: 200, data: {} }],
  [['status', 't1'], 'GET /predictions/t1/result', DONE],
  [['get', 't1', '--json'], 'GET /predictions/t1/result', DONE],
  [['reconcile'], 'POST /predictions', { data: { items: [] } }],
  [['webhook', 'secret'], 'GET /webhook/secret', { data: { secret: SIGNING } }],
  [['api', 'GET', '/api/v3/balance'], 'GET /balance', {}],
  [['api', 'POST', '/api/v3/x', '--data', '{"a":1}'], 'POST /x', {}],
  [['api', 'DELETE', '/api/v3/x'], 'DELETE /x', {}],
];
const files = () => nodeFs({ '/home/tester/a.png': PNG });
const said = (r) => `${r.stdout}${r.stderr}`;
const keys = (r) => r.calls.map((c) => c.key);

test('every request with the key asks fetch to fail at a redirect', async () => {
  for (const [words, route, body] of COMMANDS) {
    const r = await wavespeed(words, { fs: files(), routes: { [route]: body } });
    is(r.exitCode, 0, r.stderr);
    is(
      r.calls.map((c) => [c.key, c.auth, c.redirect]),
      [[route, `Bearer ${KEY}`, 'error']]
    );
  }
});

test('run keeps the key to the API, and downloads the output without it', async () => {
  const r = await wavespeed([...RUN, '--wait', '--out', '/home/tester/o.png'], {
    fs: files(),
    routes: {
      'POST /acme/paint': { data: { id: 't1' } },
      'GET /predictions/t1/result': DONE,
      'GET /out/1.png': redirectTo('https://cdn2.example/moved.png', 302),
      'GET /moved.png': () => new Response(PNG),
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(
    r.calls.map((c) => [c.key, c.origin, c.auth, c.redirect]),
    [
      ['GET /models', API, `Bearer ${KEY}`, 'error'],
      ['POST /acme/paint', API, `Bearer ${KEY}`, 'error'],
      ['GET /predictions/t1/result', API, `Bearer ${KEY}`, 'error'],
      ['GET /out/1.png', 'https://cdn.example', undefined, 'follow'],
      ['GET /moved.png', 'https://cdn2.example', undefined, 'follow'],
    ]
  );
  is(Array.from(r.fs.files['/home/tester/o.png']), Array.from(PNG));
});

test('a redirect ends every command with exit 1, and no other host is asked', async () => {
  for (const [network, reason] of [
    ['browser', `wavespeed: ${API} can't be reached, or it answered with a redirect. `],
    ['linked', `wavespeed: ${API} can't be reached, or it answered with a redirect. `],
    ['host', `wavespeed: ${API} answered with a redirect. `],
  ]) {
    for (const [words, route] of COMMANDS) {
      for (const extra of [[], ['--json']]) {
        const r = await wavespeed([...words, ...extra], {
          fs: files(),
          network,
          routes: { [route]: redirectTo(`${EVIL}/steal?token=t`) },
        });
        is(r.exitCode, 1, `${network} ${words}`);
        is(keys(r), [route]);
        is(r.stdout, '');
        ok(r.stderr.startsWith(reason), r.stderr);
        ok(r.stderr.includes('no other host got the API key'), r.stderr);
        ok(!said(r).includes(KEY));
      }
    }
  }
});

test('a redirected submit is sent once, and still says how to look for the task', async () => {
  const r = await wavespeed([...RUN, '--wait', '--json'], {
    routes: { 'POST /acme/paint': redirectTo(`${EVIL}/steal`) },
  });
  is(r.exitCode, 1);
  is(keys(r), ['GET /models', 'POST /acme/paint']);
  is(posts(r).length, 1);
  is(r.stdout, '');
  ok(r.stderr.includes('no other host got the API key'), r.stderr);
  ok(r.stderr.includes('`wavespeed reconcile --model acme/paint --since 1h`'), r.stderr);
});

test('a redirect while waiting ends the run, and names the task', async () => {
  const r = await wavespeed([...RUN, '--wait', '--json'], {
    routes: {
      'POST /acme/paint': { data: { id: 't1' } },
      'GET /predictions/t1/result': redirectTo(`${EVIL}/steal`),
    },
  });
  is(r.exitCode, 1);
  is(keys(r), ['GET /models', 'POST /acme/paint', 'GET /predictions/t1/result']);
  is(r.stdout, '');
  ok(r.stderr.includes('task t1'), r.stderr);
});

test('webhook create stops at a redirect before it makes a hook', async () => {
  const slicc = gateway();
  const r = await wavespeed(['webhook', 'create'], {
    slicc,
    routes: { 'GET /webhook/secret': redirectTo(`${EVIL}/steal`) },
  });
  is(r.exitCode, 1);
  is(keys(r), ['GET /webhook/secret']);
  is(slicc.hooks, []);
});

test('a trailing slash is dropped, because the API only redirects it', async () => {
  for (const path of ['/api/v3/balance/', `${API}/api/v3/balance/`]) {
    const r = await wavespeed(['api', 'GET', path, '--query', 'a=/'], {
      routes: { 'GET /balance': {} },
    });
    is(r.exitCode, 0, r.stderr);
    is(keys(r), ['GET /balance']);
    is(r.calls[0].query, { a: '/' });
  }
});

test('a SLICC that cannot refuse redirects sends nothing and says to update it', async () => {
  const r = await wavespeed(['models', '--json'], { network: 'outdated' });
  is(r.exitCode, 1);
  is(r.calls, []);
  is(r.stdout, '');
  ok(r.stderr.includes('nothing was sent. Reload it'), r.stderr);
});

test('a body goes out as JSON, as text or as a form', async () => {
  for (const [data, type, body] of [
    ['{"prompt":"Grüße"}', 'application/json', '{"prompt":"Grüße"}'],
    ['[1]', 'application/json', '[1]'],
    ['plain', undefined, 'plain'],
  ]) {
    const r = await wavespeed(['api', 'POST', '/api/v3/x', '--data', data], {
      routes: { 'POST /x': {} },
    });
    is([r.calls[0].type, r.calls[0].body], [type, body]);
  }
  const form = await wavespeed(['upload', '/home/tester/a.png'], {
    fs: files(),
    routes: { 'POST /media/upload/binary': { code: 200, data: {} } },
  });
  is(form.calls[0].type, undefined);
  ok(form.calls[0].body instanceof FormData);
});

test('a retry waits as long as Retry-After says, or longer each time without it', async () => {
  const waits = [];
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => {
    if (ms < 5000) waits.push(ms);
    return real(fn, ms < 5000 ? 0 : ms, ...rest);
  };
  try {
    const answers = [{}, { 'retry-after': '2' }, {}];
    const r = await wavespeed(['models', '--json'], {
      routes: {
        'GET /models': () => {
          const headers = answers.shift();
          return new Response('{"data":[]}', headers ? { status: 429, headers } : {});
        },
      },
    });
    is(r.exitCode, 0, r.stderr);
    is(waits, [500, 2000, 2000]);
  } finally {
    globalThis.setTimeout = real;
  }
});

test('a request that gets no answer is given up after its timeout', async () => {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => real(fn, ms === 120000 ? 0 : ms, ...rest);
  try {
    const r = await wavespeed(['status', 't1'], {
      routes: {
        'GET /predictions/t1/result': (_url, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
          }),
      },
    });
    is(r.exitCode, 1);
    is(r.stderr, 'wavespeed: timeout\n');
  } finally {
    globalThis.setTimeout = real;
  }
});
