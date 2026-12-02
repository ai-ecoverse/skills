// x.test.js — the pure functions of lib/x.js against captured shapes.
import { createRequire } from 'node:module';
import test, { is, ok } from 'tst';
import * as F from './fixtures.js';

const require = createRequire(import.meta.url);
const x = require('../scripts/lib/x.js');

test('parseOperation reads query id, type, features and field toggles', () => {
  const src =
    'e.exports={queryId:"vLHjqbDv7TPFMBkIIO1nOA",operationName:"SearchTimeline",operationType:"query",metadata:{featureSwitches:["a_enabled","b_enabled"],fieldToggles:["withPayments"]}}';
  is(x.parseOperation(src, 'SearchTimeline'), {
    queryId: 'vLHjqbDv7TPFMBkIIO1nOA',
    type: 'query',
    features: ['a_enabled', 'b_enabled'],
    fieldToggles: ['withPayments'],
  });
  const m =
    '{queryId:"l4hk8u-R",operationName:"CreateTweet",operationType:"mutation",metadata:{featureSwitches:[],fieldToggles:[]}}';
  is(x.parseOperation(m, 'CreateTweet').type, 'mutation');
  is(x.parseOperation(m, 'CreateTweet').features, []);
});

test('parseOperation takes the query id of its own operation, not a neighbour', () => {
  const two =
    '{queryId:"AAA",operationName:"First",operationType:"query",metadata:{featureSwitches:["f1"],fieldToggles:[]}},{queryId:"BBB",operationName:"Second",operationType:"query",metadata:{featureSwitches:["f2"],fieldToggles:[]}}';
  is(x.parseOperation(two, 'Second').queryId, 'BBB');
  is(x.parseOperation(two, 'First').features, ['f1'], 'stops at the next definition');
  is(x.parseOperation('{operationName:"Lone"}', 'Lone'), null);
  is(x.parseOperation('{queryId:"bad id!",operationName:"X"}', 'X'), null);
  is(x.parseOperation('{queryId:"Q",operationName:"Other"}', 'X'), null);
});

test('parseArgs keeps boolean flags from eating the next word', () => {
  const B = new Set(['latest', 'confirm', 'json']);
  is(x.parseArgs(['search', '--latest', 'rust', 'lang'], B), {
    positional: ['search', 'rust', 'lang'],
    flags: { latest: true },
  });
  is(x.parseArgs(['home', '--limit', '5', '--cursor=a=b#3'], B).flags, {
    limit: '5',
    cursor: 'a=b#3',
  });
  is(x.parseArgs(['post', '--confirm', 'hello', '--reply-to'], B), {
    positional: ['post', 'hello'],
    flags: { confirm: true, 'reply-to': true },
  });
  is(x.parseArgs(['post', '--', '--not-a-flag', '-x'], B).positional, [
    'post',
    '--not-a-flag',
    '-x',
  ]);
  is(x.parseArgs(['-h'], B).flags, { h: true });
});

test('tweetId takes ids and post URLs only', () => {
  is(x.tweetId('2127360439365283948'), '2127360439365283948');
  is(x.tweetId('https://x.com/trieloff/status/2127360439365283948'), '2127360439365283948');
  is(x.tweetId('https://twitter.com/a/status/123/photo/1'), '123');
  is(x.tweetId('https://mobile.twitter.com/i/web/status/456?s=20'), '456');
  is(x.tweetId('https://x.com.evil.example/a/status/1'), null);
  is(x.tweetId('https://x.com/a/statusbar/1'), null);
  is(x.tweetId('12; rm -rf /'), null);
  is(x.tweetId(''), null);
});

test('userRef takes handles, profile URLs and id:N', () => {
  is(x.userRef('@ada'), { handle: 'ada' });
  is(x.userRef('ada_99'), { handle: 'ada_99' });
  is(x.userRef('https://x.com/ada/with_replies'), { handle: 'ada' });
  is(x.userRef('id:1001'), { id: '1001' });
  is(x.userRef('1001'), { handle: '1001' }, 'a handle may be all digits');
  is(x.userRef('much_too_long_handle'), null);
  is(x.userRef('a b'), null);
  is(x.userRef('"ada"'), null);
});

