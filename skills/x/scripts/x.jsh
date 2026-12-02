#!/usr/bin/env jsh
// x.jsh — X (Twitter) from your logged-in browser session.
// Calls the GraphQL API X's own web client uses, from inside an x.com tab, so
// the session's cookies authenticate and nothing secret reaches this process.
// Query ids and feature switches are read from the tab (see lib/x.js), never
// hard-coded. Write commands (post, reply, repost, delete) preview until --confirm.

const browser = require('sliccy:browser');
const cli = require('sliccy:cli');
const color = require('sliccy:color');
const fs = require('fs');
const x = require('./lib/x.js');

const PREFIX = 'x';

const HELP = `
x — X (Twitter) from your logged-in browser session

READ
  x whoami                         The account logged in to the x.com tab
  x home [--following]             Home timeline (For you; --following: Following, newest first)
  x search <query>                 Posts matching a query (X search syntax: from:, to:,
                                   since:, until:, lang:, min_faves:, "phrases", -word)
         [--latest|--people|--media]  Latest posts, accounts, or posts with media (default: Top)
  x tweet <id|url>                 One post with its counts, media and quote
  x thread <id|url>                The conversation: earlier posts, the post, replies
  x user <@handle|id:N>            A profile: bio, counts, whether you follow each other
  x tweets <@handle> [--replies|--media]  An account's posts (with replies, or media only)
  x likes                          Posts you liked
  x bookmarks                      Your bookmarks
  x notifications [--mentions]     Your notifications (or only mentions)
  x followers <@handle>            Accounts following an account
  x following <@handle>            Accounts an account follows
  x likers <id|url>                Accounts that liked a post
  x reposters <id|url>             Accounts that reposted a post

WRITE
  x post <text> [--reply-to <id|url>] [--quote <id|url>] [--confirm]
                                   Publish a post. Without --confirm: preview only.
                                   <text> may be - to read it from stdin
  x reply <id|url> <text> [--confirm]   Same as post --reply-to
  x delete <id|url> [--confirm]    Delete one of your posts. Without --confirm: preview only
  x repost <id|url> [--confirm]    Repost a post to your followers. Without --confirm: preview only
  x like|unlike <id|url>           Like or unlike a post
  x unrepost <id|url>              Undo a repost
  x bookmark|unbookmark <id|url>   Add or remove a bookmark (private)

RAW
  x api <Operation> [<variables-json>] [--inspect] [--chunks <regex>] [--confirm]
                                   Call any GraphQL operation of X's web client and print
                                   the raw answer. --inspect shows its query id and
                                   features instead. A mutation needs --confirm

FLAGS
  --limit N      How many items to list (default 20, at most 200; pages as needed)
  --cursor C     Continue a listing where the previous one stopped (printed at its end)
  --json         Parsed, flat JSON (posts, users, notifications, and the next cursor)
  --raw          X's GraphQL answers as they came (one per page)

REQUIRES
  An x.com tab, logged in, in your browser. On a host: Chrome with a DevTools port,
  found automatically (or set SLICC_CDP_URL).
`.trim();

const BOOLEANS = new Set([
  'help',
  'json',
  'raw',
  'confirm',
  'following',
  'latest',
  'people',
  'media',
  'replies',
  'mentions',
  'inspect',
]);
const parsed = x.parseArgs(process.argv.slice(2), BOOLEANS);
const flags = parsed.flags;
const subcommand = parsed.positional[0] || '';
const args = parsed.positional.slice(1);
const LIMIT = x.clamp(flags.limit, 1, 200, 20);
const MAX_PAGES = 20;
const NOW = Date.now();

