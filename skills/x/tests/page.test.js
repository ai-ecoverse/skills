// page.test.js — pageCall, the code that runs inside the x.com tab, against a
// fake tab (fake-x.js): where query ids, features, the CSRF token and the
// transaction id come from, lazy chunks, and its failure answers.
import { createRequire } from 'node:module';
import test, { is, ok } from 'tst';
import { fakePage } from './fake-x.js';
import * as F from './fixtures.js';

const require = createRequire(import.meta.url);
const x = require('../scripts/lib/x.js');

test('a query is a GET with the tab’s query id, features and session headers', async () => {
  const page = fakePage({ routes: { UserByScreenName: F.userAnswer(F.ADA) } });
  const r = await page.evaluate(
    x.pageScript({ op: 'UserByScreenName', variables: { screen_name: 'ada' } })
  );
  is([r.status, r.ok, r.viewer], [200, true, '1001']);
  is(r.body.data.user.result.rest_id, '1001');
  const c = page.calls[0];
  is([c.method, c.queryId, c.op], ['GET', 'qUser', 'UserByScreenName']);
  is(c.variables, { screen_name: 'ada' });
  is(c.features, { feat_on: true, feat_off: false }, 'user config over the default');
  is(c.fieldToggles, { withX: false });
  is(c.headers['x-csrf-token'], 'tok==', 'ct0 from the cookie, decoded');
  is(c.headers.authorization, `Bearer ${x.WEB_BEARER}`);
  is(c.headers['x-twitter-auth-type'], 'OAuth2Session');
  is(
    c.headers['x-client-transaction-id'],
    'tx:GET:https://x.com/i/api/graphql/qUser/UserByScreenName'
  );
});

test('a feature the tab has no boolean for is sent as false', async () => {
  const page = fakePage({ routes: { SearchTimeline: F.searchPage([]) } });
  await page.evaluate(x.pageScript({ op: 'SearchTimeline', variables: { rawQuery: 'q' } }));
  is(page.calls[0].features, { feat_on: true, feat_off: false, feat_unknown: false });
});

test('a mutation is a POST with the query id in the body', async () => {
  const page = fakePage({ routes: { FavoriteTweet: { data: { favorite_tweet: 'Done' } } } });
  const r = await page.evaluate(
    x.pageScript({ op: 'FavoriteTweet', variables: { tweet_id: '11' } })
  );
  is(r.body, { data: { favorite_tweet: 'Done' } });
  const c = page.calls[0];
  is(c.method, 'POST');
  is(c.body, { variables: { tweet_id: '11' }, queryId: 'qFav' }, 'no features when it lists none');
});

test('an operation of a page not opened yet is found by loading its chunks', async () => {
  const page = fakePage({ routes: { Bookmarks: { data: {} } } });
  const miss = await page.evaluate(x.pageScript({ op: 'Bookmarks', variables: {} }));
  is(miss, { error: 'unknown-operation', op: 'Bookmarks' });
  is(page.loaded, [], 'without a hint nothing is loaded');
  const r = await page.evaluate(
    x.pageScript({ op: 'Bookmarks', variables: {}, chunks: 'bundle\\.Bookmarks' })
  );
  is(r.status, 200);
  is(page.loaded, [7000], 'only the matching chunk');
  is(page.calls[0].queryId, 'qBookmarks');
});

test('the request is JSON in the page, never code', async () => {
  const page = fakePage({ routes: { SearchTimeline: F.searchPage([]) } });
  const evil = '"}); globalThis.pwned = 1; ({"';
  await page.evaluate(x.pageScript({ op: 'SearchTimeline', variables: { rawQuery: evil } }));
  is(page.calls[0].variables.rawQuery, evil);
  ok(!globalThis.pwned);
});

test('inspect answers with the definition and sends nothing', async () => {
  const page = fakePage();
  const r = await page.evaluate(x.pageScript({ op: 'CreateTweet', variables: {}, inspect: true }));
  is(r.def.type, 'mutation');
  is(r.viewer, '1001');
  is(page.calls, []);
});

test('no app, no session or no ct0 are reported, not sent', async () => {
  is(await fakePage({ app: false }).evaluate(x.pageScript({ op: 'UserByRestId' })), {
    error: 'not-app',
  });
  const noCookie = fakePage({ cookie: 'guest_id=1' });
  is(await noCookie.evaluate(x.pageScript({ op: 'UserByRestId' })), { error: 'signed-out' });
  const loggedOut = fakePage({ initialState: false });
  is(await loggedOut.evaluate(x.pageScript({ op: 'UserByRestId' })), { error: 'signed-out' });
  is(noCookie.calls, []);
});

test('without the transaction-id module the call still goes out', async () => {
  const page = fakePage({ txid: false, routes: { UserByRestId: F.userAnswer(F.ADA) } });
  const r = await page.evaluate(
    x.pageScript({ op: 'UserByRestId', variables: { userId: '1001' } })
  );
  is(r.status, 200);
  ok(!('x-client-transaction-id' in page.calls[0].headers));
});

test('a failed fetch, a rate limit and an HTML answer come back as data', async () => {
  const net = fakePage({ routes: { UserByRestId: new TypeError('Failed to fetch') } });
  is(await net.evaluate(x.pageScript({ op: 'UserByRestId' })), {
    error: 'network',
    message: 'Failed to fetch',
    write: false,
  });
  const limited = fakePage({
    routes: {
      UserByRestId: {
        status: 429,
        text: 'Rate limit exceeded',
        headers: { 'x-rate-limit-reset': '1796206757', 'x-rate-limit-remaining': '0' },
      },
    },
  });
  const r = await limited.evaluate(x.pageScript({ op: 'UserByRestId' }));
  is(
    [r.status, r.body, r.text, r.rate.reset, r.rate.remaining],
    [429, null, 'Rate limit exceeded', '1796206757', '0']
  );
  const html = fakePage({
    routes: { UserByRestId: { text: '<!DOCTYPE html><html>login</html>' } },
  });
  is(
    x.failure(await html.evaluate(x.pageScript({ op: 'UserByRestId' })), 'UserByRestId').kind,
    'signed-out'
  );
});

test('a failed fetch of a mutation says it was a write (#828)', async () => {
  const net = fakePage({ routes: { CreateRetweet: new TypeError('Failed to fetch') } });
  const r = await net.evaluate(x.pageScript({ op: 'CreateRetweet', variables: { tweet_id: '1' } }));
  is([r.error, r.write], ['network', true]);
  is(x.failure(r, 'CreateRetweet'), { kind: 'network', message: 'Failed to fetch', write: true });
  is(net.calls.length, 1);
});
