---
name: signal
description: >
  Interact with Signal Desktop (Electron) via CDP/DOM automation — list
  conversations, search chats, open a chat, read recent messages, and send
  messages with an explicit --yes gate, and watch a chat so the agent is
  woken only when it actually changes. Use when the user wants to check
  Signal messages, read a Signal chat, list Signal conversations, search
  Signal contacts/groups, draft or send a Signal message, watch/monitor a
  Signal chat for new messages, or automate Signal Desktop without clicking
  the UI. Activate on mentions of Signal, Signal
  Desktop, Signal chat, Signal message, Signal group, or related messaging
  workflows. Requires Signal Desktop running with remote debugging, reached
  over CDP (no public third-party HTTP API for personal Signal Desktop).
allowed-tools: bash
---

# Signal Desktop

Automate **Signal Desktop** (Electron). There is no public third-party HTTP
API for personal Signal Desktop. This skill drives the live app page over the
DevTools Protocol with `sliccy:browser` (DOM scraping and in-page input).

Signal's page is its background document:

```
file:///Applications/Signal.app/Contents/Resources/app.asar/background.html
```

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `signal` and
`signal-debug` to the `#!/usr/bin/env jsh` scripts in `scripts/`, and it
depends on `@ai-ecoverse/sliccy-browser` for the Signal page.

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v signal
```

## Setup

Signal Desktop must run with remote debugging, and `SLICC_CDP_URL` must point
at its DevTools endpoint. `slicc browsers` lists Signal as an Electron app;
`slicc launch --browser <its id> --kill` restarts it with remote debugging and
prints the URL:

```bash
export SLICC_CDP_URL=<the DevTools URL slicc launch printed>
signal tabs
```

`signal tabs` prints the target id, URL and title of the Signal page and checks
that it answers. Restart Signal the same way if the page goes away.

## Safety

- Default is **read-only** (`tabs`, `chats`, `search`, `open`, `read`).
- `signal send` **refuses** unless `--yes` is passed.
- Prefer `--draft` to fill the composer without sending (validates the path).
- Never send messages to humans without explicit user intent.
- Do not dump full message history into notifications — summarize.
- Do not change Signal account settings, link/unlink devices, or touch
  privacy controls.

## Commands

```bash
signal tabs | status                 # find live Signal CDP tab, print targetId
signal chats | list [--json] [--unread]
signal search <query> [--json]
signal open <name|id>
signal read [name|id] [--limit=N] [--json]
signal send <name|id> <text> --yes   # real send
signal send <name|id> <text> --draft # composer only

signal watch <name|id> [--every=<minutes>] [--force] [--json]
signal watches [--json]
signal unwatch <watch-id|all>
signal watch-poll [--json]           # one poll pass (run by the crontab job)
signal reinject                      # re-install the crontab job and webhook
signal help
signal-debug                         # probe the live DOM (row/message counts)
```

### tabs / status

```bash
signal tabs
```

Prints the target id, url and title of the Signal page, and a liveness probe
(`document.title`).

### chats / list

```bash
signal chats
signal chats --unread
signal chats --json
```

Lists conversations currently rendered in the left pane (virtualized — typically
the most recent ~15–30). Columns: unread count, relative time, name, preview.

Each row exposes:

| Field | Source |
| --- | --- |
| `id` | `data-id` on the conversation button (UUID) |
| `serviceId` | `data-testid` (stable conversation service id / base64) |
| `name` | contact/group display name |
| `unread` | parsed from `aria-label` ("N new messages") |
| `time` | relative timestamp in the row |
| `preview` | last-message preview text |

### search

```bash
signal search "Book Club"
signal search alice --json
```

Client-side filter over the visible chat list (name, preview, ids). Does not
drive Signal's own search box yet.

### open

```bash
signal open "Weekend Hikers"
signal open 019a1b2c-3d4e-7f80-9abc-def012345678
```

Clicks the matching conversation row. Match order: exact `id` / `serviceId`,
exact name (case-insensitive), then unique substring. Ambiguous matches error out
with candidates and their ids — including two conversations with the *same*
display name, which are never resolved by guessing the first row.

Confirmation then requires a **stable identity**: the header title must match
*and* the selected left-pane row must carry the clicked `data-id` /
`data-testid`. A title-only match counts only when that title is unique, so a
still-mounted same-named chat cannot pass it. `read` / `send` abort with the
reason instead of operating on another chat.

### read

```bash
signal read "Weekend Hikers" --limit=20
signal read --limit=10            # currently open chat
signal read "Book Club" --json
```

Opens the chat if a name/id is given, then scrapes rendered timeline messages:

| Field | Meaning |
| --- | --- |
| `direction` | `in` / `out` |
| `author` | sender display name (or `You`) |
| `text` | message body (cleaned of bidi isolates) |
| `time` | ISO datetime when present on the bubble |
| `attachment` | true if an attachment container is present |

Only messages currently mounted in the virtualized timeline are returned
(recent history visible without scrolling up).

### send

```bash
# Dry-run — fills composer, does NOT press Enter
signal send "Weekend Hikers" "hello from slicc" --draft

