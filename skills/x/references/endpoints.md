# X's web GraphQL API, as `x` uses it

Captured live 2026-12-02 against web client `main.b886f4ed06b9dde1a.js`.

## Requests

Every call is `https://x.com/i/api/graphql/<queryId>/<OperationName>`, sent from the
x.com tab with `credentials: 'include'`:

| Header | Value |
| --- | --- |
| `authorization` | `Bearer AAAA…` — the web app's public client token. The same string is in every browser's `main.js`; the session authenticates, not this |
| `x-csrf-token` | the `ct0` cookie (readable from `document.cookie`) |
| `x-twitter-auth-type` | `OAuth2Session` |
| `x-twitter-active-user` | `yes` |
| `x-twitter-client-language` | `session.language` from `__INITIAL_STATE__` |
| `x-client-transaction-id` | generated per request by X's own code (below) |

- **Queries** are `GET` with `variables`, `features` and `fieldToggles` as JSON in the
  query string (every query `x` uses answers `GET`).
- **Mutations** are `POST` with `{ variables, features, fieldToggles, queryId }`.
- `features` must hold every name in the operation's `featureSwitches`, or the answer is
  400 "The following features cannot be null". Values come from
  `__INITIAL_STATE__.featureSwitch` (`user.config` over `defaultConfig`; only booleans).
  `fieldToggles` are sent as `false`.

## Query ids and feature lists

They change with each web release, so they are read from the tab, never stored:

1. Get webpack's `require` by pushing a chunk:
   `webpackChunk_twitter_responsive_web.push([[Symbol()], {}, (r) => (wr = r)])`.
2. Scan the module factories `wr.m` (their source) for
   `{queryId:"…",operationName:"Op",operationType:"query|mutation",metadata:{featureSwitches:[…],fieldToggles:[…]}}`.
   `main.js` defines about 105 operations; pages the tab has opened add more.
3. Not found: the operation lives in a lazy chunk. `String(wr.u)` (the chunk-filename
   function) holds the map `{<id>:"<chunk name>",…}`; `wr.e(id)` loads one. The names
   `x` loads:

   | Operation | Chunks matching |
   | --- | --- |
   | `HomeTimeline`, `HomeLatestTimeline` | `bundle\.HomeTimeline` |
   | `Bookmarks` | `bundle\.Bookmarks` |
   | `NotificationsTimeline` | `bundle\.Notifications` |
   | `Favoriters`, `Retweeters` | `TweetActivity` |

Verified in a fresh tab on `/settings/account`: `Favoriters` is missing until its chunk
loads, then answers 200.

## x-client-transaction-id

