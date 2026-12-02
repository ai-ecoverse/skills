// cli.test.js — the shipped x.jsh, argv in, output and GraphQL requests out,
// against a fake x.com tab.
import test, { is, ok } from 'tst';
import * as F from './fixtures.js';
import { run } from './harness.js';

const ops = (r) => r.calls.map((c) => c.op);

test('--help prints usage, exits 0 and touches no tab', async () => {
  for (const args of [['--help'], [], ['help'], ['post', 'hi', '-h']]) {
    const r = await run(args);
    is(r.code, 0, args.join(' '));
    ok(r.stdout.includes('x — X (Twitter) from your logged-in browser session'), args.join(' '));
    is(r.evals, [], `${args.join(' ')}: no browser`);
  }
});

test('without an x.com tab it says to open one', async () => {
  const r = await run(['whoami'], { tab: { targetId: 'T', url: 'https://example.com/' } });
  is(r.code, 1);
  ok(r.stderr.includes('no x.com tab found') && r.stderr.includes('https://x.com/home'), r.stderr);
});

test('whoami looks up the account logged in to the tab, not a fixed id', async () => {
  const r = await run(['whoami', '--json'], {
    page: { viewer: '3003' },
    routes: { UserByRestId: (v) => F.userAnswer(v.userId === '3003' ? F.GRACE : F.ADA) },
  });
  is(r.code, 0, r.stderr);
  is(JSON.parse(r.stdout).handle, 'grace');
  is(r.calls[0].variables.userId, '3003');
});

test('search pages with X’s cursor until --limit, and hands back a cursor', async () => {
  const pages = {
    undefined: F.searchPage([
      ...F.POSTS.slice(0, 3).map((t) => F.entryTweet(t)),
      F.cursor('Bottom', 'P2'),
    ]),
    P2: F.searchPage([
      ...F.POSTS.slice(3, 5).map((t) => F.entryTweet(t)),
      F.cursor('Bottom', 'P3'),
    ]),
    P3: F.searchPage([F.cursor('Top', 'T3')]),
  };
  const routes = { SearchTimeline: (v) => pages[v.cursor] };
  const r = await run(['search', '--latest', 'engines', 'from:babbage', '--limit', '4', '--json'], {
    routes,
  });
  is(r.code, 0, r.stderr);
  const d = JSON.parse(r.stdout);
  is(
    d.items.map((t) => t.id),
    ['5000', '5001', '5002', '5003']
  );
  is(d.cursor, 'P2#1', 'stopped inside page P2 after one post');
  is(r.calls[0].variables, {
    rawQuery: 'engines from:babbage',
    count: 20,
    querySource: 'typed_query',
    product: 'Latest',
  });
  const more = await run(['search', 'engines', '--limit', '4', '--json', `--cursor=${d.cursor}`], {
    routes,
  });
  const rest = JSON.parse(more.stdout);
  is(
    rest.items.map((t) => t.id),
    ['5004'],
    'the cursor goes on where it stopped'
  );
  is(rest.cursor, null, 'and the end of the results has none');
  is(more.calls[0].variables.product, 'Top');
});

test('search --people lists accounts', async () => {
  const routes = { SearchTimeline: F.searchPage([F.entryUser(F.GRACE), F.entryTweet(F.POSTS[0])]) };
  const r = await run(['search', 'grace', '--people'], { routes });
  is(r.code, 0, r.stderr);
  ok(r.stdout.includes('Grace Hopper @grace') && r.stdout.includes('id:3003'), r.stdout);
  ok(!r.stdout.includes('post number'), 'posts are not accounts');
  is(r.calls[0].variables.product, 'People');
});

test('tweet takes a URL and prints the post with its id and link', async () => {
  const routes = { TweetResultByRestId: F.tweetAnswer(F.tweet('11', F.ADA, 'hello world')) };
  const r = await run(['tweet', 'https://x.com/ada/status/11?s=20'], { routes });
  is(r.code, 0, r.stderr);
  is(r.calls[0].variables.tweetId, '11');
  ok(
    r.stdout.includes('hello world') &&
      r.stdout.includes('id:11') &&
      r.stdout.includes('https://x.com/ada/status/11')
  );
  const gone = await run(['tweet', '12'], { routes: { TweetResultByRestId: F.tweetAnswer(null) } });
  is(gone.code, 1);
  ok(gone.stderr.includes('post 12 not found'), gone.stderr);
});