// On a host, sliccy-browser finds Chrome itself when SLICC_CDP_URL is unset.
// When it can't, its error spans several lines and says "Pass --cdp", which
// this CLI has no flag for; turn that into one line.
function cdpFailureHint(err) {
  const message = String((err && err.message) || err || '');
  const cdp =
    /^(no debugger is connected|CDP connection (failed|timed out)|unsupported CDP URL|json\/version)/;
  if (!cdp.test(message) && !message.includes('does not launch Chrome')) return null;
  const lines = message
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const env = (process.env && process.env.SLICC_CDP_URL) || '';
  if (env.trim()) {
    return `cannot reach Chrome DevTools at SLICC_CDP_URL=${env.trim()} (${lines[0]}); check that Chrome is listening there, or unset SLICC_CDP_URL to find it automatically`;
  }
  const tried = lines
    .filter((l) => l.startsWith('- ') && l !== '- SLICC_CDP_URL: not set')
    .map((l) => l.slice(2));
  return `cannot find Chrome DevTools (tried ${tried.length ? tried.join('; ') : lines[0]}); start Chrome with --remote-debugging-port=9222, or set SLICC_CDP_URL=http://127.0.0.1:<port>`;
}

const die = (msg) => cli.die(msg, { prefix: PREFIX });
const LOG_IN = 'log in to X at https://x.com in your browser, then retry';

// ── session ───────────────────────────────────────────────────────────
let _tab = null;
async function tab() {
  if (_tab) return _tab;
  _tab = await browser.findTab({ urlMatch: x.TAB_URL });
  if (!_tab) die('no x.com tab found — open https://x.com/home in your browser and log in, then retry');
  return _tab;
}

let viewerId = null;

function explain(f, op) {
  switch (f.kind) {
    case 'not-app':
      return `the tab at ${_tab && _tab.url} is not X's web app; open https://x.com/home and log in, then retry`;
    case 'signed-out':
      return `not logged in — ${LOG_IN}`;
    case 'unknown-operation':
      return `X's web app in that tab has no ${op} operation; reload the x.com tab and retry`;
    case 'network':
      if (f.write) {
        return `the ${op} request failed inside the tab (${f.message}), so X may or may not have carried it out; check your profile at https://x.com before retrying`;
      }
      return `the request to X failed inside the tab (${f.message}); check the connection and retry`;
    case 'rate-limited': {
      const at = f.reset ? new Date(f.reset * 1000).toTimeString().slice(0, 5) : null;
      return `X's rate limit for ${op} is used up${at ? `; it resets at ${at}` : ''}; wait, then retry`;
    }
    case 'stale':
      return `X answered 404 to ${op}; reload the x.com tab (each X release brings new query ids) and retry`;
    case 'http':
      return `X answered HTTP ${f.status} to ${op}${f.errors.length ? `: ${f.errors.join('; ')}` : ''}${f.status === 403 ? ` — if this keeps happening, ${LOG_IN}` : ''}`;
    default:
      return `X said: ${f.errors.join('; ')}`;
  }
}

// One GraphQL operation, run in the tab. Dies with an actionable message on
// every failure; a mutation also dies on any GraphQL error.
async function call(op, variables, { chunks, method, inspect, mutation } = {}) {
  const t = await tab();
  let res = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    res = await browser.evalAsync(t, x.pageScript({ op, variables, chunks, method, inspect }));
    if (typeof res === 'string') {
      try {
        res = JSON.parse(res);
      } catch (_) {
        res = null;
      }
    }
    if (!res || res.error !== 'network' || mutation || res.write) break;
  }
  if (!res || typeof res !== 'object') die(`no answer from the x.com tab for ${op}; reload it and retry`);
  const f = x.failure(res, op);
  if (f && f.kind === 'network' && mutation) f.write = true;
  if (f && f.kind === 'graphql' && mutation) die(`X refused ${op}: ${f.errors.join('; ')}`);
  if (f) die(explain(f, op));
  if (res.viewer) viewerId = res.viewer;
  if (mutation) {
    const errors = x.errorsOf(res.body);
    if (errors.length) die(`X refused ${op}: ${errors.join('; ')}`);
  }
  return res;
}

async function viewer() {
  if (!viewerId) await call('UserByRestId', {}, { inspect: true });
  return viewerId;
}

const CHUNKS = {
  HomeTimeline: 'bundle\\.HomeTimeline',
  HomeLatestTimeline: 'bundle\\.HomeTimeline',
  Bookmarks: 'bundle\\.Bookmarks',
  NotificationsTimeline: 'bundle\\.Notifications',
  Favoriters: 'TweetActivity',
  Retweeters: 'TweetActivity',
};

