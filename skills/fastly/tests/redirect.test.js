import test, { is, ok } from 'tst';
import { answer, away, network, REASONS } from './redirects.js';
import { run } from './run.js';

const TOKEN = 'tok-1234567890abcdef';
const API = 'https://api.fastly.com';
const RT = 'https://rt.fastly.com';
const COMMANDS = [
  [['api', '/customer/x'], 'GET', `${API}/customer/x`],
  [['api', 'https://rt.fastly.com/v1/channel/x/ts/0'], 'GET', `${RT}/v1/channel/x/ts/0`],
  [['service', 'list'], 'GET', `${API}/service`],
  [['pops'], 'GET', `${API}/datacenters`],
  [
    ['service', 'purge', '--all', '--service-id=s1', '--confirm'],
    'POST',
    `${API}/service/s1/purge_all`,
  ],
];
const fastly = (words, web) =>
  run('scripts/fastly.jsh', words, {
    env: {},
    fetch: web.fetch,
    modules: {
      'sliccy:skill': { config: async () => ({ token: TOKEN, token_source: 'api-token' }) },
      'sliccy:browser': { findTab: async () => null },
    },
  });
const asked = (web) => web.calls.map((c) => [c.method, c.url.split('?')[0]]);

test('every request with the token asks fetch to fail at a redirect', async () => {
  for (const [words, method, url] of COMMANDS) {
    const web = network(() => answer([]));
    const r = await fastly([...words, '--json'], web);
    is(r.exitCode, 0, r.stderr);
    is(asked(web), [[method, url]]);
    is(
      web.calls.map((c) => [c.headers['Fastly-Key'], c.redirect]),
      [[TOKEN, 'error']]
    );
  }
});

test('a redirect ends every command with exit 1, and no other host is asked', async () => {
  for (const kind of Object.keys(REASONS)) {
    for (const [words, method, url] of COMMANDS) {
      for (const extra of [[], ['--json']]) {
        const web = network(away, kind);
        const r = await fastly([...words, ...extra], web);
        is([r.exitCode, r.stdout], [1, ''], `${kind} ${words}`);
        is(asked(web), [[method, url]]);
        ok(r.stderr.includes(REASONS[kind](new URL(url).origin)), r.stderr);
        ok(r.stderr.includes('no other host got the Fastly token'), r.stderr);
        ok(!r.stderr.includes(TOKEN));
      }
    }
  }
});

test('a SLICC that cannot refuse redirects sends nothing and says to update it', async () => {
  const web = network(() => answer([]), 'outdated');
  const r = await fastly(['pops', '--json'], web);
  is([r.exitCode, r.stdout, web.calls], [1, '', []]);
  ok(r.stderr.includes('nothing was sent. Reload it'), r.stderr);
});
