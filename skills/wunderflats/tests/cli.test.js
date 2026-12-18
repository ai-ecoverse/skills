import test, { is, ok } from 'tst';
import { run } from './run.js';

const ID = 'a1b2c3d4e5f6a1b2c3d4e5f6';
const BLOCK = 'b1b2c3d4e5f6a1b2c3d4e5f6';
const ORIGIN = 'https://wunderflats.com';

function site(routes, { href = `${ORIGIN}/en/dashboard/l/${ID}/calendar` } = {}) {
  const calls = [];
  const browser = {
    findTab: async () => ({ targetId: 'T1', url: href }),
    eval: async () => href,
    fetch: async (_tab, url, opts) => {
      const path = url.replace(ORIGIN, '');
      const key = `${opts.method} ${path}`;
      calls.push({ key, body: opts.body });
      const answer = routes[key];
      if (typeof answer === 'function') return answer(opts);
      if (!answer) return { ok: false, status: 404, body: { error: 'not found' } };
      const status = answer.status ?? 200;
      return { ok: status < 400, status, body: answer.body };
    },
  };
  return { calls, browser };
}

const wunderflats = (words, s) =>
  run('scripts/wunderflats.jsh', words, { modules: { 'sliccy:browser': s.browser } });

const LISTING = { _id: ID, apartmentName: 'Loft', published: true, price: 170000, currency: 'EUR' };

test('listing reads the REST document for the listing in the tab URL', async () => {
  const s = site({ [`GET /api/listings/${ID}`]: { body: { listing: LISTING } } });
  const r = await wunderflats(['listing'], s);
  is(r.exitCode, 0, r.stderr);
  is(
    s.calls.map((c) => c.key),
    [`GET /api/listings/${ID}`]
  );
  ok(r.stdout.includes('Loft'));
  ok(r.stdout.includes('€1,700.00 / month'));
});

test('a REST error status ends listing at once, with no GraphQL fallback', async () => {
  const s = site({ [`GET /api/listings/${ID}`]: { status: 500, body: 'boom' } });
  const r = await wunderflats(['listing', ID], s);
  is(r.exitCode, 1);
  is(r.stderr, `wunderflats: wunderflats returned 500 for /api/listings/${ID}: boom\n`);
  is(r.stdout, '');
  is(
    s.calls.map((c) => c.key),
    [`GET /api/listings/${ID}`]
  );
});

test('a REST request the bridge cannot make falls back to GraphQL', async () => {
  const s = site({
    [`GET /api/listings/${ID}`]: () => {
      throw new Error('bridge lost the tab');
    },
    'POST /api/graphql/api/graphql': { body: [{ data: { activeListing: LISTING } }] },
  });
  const r = await wunderflats(['listing', ID, '--json'], s);
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), LISTING);
  is(JSON.parse(s.calls[1].body)[0].variables, { listingId: ID });
});

test('an expired session ends the command with the login hint', async () => {
  const s = site({
    'POST /api/graphql/api/graphql': {
      body: [{ errors: [{ message: 'UNAUTHENTICATED' }] }],
    },
  });
  const r = await wunderflats(['listings'], s);
  is(r.exitCode, 1);
  is(
    r.stderr,
    'wunderflats: session expired — log in to wunderflats.com in your browser, then retry\n'
  );
  is(r.stdout, '');
});

test('without a wunderflats.com tab the command dies with what to open', async () => {
  const r = await run('scripts/wunderflats.jsh', ['listings'], {
    modules: { 'sliccy:browser': { findTab: async () => null } },
  });
  is(r.exitCode, 1);
  is(r.stderr, 'wunderflats: open wunderflats.com (logged in as landlord) in your browser first\n');
});

test('block-create previews without --confirm and posts nothing', async () => {
  const s = site({});
  const r = await wunderflats(
    ['block-create', ID, '--from', '2027-01-01', '--to', '2027-01-31'],
    s
  );
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('Dry run only.'));
  is(s.calls, []);
});

test('block-create --confirm posts the range', async () => {
  const s = site({
    [`POST /api/listings/${ID}/blocks`]: {
      body: { block: { _id: BLOCK, from: '2027-01-01', to: '2027-01-31' } },
    },
  });
  const r = await wunderflats(
    ['block-create', ID, '--from', '2027-01-01', '--to', '2027-01-31', '--confirm'],
    s
  );
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(s.calls[0].body), { from: '2027-01-01', to: '2027-01-31' });
  ok(r.stdout.includes(`ID:     ${BLOCK}`));
});

test('block-create checks the dates before it touches the calendar', async () => {
  const s = site({});
  const bad = await wunderflats(['block-create', ID, '--from', 'soon', '--to', '2027-01-31'], s);
  is(bad.exitCode, 1);
  is(bad.stderr, 'wunderflats: --from must be YYYY-MM-DD\n');
  const reversed = await wunderflats(
    ['block-create', ID, '--from', '2027-02-01', '--to', '2027-01-31', '--confirm'],
    s
  );
  is(reversed.exitCode, 1);
  is(reversed.stderr, 'wunderflats: --from must be on or before --to\n');
  is(s.calls, []);
});

test('block-delete refuses an id that is not an ObjectId', async () => {
  const s = site({});
  const r = await wunderflats(['block-delete', 'nope', '--confirm'], s);
  is(r.exitCode, 1);
  is(r.stderr, 'wunderflats: invalid block id: expected 24-char hex ObjectId\n');
  is(s.calls, []);
});

test('an unknown command dies with exit 1', async () => {
  const r = await wunderflats(['bogus'], site({}));
  is(r.exitCode, 1);
  is(r.stderr, "wunderflats: unknown command: bogus\nRun 'wunderflats --help' for usage.\n");
});
