import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { API, AUDIO, audio, eleven, json, KEY, redirectTo } from './world.js';

const RACHEL = '21m00Tcm4TlvDq8ikWAM';
const EVIL = 'https://evil.example';
const origins = (r) => [...new Set(r.calls.map((c) => c.origin))];
const said = (r) => `${r.stdout}${r.stderr}`;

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

const COMMANDS = [
  ['eleven', ['api', 'GET', '/history/x/audio'], 'GET /history/x/audio'],
  ['eleven', ['voices'], 'GET /voices'],
  ['eleven', ['models'], 'GET /models'],
  ['eleven', ['user'], 'GET /user'],
  ['eleven', ['tts', 'Hallo', '--out', '/home/tester/o.mp3'], `POST /text-to-speech/${RACHEL}`],
  ['eleven', ['stt', '/home/tester/a.mp3'], 'POST /speech-to-text'],
  ['say-11', ['Hallo'], `POST /text-to-speech/${RACHEL}`],
  ['hear-11', ['/home/tester/a.mp3'], 'POST /speech-to-text'],
];

test('every request with the key asks fetch to fail at a redirect', async () => {
  for (const [command, words, route] of COMMANDS) {
    const r = await eleven(command, words, {
      fs: nodeFs({ '/home/tester/a.mp3': AUDIO }),
      routes: { [route]: () => json(route.endsWith('/models') ? [] : {}) },
    });
    is(r.exitCode, 0, r.stderr);
    is(
      r.calls.map((c) => [c.key, c.headers['xi-api-key'], c.redirect]),
      [[route, KEY, 'error']]
    );
  }
});

test('a redirect ends every command with exit 1, and no other host is asked', async () => {
  for (const [network, reason] of [
    ['browser', "https://api.elevenlabs.io can't be reached, or it answered with a redirect. "],
    ['linked', "https://api.elevenlabs.io can't be reached, or it answered with a redirect. "],
    ['host', 'https://api.elevenlabs.io answered with a redirect. '],
  ]) {
    for (const [command, words, route] of COMMANDS) {
      for (const extra of [[], ['--json']]) {
        const fs = nodeFs({ '/home/tester/a.mp3': AUDIO });
        const r = await eleven(command, [...words, ...extra], {
          fs,
          network,
          routes: {
            [route]: () => redirectTo(`${EVIL}/steal?token=t`, 307),
            [route.replace(' ', ` ${EVIL}`)]: () => audio(),
          },
        });
        is(r.exitCode, 1, `${network} ${words}`);
        is(
          r.calls.map((c) => c.key),
          [route]
        );
        is(r.stdout, '');
        ok(r.stderr.startsWith(`${command}: ${reason}`), r.stderr);
        ok(r.stderr.includes('no other host got the API key'), r.stderr);
        ok(!said(r).includes(KEY));
        ok(!/revoke/i.test(said(r)), r.stderr);
        is(Object.keys(fs.files), ['/home/tester/a.mp3']);
      }
    }
  }
});

test('a redirect within the host is refused too, and a trailing slash causes none', async () => {
  const r = await eleven('eleven', ['api', 'GET', '/a'], {
    routes: { 'GET /a': () => redirectTo('/v1/b'), 'GET /b': () => json({}) },
  });
  is(r.exitCode, 1);
  is(
    r.calls.map((c) => c.key),
    ['GET /a']
  );
  for (const path of ['/voices/', `${API}/v1/voices/`, '/voices//']) {
    const slash = await eleven('eleven', ['api', 'GET', path, '--query', 'a=/'], {
      routes: { 'GET /voices': () => json({ voices: [] }) },
    });
    is(slash.exitCode, 0, slash.stderr);
    is(slash.calls[0].url, `${API}/v1/voices?a=%2F`);
  }
});

test('a SLICC that cannot refuse redirects sends nothing and says to update it', async () => {
  const r = await eleven('eleven', ['voices', '--json'], {
    network: 'outdated',
    routes: { 'GET /voices': () => json({ voices: [] }) },
  });
  is(r.exitCode, 1);
  is(r.calls, []);
  is(r.stdout, '');
  ok(r.stderr.includes('nothing was sent. Reload it'), r.stderr);
});

test('a request that fails in any other way is not sent a second time', async () => {
  for (const code of ['ECONNRESET', 'ECONNREFUSED', 'ENOTSUP']) {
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