# Real send — requires explicit gate
signal send "Weekend Hikers" "hello from slicc" --yes
```

Implementation:

1. Open the chat.
2. Focus the Quill composer (`.ql-editor`).
3. Clear any leftover draft.
4. Insert the text in the page (`execCommand('insertText')` plus an `input`
   event) and check that the composer holds it.
5. On `--yes`, dispatch `Enter` on the composer (Signal Desktop has no stable
   separate Send button; the mic/send control toggles and Enter is the
   reliable path).
6. Verify the composer cleared.

**Never omit `--yes` for a real send.** Agents must not pass `--yes` unless the
user explicitly asked to send that message.


### watch / watches / unwatch / watch-poll / reinject

Wake the cone when a Signal chat changes — **and only when it changes** —
without switching the visible conversation. This needs SLICC 7's kernel
crontab and its `agent` command.

```bash
signal watch "Eclipse Chasers"             # poll every 2 min
signal watch "Eclipse Chasers" --every=5   # minutes
signal watches
signal unwatch eclipse-chasers-<hash>      # id from `signal watches`; or: all
signal reinject                            # re-install the crontab job and webhook
```

**Options**

- `--every=<minutes>` — poll interval, default `2`, floor `1`. All watches share
  one crontab job, which runs at the **smallest** `--every` in use; each watch
  is then gated to its own, so mixed intervals hold in any creation order.
- `--force` — replace an existing watch on the same chat

**How it works — a crontab poller**

Signal offers nothing to subscribe to (E2E socket; Redux / sqlcipher off
`window`), so change must be polled from the DOM. The poll reads the
**left-pane chat list** — the same read `signal chats` does — and never
switches the open conversation:

```
crontab job "signal-watch-poll" (every min(--every) of all watches)
  └─ runs `signal watch-poll`   ← one chat-list read
       ├─ watch not yet due for its own --every → nothing
       ├─ a watched chat's row unchanged → nothing
       ├─ its row absent from the virtualized pane → nothing (not activity)
       └─ changed → agent send cone --lick=webhook --source signal-watch <event>
```

`signal watch` sets it all up: it adds the job to your crontab (keeping the
other lines; `crontab -l` shows it, named by its `# name: signal-watch-poll`
line) and writes the webhook `~/.slicc/webhooks/signal-watch.json`
(`{"target": "cone", "message": …}`) unless that file exists. The job's output
is in `/var/log/cron/<user>/signal-watch-poll.log`. The last `unwatch` removes
the job, and the webhook file too when it is still the one `signal watch`
wrote. The job runs `signal watch-poll` with cron's environment, so
`SLICC_CDP_URL` must reach Signal there as well.

Reading the list (not the open timeline) means a watch observes its chat
regardless of which conversation is on screen, and a chat with new activity
surfaces to the top of the list.

**Identity & fingerprint.** Each watch is keyed by the conversation's stable id
(`data-id`) plus a slug, so distinct chats never collide. The change
fingerprint is the row's `unread` count + last-message preview: drift-free (no
relative timestamp), and the preview (message text) stays **local** in the
state file under `$XDG_STATE_HOME/signal/` (else `~/.local/state/signal/`; the
directory is `0700`, the files `0600`). It is seeded when the watch starts, so
the existing backlog is never reported. A row temporarily absent from the
virtualized pane (the user scrolled) is skipped, not fingerprinted — absence is
not activity, and neither is its unchanged return.

**Lick event**

```json
{
  "eventId": "signal-eclipse-chasers-1a2b3c-5f0c9e1a-27d4-4b8e-9a61-3c2f7d8e4b10-1-k3j9x2",
  "name": "signal.activity",
  "data": {
    "watchId": "eclipse-chasers-1a2b3c",
    "chat": "Eclipse Chasers",
    "convId": "019a1b2c-3d4e-7f80-9abc-def012345678",
    "unread": 2,
    "at": "2026-08-20T07:31:07.667Z",
    "hint": "New activity in Signal chat \"Eclipse Chasers\". Run: signal read \"019a1b2c-3d4e-7f80-9abc-def012345678\""
  }
}
```

