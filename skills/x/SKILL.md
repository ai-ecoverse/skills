---
name: x
description: >-
  X (formerly Twitter) from the logged-in x.com browser tab, no API key. Read the home
  timeline (For you or Following), search posts and accounts with X search operators,
  read a post with its thread and replies, look up profiles, an account's posts,
  followers and following, who liked or reposted a post, your notifications, mentions,
  likes and bookmarks. Post, reply, quote or repost, and delete your own posts (all
  previewed until --confirm); like and bookmark. Use when the user asks what people say on X or
  Twitter, wants to check their timeline, mentions or notifications, find tweets about a
  topic, read a thread, look someone up on X, or post, reply to or like a tweet. Triggers
  on X, Twitter, tweet, post on X, x.com, twitter.com, timeline, thread, replies,
  mentions, @handle, followers, retweet, repost, like, bookmark, X search. Runs in SLICC
  and on a host under jsh over Chrome DevTools (CDP).
allowed-tools: bash
---

# X (Twitter)

`x` calls the GraphQL API that X's own web client calls, from inside a logged-in
x.com tab. No developer account or API key: the tab's session does the work, so `x`
sees what the user sees on x.com, under the same rate limits. Query ids and feature
flags change with every X release, so `x` reads them from the tab each time instead of
keeping a copy (see [references/endpoints.md](references/endpoints.md)).

## Quick start

```bash
x whoami                                  # the account logged in to the tab
x home --limit 10                         # For you; --following for Following, newest first
x search 'slicc lang:en' --latest         # X search syntax: from: to: since: until: min_faves: "phrase" -word
x search 'Ada Lovelace' --people          # accounts
x tweet https://x.com/trieloff/status/2127360439365283948
x thread 2127360439365283948              # earlier posts, the post, then replies (indented)
x user @trieloff                          # bio, counts, whether you follow each other
x tweets @trieloff --replies --limit 5    # or --media
x notifications                           # likes, reposts, follows…; --mentions or `x mentions`
x bookmarks; x likes                      # yours
x followers @trieloff; x following @trieloff
x likers 2127360439365283948; x reposters 2127360439365283948
```

Every post prints `id:…` and its URL, every account `id:…`, so the next call can take
them. Commands take a post as an id or any x.com / twitter.com status URL, and an
account as `@handle`, `handle`, a profile URL, or `id:<number>`.

## Commands

| Command | Output |
| --- | --- |
| `whoami` | The logged-in account (never a fixed id: read from the tab's session) |
| `home [--following]` | Home timeline: For you, or Following in time order. Ads are dropped |
| `search <query> [--latest\|--people\|--media]` | Top posts (default), latest posts, accounts, or posts with media |
| `tweet <id\|url>` | One post: author, text with links expanded, media URLs (best MP4 for video), quote, counts |
| `thread <id\|url>` | The conversation: ancestors, the post, replies; a reply to a reply is indented |
| `user <account>` | Profile: bio, location, site, join date, counts, follows you / you follow |
| `tweets <account> [--replies\|--media]` | An account's posts, the pinned one marked |
| `likes` | Posts you liked (X shows likes to their owner only) |
| `bookmarks` | Your bookmarks |
| `notifications [--mentions]`, `mentions` | Notifications or mentions. `x` doesn't send the request that marks them read |
| `followers <account>`, `following <account>` | Accounts |
| `likers <post>`, `reposters <post>` | Accounts that liked or reposted a post (X shows likers of your own posts) |
| `post <text> [--reply-to <post>] [--quote <post>] [--confirm]` | Publish. `<text>` `-` reads stdin |
| `reply <post> <text> [--confirm]` | Same as `post --reply-to` |
| `delete <post> [--confirm]` | Delete one of your own posts |
| `repost <post> [--confirm]` | Repost a post to your followers |
| `like`, `unlike`, `unrepost`, `bookmark`, `unbookmark` `<post>` | One action each, at once |
| `api <Operation> [<variables-json>] [--inspect] [--chunks <regex>] [--confirm]` | Any GraphQL operation of the web client, raw answer |

Flags: `--limit N` (default 20, at most 200), `--cursor C` (continue a listing),
`--json` (parsed, flat objects plus the next `cursor`), `--raw` (X's GraphQL answers
as they came, one per page). Flags may come before or after the words.

## Posting safely

`post`, `reply`, `repost` and `delete` do nothing without `--confirm`. Without it they
look up the post being replied to, quoted, reposted or deleted and print what would happen. Show that
to the user and only re-run with `--confirm` once they agree to the exact text.
`delete` refuses posts that aren't the logged-in account's. With `--json`, the
preview has `"posted": false` (or `"reposted": false`, `"deleted": false`).

A text over 280 weighted characters goes out as a long post, which X allows for
Premium accounts only. `x` counts the way X does: a link 23, CJK 2, an emoji 2 (a
joined family, a skin tone, a flag or a keycap is one emoji), most else 1. Media upload, DMs, follow/unfollow,
polls and scheduling are not supported. X's errors are printed as they come
(`Status is a duplicate. (code 187)`, `…looks like it might be automated (code 226)`),
and the command exits 1.

`like` and `bookmark` run at once; `unlike`, `unrepost` and `unbookmark` undo a like,
repost or bookmark at once.

A write is sent once. If the request fails inside the tab, X may have received it
anyway, so `x` doesn't retry it: it says the outcome is unknown. Check your profile
on x.com before running it again. Reads are retried once.

## Listings and cursors

A listing pages through X's timeline until it has `--limit` items, then prints
`more: the same command with --cursor='…'`. A cursor that ends in `#N` means "that page
again, skipping the N items already shown", so a run that stops in the middle of a page
loses nothing. *For you* is re-ranked between calls, so its cursors are approximate;
every other listing continues exactly.

## `api`

```bash
x api UserByScreenName '{"screen_name":"trieloff"}'
x api TweetDetail --inspect                     # query id, operation type, feature names
x api Favoriters '{"tweetId":"…","count":20}' --chunks TweetActivity
```

Operations of pages the tab hasn't opened yet live in lazily loaded webpack chunks;
`--chunks <regex>` loads the chunks whose names match, as navigating there would.
The built-in commands know theirs. A mutation (`operationType: mutation`) is refused
without `--confirm`.

## Requires

- An x.com tab, logged in. Any page of the web app works (`https://x.com/home`).
- In SLICC, the browser connected.
- On a host: [jsh](https://github.com/ai-ecoverse/slicc-jsh), and Chrome with a
  DevTools port. `x` finds SLICC's Chrome, a Chrome started with
  `--remote-debugging-port=0` under a SLICC profile, or `127.0.0.1:9222`, or takes
  `SLICC_CDP_URL`.

```bash
npm install -g ./skills/x          # x on PATH (installs @ai-ecoverse/sliccy-browser with it)
# SLICC 7: cd /opt/user && pnpm add <this package>
x whoami
```

## When it fails

| Message | Do this |
| --- | --- |
| `no x.com tab found` | Open https://x.com/home and log in |
| `not logged in` | Log in to X in that tab |
| `X answered 404 to <Op>; reload the x.com tab` | X shipped a new web release; reload the tab so it has the new query ids |
| `rate limit for <Op> is used up; it resets at HH:MM` | Wait. The limits are the web client's, per operation |
| `the <Op> request failed inside the tab …, so X may or may not have carried it out` | Look at your profile on x.com; re-run only if the write isn't there |
| `cannot find Chrome DevTools` | Start Chrome with `--remote-debugging-port=9222` or set `SLICC_CDP_URL` |
