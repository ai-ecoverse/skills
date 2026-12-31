import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { gateway, HOOK_URL, KEY, PNG, posts, wavespeed } from './world.js';

const API = 'https://api.wavespeed.ai';
const RUN = ['run', 'acme/paint', '--input', 'prompt=a cat', '--confirm'];
const LOOKUP = 'wavespeed reconcile --model acme/paint --since 1h';
const lost = (message) => () => {
  throw Object.assign(new TypeError('fetch failed'), { cause: new Error(message) });
};
const flaky = (failures, body, status = 503) => {
  let left = failures;
  return () =>
    left-- > 0
      ? new Response('{"message":"busy"}', { status, headers: { 'retry-after': '0' } })
      : new Response(JSON.stringify(body), { status: 200 });
};

test('run submits once when the answer is a 5xx, and says how to look for the task', async () => {
  for (const status of [500, 502, 503, 504]) {
    for (const extra of [[], ['--json'], ['--wait', '--json']]) {
      const r = await wavespeed([...RUN, ...extra], {
        routes: { 'POST /acme/paint': [status, { message: 'upstream' }] },
      });
      is(posts(r).length, 1, `${status} ${extra}`);
      is(r.exitCode, 1);
      is(r.stdout, '');
      ok(r.stderr.includes(`HTTP ${status}`), r.stderr);
      ok(r.stderr.includes('may still have been created and billed'), r.stderr);
      ok(r.stderr.includes(`\`${LOOKUP}\``), r.stderr);
    }
  }
});

test('run stops before anything is sent when a word would not reach the model', async () => {
  for (const [stray, named] of [
    [['size=1024'], 'size=1024'],
    [['--size', '1024'], '--size'],
    [['-p', 'size=1024'], '-p'],
    [['--confirm', 'size=1024'], 'size=1024'],
    [['--wait', 'size=1024'], 'size=1024'],
    [['--json', 'size=1024'], 'size=1024'],
    [['--dry-run', 'size=1024'], 'size=1024'],
    [['--', 'size=1024'], 'size=1024'],
  ]) {
    for (const words of [
      [...RUN, ...stray],
      ['run', 'acme/paint', ...stray],
    ]) {
      const r = await wavespeed(words, {
        routes: { 'POST /acme/paint': { data: { id: 't1' } } },
      });
      is(r.exitCode, 1, words.join(' '));
      is(r.calls, [], words.join(' '));
      is(r.stdout, '');
      ok(r.stderr.includes(`"${named}"`), r.stderr);
      ok(r.stderr.includes('Nothing was sent'), r.stderr);
    }
  }
});