test('thread prints the post, then replies indented by their place in the chain', async () => {
  const focal = F.tweet('40', F.ADA, 'the focal post');
  const reply = F.tweet('41', F.CHARLES, 'first reply', {
    legacy: { in_reply_to_status_id_str: '40', in_reply_to_screen_name: 'ada' },
  });
  const nested = F.tweet('42', F.ADA, 'nested reply', {
    legacy: { in_reply_to_status_id_str: '41', in_reply_to_screen_name: 'babbage' },
  });
  const routes = {
    TweetDetail: {
      data: {
        threaded_conversation_with_injections_v2: {
          instructions: [F.addEntries([F.entryTweet(focal), F.conversation('c', [reply, nested])])],
        },
      },
    },
  };
  const r = await run(['thread', '40'], { routes });
  is(r.code, 0, r.stderr);
  const lines = r.stdout.split('\n');
  const i = lines.findIndex((l) => l.includes('replies'));
  ok(lines.findIndex((l) => l.includes('the focal post')) < i, 'the post comes before the replies');
  ok(
    lines.some((l) => l === '  first reply'),
    r.stdout
  );
  ok(
    lines.some((l) => l === '    nested reply'),
    'a reply to a reply is indented'
  );
  is(r.calls[0].variables.focalTweetId, '40');
});

test('tweets resolves the handle to an id first', async () => {
  const routes = {
    UserByScreenName: F.userAnswer(F.CHARLES),
    UserTweetsAndReplies: { status: 404, text: '' },
    UserTweets: {
      data: {
        user: {
          result: {
            timeline: { timeline: { instructions: [F.addEntries([F.entryTweet(F.POSTS[1])])] } },
          },
        },
      },
    },
  };
  const r = await run(['tweets', '@babbage', '--json'], { routes });
  is(r.code, 0, r.stderr);
  is(ops(r), ['UserByScreenName', 'UserTweets']);
  is(r.calls[0].variables.screen_name, 'babbage');
  is(r.calls[1].variables.userId, '2002');
  is(JSON.parse(r.stdout).items[0].id, '5001');
});

test('bookmarks loads the Bookmarks chunk the tab has not opened', async () => {
  const r = await run(['bookmarks', '--json'], {
    routes: {
      Bookmarks: {
        data: {
          bookmark_timeline_v2: {
            timeline: { instructions: [F.addEntries([F.entryTweet(F.POSTS[2])])] },
          },
        },
      },
    },
  });
  is(r.code, 0, r.stderr);
  is(r.loaded, [7000]);
  is(
    JSON.parse(r.stdout).items.map((t) => t.id),
    ['5002']
  );
});

test('post previews without --confirm and sends nothing', async () => {
  const r = await run(['post', 'hello', 'world']);
  is(r.code, 0, r.stderr);
  ok(
    r.stdout.includes('Would post') &&
      r.stdout.includes('│ hello world') &&
      r.stdout.includes('--confirm'),
    r.stdout
  );
  is(ops(r), []);
});

test('36 joined family emoji preview as 72 of 280 and post with CreateTweet (#823)', async () => {
  const text = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}'.repeat(36);
  const preview = await run(['post', text, '--json']);
  is(preview.code, 0, preview.stderr);
  const p = JSON.parse(preview.stdout);
  is([p.posted, p.length, p.operation], [false, 72, 'CreateTweet']);
  const routes = {
    CreateTweet: {
      data: { create_tweet: { tweet_results: { result: F.tweet('97', F.ADA, text) } } },
    },
  };
  const r = await run(['post', text, '--confirm'], { routes });
  is(r.code, 0, r.stderr);
  is(ops(r), ['CreateTweet']);
});

test('a post of 281 weighted characters, half of them CJK, goes out as CreateNoteTweet', async () => {
  const text = `${'\u65E5'.repeat(140)}a`;
  const preview = await run(['post', text, '--json']);
  is(preview.code, 0, preview.stderr);
  const p = JSON.parse(preview.stdout);
  is([p.length, p.operation], [281, 'CreateNoteTweet']);
});

test('post --confirm sends CreateTweet with the reply and prints the new id', async () => {
  const routes = {
    TweetResultByRestId: F.tweetAnswer(F.tweet('11', F.CHARLES, 'question?')),
    CreateTweet: {
      data: { create_tweet: { tweet_results: { result: F.tweet('99', F.ADA, 'answer') } } },
    },
  };
  const r = await run(['reply', 'https://x.com/babbage/status/11', 'answer', '--confirm'], {
    routes,
  });
  is(r.code, 0, r.stderr);
  is(ops(r), ['TweetResultByRestId', 'CreateTweet']);
  const v = r.calls[1].variables;
  is([v.tweet_text, v.reply.in_reply_to_tweet_id], ['answer', '11']);
  ok(r.stdout.includes('posted') && r.stdout.includes('id:99'), r.stdout);
});

