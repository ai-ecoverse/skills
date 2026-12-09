# BlueBubbles CLI reference

Full command and flag surface of `bluebubbles` (`scripts/bluebubbles.jsh`).
The Quick start lives in `SKILL.md`; endpoint map in `references/endpoints.md`.

## Commands

| Command | Purpose |
| --- | --- |
| `status` / `ping` | Server version, private_api/helper flags, message/chat counts |
| `chats` / `inbox` | Recent threads (`--limit`, `--search`, `--direct`, `--group`) |
| `messages <target>` | History for a chatGuid or address (`--limit`) |
| `attachment <guid>` | Download one attachment (guid from `messages`, shape `at_0_<uuid>`) and write the raw bytes to a file. Prints path, bytes, mime. `--out <path>`, `--json` → `{ guid, path, bytes, mime, name }` |
| `send <target> <text>` | Fire-once send; group guids need `--confirm`. 5xx/timeout = soft (verify thread). Identical text ≤5 min refused unless `--force` |
| `search <query>` | `--in messages` (default, scans recent), `chats`, or `contacts` |
| `contacts [query]` | macOS address book entries exposed by the server |
| `handles [query]` | Handle/query; some builds 500 without `offset` — CLI sends it and degrades gracefully |
| `watch --scoop=…` | Register BB `POST /webhook` → SLICC webhook → scoop. Optional `--chat=<guid>`, `--events=…`, `--force` |
| `watches` / `watch-list` | List local watch state (`~/.bluebubbles-watches/`) |
| `unwatch [id\|all]` | Delete SLICC + BB webhooks and state |

Every command accepts `--json`.

## Flags

| Flag | Applies to | Meaning |
| --- | --- | --- |
| `--json` | all | Raw JSON instead of the formatted view |
| `--limit N` | list/search | Max rows (default varies by command) |
| `--local` | all | Prefer `urlLocal` from config (LAN) |
| `--password-file P` | all | Read password from file (single line) |
| `--direct` / `--group` | `chats` | Only 1:1 or only group threads |
| `--search Q` | `chats` | Filter by participant / display name |
| `--in <scope>` | `search` | `messages` (default), `chats`, `contacts` |
| `--out <path>` | `attachment` | Write the file here instead of a new temp directory |
| `--confirm` | `send` | Required for group (`any;+;…`) targets |
| `--force` | `send` | Bypass the 5-minute identical-text duplicate guard |
| `--scoop <name>` | `watch` | Target scoop for the licks; `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$` |
| `--chat <guid>` | `watch` | Only events for this chatGuid |
| `--events <list>` | `watch` | BB event names (default: `new-message`) |
| `--force` | `watch` | Replace an existing watch with the same id |
| `--name <name>` | `watch` | SLICC webhook display name |
| `--id <watchId>` | `unwatch` | Alternative to the positional target |
| `--url-local <url>` | `login` | Also pin a LAN address of the same server |
| `--replace` | `login` | Ask for the password even if the vault has one |
| `--dry-run` | `login` | Print the files and commands, change nothing |

There is no `--url` flag: on SLICC 7 the server is pinned by `login`; elsewhere
use `BLUEBUBBLES_URL` or the config file.

## Config

- Pinned (SLICC 7, written by `bluebubbles login <url>`): `/etc/bluebubbles/config.json`
  `{ "url", "urlLocal"? }`, root-owned. When it exists it is the only URL source,
  and the password is `BLUEBUBBLES_PASSWORD` (the vault's, granted to the script
  by `[exec] BLUEBUBBLES_PASSWORD = { argv = [["<script>"]] }`) or a password file.
  With no usable password the CLI re-execs itself once under
  `fnox exec --only BLUEBUBBLES_PASSWORD`. A pin that is not root-only is refused.
- Not pinned: env `BLUEBUBBLES_URL`, `BLUEBUBBLES_PASSWORD_FILE`, `BLUEBUBBLES_CONFIG`;
  file `~/.bluebubbles.json` (also `/home/lars/.bluebubbles.json`) — `{ "url", "urlLocal", "passwordFile" }`.
  `BLUEBUBBLES_PASSWORD` is ignored here, since nothing pins where it would go.