test('userOf reads the new schema and falls back to legacy', () => {
  const u = x.userOf(F.ADA);
  is(
    [u.id, u.handle, u.name, u.verified, u.followers, u.following, u.posts],
    ['1001', 'ada', 'Ada Lovelace', true, 1234, 56, 789]
  );
  is(u.url, 'https://x.com/ada');
  is(u.created_at, '2025-06-06T12:12:22.000Z');
  const old = x.userOf({
    rest_id: '7',
    legacy: {
      screen_name: 'old',
      name: 'Old &amp; Gold',
      description: 'a &lt;b&gt;',
      followers_count: 5,
      friends_count: 6,
      statuses_count: 7,
      entities: { url: { urls: [{ expanded_url: 'https://example.com' }] } },
    },
  });
  is(
    [old.handle, old.bio, old.followers, old.following, old.posts, old.website],
    ['old', 'a <b>', 5, 6, 7, 'https://example.com']
  );
  is(x.userOf({ __typename: 'UserUnavailable', reason: 'Suspended' }).unavailable, 'Suspended');
  is(x.userOf(null), null);
});

test('tweetOf flattens a post: text, author, counts, url', () => {
  const t = x.tweetOf(F.tweet('11', F.ADA, 'hello &amp; welcome'));
  is(t.id, '11');
  is(t.url, 'https://x.com/ada/status/11');
  is(t.text, 'hello & welcome');
  is(t.author, { id: '1001', handle: 'ada', name: 'Ada Lovelace', verified: true });
  is(t.counts, { replies: 1, reposts: 2, likes: 3, quotes: 0, bookmarks: 0, views: 4321 });
  is(t.created_at, '2026-11-30T17:05:42.000Z');
});

test('tweetOf expands links, drops the media link and leading reply mentions', () => {
  const text = '@babbage see https://t.co/aaa https://t.co/med';
  const t = x.tweetOf(
    F.tweet('12', F.ADA, text, {
      legacy: {
        display_text_range: [9, 29],
        in_reply_to_status_id_str: '99',
        in_reply_to_user_id_str: '2002',
        entities: {
          urls: [{ url: 'https://t.co/aaa', expanded_url: 'https://example.com/a' }],
          user_mentions: [{ id_str: '2002', screen_name: 'babbage' }],
          media: [{ url: 'https://t.co/med' }],
        },
        extended_entities: {
          media: [
            {
              type: 'video',
              media_url_https: 'https://pbs.twimg.com/v.jpg',
              ext_alt_text: 'a loom',
              video_info: {
                variants: [
                  { content_type: 'application/x-mpegURL', url: 'https://v/x.m3u8' },
                  { content_type: 'video/mp4', bitrate: 256000, url: 'https://v/low.mp4' },
                  { content_type: 'video/mp4', bitrate: 2176000, url: 'https://v/high.mp4' },
                ],
              },
            },
          ],
        },
      },
    })
  );
  is(t.text, 'see https://example.com/a');
  is(t.reply_to, { id: '99', handle: 'babbage' });
  is(t.media, [
    {
      type: 'video',
      url: 'https://pbs.twimg.com/v.jpg',
      alt: 'a loom',
      video: 'https://v/high.mp4',
    },
  ]);
});

test('tweetOf uses the long text of a long post', () => {
  const long = 'x'.repeat(400);
  const t = x.tweetOf(
    F.tweet('13', F.ADA, `${'x'.repeat(270)}… https://t.co/more`, {
      note_tweet: {
        note_tweet_results: {
          result: {
            text: `${long} https://t.co/n`,
            entity_set: { urls: [{ url: 'https://t.co/n', expanded_url: 'https://n.example' }] },
          },
        },
      },
    })
  );
  is(t.text, `${long} https://n.example`);
});

test('tweetOf: a repost carries the original, a quote drops its permalink', () => {
  const original = F.tweet('20', F.CHARLES, 'the engine');
  const rt = x.tweetOf(
    F.tweet('21', F.ADA, 'RT @babbage: the engine', {
      legacy: { retweeted_status_result: { result: original } },
    })
  );
  is(rt.text, '');
  is(rt.repost_of.id, '20');
  is(rt.repost_of.author.handle, 'babbage');

  const q = x.tweetOf(
    F.tweet('22', F.ADA, 'look at this https://t.co/q', {
      quoted_status_result: { result: original },
      legacy: {
        quoted_status_permalink: {
          url: 'https://t.co/q',
          expanded: 'https://x.com/babbage/status/20',
        },
        entities: {
          urls: [{ url: 'https://t.co/q', expanded_url: 'https://x.com/babbage/status/20' }],
        },
      },
    })
  );
  is(q.text, 'look at this');
  is(q.quote.id, '20');
});