test('a long post goes out as CreateNoteTweet; stdin is the text with -', async () => {
  const long = 'word '.repeat(70).trim();
  const routes = {
    CreateNoteTweet: {
      data: { notetweet_create: { tweet_results: { result: F.tweet('98', F.ADA, long) } } },
    },
  };
  const r = await run(['post', '-', '--confirm', '--json'], { routes, stdin: `${long}\n` });
  is(r.code, 0, r.stderr);
  is(ops(r), ['CreateNoteTweet']);
  is(r.calls[0].variables.tweet_text, long);
  is(JSON.parse(r.stdout).tweet.id, '98');
});

test('post fails loudly when X refuses it', async () => {
  const routes = {
    CreateTweet: { errors: [{ message: 'Status is a duplicate.', code: 187 }], data: {} },
  };
  const r = await run(['post', 'again', '--confirm'], { routes });
  is(r.code, 1);
  ok(r.stderr.includes('X refused CreateTweet: Status is a duplicate. (code 187)'), r.stderr);
});

test('post refuses a --reply-to without a post', async () => {
  const r = await run(['post', 'hi', '--reply-to']);
  is(r.code, 1);
  ok(r.stderr.includes('--reply-to needs a post id'), r.stderr);
  is(ops(r), []);
});

test('delete refuses someone else’s post, previews your own, deletes with --confirm', async () => {
  const theirs = await run(['delete', '20', '--confirm'], {
    routes: { TweetResultByRestId: F.tweetAnswer(F.tweet('20', F.CHARLES, 'not yours')) },
  });
  is(theirs.code, 1);
  ok(theirs.stderr.includes('not you'), theirs.stderr);
  ok(!ops(theirs).includes('DeleteTweet'));
  const routes = {
    TweetResultByRestId: F.tweetAnswer(F.tweet('21', F.ADA, 'mine')),
    DeleteTweet: { data: { delete_tweet: { tweet_results: {} } } },
  };
  const preview = await run(['delete', '21'], { routes });
  is(preview.code, 0);
  ok(preview.stdout.includes('Would delete') && !ops(preview).includes('DeleteTweet'));
  const done = await run(['delete', '21', '--confirm'], { routes });
  is(done.code, 0, done.stderr);
  is(done.calls.at(-1).variables, { tweet_id: '21', dark_request: false });
});

test('like and bookmark send their mutation', async () => {
  const r = await run(['like', '11'], {
    routes: { FavoriteTweet: { data: { favorite_tweet: 'Done' } } },
  });
  is(r.code, 0, r.stderr);
  is(
    [r.calls[0].op, r.calls[0].method, r.calls[0].variables],
    ['FavoriteTweet', 'POST', { tweet_id: '11' }]
  );
  const b = await run(['bookmark', 'https://x.com/a/status/12'], {
    routes: { CreateBookmark: { data: { tweet_bookmark_put: 'Done' } } },
  });
  is(b.calls[0].variables, { tweet_id: '12' });
});

test('api sends a query, and refuses a mutation without --confirm', async () => {
  const q = await run(['api', 'UserByRestId', '{"userId":"1001"}'], {
    routes: { UserByRestId: F.userAnswer(F.ADA) },
  });
  is(q.code, 0, q.stderr);
  is(JSON.parse(q.stdout).data.user.result.rest_id, '1001');
  const m = await run(['api', 'CreateTweet', '{"tweet_text":"x"}']);
  is(m.code, 1);
  ok(m.stderr.includes('is a mutation'), m.stderr);
  is(ops(m), [], 'nothing sent');
  const bad = await run(['api', 'UserByRestId', '{nope']);
  is(bad.code, 1);
  ok(bad.stderr.includes('variables must be JSON'));
});

test('failures say what to do', async () => {
  const cases = [
    [{ page: { cookie: 'guest_id=1' } }, 'log in to X at https://x.com'],
    [{ routes: { UserByScreenName: { status: 404, text: '' } } }, 'reload the x.com tab'],
    [
      {
        routes: {
          UserByScreenName: {
            status: 429,
            text: '',
            headers: { 'x-rate-limit-reset': '1796206757' },
          },
        },
      },
      'rate limit for UserByScreenName',
    ],
    [{ routes: { UserByScreenName: { data: { user: {} } } } }, 'no X account @ada'],
    [{ page: { app: false } }, "not X's web app"],
  ];
  for (const [opts, says] of cases) {
    const r = await run(['user', 'ada'], opts);
    is(r.code, 1, says);
    ok(r.stderr.includes(says), `${says}: ${r.stderr}`);
  }
  const bad = await run(['user', 'not a handle']);
  is(bad.code, 1);
  is(bad.evals, [], 'a bad handle is refused before the tab is touched');
});

