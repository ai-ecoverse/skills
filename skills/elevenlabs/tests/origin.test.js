import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { API, AUDIO, audio, eleven, json, KEY, redirectTo } from './world.js';

const RACHEL = '21m00Tcm4TlvDq8ikWAM';
const EVIL = 'https://evil.example';
const origins = (r) => [...new Set(r.calls.map((c) => c.origin))];
const said = (r) => `${r.stdout}${r.stderr}`;
const away = (path = '/steal') => redirectTo(`${EVIL}${path}`);

test('eleven api refuses every URL that is not on https://api.elevenlabs.io, unsent', async () => {
  for (const url of [
    `${EVIL}/v1/voices`,
    'HTTPS://EVIL.example/v1/voices',
    'http://api.elevenlabs.io/v1/voices',
    'https://api.elevenlabs.io:8443/v1/voices',
    'https://api.elevenlabs.io.evil.example/v1/voices',
    'https://api.elevenlabs.io@evil.example/v1/voices',
    'https://api.eu.residency.elevenlabs.io/v1/voices',
    'ftp://api.elevenlabs.io/v1/voices',
  ]) {
    for (const extra of [[], ['--json']]) {
      const r = await eleven('eleven', ['api', 'GET', url, ...extra]);
      is(r.exitCode, 1, url);
      is(r.calls, [], url);
      is(r.stdout, '');
      ok(r.stderr.startsWith('eleven: refusing to send the API key to '), r.stderr);
      ok(!said(r).includes(KEY));
    }
  }
});

test('eleven api takes a full URL on its own host, and a path cannot name another one', async () => {
  const full = await eleven('eleven', ['api', 'GET', `${API}/v1/history?page_size=5`], {
    routes: { 'GET /history': () => json({ history: [] }) },
  });
  is(full.exitCode, 0, full.stderr);
  is(full.calls[0].headers['xi-api-key'], KEY);
  is(full.calls[0].query, [['page_size', '5']]);
  for (const path of ['//evil.example/x', '@evil.example/x', 'https:/evil.example/x', '/../x']) {
    const r = await eleven('eleven', ['api', 'GET', path]);
    is(origins(r), [API], path);
  }
});

test('no command follows a redirect to another host', async () => {
  const fs = nodeFs({ '/home/tester/a.mp3': AUDIO });
  for (const [command, words, route] of [
    ['eleven', ['api', 'GET', '/history/x/audio'], 'GET /history/x/audio'],
    ['eleven', ['voices', '--json'], 'GET /voices'],
    ['eleven', ['tts', 'Hallo', '--out', '/home/tester/o.mp3'], `POST /text-to-speech/${RACHEL}`],
    ['say-11', ['Hallo'], `POST /text-to-speech/${RACHEL}`],
    ['hear-11', ['/home/tester/a.mp3'], 'POST /speech-to-text'],
  ]) {
    for (const status of [302, 307]) {
      const r = await eleven(command, words, {
        fs,
        routes: { [route]: () => redirectTo(`${EVIL}/steal?token=t`, status) },
      });
      is(r.exitCode, 1, words.join(' '));
      is(
        r.calls.map((c) => c.key),
        [route]
      );
      is(r.stdout, '');
      ok(r.stderr.includes(`${status} with a redirect to ${EVIL}/steal.`), r.stderr);
      ok(!said(r).includes(KEY));
    }
  }
  is(Object.keys(fs.files), ['/home/tester/a.mp3']);
});

test('a redirect to plain http on the same host is not followed either', async () => {
  const r = await eleven('eleven', ['voices'], {
    routes: { 'GET /voices': () => redirectTo('http://api.elevenlabs.io/v1/voices') },
  });
  is(r.exitCode, 1);
  is(origins(r), [API]);
});

test('a redirect within the host is followed, with the body for 307', async () => {
  const get = await eleven('eleven', ['api', 'GET', '/voices/', '--json'], {
    routes: {
      'GET /voices/': () => redirectTo(`${API}/v1/voices`, 307),
      'GET /voices': () => json({ voices: [] }),
    },
  });
  is(get.exitCode, 0, get.stderr);
  is(JSON.parse(get.stdout), { voices: [] });
  const post = await eleven('eleven', ['api', 'POST', '/x/', '--data', '{"a":1}'], {
    routes: { 'POST /x/': () => redirectTo('/v1/x', 307), 'POST /x': () => json({ ok: true }) },
  });
  is(post.exitCode, 0, post.stderr);
  is(post.calls[1].body, '{"a":1}');
  is(post.calls[1].headers['xi-api-key'], KEY);
});

test('a redirect loop ends, and a POST never turns into a GET', async () => {
  const loop = await eleven('eleven', ['api', 'GET', '/a'], {
    routes: { 'GET /a': () => redirectTo('/v1/a') },
  });
  is(loop.exitCode, 1);
  is(loop.calls.length, 6);
  const post = await eleven('eleven', ['api', 'POST', '/a', '--data', '{}'], {
    routes: { 'POST /a': () => redirectTo('/v1/b') },
  });
  is(post.exitCode, 1);
  is(
    post.calls.map((c) => c.key),
    ['POST /a']
  );
});

test('where the network only follows redirects, every command still works', async () => {
  const r = await eleven('eleven', ['tts', 'Hallo', '--json'], {
    followOnly: true,
    routes: { [`POST /text-to-speech/${RACHEL}`]: () => audio() },
  });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout).bytes, 8);
  is(r.calls.length, 1);
  const slash = await eleven('eleven', ['api', 'GET', '/voices/'], {
    followOnly: true,
    routes: {
      'GET /voices/': () => redirectTo('/v1/voices', 307),
      'GET /voices': () => json({ voices: [] }),
    },
  });
  is(slash.exitCode, 0, slash.stderr);
});

test('where the network followed a redirect to another host, the key is reported as exposed', async () => {
  const r = await eleven('eleven', ['api', 'GET', '/history/x/audio', '--out', '/home/tester/o'], {
    followOnly: true,
    routes: { 'GET /history/x/audio': () => away(), [`GET ${EVIL}/steal`]: () => audio() },
  });
  is(r.exitCode, 1);
  is(r.stdout, '');
  ok(r.stderr.includes(`redirected this request to ${EVIL}`), r.stderr);
  ok(r.stderr.includes('Revoke that key'), r.stderr);
  ok(!said(r).includes(KEY));
  is(r.fs.files, {});
});

test('a request that fails in any other way is not sent a second time', async () => {
  for (const code of ['ECONNRESET', 'ENOTSUP']) {
    const r = await eleven('eleven', ['tts', 'Hallo'], {
      routes: {
        [`POST /text-to-speech/${RACHEL}`]: () => {
          const cause = Object.assign(new Error('socket hang up'), { code });
          throw Object.assign(new TypeError('fetch failed'), { cause });
        },
      },
    });
    is(r.exitCode, 1);
    is(r.calls.length, 1, code);
  }
});