test('tweetOf unwraps visibility results and reports tombstones', () => {
  const inner = F.tweet('30', F.ADA, 'limited');
  is(x.tweetOf({ __typename: 'TweetWithVisibilityResults', tweet: inner }).id, '30');
  is(
    x.tweetOf({
      __typename: 'TweetTombstone',
      tombstone: { text: { text: 'This Post is from a suspended account.' } },
    }),
    { id: null, unavailable: 'This Post is from a suspended account.' }
  );
  is(
    x.tweetOf({ __typename: 'TweetUnavailable', reason: 'NsfwLoggedOut' }).unavailable,
    'NsfwLoggedOut'
  );
});

test('parseTimeline keeps order, marks pins and reply depth, collects cursors', () => {
  const data = {
    user: {
      result: {
        timeline: {
          timeline: {
            instructions: [
              { type: 'TimelineClearCache' },
              { type: 'TimelinePinEntry', entry: F.entryTweet(F.POSTS[0]) },
              F.addEntries([
                F.entryTweet(F.POSTS[1]),
                F.conversation('c1', [F.POSTS[2], F.POSTS[3]]),
                {
                  entryId: 'who-to-follow-1',
                  content: {
                    items: [
                      {
                        item: {
                          itemContent: {
                            __typename: 'TimelineUser',
                            user_results: { result: F.GRACE },
                          },
                        },
                      },
                    ],
                  },
                },
                {
                  entryId: 'promoted-tweet-1',
                  content: {
                    itemContent: {
                      __typename: 'TimelineTweet',
                      tweet_results: { result: F.POSTS[4] },
                    },
                  },
                },
                {
                  entryId: 'tweet-ad',
                  content: {
                    itemContent: {
                      __typename: 'TimelineTweet',
                      promotedMetadata: {},
                      tweet_results: { result: F.POSTS[4] },
                    },
                  },
                },
                F.cursor('Top', 'TOP'),
                F.cursor('Bottom', 'BOTTOM'),
              ]),
            ],
          },
        },
      },
    },
  };
  const t = x.parseTimeline(data);
  is(
    t.items.map((i) => [i.id, i.pinned || false, i.depth ?? null]),
    [
      ['5000', true, null],
      ['5001', false, null],
      ['5002', false, 0],
      ['5003', false, 1],
    ]
  );
  is(t.cursors, { Top: 'TOP', Bottom: 'BOTTOM' });
});

test('parseTimeline reads users and notifications', () => {
  const users = x.parseTimeline({ t: { instructions: [F.addEntries([F.entryUser(F.GRACE)])] } });
  is(
    users.items.map((u) => [u.kind, u.handle]),
    [['user', 'grace']]
  );
  const notif = x.parseTimeline({
    viewer_v2: {
      instructions: [
        F.addEntries([
          {
            entryId: 'notification-1',
            content: {
              itemContent: {
                __typename: 'TimelineNotification',
                id: 'N1',
                notification_icon: 'heart_icon',
                rich_message: { text: 'Grace Hopper liked your post' },
                notification_url: { url: 'https://x.com/ada/status/11' },
                timestamp_ms: '2026-12-02T09:40:48.217Z',
                template: {
                  from_users: [{ user_results: { result: F.GRACE } }],
                  target_objects: [{ tweet_results: { result: F.tweet('11', F.ADA, 'hello') } }],
                },
              },
            },
          },
        ]),
      ],
    },
  });
  const n = notif.items[0];
  is(
    [n.kind, n.icon, n.message, n.at],
    ['notification', 'heart', 'Grace Hopper liked your post', '2026-12-02T09:40:48.217Z']
  );
  is(n.users, [{ id: '3003', handle: 'grace', name: 'Grace Hopper' }]);
  is(n.posts[0].id, '11');
});

