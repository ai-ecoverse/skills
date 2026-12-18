import test, { is, ok } from 'tst';
import { run } from './run.js';

const TAB = { targetId: 'T1', url: 'https://www.strava.com/dashboard' };

function site(routes) {
  const calls = [];
  const browser = {
    findTab: async () => TAB,
    fetch: async (_tab, url, opts) => {
      const path = url.replace('https://www.strava.com', '');
      calls.push({ path, accept: opts.headers.Accept });
      const answer = routes[path];
      if (!answer) return { ok: false, status: 404, body: 'not found' };
      const status = answer.status ?? 200;
      return { ok: status < 400, status, body: answer.body };
    },
  };
  return { calls, browser };
}

const strava = (words, routes, browser) =>
  run('scripts/strava.jsh', words, {
    modules: { 'sliccy:browser': browser || site(routes).browser },
  });

test('without a strava.com tab every command dies with what to open', async () => {
  const r = await strava(['me'], {}, { findTab: async () => null });
  is(r.exitCode, 1);
  is(r.stderr, 'strava: open strava.com in your browser first\n');
  is(r.stdout, '');
});

test('me prints the logged-in athlete', async () => {
  const r = await strava(['me'], {
    '/frontend/athletes/current': {
      body: { currentAthlete: { id: 42, firstname: 'Ada', lastname: 'L', gender: 'F' } },
    },
  });
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('Ada L'));
  ok(r.stdout.includes('ID:        42'));
});

test('an expired session dies with the login hint and prints nothing else', async () => {
  const r = await strava(['me'], { '/frontend/athletes/current': { status: 401, body: '' } });
  is(r.exitCode, 1);
  is(r.stderr, 'strava: session expired — log in to strava.com in your browser, then retry\n');
  is(r.stdout, '');
});

test('prs resolves the athlete from the session, never a built-in id', async () => {
  const s = site({
    '/frontend/athletes/current': { body: { currentAthlete: { id: 777 } } },
    '/athletes/777/prs': { body: { prs: [{ segment_name: 'Hill', distance: '1.2 km' }] } },
  });
  const r = await strava(['prs'], null, s.browser);
  is(r.exitCode, 0, r.stderr);
  is(
    s.calls.map((c) => c.path),
    ['/frontend/athletes/current', '/athletes/777/prs']
  );
  ok(r.stdout.includes('Hill  ·  1.2 km'));
});

test('prs dies when the session names no athlete, before any PR request', async () => {
  const s = site({ '/frontend/athletes/current': { body: {} } });
  const r = await strava(['prs'], null, s.browser);
  is(r.exitCode, 1);
  ok(r.stderr.startsWith('strava: could not determine the logged-in athlete ID'));
  is(
    s.calls.map((c) => c.path),
    ['/frontend/athletes/current']
  );
});

test('activity asks for HTML and needs an id', async () => {
  const none = await strava(['activity'], {});
  is(none.exitCode, 1);
  is(none.stderr, 'strava: usage: strava activity <id>\n');
  const s = site({ '/activities/9': { body: '<html></html>' } });
  const r = await strava(['activity', '9'], null, s.browser);
  is(r.exitCode, 0, r.stderr);
  is(s.calls[0].accept, 'text/html');
  ok(r.stdout.includes('Activity 9 loaded'));
});

test('feed --json prints the raw payload and clamps --limit', async () => {
  const s = site({
    '/dashboard/feed?feed_type=following&num_entries=50': { body: { entries: [] } },
  });
  const r = await strava(['feed', '--following', '--limit', '500', '--json'], null, s.browser);
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), { entries: [] });
});

test('an unknown command dies with exit 1', async () => {
  const r = await strava(['bogus'], {});
  is(r.exitCode, 1);
  is(r.stderr, "strava: unknown command: bogus\nRun 'strava --help' for usage.\n");
});
