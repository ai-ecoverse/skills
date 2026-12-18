import test, { is, ok } from 'tst';
import { run } from './run.js';

const TAB = { targetId: 'T1', url: 'https://app.foursquare.com/' };

function site(routes) {
  const calls = [];
  const finds = [];
  const browser = {
    findTab: async (query) => {
      finds.push(query);
      return TAB;
    },
    fetch: async (tab, url, opts) => {
      const { pathname, searchParams } = new URL(url);
      calls.push({ tab, pathname, query: Object.fromEntries(searchParams), opts });
      const answer = routes[pathname];
      if (!answer) return { ok: false, status: 404, body: { meta: { errorDetail: 'nope' } } };
      const status = answer.status ?? 200;
      return { ok: status < 400, status, body: answer.body };
    },
  };
  return { calls, finds, browser };
}

const swarm = (words, browser) =>
  run('scripts/swarm.jsh', words, {
    modules: { 'sliccy:browser': browser, 'sliccy:fmt': { date: () => '1 Jan 2026' } },
  });

test('without an app.foursquare.com tab the command dies with what to open', async () => {
  const r = await swarm(['stats'], { findTab: async () => null });
  is(r.exitCode, 1);
  ok(r.stderr.startsWith('swarm: No Foursquare tab found.'));
  ok(r.stderr.includes('https://app.foursquare.com'));
  is(r.stdout, '');
});

test('checkins fetches inside the tab with the session cookies', async () => {
  const s = site({
    '/v2/users/self/checkins': {
      body: {
        meta: { code: 200 },
        response: {
          checkins: {
            count: 7,
            items: [
              {
                createdAt: 1767225600,
                venue: {
                  name: 'Café',
                  location: { city: 'Berlin' },
                  categories: [{ name: 'Coffee' }],
                },
              },
            ],
          },
        },
      },
    },
  });
  const r = await swarm(['checkins', '--limit=1', '--offset=3'], s.browser);
  is(r.exitCode, 0, r.stderr);
  is(s.finds, [{ domain: 'app.foursquare.com' }]);
  is(s.calls.length, 1);
  is(s.calls[0].tab, TAB);
  is(s.calls[0].opts, { credentials: 'include' });
  is(s.calls[0].query, { limit: '1', offset: '3', v: '20231001' });
  ok(r.stdout.includes('Check-ins (1 of 7)'));
  ok(r.stdout.includes('Café — Berlin'));
});

test('a Foursquare API error ends the command at once', async () => {
  const s = site({
    '/v2/users/self/checkins': { status: 401, body: { meta: { errorDetail: 'login' } } },
  });
  const r = await swarm(['stats'], s.browser);
  is(r.exitCode, 1);
  is(r.stderr, 'swarm: Foursquare API 401: login\n');
  is(s.calls.length, 1, 'no venuehistory request after the die');
  is(r.stdout, '');
});

test('search needs --near before any request', async () => {
  const s = site({});
  const r = await swarm(['search', 'coffee'], s.browser);
  is(r.exitCode, 1);
  is(r.stderr, 'swarm: --near=<lat,lng> is required for search\n');
  is(s.calls, []);
});

test('an unknown command dies with the help hint', async () => {
  const r = await swarm(['nope'], site({}).browser);
  is(r.exitCode, 1);
  is(r.stderr, 'swarm: unknown command: nope. Run swarm --help for usage.\n');
});
