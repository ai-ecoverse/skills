# Recipe: keeping the cone in the loop on a PR until it merges

## `gh pr watch`

`gh pr watch` turns a PR's GitHub events into webhook licks for the cone, pushed through
SLICC's ntfy gateway (`https://ntfy.sliccy.ai`). Nothing polls. It needs SLICC 7: its
`slicc` command (for the gateway hook), the `ntfy` package, and a GitHub token that may manage
the repository's webhooks (admin rights on the repo).

```bash
gh pr watch 151 -R owner/repo
# ✓ Watching PR #151 in owner/repo
# Hook:           pr-owner-repo-151 on https://ntfy.sliccy.ai (new, signed)
# GitHub hook:    650597302
# Events:         pull_request, pull_request_review, pull_request_review_comment,
#                 issue_comment, check_run, check_suite, status
# Filter:         this PR
# Licks:          cone, through ~/.slicc/webhooks/pr-owner-repo-151.json
# Subscriber:     ntfy sub --from-config, started (pid 412, log ~/.local/state/gh/ntfy.log)
# After reload:   @reboot ntfy sub --from-config in your crontab (added)
# Stop watching:  gh pr unwatch 151 owner/repo

gh pr watch 151 --filter "e => e.body.action !== 'synchronize'" -R owner/repo
# the same watch, now also dropping `synchronize` events

gh pr unwatch 151 -R owner/repo
```

`gh pr checks <num> --watch` prints the check table and then installs the same watch, because
polling until the checks finish (upstream's `--watch`) is the wrong shape for an agent. It exits
`0`; the outcome arrives as licks. `pr create` prints a `gh pr watch <num>` tip with the new PR's
number.

Webhooks always go to the cone, so `--scoop` is refused. The cone can hand the PR to a scoop.

### What `pr watch` sets up

1. `slicc ntfy setup`, so ntfy's `client.yml` has the gateway and a token for this kernel user.
2. A gateway hook named `pr-<owner>-<repo>-<num>`, lowercased. A repo name with a dot, or a name
   longer than 64 characters, becomes a shortened slug plus a short hash, so the name is still a
   valid hook name and topic. It is made with `slicc ntfy hook add <name> --secret-file -` and a
   random 32-byte secret on stdin. GitHub gets the same secret, so the gateway checks each
   delivery's `X-Hub-Signature-256`, and unsigned posts to the URL are refused.
3. A GitHub repo webhook (`POST /repos/<owner>/<repo>/hooks`) for the hook URL, with the seven
   events above, `content_type: json` and that secret.
4. The watch's state in `$XDG_STATE_HOME/gh/watch/<name>.json` (default `~/.local/state`;
   folder `0700`, file `0600`): repo, PR number, head branch, head repo id and head commit,
   `--filter`, the hook URL and the GitHub hook id. The secret isn't kept: GitHub and the
   gateway hold it.
5. `~/.slicc/webhooks/<name>.json`, `{"target": "cone", "message": …}`, which `agent send
   --lick=webhook --source <name>` needs. An existing file is left as it is.
6. One `subscribe:` entry in ntfy's `client.yml` for every gh watch:

   ```yaml
   subscribe:
     - topic: https://ntfy.sliccy.ai/pr-owner-repo-151,pr-owner-repo-152
       command: gh pr watch-event
   ```

   Each watch adds its topic to this one entry. One entry is one stream, so any number of
   watches uses one of the gateway's 8 streams per token. The topics are written as a URL
   because ntfy takes a comma-separated list of topics only in a URL; a bare `a,b` is an
   invalid topic, and one invalid entry stops `ntfy sub --from-config` for every entry. Other entries and settings in the file,
   the token included, stay byte for byte. A layout gh can't edit safely (a one-line `[…]` list,
   tabs, indented settings) is refused with the line to add yourself.
7. `# name: ntfy` and `@reboot ntfy sub --from-config` in your crontab, once. An existing
   `@reboot ntfy sub --from-config` line under any name counts, so there's never a second one.
   The kernel runs `@reboot` jobs only at boot, so this keeps the subscriber across reloads.
8. The subscriber now: when the topic list changed, or none is running, gh starts
   `ntfy sub --from-config` in the background (output in `~/.local/state/gh/ntfy.log`). Then it
   stops the `ntfy sub --from-config` processes that ran before, and only those. A
   `ntfy sub <topic> …` of another skill keeps running. An event that arrives while the new
   subscriber connects can be missed, so re-read the PR before acting on a watch (below).

Run `pr watch` again and nothing is created twice: a signed gateway hook that GitHub's hook
points at is reused, and so are the topic, the crontab line and the running subscriber. The
re-run updates the stored head and replaces `--filter`, and no `--filter` removes the old one. A
watch with its GitHub hook or gateway hook missing is repaired with a fresh secret. When the
GitHub registration fails, the new gateway hook is deleted again.

### How events are filtered

