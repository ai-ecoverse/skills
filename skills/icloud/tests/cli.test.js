import fs from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const TAB = { targetId: 'T1', url: 'https://www.icloud.com/calendar/' };
const SESSION = {
  dsid: '42',
  calendarUrl: 'https://p01-calendarws.icloud.com',
  ckdbUrl: 'https://p01-ckdatabasews.icloud.com',
};

function tab({ session = SESSION, routes = {}, found = TAB } = {}) {
  const calls = [];
  const browser = {
    findTab: async (query) => {
      calls.push({ findTab: String(query.urlMatch) });
      return found;
    },
    evalAsync: async (_tab, source) => {
      if (typeof source === 'function') {
        calls.push({ validate: true });
        return session;
      }
      const url = JSON.parse(/fetch\(("[^"]*")/.exec(source)[1]);
      const method = JSON.parse(/method: ("[A-Z]+")/.exec(source)[1]);
      calls.push({ method, url });
      const path = new URL(url).pathname;
      const answer = routes[`${method} ${path}`];
      if (!answer) return { status: 404, ok: false, data: 'not found' };
      const status = answer.status ?? 200;
      return { status, ok: status < 400, data: answer.data };
    },
  };
  return { calls, browser };
}

const icloud = (words, browser) =>
  run('scripts/icloud.jsh', words, { modules: { fs, 'sliccy:browser': browser } });

test('without an iCloud tab the command dies with what to open and prints nothing else', async () => {
  const t = tab({ found: null });
  const r = await icloud(['calendars'], t.browser);
  is(r.exitCode, 1);
  is(r.stderr, 'No iCloud tab found. Please open https://www.icloud.com/calendar/ and sign in.\n');
  is(r.stdout, '');
  is(t.calls.filter((c) => c.validate || c.method).length, 0);
});

test('a signed-out session reports the validate error, then dies before any API call', async () => {
  const t = tab({ session: { error: 'VALIDATE_FAILED', status: 421 } });
  const r = await icloud(['calendar'], t.browser);
  is(r.exitCode, 1);
  is(
    r.stderr,
    'iCloud session error: VALIDATE_FAILED — \nPlease ensure you are signed in at https://www.icloud.com/calendar/\n'
  );
  is(r.stdout, '');
  is(t.calls.filter((c) => c.method).length, 0);
});

test('--start without --end is a usage error that never touches the browser', async () => {
  const t = tab();
  const r = await icloud(['calendar', '--start', '2027-07-01'], t.browser);
  is(r.exitCode, 1);
  is(r.stderr, 'icloud calendar: --start and --end must be used together (YYYY-MM-DD)\n');
  is(t.calls, []);
});

test('calendars --json lists the collections fetched inside the tab', async () => {
  const t = tab({
    routes: {
      'GET /ca/allcollections': {
        data: {
          Collection: [
            { title: 'Familie', guid: 'g-1', isDefault: true, ctag: 'c1' },
            { title: 'Arbeit', guid: 'g-2', readOnly: true },
          ],
        },
      },
    },
  });
  const r = await icloud(['calendars', '--json'], t.browser);
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), [
    { title: 'Familie', guid: 'g-1', readOnly: false, isDefault: true, isFamily: false },
    { title: 'Arbeit', guid: 'g-2', readOnly: true, isDefault: false, isFamily: false },
  ]);
  is(
    t.calls.filter((c) => c.method).map((c) => `${c.method} ${new URL(c.url).host}`),
    ['GET p01-calendarws.icloud.com']
  );
});

test('an expired session on an API call dies with the session hint and prints nothing', async () => {
  const t = tab({ routes: { 'GET /ca/events': { status: 401, data: '' } } });
  const r = await icloud(['calendar', '--date', '1d'], t.browser);
  is(r.exitCode, 1);
  is(r.stderr, 'Authentication error (HTTP 401). Your iCloud session may have expired.\n');
  is(r.stdout, '');
});

test('create --dry-run resolves the calendar and prints the payload without a POST', async () => {
  const t = tab({
    routes: {
      'GET /ca/allcollections': { data: { Collection: [{ title: 'Familie', guid: 'g-1' }] } },
    },
  });
  const r = await icloud(
    [
      'calendar',
      'create',
      '--title',
      'Away',
      '--start',
      '2027-07-31',
      '--end',
      '2027-08-09',
      '--all-day',
      '--calendar',
      'Familie',
      '--dry-run',
    ],
    t.browser
  );
  is(r.exitCode, 0, r.stderr);
  const printed = JSON.parse(r.stdout);
  ok(printed.url.startsWith('https://p01-calendarws.icloud.com/ca/events/g-1/'));
  is(printed.payload.Event.title, 'Away');
  is(printed.payload.Event.duration, 9 * 1440);
  is(printed.payload.Event.tz, null);
  is(
    t.calls.filter((c) => c.method === 'POST'),
    []
  );
});

test('create without a tab and without --dry-run dies before reading any input', async () => {
  const t = tab({ found: null });
  const r = await icloud(
    ['calendar', 'create', '--calendar', 'Familie', '--from-json', '/nonexistent.json'],
    t.browser
  );
  is(r.exitCode, 1);
  is(r.stderr, 'No iCloud tab found. Please open https://www.icloud.com/calendar/ and sign in.\n');
  is(r.stdout, '');
});

test('an unknown command prints the usage, then the error, and exits 1', async () => {
  const r = await icloud(['frobnicate'], tab().browser);
  is(r.exitCode, 1);
  ok(r.stdout.startsWith('icloud — iCloud Calendar & Notes CLI for SLICC\n'));
  is(r.stderr, 'Unknown command: frobnicate\n');
});