**Metadata only** — `unread`, chat name and the stable `convId`; never message
text, never the fingerprint. The `hint` reads by `convId` (falling back to the
name only when the row exposed no `data-id`), so a same-named chat cannot be
substituted; the woken agent runs `signal read` if it wants content. State is
committed only after `agent send` succeeds, so a failed delivery is retried on
the next poll with the same `eventId`, and SLICC delivers an `eventId` once.
The `eventId` holds a random generation that `signal watch` picks, so a watch
recreated with `--force` never reuses the id of an earlier delivery.

**Durability.** Watch state lives in files under the state directory, so it
survives reloads. `signal reinject` re-installs the crontab job and the
webhook for the stored watches, for example after the crontab was replaced.
`signal watch-poll` is the per-run worker the job invokes; you can also run it
by hand to poll once.

## API surface (what we found)

| Approach | Result |
| --- | --- |
| `window.Signal` / `SignalContext` / `reduxStore` / `ConversationController` / `textsecure` / `Whisper` | **Not exposed** on the background page |
| React fiber keys on DOM nodes | **Not readable** from the CDP eval realm (property names stripped / isolated) |
| IndexedDB / Cache Storage from page | Empty at `file://` origin from this context |
| Network to `chat.signal.org` from page | Not required; UI scrape is sufficient for read paths |
| DOM conversation list | **Works** — `button.module-conversation-list__item--contact-or-conversation` with `data-id`, `data-testid`, rich `aria-label` |
| DOM timeline | **Works** — `.module-message` bubbles with author/text/time |
| Composer | **Works** — `.ql-editor` contenteditable; insert text in the page, send via Enter |
| Accessibility snapshot | **Works** — full chat list + messages in a11y tree |

Conclusion: this skill is **UI-scraped + in-page input over CDP**, not an internal API client.
That is durable across Signal Desktop builds as long as class names /
`data-testid`s remain stable (they are part of Signal's own test surface). Full
selector inventory: `references/dom-surface.md`.

## Limitations

1. **Virtualized lists** — only mounted rows/messages are visible. Older chats
   require scrolling the left pane in the real UI (or future scroll automation).
2. **No headless Signal** — the real desktop app must be running and linked.
3. **CDP flakiness** — occasional `Runtime.enable` timeouts; CLI retries.
4. **Send is Enter-based** — multi-line messages need further work (Shift+Enter
   for newline, then Enter to send is not yet exposed as a flag).
5. **Attachments / voice / stickers** — read path flags attachments; sending
   attachments is not implemented.
6. **No sqlcipher / key access** — by design; we never touch the local DB.
7. **Watch costs one chat-list read per interval** — the crontab job runs
   `signal watch-poll` every `--every` minutes; the cone is woken only on a
   change.
8. **Watch change-detection is heuristic** — Signal exposes no message id in
   the DOM. The fingerprint is the chat's list row (unread + last-message
   preview), so two identical consecutive messages, or a change that does not
   alter the visible preview, can be missed; a chat scrolled out of the
   virtualized list is skipped (not reported as activity) and is only re-observed
   once it is mounted again — typically when new activity surfaces it to the top.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `No Signal Desktop tab found` | Start Signal with remote debugging and set `SLICC_CDP_URL` (see Setup); then `signal tabs` |
| `could not reach a browser over CDP` | `SLICC_CDP_URL` is unset or Signal's endpoint is gone; restart it with `slicc launch --browser <id> --kill` |
| `CDP request timed out` | Retry; the CLI already retries 5x. If persistent, focus/restart Signal |
| `Chat not found` | Name must match a **visible** left-pane row; try `signal chats` first |
| `Ambiguous match` | Use a longer substring or the `id` from `signal chats --json` |
| Composer did not accept text | The in-page insert failed; retry `signal send ... --draft` |
| Send may have failed | Composer still held text after Enter — check focus and retry with `--yes` |
| Watch never fires | `crontab -l` shows the `signal-watch-poll` job; its log is `/var/log/cron/<user>/signal-watch-poll.log`; `signal watches --json` shows `lastError` |
| Selectors changed after a Signal update | Probe the live DOM with `signal-debug` and compare against `references/dom-surface.md` |

## Examples

```bash
# What's unread?
signal chats --unread

# Read a group chat
signal read "Book Club" --limit=15

# Draft a reply without sending
signal send "Weekend Hikers" "on my way, running late" --draft

# User explicitly asked to send:
signal send "Weekend Hikers" "on my way, running late" --yes
```