GitHub sends a repository's events to the hook, not just those of one PR. `ntfy sub` runs
`gh pr watch-event` for each message, with the message as JSON in `$NTFY_RAW`. It needs no
GitHub token. Anyone who can post to a topic chooses every `$NTFY_*` value, so `watch-event`
treats the message as untrusted data and never runs any of it. It drops the message, with a note
in the subscriber's log, unless:

- it is an ntfy `message` on a `pr-…` topic with the watch's state file,
- it came through that topic's own hook (`hook` is the topic) with a checked GitHub signature
  (`verified: true`), and
- its body is JSON. A body over ~60 KiB arrives as a gateway attachment, and is read only from
  `https://ntfy.sliccy.ai/file/…`, up to 8 MiB.

The event is then `{ body, headers }`: GitHub's payload, and the headers the gateway keeps
(`x-github-event`, `x-github-delivery`, …). The PR filter matches `pull_request.number`,
`number`, `issue.number`, the `pull_requests` of check runs and suites, the head commit, and
the head branch of the head repo, so a same-named branch in a fork doesn't match. `--filter` must
pass too. Only then does `watch-event` run
`agent send cone --lick=webhook --source <name> -` with the message on stdin. The lick carries
the event's headers and body, and slicc-agent delivers each ntfy message once.

### `pr unwatch`

`pr unwatch` deletes the GitHub hook, then the gateway hook (`slicc ntfy hook rm`), the
webhook file and the topic. The `subscribe:` entry goes when its last topic does, and an emptied
`subscribe:` key with it. It restarts `ntfy sub --from-config` as above, or only stops it when
no `subscribe:` entry is left. It keeps the shared `@reboot` line. When GitHub or the gateway
refuses a step, it keeps the state, says what failed and exits 1; run it again once that's fixed.

## Self-echo detection: check before you react

Once a watch is live, *every* PR event becomes a lick, including events the agent itself just
caused. Pushing a fix commit triggers a `pull_request` `synchronize` lick and a
`check_suite`/`check_run` pair per CI job as it queues and completes. Replying to review comments
adds a `pull_request_review` and `pull_request_review_comment` pair per reply. In a real session
watching PR #150 this arrived as a burst of eight-plus licks about work finished seconds earlier.

**Assume any lick might describe your own last action, and check before reacting.** Otherwise you
redo finished work, or reply to your own reply in a loop. The pattern that worked:

1. On a PR lick, re-read the live state instead of trusting the payload:

   ```bash
   gh pr view <num> --json headRefOid,state,mergeable,mergeStateStatus,statusCheckRollup,reviews,comments
   gh pr checks <num> --json name,state,bucket        # just the CI verdict
   ```

   Compare `headRefOid` with the last commit you pushed, and the `comments`/`reviews` counts with
   what you already posted.
2. If the head is the commit you pushed and the counts match what you replied to, the lick is an
   echo: no action, and a terse report or none.
3. Act only on state you haven't accounted for: a new review comment with no reply, a commit
   someone else pushed, CI finishing on a commit you haven't evaluated.

In the session this recipe comes from, a push and four replies on PR #150 brought a `synchronize`
lick, three check licks and four review licks. Each was settled by re-reading the PR (`state:
"open"`, the head just pushed) and its comments (the count just posted, every reply threaded by
`in_reply_to_id`), and reported as "no action needed".

## Stop condition: the PR closed

> **Not yet observed live.** This stop condition follows GitHub's documented `pull_request`
> payload. Check it against a real merge or close before relying on it unattended.

`pull_request` fires with `action: "closed"` both on a merge and on a close without merge.
`pull_request.merged` tells them apart:

- `merged == true`: merged, the normal end.
- `merged == false`: closed without merging (abandoned, superseded, rejected). Also the end,
  but report it differently: something didn't land.

Either way, stop watching. Nothing does that for you, so call it from the code handling the
lick:

```bash
gh pr unwatch <num> <owner>/<repo>
```

## By hand

What `pr watch` does, without gh:

```sh
slicc ntfy setup
secret=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
url=$(printf '%s' "$secret" | slicc ntfy hook add pr-owner-repo-151 --secret-file -)
gh api repos/owner/repo/hooks -X POST --input hook.json   # {"name":"web","active":true,"events":[…],"config":{"url":"<url>","content_type":"json","secret":"<secret>"}}
mkdir -p ~/.slicc/webhooks
echo '{"target":"cone","message":"GitHub event for PR #151"}' > ~/.slicc/webhooks/pr-owner-repo-151.json
ntfy sub pr-owner-repo-151 'agent send cone --lick=webhook --source pr-owner-repo-151 "$NTFY_RAW"'
```

This delivers every event of the repository, unfiltered, while the `ntfy sub` runs. Tear it down
with `gh api repos/owner/repo/hooks/<id> -X DELETE`, `slicc ntfy hook rm pr-owner-repo-151` and
`rm ~/.slicc/webhooks/pr-owner-repo-151.json`.