// Page through a timeline until `limit` items of the wanted kinds. A listing
// that stops inside a page hands back a cursor that re-reads that page and
// skips what was shown, so nothing falls between two calls.
async function timeline(op, vars, kinds) {
  const items = [];
  const raws = [];
  const seen = new Set();
  let { cursor, skip } = x.splitCursor(flags.cursor);
  let next = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const v = { ...vars };
    if (cursor) v.cursor = cursor;
    const res = await call(op, v, { chunks: CHUNKS[op] });
    raws.push(res.body);
    const t = x.parseTimeline(res.body && res.body.data);
    const wanted = [];
    for (const it of t.items) {
      if (!kinds.includes(it.kind)) continue;
      const key = `${it.kind}:${it.id}:${it.depth ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      wanted.push(it);
    }
    const fresh = wanted.slice(skip);
    const room = LIMIT - items.length;
    items.push(...fresh.slice(0, room));
    if (fresh.length > room) {
      next = x.joinCursor(cursor, skip + room);
      break;
    }
    skip = 0;
    const bottom = t.cursors.Bottom || null;
    if (!bottom || bottom === cursor || !fresh.length) break;
    if (items.length >= LIMIT) {
      next = bottom;
      break;
    }
    cursor = bottom;
  }
  return { items, cursor: next, raws };
}

async function userBy(ref) {
  const res = ref.id
    ? await call('UserByRestId', { userId: ref.id, withSafetyModeUserFields: true })
    : await call('UserByScreenName', { screen_name: ref.handle, withGrokTranslatedBio: false });
  const u = x.userOf(res.body && res.body.data && res.body.data.user && res.body.data.user.result);
  if (!u || !u.id) die(`no X account ${ref.id ? `with id ${ref.id}` : `@${ref.handle}`}`);
  if (u.unavailable) die(`@${ref.handle || ref.id} is unavailable: ${u.unavailable}`);
  return { user: u, raw: res.body };
}

function needUser(word, usage) {
  if (!word) die(`usage: ${usage}`);
  const ref = x.userRef(word);
  if (!ref) die(`"${word}" is not an X handle (@name, 1–15 letters, digits or _) or id:<number>`);
  return ref;
}

function needTweet(word, usage) {
  if (!word) die(`usage: ${usage}`);
  const id = x.tweetId(word);
  if (!id) die(`"${word}" is not a post id or an x.com/…/status/<id> URL`);
  return id;
}

async function tweetById(id) {
  const res = await call('TweetResultByRestId', {
    tweetId: id,
    withCommunity: false,
    includePromotedContent: false,
    withVoice: false,
  });
  const r = res.body && res.body.data && res.body.data.tweetResult && res.body.data.tweetResult.result;
  const t = x.tweetOf(r);
  if (!t) die(`post ${id} not found (deleted, or not visible to you)`);
  if (t.unavailable) die(`post ${id} is unavailable: ${t.unavailable}`);
  return { tweet: t, raw: res.body };
}

// ── output ────────────────────────────────────────────────────────────
const id = (v) => color.dim(`id:${v}`);
const at = (u) => (u && u.handle ? `@${u.handle}` : '?');
const indentLines = (text, pad) =>
  String(text)
    .split('\n')
    .map((l) => `${pad}${l}`)
    .join('\n');

function counts(t) {
  const c = t.counts || {};
  const parts = [
    `↩ ${x.compact(c.replies ?? 0)}`,
    `⟲ ${x.compact(c.reposts ?? 0)}`,
    `♥ ${x.compact(c.likes ?? 0)}`,
  ];
  if (c.views !== null && c.views !== undefined) parts.push(`👁 ${x.compact(c.views)}`);
  return parts.join('  ');
}

function printTweet(t, depth = 0) {
  const pad = `  ${'  '.repeat(Math.min(depth, 4))}`;
  if (t.unavailable) {
    console.log(`${pad}${color.dim(`[${t.unavailable}]`)}`);
    return;
  }
  const shown = t.repost_of || t;
  if (t.repost_of) console.log(`${pad}${color.dim(`⟲ ${at(t.author)} reposted`)}`);
  if (shown.unavailable) {
    console.log(`${pad}${color.dim(`[${shown.unavailable}]`)}`);
    return;
  }
  const a = shown.author || {};
  const meta = `${at(a)} · ${x.ago(shown.created_at, NOW)}`;
  console.log(
    `${pad}${color.cyan(color.bold(a.name || at(a)))} ${color.dim(meta)}${t.pinned ? color.yellow('  pinned') : ''}  ${id(shown.id)}`
  );
  if (shown.reply_to) {
    console.log(`${pad}${color.dim(`↳ replying to ${shown.reply_to.handle ? `@${shown.reply_to.handle}` : `id:${shown.reply_to.id}`}`)}`);
  }
  if (shown.text) console.log(indentLines(shown.text, pad));
  for (const m of shown.media || []) console.log(`${pad}${color.dim(`[${m.type}] ${m.video || m.url}`)}`);
  if (shown.quote) {
    const q = shown.quote;
    const bar = color.dim('│ ');
    if (q.unavailable) console.log(`${pad}${bar}${color.dim(`[${q.unavailable}]`)}`);
    else {
      console.log(`${pad}${bar}${color.bold(q.author ? q.author.name || '' : '')} ${color.dim(`${at(q.author)}  id:${q.id}`)}`);
      console.log(indentLines(q.text, `${pad}${bar}`));
    }
  }
  console.log(`${pad}${color.dim(`${counts(shown)}  ${shown.url}`)}`);
}

function printUserLine(u) {
  const tick = u.verified ? color.cyan(' ✓') : '';
  const followers = u.followers !== null ? color.dim(`  ${x.compact(u.followers)} followers`) : '';
  console.log(`  ${color.cyan(color.bold(u.name || at(u)))} ${color.dim(at(u))}${tick}  ${id(u.id)}${followers}`);
  const bio = (u.bio || '').split('\n')[0];
  if (bio) console.log(`    ${color.dim(bio.length > 100 ? `${bio.slice(0, 99)}…` : bio)}`);
}

function printUser(u) {
  console.log(`\n  ${color.cyan(color.bold(u.name || at(u)))} ${color.dim(at(u))}${u.verified ? color.cyan(' ✓') : ''}${u.protected ? color.yellow(' 🔒') : ''}  ${id(u.id)}`);
  if (u.bio) console.log(indentLines(u.bio, '  '));
  const where = [u.location, u.website, u.created_at ? `joined ${u.created_at.slice(0, 7)}` : '']
    .filter(Boolean)
    .join(' · ');
  if (where) console.log(`  ${color.dim(where)}`);
  const n = (v) => (v === null ? '?' : v.toLocaleString('en-US'));
  console.log(`  ${n(u.followers)} followers · ${n(u.following)} following · ${n(u.posts)} posts`);
  const rel = [u.follows_you ? 'follows you' : '', u.you_follow ? 'you follow' : '']
    .filter(Boolean)
    .join(' · ');
  if (rel) console.log(`  ${color.green(rel)}`);
  console.log(`  ${color.dim(u.url)}`);
}

const ICONS = {
  heart: '♥',
  retweet: '⟲',
  person: '👤',
  bell: '🔔',
  reply: '↩',
  birdwatch: '📝',
  communities: '👥',
};

function printNotification(n) {
  console.log(`  ${ICONS[n.icon] || '•'} ${color.dim(x.ago(n.at, NOW))}  ${n.message}`);
  for (const p of n.posts.slice(0, 1)) {
    const text = (p.text || '').replace(/\s+/g, ' ');
    console.log(`    ${color.dim(`"${text.length > 100 ? `${text.slice(0, 99)}…` : text}"  id:${p.id}`)}`);
  }
}

// --json / --raw / human, for a listing.
function list(result, render, empty) {
  if (flags.raw) return cli.out(result.raws);
  if (flags.json) return cli.out({ items: result.items, cursor: result.cursor });
  if (!result.items.length) {
    console.log(color.dim(`  ${empty}`));
    return;
  }
  for (const it of result.items) {
    console.log('');
    render(it);
  }
  if (result.cursor) {
    console.log(`\n  ${color.dim(`more: the same command with --cursor='${result.cursor}'`)}`);
  }
}

function needConfirm(what) {
  console.log(`\n  ${color.yellow(`Nothing ${what} yet.`)} Re-run with --confirm to do it.`);
}

// ── read commands ─────────────────────────────────────────────────────
async function cmdWhoami() {
  const { user, raw } = await userBy({ id: await viewer() });
  if (flags.raw) return cli.out(raw);
  if (flags.json) return cli.out(user);
  printUser(user);
}

async function cmdHome() {
  const op = flags.following ? 'HomeLatestTimeline' : 'HomeTimeline';
  const r = await timeline(
    op,
    {
      count: 20,
      includePromotedContent: false,
      latestControlAvailable: true,
      requestContext: 'launch',
      withCommunity: true,
    },
    ['tweet']
  );
  list(r, printTweet, 'Your timeline is empty.');
}

async function cmdSearch() {
  const q = args.join(' ').trim();
  if (!q) die('usage: x search <query> [--latest|--people|--media] [--limit N]');
  const product = flags.people ? 'People' : flags.media ? 'Media' : flags.latest ? 'Latest' : 'Top';
  const r = await timeline(
    'SearchTimeline',
    { rawQuery: q, count: 20, querySource: 'typed_query', product },
    [product === 'People' ? 'user' : 'tweet']
  );
  list(r, product === 'People' ? printUserLine : printTweet, `Nothing found for ${JSON.stringify(q)}.`);
}

async function cmdTweet() {
  const { tweet, raw } = await tweetById(needTweet(args[0], 'x tweet <id|url>'));
  if (flags.raw) return cli.out(raw);
  if (flags.json) return cli.out(tweet);
  console.log('');
  printTweet(tweet);
}

async function cmdThread() {
  const focal = needTweet(args[0], 'x thread <id|url>');
  const r = await timeline(
    'TweetDetail',
    {
      focalTweetId: focal,
      with_rux_injections: false,
      rankingMode: 'Relevance',
      includePromotedContent: false,
      withCommunity: true,
      withQuickPromoteEligibilityTweetFields: true,
      withBirdwatchNotes: true,
      withVoice: true,
    },
    ['tweet']
  );
  if (flags.raw) return cli.out(r.raws);
  if (flags.json) return cli.out({ focal, items: r.items, cursor: r.cursor });
  if (!r.items.length) die(`post ${focal} not found (deleted, or not visible to you)`);
  let replies = false;
  for (const t of r.items) {
    if (t.depth !== undefined && !replies) {
      replies = true;
      console.log(`\n  ${color.dim(`─── replies ${'─'.repeat(40)}`)}`);
    }
    console.log('');
    printTweet(t, t.depth || 0);
  }
  if (r.cursor) console.log(`\n  ${color.dim(`more replies: x thread ${focal} --cursor='${r.cursor}'`)}`);
}

async function cmdUser() {
  const { user, raw } = await userBy(needUser(args[0], 'x user <@handle|id:N>'));
  if (flags.raw) return cli.out(raw);
  if (flags.json) return cli.out(user);
  printUser(user);
}

async function cmdTweets() {
  const { user } = await userBy(needUser(args[0], 'x tweets <@handle> [--replies|--media]'));
  const op = flags.media ? 'UserMedia' : flags.replies ? 'UserTweetsAndReplies' : 'UserTweets';
  const r = await timeline(
    op,
    {
      userId: user.id,
      count: 20,
      includePromotedContent: false,
      withQuickPromoteEligibilityTweetFields: true,
      withVoice: true,
    },
    ['tweet']
  );
  list(r, printTweet, `@${user.handle} has no posts here.`);
}

async function cmdLikes() {
  const r = await timeline(
    'Likes',
    {
      userId: await viewer(),
      count: 20,
      includePromotedContent: false,
      withClientEventToken: false,
      withBirdwatchNotes: false,
      withVoice: true,
    },
    ['tweet']
  );
  list(r, printTweet, 'No liked posts.');
}

async function cmdBookmarks() {
  const r = await timeline('Bookmarks', { count: 20, includePromotedContent: false }, ['tweet']);
  list(r, printTweet, 'No bookmarks.');
}

async function cmdNotifications(mentions) {
  const r = await timeline(
    'NotificationsTimeline',
    { timeline_type: mentions ? 'Mentions' : 'All', count: 20 },
    ['notification', 'tweet']
  );
  list(r, (it) => (it.kind === 'tweet' ? printTweet(it) : printNotification(it)), 'No notifications.');
}

async function cmdFollows(op) {
  const { user } = await userBy(needUser(args[0], `x ${subcommand} <@handle>`));
  const r = await timeline(op, { userId: user.id, count: 20, includePromotedContent: false }, ['user']);
  list(r, printUserLine, 'Nobody here.');
}

async function cmdEngagers(op) {
  const tweet = needTweet(args[0], `x ${subcommand} <id|url>`);
  const r = await timeline(op, { tweetId: tweet, count: 20, includePromotedContent: false }, ['user']);
  list(r, printUserLine, 'Nobody yet (X shows likes of your own posts only).');
}

// ── write commands ────────────────────────────────────────────────────
function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch (_) {
    return '';
  }
}

async function cmdPost(textWords, replyWord) {
  let text = textWords.join(' ');
  if (text === '-') text = readStdin().replace(/\n+$/, '');
  if (!text.trim()) die('usage: x post <text> [--reply-to <id|url>] [--quote <id|url>] [--confirm]');
  const replyTo = replyWord ? needTweet(replyWord, 'x reply <id|url> <text>') : null;
  const quoteId = flags.quote ? needTweet(flags.quote, 'x post <text> --quote <id|url>') : null;
  const target = replyTo ? (await tweetById(replyTo)).tweet : null;
  const quoted = quoteId ? (await tweetById(quoteId)).tweet : null;
  const length = x.weightedLength(text);
  // Over 280 is a long post, which X takes from Premium accounts only.
  const op = length > 280 ? 'CreateNoteTweet' : 'CreateTweet';
  const preview = {
    posted: false,
    operation: op,
    text,
    length,
    reply_to: target && { id: target.id, handle: target.author && target.author.handle, text: target.text },
    quote: quoted && { id: quoted.id, url: quoted.url, handle: quoted.author && quoted.author.handle },
  };
  if (flags.confirm !== true) {
    if (flags.json) return cli.out(preview);
    console.log(`\n  ${color.bold('Would post')} ${color.dim(`(${length} of 280${op === 'CreateNoteTweet' ? ', long post: needs Premium' : ''})`)}`);
    if (target) console.log(`  ${color.dim(`↳ replying to @${preview.reply_to.handle}: ${target.text.replace(/\s+/g, ' ').slice(0, 80)}`)}`);
    console.log(indentLines(text, '  │ '));
    if (quoted) console.log(`  ${color.dim(`quoting ${quoted.url}`)}`);
    return needConfirm('posted');
  }
  const res = await call(op, x.createVariables(text, { replyTo, quoteUrl: quoted && quoted.url }), {
    mutation: true,
  });
  const t = x.createdTweet(res.body);
  if (!t) die(`X did not confirm the post${x.errorsOf(res.body).length ? `: ${x.errorsOf(res.body).join('; ')}` : ''}; check your profile before retrying`);
  if (flags.json) return cli.out({ ...preview, posted: true, tweet: t });
  console.log(`  ${color.green('✓')} posted  ${id(t.id)}  ${t.url}`);
}

async function cmdDelete() {
  const tid = needTweet(args[0], 'x delete <id|url> [--confirm]');
  const { tweet } = await tweetById(tid);
  const me = await viewer();
  if (!tweet.author || tweet.author.id !== me) die(`post ${tid} is by ${at(tweet.author)}, not you; you can delete only your own posts`);
  if (flags.confirm !== true) {
    if (flags.json) return cli.out({ deleted: false, tweet });
    console.log(`\n  ${color.bold('Would delete')}`);
    printTweet(tweet);
    return needConfirm('deleted');
  }
  await call('DeleteTweet', { tweet_id: tid, dark_request: false }, { mutation: true });
  if (flags.json) return cli.out({ deleted: true, id: tid });
  console.log(`  ${color.green('✓')} deleted  ${id(tid)}`);
}

const TOGGLES = {
  like: ['FavoriteTweet', (t) => ({ tweet_id: t }), 'liked'],
  unlike: ['UnfavoriteTweet', (t) => ({ tweet_id: t }), 'unliked'],
  repost: ['CreateRetweet', (t) => ({ tweet_id: t, dark_request: false }), 'reposted', 'repost'],
  unrepost: ['DeleteRetweet', (t) => ({ source_tweet_id: t, dark_request: false }), 'repost undone'],
  bookmark: ['CreateBookmark', (t) => ({ tweet_id: t }), 'bookmarked'],
  unbookmark: ['DeleteBookmark', (t) => ({ tweet_id: t }), 'bookmark removed'],
};

async function cmdToggle(name) {
  const [op, vars, done, gated] = TOGGLES[name];
  const tid = needTweet(args[0], `x ${name} <id|url>${gated ? ' [--confirm]' : ''}`);
  if (gated) {
    const { tweet } = await tweetById(tid);
    if (flags.confirm !== true) {
      if (flags.json) return cli.out({ [done]: false, tweet });
      console.log(`\n  ${color.bold(`Would ${gated}`)} ${color.dim('(to your followers)')}`);
      printTweet(tweet);
      return needConfirm(done);
    }
  }
  const res = await call(op, vars(tid), { mutation: true });
  if (flags.json) return cli.out({ ok: true, action: name, id: tid, data: res.body && res.body.data });
  console.log(`  ${color.green('✓')} ${done}  ${id(tid)}`);
}

async function cmdApi() {
  const op = args[0];
  if (!op || !/^[A-Za-z][A-Za-z0-9_]*$/.test(op)) die('usage: x api <Operation> [<variables-json>] [--inspect] [--chunks <regex>] [--confirm]');
  let variables = {};
  if (args[1]) {
    try {
      variables = JSON.parse(args.slice(1).join(' '));
    } catch (e) {
      die(`variables must be JSON: ${e.message}`);
    }
  }
  const chunks = typeof flags.chunks === 'string' ? flags.chunks : CHUNKS[op];
  const info = await call(op, variables, { chunks, inspect: true });
  if (flags.inspect) return cli.out({ operation: op, ...info.def });
  if (info.def.type === 'mutation' && flags.confirm !== true) {
    die(`${op} is a mutation (it changes your account); re-run with --confirm to send it`);
  }
  const res = await call(op, variables, { chunks });
  cli.out(res.body);
}

// ── main ──────────────────────────────────────────────────────────────
async function main() {
  if (flags.help || flags.h || !subcommand || subcommand === 'help') cli.help(HELP);
  try {
    switch (subcommand) {
      case 'whoami':
      case 'me':
        return await cmdWhoami();
      case 'home':
      case 'timeline':
        return await cmdHome();
      case 'search':
        return await cmdSearch();
      case 'tweet':
      case 'show':
        return await cmdTweet();
      case 'thread':
      case 'replies':
        return await cmdThread();
      case 'user':
      case 'profile':
        return await cmdUser();
      case 'tweets':
      case 'posts':
        return await cmdTweets();
      case 'likes':
        return await cmdLikes();
      case 'bookmarks':
        return await cmdBookmarks();
      case 'notifications':
        return await cmdNotifications(flags.mentions === true);
      case 'mentions':
        return await cmdNotifications(true);
      case 'followers':
        return await cmdFollows('Followers');
      case 'following':
        return await cmdFollows('Following');
      case 'likers':
        return await cmdEngagers('Favoriters');
      case 'reposters':
        return await cmdEngagers('Retweeters');
      case 'post':
        if (flags['reply-to'] !== undefined && typeof flags['reply-to'] !== 'string') {
          die('--reply-to needs a post id or URL');
        }
        return await cmdPost(args, flags['reply-to'] || null);
      case 'reply':
        if (!args[0]) die('usage: x reply <id|url> <text> [--confirm]');
        return await cmdPost(args.slice(1), args[0]);
      case 'delete':
        return await cmdDelete();
      case 'api':
        return await cmdApi();
      default:
        if (Object.hasOwn(TOGGLES, subcommand)) return await cmdToggle(subcommand);
        die(`unknown command: ${subcommand}\nRun 'x --help' for usage.`);
    }
  } catch (err) {
    if (err?.name === 'NodeExitError') throw err;
    die(cdpFailureHint(err) || (err && err.message ? err.message : String(err)));
  }
}
await main();