test('failure tells apart signed out, stale ids, rate limits and errors', () => {
  is(x.failure({ error: 'signed-out' }, 'Op'), { kind: 'signed-out' });
  is(x.failure({ error: 'unknown-operation' }, 'Op'), { kind: 'unknown-operation', op: 'Op' });
  is(x.failure({ status: 429, ok: false, body: null, rate: { reset: '1796206757' } }, 'Op'), {
    kind: 'rate-limited',
    reset: 1796206757,
  });
  is(x.failure({ status: 404, ok: false, body: null, text: '' }, 'Op'), {
    kind: 'stale',
    op: 'Op',
  });
  is(
    x.failure({ status: 200, ok: true, body: null, text: '<!DOCTYPE html><html>' }, 'Op').kind,
    'signed-out'
  );
  is(
    x.failure(
      { status: 403, ok: false, body: { errors: [{ message: 'Forbidden', code: 353 }] } },
      'Op'
    ),
    {
      kind: 'http',
      status: 403,
      errors: ['Forbidden (code 353)'],
    }
  );
  is(x.failure({ status: 200, ok: true, body: { errors: [{ message: 'Bad' }] } }, 'Op'), {
    kind: 'graphql',
    errors: ['Bad'],
  });
  is(
    x.failure(
      { status: 200, ok: true, body: { data: { a: 1 }, errors: [{ message: 'partial' }] } },
      'Op'
    ),
    null
  );
  is(x.failure({ def: { queryId: 'Q' }, viewer: '1' }, 'Op'), null, 'an inspect answer');
});

test('weightedLength counts like X: links 23, CJK and emoji 2', () => {
  is(x.weightedLength('hello'), 5);
  is(x.weightedLength('see https://example.com/a/very/long/path'), 4 + 23);
  is(x.weightedLength('日本'), 4);
  is(x.weightedLength('👍'), 2);
  is(x.weightedLength('❤️'), 2, 'an emoji with its variation selector counts once');
  is(x.weightedLength('café'), 4);
  ok(x.weightedLength('a'.repeat(281)) > 280);
});

const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}';

test('weightedLength counts a ZWJ sequence as one emoji of weight 2', () => {
  is(x.weightedLength(FAMILY), 2);
  is(x.weightedLength(FAMILY.repeat(36)), 72);
  is(x.weightedLength('\u{1F3F3}\uFE0F\u200D\u{1F308}'), 2, 'rainbow flag');
  is(x.weightedLength('\u{1F469}\u{1F3FD}\u200D\u{1F4BB}'), 2, 'technologist with a skin tone');
  is(x.weightedLength('\u{1F9D1}\u200D\u{1F9D1}\u200D\u{1F9D2}'), 2, 'family of Emoji 15.1');
  is(x.weightedLength('\u{1F600}\u200D\u{1F600}'), 5, 'a join that is no emoji counts each part');
});

test('weightedLength counts skin-tone modifiers, flags and keycaps as one emoji', () => {
  is(x.weightedLength('\u{1F44D}\u{1F3FD}'), 2);
  is(x.weightedLength('\u{1F44D}\u{1F3FF} ok'), 5);
  is(x.weightedLength('\u{1F1FA}\u{1F1F8}'), 2);
  is(x.weightedLength('\u{1F1EF}\u{1F1F5}\u{1F1E9}\u{1F1EA}'), 4);
  is(x.weightedLength('\u{1F1FA}'), 2, 'a lone regional indicator');
  is(x.weightedLength('\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}'), 2);
  is(x.weightedLength('1\uFE0F\u20E3'), 2);
  is(x.weightedLength('1\u20E3'), 2);
  is(x.weightedLength('#\uFE0F\u20E3*\uFE0F\u20E3'), 4);
  is(x.weightedLength('\u00A9'), 1);
  is(x.weightedLength('\u00A9\uFE0F'), 2);
  is(x.weightedLength('\u2764'), 2);
  is(x.weightedLength('\uFE0F'), 2, 'a stray variation selector');
});