- A `fnox_proxy_<24 hex>` value is not a password. The vault will not fill a URL.
- Watch state: `~/.bluebubbles-watches/*.json` — webhook ids only, never the password
- The password is never echoed or written by this CLI; every error string is
  redacted by `safeErrorText()` first.

## Failure semantics worth relying on

**`send` is fire-once, then check.** One `POST /message/text` as
`iMessage;-;<address>` (never `any;-;` on the wire — AppleScript rejects
service type `any`). jsh has no working timers/abort, so the CLI **detaches**
the POST after ~25s wall clock (macrotask yields via `MessageChannel`, never an
awaited same-host ping) and verifies delivery on a **companion** host — the
config `urlLocal` only when it is known to be the same server as the selected
`url` (ignored under `BLUEBUBBLES_URL`). Each verify fetch is itself
bounded (~5s). Outcomes:

| `status` (also in `--json`) | Meaning | Resend? |
| --- | --- | --- |
| `delivered` | Outbound text visible in-thread | No |
| `accepted_unverified` | HTTP 2xx but not yet visible | Check `messages` first |
| `soft_5xx_unverified` | HTTP 5xx — common with `private_api:false` after the iMessage already left | Check `messages` first |
| `timeout_unverified` | Detached after deadline; message may still land | Check `messages` first |
| `duplicate` | Same outbound text already in-thread within 5 minutes; **no POST issued** | Only with `--force` or different text |

HTTP 400 is still a hard failure. Agents must **never** re-run `send` solely
because of 5xx, timeout, or a hung shell — that is how the 2026-08-21 Anni
quadruple-send happened.


**`messages <address>` when the server rejects the chat guid.** An address with no
existing thread resolves to a synthetic `iMessage;-;<address>` guid, which some
1.9.x builds refuse for `message/query`. The CLI then retries with a broad
recent-message scan and filters it client-side to the requested conversation.
That filter is unconditional: if nothing in the scan belongs to the address, the
result is **empty**, never the unfiltered list. Human output says
`No messages found for <address>` and points at
`bluebubbles chats --search=<address>`; `--json` returns
`{ chatGuid, messages: [], note }`. A non-empty `messages` array therefore only
ever contains messages from the requested thread.

**`attachment <guid>`.** `messages` lists each attachment as
`attachment: <guid>  <transferName>` on its own line. `attachment` GETs
`/api/v1/attachment/<guid>/download` and writes the body unchanged (not through the
JSON client, so a PNG keeps its signature). Default output is a new directory under
`$TMPDIR` (or `/tmp`); the file name comes from `Content-Disposition`, else
`attachment-<guid>` plus an extension from the mime type. A server name that holds a
separator, `..`, a drive letter or control characters is ignored and the generated
name is used. `--out` is written exactly as given. Failures exit non-zero and write
no file: 401/403 use the auth error; 404 says the attachment is not on the server
and that `private_api` may be required to pull it from the phone; a redirect is
refused (the password is in the query string); other statuses report `HTTP <n>`.
Every error string is redacted, and the request URL is never printed.

**`watch --force` is create-then-retire.** The replacement pair is registered and
written to the state file *before* the superseded SLICC and BlueBubbles webhooks
are deleted, so a failure anywhere in the create path leaves the old watch
forwarding and still listed by `watches`. The trade is a brief window where both
pairs are live, in which one message can lick twice. Retired ids are reported as
`replaced:` in the human output and `state.replaced` in `--json`.

**A failed state write rolls the new webhooks back.** The two ids are only
discoverable through the state file, so if the write fails (unwritable home, full
disk) both freshly created webhooks are deleted before the error surfaces, and
the message names them. If a deletion also fails, the error lists the exact
cleanup commands (`webhook delete <id>`, `DELETE /api/v1/webhook/<id>`) instead of
silently leaking a forwarder. Errors pass through `safeErrorText()` like every
other message, so no password appears in any of these paths.
