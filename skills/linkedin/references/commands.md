# linkedin command reference

All commands are `linkedin <command> ...` (the package's `scripts/linkedin.jsh`).
Output is JSON on stdout, except for the three messaging reads noted below.

## Setup and auth

Settings go to `config.json` in `$XDG_STATE_HOME/linkedin` (else
`~/.local/state/linkedin`): the folder is 0700 and the file 0600. A `.config`
left in the skill folder by an older version is moved there on the first run,
without its old OAuth tokens (jerk holds the token now). The page commands
(`post`, `image`, `video`, `list`, `comments`, `comment`, `reactions`, `monday`,
`watch`, `watch-poll`) exit 1 until `setup` has stored a page; there is no default
company.

- `setup <companyId> [--name="<Page name>"]` — store the page to manage
  (company URN, id and name).
- `auth status` — `{ mode, oauth }`; `mode` is `session` (Voyager, the default) or
  `oauth`. `oauth.hasToken`, `tokenExpiry` and `scopes` come from
  `jerk linkedin get --json`; the token itself is never printed.
- `auth setup --client-id=<id> --client-secret=<secret>` — keep the developer
  app's client ID and secret in the private `config.json`.
- `auth login [--force]` — sign in with `jerk linkedin create` (jerk's built-in
  `linkedin` provider, which catches the OAuth redirect in the browser). jerk keeps
  the token; in SLICC 7 it goes into the vault. Exits 4 when jerk is not
  installed. Posting as an organization needs the `w_organization_social` scope on
  an approved developer app.

## Posting

### post \<text\> [--image=\<path\> [--alt="..."] | --video=\<path\>]

Publishes as the company page with visibility "Anyone". Hashtags and links go
inline in the text; LinkedIn shortens every URL it finds.

- `--image=<path>`: jpg, jpeg, png, gif or webp. `--alt` sets the alt text.
- `--video=<path>`: mp4 (H.264).
- Media flow: register the upload (`IMAGE_SHARING` or `VIDEO_SHARING`), PUT the
  bytes from the page context, then create the share with the asset URN. Only
  SINGLE-part uploads are supported; when LinkedIn answers with a MULTIPART plan
  (very large videos) the command stops with an error.
- `--image` and `--video` cannot be combined. One media item per post.
- Prints `{ success, shareUrn, url, activityUrn, activityId }`. For video, the
  activity URL can return "post not found" for about 30 seconds while LinkedIn
  processes the upload.

`image <path> "<text>" [--alt="..."]` and `video <path> "<text>"` are the same
operations with the media path first.

### list [--limit N]

Recent page posts, newest first, each with `activityUrn`, `text`, `likes`,
`comments`, `reposts`, `impressions`, `clicks`, `clickThroughRate`,
`engagementRate`, `publishedAt`, `publishedAtIso` and `url`.

Every post carries `isRepost`. For a reshare it is `true`, `repostHeader` holds the
attribution (for example "AI Ecoverse reposted this"), `originalAuthor` the original
author, and `text` is the ORIGINAL author's words. Filter out `isRepost: true`
when auditing what the page itself wrote (content log, cadence, voice analysis).

## Engagement

- `comments <activityId>` — comments on a post.
- `comment <activityId> <text>` — a new top-level comment on the post, as the page.
  It does not reply inside a specific comment's thread.
- `reactions <activityId>` — who reacted, and how.
- `profile <vanityName|memberUrn>` — name, headline, location, summary and current
  positions. A vanity-name lookup navigates the tab and is slower.

## Messaging

`inbox`, `messages` and `search-contacts` print colored, human-readable text by default.
Add `--json` for JSON, as the LAST argument: a bare flag followed by a word takes
that word as its value, so `messages --json <urn>` would swallow the URN.
`send` and `dm` always print JSON.

- `inbox [--unread] [--limit N] [--json]` — recent conversations.
- `messages <conversationUrn> [--limit N] [--json]` — messages in one conversation.
- `send <conversationUrn> <text>` — send into an existing conversation.
- `search-contacts <query> [--json]` — find messaging recipients.
- `dm <profileUrn> <text>` — message a person, finding or creating the conversation.

## Monitoring

- `watch [--interval="<cron>"] [--force]` — add the `linkedin-comment-poll` job
  (`linkedin watch-poll`, every 5 minutes by default) to your crontab and write
  `~/.slicc/webhooks/linkedin-comments.json`. `--interval` is five cron fields or
  an `@` schedule such as `@hourly`. `--force` replaces an existing watch.
- `watch-poll` — what the job runs: one check of the 10 latest posts. Each new
  comment goes to the cone with `agent send cone --lick=webhook --source
  linkedin-comments`, as `{ eventId, name: "new-comment", data }` (payload in
  SKILL.md). A post whose comments could not be fetched or delivered is checked
  again on the next run; the event ID drops repeats. Exits 1 when a fetch or
  delivery failed.
- `unwatch` — remove the crontab job, the webhook file and the watch state.
  `watches` — show the watch configuration and last check.
- `monday [--limit N] [--date Nd|Nw|Nh]` — JSON inbox items for the monday
  dispatcher: posts with new engagement and comments that need a response.

## Examples

```bash
linkedin setup 122314561 --name="AI Ecoverse"
linkedin post "$(cat drafts/post.md)"
linkedin post "Demo of the new speck skill" --video=clips/speck-demo.mp4
linkedin image media/hero.jpg "Meet gh-reaper" --alt="gh-reaper hero banner"
linkedin list --limit 5
linkedin comments 7463311119181312000
linkedin comment 7463311119181312000 "Thanks for the feedback!"
linkedin inbox --unread --json
linkedin dm "urn:li:fsd_profile:ACoAA..." "Hey, quick question..."
linkedin monday --limit 20 --date 3d
```