test('run still takes each of its own flags', async () => {
  const words = [...RUN, '--confirm', 'true', '--json', '--wait', '--poll-interval', '1'];
  const r = await wavespeed([...words, '--timeout', '9', '--key', KEY, '--out', '/tmp/o.txt'], {
    routes: {
      'POST /acme/paint': { data: { id: 't1' } },
      'GET /predictions/t1/result': { data: { id: 't1', status: 'completed', outputs: ['text'] } },
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(posts(r).length, 1);
  const held = await wavespeed([...RUN, '--dry-run', '--json-input', '/home/tester/i.json'], {
    fs: nodeFs({ '/home/tester/i.json': '{"n":1}' }),
  });
  is(held.exitCode, 0, held.stderr);
  is(posts(held), []);
});

test('run submits once when the connection drops or no task id comes back', async () => {
  for (const route of [lost('other side closed'), () => new Response('<html>'), [200, {}]]) {
    const r = await wavespeed([...RUN, '--json'], { routes: { 'POST /acme/paint': route } });
    is(posts(r).length, 1);
    is(r.exitCode, 1);
    is(r.stdout, '');
    ok(r.stderr.includes(LOOKUP), r.stderr);
  }
});

test('run submits once on a 4xx too, without claiming that a task may exist', async () => {
  for (const status of [400, 401, 429]) {
    const r = await wavespeed(RUN, {
      routes: { 'POST /acme/paint': [status, { message: 'refused' }] },
    });
    is(posts(r).length, 1, String(status));
    is(r.exitCode, 1);
    ok(r.stderr.includes('refused'), r.stderr);
    ok(!r.stderr.includes('may still have been created'), r.stderr);
  }
});

test('a failed submit with a webhook keeps the hook URL out of the message', async () => {
  const r = await wavespeed([...RUN, '--webhook'], {
    slicc: gateway({
      hooks: [{ name: 'wavespeed', topic: 'wavespeed', url: HOOK_URL, signed: true }],
    }),
    routes: { 'POST /acme/paint': [502, { message: `bad ${HOOK_URL}` }] },
  });
  is(posts(r).length, 1);
  ok(r.stderr.includes(LOOKUP), r.stderr);
  ok(!r.stderr.includes('hook-secret-path-1'), r.stderr);
});

test('the catalog, polling, reconcile and upload are still retried', async () => {
  const done = { data: { id: 't1', status: 'completed', outputs: ['text'] } };
  const ran = await wavespeed([...RUN, '--wait'], {
    routes: {
      'POST /acme/paint': { data: { id: 't1' } },
      'GET /predictions/t1/result': flaky(2, done),
    },
  });
  is(ran.exitCode, 0, ran.stderr);
  is(posts(ran).length, 1);
  is(ran.calls.filter((c) => c.key === 'GET /predictions/t1/result').length, 3);
  const models = await wavespeed(['models', '--json'], {
    routes: { 'GET /models': flaky(3, { data: [] }, 429) },
  });
  is(models.exitCode, 0, models.stderr);
  const listed = await wavespeed(['reconcile', '--json'], {
    routes: { 'POST /predictions': flaky(1, { data: { items: [] } }) },
  });
  is(listed.exitCode, 0, listed.stderr);
  const sent = await wavespeed(['upload', '/home/tester/a.png', '--json'], {
    fs: nodeFs({ '/home/tester/a.png': PNG }),
    routes: { 'POST /media/upload/binary': flaky(1, { code: 200, data: {} }) },
  });
  is(sent.exitCode, 0, sent.stderr);
});

test('api retries a GET, and sends every other method once', async () => {
  const get = await wavespeed(['api', 'GET', '/api/v3/balance'], {
    routes: { 'GET /balance': flaky(2, { data: { balance: 1 } }) },
  });
  is(get.exitCode, 0, get.stderr);
  is(get.calls.length, 3);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const r = await wavespeed(['api', method, '/api/v3/acme/paint', '--data', '{"prompt":"x"}'], {
      routes: { [`${method} /acme/paint`]: [503, { message: 'upstream' }] },
    });
    is(r.calls.length, 1, method);
    is(r.exitCode, 1);
    is(r.stdout, '');
    is(r.stderr.includes('wavespeed reconcile --since 1h'), method === 'POST');
  }
});

test('api refuses every URL that is not on https://api.wavespeed.ai, unsent', async () => {
  for (const url of [
    'https://evil.example/api/v3/models',
    'HTTPS://EVIL.example/api/v3/models',
    'http://api.wavespeed.ai/api/v3/models',
    'https://api.wavespeed.ai:8443/api/v3/models',
    'https://api.wavespeed.ai.evil.example/api/v3/models',
    'https://api.wavespeed.ai@evil.example/api/v3/models',
    'https://llm.wavespeed.ai/v1/models',
  ]) {
    for (const words of [
      ['GET', url],
      ['POST', url, '--data', '{}', '--json'],
    ]) {
      const r = await wavespeed(['api', ...words]);
      is(r.exitCode, 1, url);
      is(r.calls, [], url);
      is(r.stdout, '');
      ok(r.stderr.startsWith('wavespeed: refusing to send the API key to '), r.stderr);
      ok(!r.stderr.includes(KEY));
    }
  }
});

test('api takes a full URL on its own host, and a path cannot name another one', async () => {
  const routes = { 'GET /balance': { data: { balance: 1 } } };
  for (const route of [`${API}/api/v3/balance`, '/api/v3/balance', 'api/v3/balance']) {
    const r = await wavespeed(['api', 'GET', route, '--query', 'a=b=c'], { routes });
    is(r.exitCode, 0, r.stderr);
    is(r.calls[0].auth, `Bearer ${KEY}`);
    is(r.calls[0].query, { a: 'b=c' });
  }
  for (const route of [
    '//evil.example/x',
    '@evil.example/x',
    'https:/evil.example/x',
    '.evil.example',
  ]) {
    const r = await wavespeed(['api', 'GET', route]);
    is(
      r.calls.map((c) => c.origin),
      [API],
      route
    );
  }
});