test('a network blip in the tab is retried once', async () => {
  let n = 0;
  const routes = {
    UserByScreenName: () => (n++ === 0 ? new TypeError('Failed to fetch') : F.userAnswer(F.ADA)),
  };
  const r = await run(['user', 'ada', '--json'], { routes });
  is(r.code, 0, r.stderr);
  is(JSON.parse(r.stdout).handle, 'ada');
});

test('a write whose request fails in the tab is sent once, with the outcome unknown (#828)', async () => {
  const long = 'word '.repeat(70).trim();
  const cases = [
    ['CreateTweet', ['post', 'hello', '--confirm']],
    ['CreateNoteTweet', ['post', long, '--confirm']],
    ['CreateTweet', ['reply', '11', 'answer', '--confirm']],
    ['CreateTweet', ['post', 'look', '--quote', '11', '--confirm']],
    ['DeleteTweet', ['delete', '21', '--confirm']],
    ['CreateRetweet', ['repost', '11', '--confirm']],
    ['DeleteRetweet', ['unrepost', '11']],
    ['FavoriteTweet', ['like', '11']],
    ['UnfavoriteTweet', ['unlike', '11']],
    ['CreateBookmark', ['bookmark', '11']],
    ['DeleteBookmark', ['unbookmark', '11']],
    ['CreateTweet', ['api', 'CreateTweet', '{"tweet_text":"x"}', '--confirm']],
  ];
  for (const [op, args] of cases) {
    let n = 0;
    const routes = {
      TweetResultByRestId: (v) =>
        F.tweetAnswer(F.tweet(v.tweetId, v.tweetId === '21' ? F.ADA : F.CHARLES, 'a post')),
      [op]: () =>
        n++ === 0
          ? new TypeError('Failed to fetch')
          : { data: { create_tweet: { tweet_results: { result: F.tweet('99', F.ADA, 'x') } } } },
    };
    const r = await run(args, { routes });
    const what = args.join(' ');
    is(r.code, 1, what);
    is(
      ops(r).filter((o) => o === op),
      [op],
      `${what}: sent once`
    );
    ok(
      r.stderr.includes(`the ${op} request failed inside the tab (Failed to fetch)`) &&
        r.stderr.includes('may or may not have carried it out') &&
        r.stderr.includes('check your profile'),
      `${what}: ${r.stderr}`
    );
  }
});

test('repost previews without --confirm and reposts with it (#828)', async () => {
  const routes = {
    TweetResultByRestId: F.tweetAnswer(F.tweet('11', F.CHARLES, 'worth sharing')),
    CreateRetweet: { data: { create_retweet: { retweet_results: { result: { rest_id: '77' } } } } },
  };
  const preview = await run(['repost', 'https://x.com/babbage/status/11'], { routes });
  is(preview.code, 0, preview.stderr);
  ok(
    preview.stdout.includes('Would repost') &&
      preview.stdout.includes('worth sharing') &&
      preview.stdout.includes('Nothing reposted yet') &&
      preview.stdout.includes('--confirm'),
    preview.stdout
  );
  is(ops(preview), ['TweetResultByRestId']);
  const json = await run(['repost', '11', '--json'], { routes });
  is(json.code, 0, json.stderr);
  const p = JSON.parse(json.stdout);
  is([p.reposted, p.tweet.id, p.tweet.author.handle], [false, '11', 'babbage']);
  is(ops(json), ['TweetResultByRestId']);
  const done = await run(['repost', '11', '--confirm'], { routes });
  is(done.code, 0, done.stderr);
  is(ops(done), ['TweetResultByRestId', 'CreateRetweet']);
  is(done.calls[1].variables, { tweet_id: '11', dark_request: false });
  ok(done.stdout.includes('reposted') && done.stdout.includes('id:11'), done.stdout);
  const undo = await run(['unrepost', '11'], {
    routes: { DeleteRetweet: { data: { unretweet: { source_tweet_results: {} } } } },
  });
  is(undo.code, 0, undo.stderr);
  is(ops(undo), ['DeleteRetweet']);
  const help = await run(['--help']);
  ok(help.stdout.includes('x repost <id|url> [--confirm]'), help.stdout);
});