Without it some operations answer **404 with an empty body** (`SearchTimeline` does;
`UserByScreenName` doesn't care). The web client computes it in a module whose source
contains `"x-client-transaction-id"]=await`; one of its exports is
`async (host, path, method) => id` (its source mentions `jf.x.com`). `x` finds that
export and calls it with `location.origin`, the request path and the method. If it
isn't found, the request goes without the header.

A 404 with an empty body otherwise means the query id is stale: the tab runs an old
release. Reloading the tab fixes it.

## Operations

| Command | Operation | Variables (besides `count`, `cursor`) | Answer |
| --- | --- | --- | --- |
| `whoami`, `user id:N` | `UserByRestId` | `userId`, `withSafetyModeUserFields` | `data.user.result` |
| `user @h` | `UserByScreenName` | `screen_name`, `withGrokTranslatedBio: false` | `data.user.result` |
| `home` | `HomeTimeline` / `HomeLatestTimeline` | `includePromotedContent`, `latestControlAvailable`, `requestContext: 'launch'`, `withCommunity` | `data.home.home_timeline_urt` |
| `search` | `SearchTimeline` | `rawQuery`, `querySource: 'typed_query'`, `product: Top\|Latest\|People\|Media` | `data.search_by_raw_query.search_timeline.timeline` |
| `tweet` | `TweetResultByRestId` | `tweetId`, `withCommunity`, `includePromotedContent`, `withVoice` | `data.tweetResult.result` |
| `thread` | `TweetDetail` | `focalTweetId`, `rankingMode: 'Relevance'`, `with_rux_injections`, `withBirdwatchNotes`, … | `data.threaded_conversation_with_injections_v2` |
| `tweets` | `UserTweets` / `UserTweetsAndReplies` / `UserMedia` | `userId` | `data.user.result.timeline.timeline` |
| `likes` | `Likes` | `userId` (the viewer) | same |
| `bookmarks` | `Bookmarks` | `includePromotedContent` | `data.bookmark_timeline_v2.timeline` |
| `notifications` | `NotificationsTimeline` | `timeline_type: All\|Mentions\|Verified` | `data.viewer_v2.user_results.result.notification_timeline.timeline` |
| `followers` / `following` | `Followers` / `Following` | `userId` | `data.user.result.timeline.timeline` |
| `likers` / `reposters` | `Favoriters` / `Retweeters` | `tweetId` | `data.favoriters_timeline.timeline` |
| `post` | `CreateTweet` (≤ 280) / `CreateNoteTweet` | `tweet_text`, `media`, `reply.in_reply_to_tweet_id`, `attachment_url` (quote) | `data.create_tweet.tweet_results.result` / `data.notetweet_create…` |
| `delete` | `DeleteTweet` | `tweet_id`, `dark_request: false` | `data.delete_tweet` |
| `like`/`unlike` | `FavoriteTweet`/`UnfavoriteTweet` | `tweet_id` | `data.favorite_tweet: "Done"` |
| `repost`/`unrepost` | `CreateRetweet`/`DeleteRetweet` | `tweet_id` / `source_tweet_id`, `dark_request` | |
| `bookmark`/`unbookmark` | `CreateBookmark`/`DeleteBookmark` | `tweet_id` | `data.tweet_bookmark_put: "Done"` |

`unbookmark` of a post that isn't bookmarked also answers `Done`.

## Timelines

All listings are URT timelines: an `instructions` array somewhere under `data`.

- `TimelineAddEntries.entries[]`: `entryId` and `content`.
  - `TimelineTimelineItem` → `content.itemContent` of `__typename` `TimelineTweet`
    (`tweet_results.result`), `TimelineUser` (`user_results.result`) or
    `TimelineNotification`.
  - `TimelineTimelineModule` → `content.items[].item.itemContent`. In `TweetDetail`,
    `conversationthread-…` modules are reply chains: item *n* answers item *n−1*.
  - `TimelineTimelineCursor` → `cursorType` (`Top`, `Bottom`, `ShowMoreThreads`) and
    `value`. The next page is the same request with `variables.cursor` = the `Bottom`
    value. The last page has no `Bottom` cursor, or no new entries.
- `TimelinePinEntry.entry`: the pinned post of a profile.
- Skipped: `promotedMetadata` on an item (ads), and entries `who-to-follow-…`,
  `tweetdetailrelatedtweets-…` ("Discover more"), `toptabsrpusermodule-…`.

### Posts

`__typename: Tweet` (or `TweetWithVisibilityResults` wrapping `.tweet`;
`TweetTombstone`/`TweetUnavailable` for gone ones): `rest_id`, `legacy.full_text`
(HTML-escaped; `display_text_range` cuts the leading reply @mentions and the media
link), `legacy.entities.urls[]` (t.co → `expanded_url`), `legacy.extended_entities.media[]`
(`type`, `media_url_https`, `video_info.variants[]`), counts in `legacy`
(`reply_count`, `retweet_count`, `favorite_count`, `quote_count`, `bookmark_count`) and
`views.count` (a string). Reposts have `legacy.retweeted_status_result.result`, quotes
`quoted_status_result.result` and their permalink as the last link of the text
(`legacy.quoted_status_permalink`). Long posts: `note_tweet.note_tweet_results.result.text`
with `entity_set.urls`. The author is `core.user_results.result`.

### Accounts

The 2025+ schema moved most of `legacy`: `core.{name, screen_name, created_at}`,
`profile_bio.description`, `location.location`, `website.url` (t.co),
`relationship_counts.{followers, following}`, `tweet_counts.tweets`,
`relationship_perspectives.{following, followed_by}`, `is_blue_verified`,
`privacy.protected`, `avatar.image_url`. `x` falls back to the `legacy` fields.

### Notifications

`TimelineNotification`: `notification_icon` (`heart_icon`, `retweet_icon`,
`person_icon`, `bell_icon`, `birdwatch_icon`, …), `rich_message.text` (the sentence X
shows), `notification_url.url`, `timestamp_ms` (an ISO string),
`template.from_users[].user_results`, `template.target_objects[].tweet_results`. The
`Mentions` timeline holds `TimelineTweet` items instead. The web client marks
notifications read with a separate request, which `x` doesn't send.

## Errors

- GraphQL errors come as `errors[]` with `message` and `code`, often with HTTP 200, and
  sometimes beside partial `data` (ignored for reads, fatal for mutations).
  Known codes: 187 duplicate status, 186 too long, 226 looks automated, 139 already liked.
- 429 is the per-operation rate limit; `x-rate-limit-reset` is the epoch second it resets.
- An HTML answer, 401, or a missing `ct0` cookie: the session is gone.
- `TypeError: Failed to fetch` happens now and then inside the tab; `x` retries once.