test('weightedLength handles mixed text and links the way twitter-text does', () => {
  is(
    x.weightedLength(
      `Hi \u{1F44B} from \u6771\u4EAC https://t.co/xyz and \u{1F1EB}\u{1F1F7} 1\uFE0F\u20E3 \u{1F468}\u{1F3FE}\u200D\u{1F680}!`
    ),
    53
  );
  is(x.weightedLength(`${FAMILY}\u{1F44D}\u{1F3FD}\u{1F1FA}\u{1F1F8}1\uFE0F\u20E3`), 8);
  is(x.weightedLength(`${'x'.repeat(250)} ${FAMILY.repeat(14)}`), 279);
  is(x.weightedLength('cafe\u0301'), 4, 'NFC first');
  is(x.weightedLength('a\u200Db'), 3);
  is(x.weightedLength('example.com'), 23, 'a domain without a protocol is a link');
  is(x.weightedLength('index.md'), 23);
  is(x.weightedLength('foo.js'), 6, 'no such TLD');
  is(x.weightedLength('see https://x.com.'), 28, 'a trailing dot is not part of the link');
  is(x.weightedLength('(https://x.com/a)'), 25);
  is(x.weightedLength('(see wikipedia.org/wiki/Foo_(bar))'), 29);
  is(x.weightedLength('https://localhost/x'), 19, 'no TLD, no link');
  is(x.weightedLength('@x.com $x.com'), 13);
  is(
    x.weightedLength(
      'go to www.github.com/ai-ecoverse/skills, then https://x.com/i/status/1?ref=a#top'
    ),
    59
  );
  is(x.weightedLength('https://t.co/abcdef/more'), 28);
  is(x.weightedLength(`https://t.co/${'a'.repeat(41)}`), 54);
  is(x.weightedLength('http://\u4F8B\u3048.\u30C6\u30B9\u30C8/path'), 23);
  is(x.weightedLength('HTTPS://EXAMPLE.COM/X'), 23);
});

test('createVariables builds CreateTweet variables, with reply and quote', () => {
  const v = x.createVariables('hi', { replyTo: '11', quoteUrl: 'https://x.com/a/status/2' });
  is(v.tweet_text, 'hi');
  is(v.reply, { in_reply_to_tweet_id: '11', exclude_reply_user_ids: [] });
  is(v.attachment_url, 'https://x.com/a/status/2');
  is(v.media, { media_entities: [], possibly_sensitive: false });
  ok(!('reply' in x.createVariables('plain')));
});

test('createdTweet reads CreateTweet and CreateNoteTweet answers', () => {
  const t = F.tweet('77', F.ADA, 'new');
  is(x.createdTweet({ data: { create_tweet: { tweet_results: { result: t } } } }).id, '77');
  is(x.createdTweet({ data: { notetweet_create: { tweet_results: { result: t } } } }).id, '77');
  is(x.createdTweet({ data: { create_tweet: { tweet_results: {} } } }), null);
  is(x.createdTweet({ errors: [{ message: 'dup' }] }), null);
});

test('cursors: a stop inside a page re-reads it and skips what was shown', () => {
  is(x.splitCursor('DAABCgAB=='), { cursor: 'DAABCgAB==', skip: 0 });
  is(x.splitCursor('DAAB#7'), { cursor: 'DAAB', skip: 7 });
  is(x.splitCursor('#3'), { cursor: null, skip: 3 });
  is(x.splitCursor(undefined), { cursor: null, skip: 0 });
  is(x.joinCursor(null, 3), '#3');
  is(x.joinCursor('C', 0), 'C');
  is(x.splitCursor(x.joinCursor('C', 4)), { cursor: 'C', skip: 4 });
});

test('compact and ago format counts and times', () => {
  is(
    [x.compact(999), x.compact(1234), x.compact(56789), x.compact(1200000), x.compact(null)],
    ['999', '1.2K', '57K', '1.2M', '']
  );
  const now = Date.parse('2026-12-02T12:00:00Z');
  is(
    [
      '2026-12-02T11:59:30Z',
      '2026-12-02T11:15:00Z',
      '2026-12-02T09:00:00Z',
      '2026-11-29T12:00:00Z',
      '2026-10-01T00:00:00Z',
    ].map((t) => x.ago(t, now)),
    ['30s', '45m', '3h', '3d', '2026-10-01']
  );
  is(x.clamp('500', 1, 200, 20), 200);
  is(x.clamp('nope', 1, 200, 20), 20);
});
