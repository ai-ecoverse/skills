---
name: review
description: >
  Track review items (approve/publish/comment/defer), annotate documents, and leave
  location pins directly on a live web page via a sprinkle dashboard. Use when
  the user has content to review, approve, annotate, or mark up — pages pending
  publish, PRs needing signoff, documents, or a rendered web page they want to
  pin comments on. Supports HTML, Markdown, and Fountain in one iframe with element/text comments
  and explicit dispatch to the agent. Includes Pin Review (click-to-comment markers on the active
  tab, persistent and mark-as-done), Speck Fix (element-level AI editing on
  locally-served pages), and AEM Source (populate the backlog from an AEM
  preview/live tree diff via `review sweep`). Triggers on 'review queue',
  'what's pending', 'annotate this', 'mark up this page', 'pin a comment on
  the page', 'review dashboard', 'publish queue', 'AEM unpublished pages'.
  Distinct from code review tools: manages a persistent UI queue with in-flight
  publish tracking, inline annotations, and on-page location pins.
allowed-tools: bash
---

# Review

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `review` to the extensionless
`#!/usr/bin/env jsh` script `scripts/review`. The sprinkle template, overlay scripts
and references ship in the same package (`files`). Its one dependency,
`@ai-ecoverse/sliccy-browser`, is what the panel's `cgi-bin/` jobs use to reach tabs.

```bash
cd /opt/user && pnpm add <this skill's folder>   # SLICC 7: the review command
command -v review
review install                                    # the panel, in ~/sprinkles/review
panel open sprinkle:review                        # your cone becomes its owner
```

`review install` writes `review.shtml`, `overlay/`, a generated `enter.resolved.js` and
`cgi-bin/` into `~/sprinkles/review` (`--dir` to choose another folder). It is
idempotent: it rewrites only files whose content changed (an edit reloads an open panel)
and never touches the panel's own data (`inbox.jsonl`, `tabs.json`, `config.json`).
The cgi wrappers run the absolute path of the `review` that installed them, so they work with a minimal `PATH`; run `review install` again after moving the package. Run it as the user who will own the panel, from the cone: a sprinkle script that its
owner doesn't own, or that others can write, is refused. Pin comments reach the agent
through a webhook; give its URL with `review install --webhook-url URL
[--speck-webhook-url URL]` (see [EXTERNAL-PAGES.md](references/EXTERNAL-PAGES.md)). The URLs are kept in `config.json`.

Outside SLICC 7 there is no sprinkle panel; `review ingest` and `review sweep` still
run (`npm install -g` this folder, with slicc-jsh), and send nothing without a panel.
They call other commands by name (`pangram`, `check-llm-cliches`, `aem-ext`); a missing
source is skipped, and `aem-ext` comes from the `aem` skill package.

## How the panel talks to SLICC 7

A sprinkle frame has only `slicc.lick()`, `slicc.readFile()`/`exists()` (under `/home`),
`getState()`/`setState()` and its own `cgi-bin/`. So:

- **Agent to panel:** `review send '<json>'` appends `{seq, ts, msg}` to `inbox.jsonl`
  in the panel folder. The panel polls `cgi-bin/inbox` every 2 s and applies each
  message newer than the `seq` it saved in its state, so a reload replays nothing twice.
  Messages are at most 48 KB. The panel acknowledges what it applied (`inbox.ack`), and past 256 KB the log drops only acknowledged lines, so a message sent before the panel opened is never lost.
- **Large or quoted JSON:** `review send -` reads the message from stdin, so nothing has to be shell-quoted.
- **Panel to agent:** `slicc.lick()`, as before (see [Lick Events](#lick-events)).
- **Commands and tabs:** the frame calls jobs of its `cgi-bin/` (`tab`, `snapshot`,
  `overlay`, `render`, `file`). Each takes validated JSON (`Content-Type: application/json`, refused when cross-site), never a command string or
  script text. Page scripts are the overlay files in the panel folder; the browser
  work uses `sliccy:browser`, and only tabs the panel opened itself (listed in
  `tabs.json`) can be evaluated in.

## Scope — save first, act only on an explicit request

Saving a comment records feedback; it does not authorize editing the asset.
**Send to agent** is the explicit request to apply the collected revisions.
Handle that `submit-revisions` batch as described below. A standalone pin or
`comment` event remains record-only. The external Speck Fix tool is also an
explicit editing path; it is separate from the preview's draft comments.

## Quick-Start Workflow

1. **Install and open the panel:**
   ```bash
   review install && panel open sprinkle:review
   ```
   Check with `panel list` that `sprinkle:review` is open. The cone that runs
   `panel open` is the panel's owner and receives its licks.
2. **Load items** — `review send` a `load-items` payload (see [Loading items](#loading-items)).
   Messages sent before the panel was open are applied when it first loads.
3. **Handle lick events** — a click arrives as a `<lick channel="sprinkle" source="sprinkle:review">`;
   do what its action asks and answer with a matching `review send` (`update-status`).

> **Reloading after edits:** editing `~/sprinkles/review/review.shtml` (or running
> `review install` after a package update) reloads an open panel by itself. Its saved
> state, including the last inbox message it applied, survives the reload. Edit the
> package's `templates/review.shtml`, not the installed copy, and run `review install`.

## Preview and annotate

Each queue card has one **Preview** button. It opens an iframe for local HTML,
Markdown, or Fountain. If a local file cannot be read and the card supplies a
preview/live URL, Review shows the **live page** in the panel when the sprinkle
bridge has `slicc.frame` (see [Live pages](#live-pages)); otherwise, or when the
live frame is refused, it fetches that page through SLICC and displays a static
snapshot in the same iframe. Remote pages have an **Open source** link. In local
files and snapshots, asset scripts, forms, and navigation are inactive while reviewing.

Every preview annotates the same way: with the **Annotate** bar of mcpcat's annotation
editor, on the page itself. On a live page slicc-extension injects the editor; into a
local file or a snapshot the panel injects it, as the only script that runs there.

1. Click **Preview**. HTML retains its styling; Markdown uses readable document
   typography. Fountain uses the `fountain` command of the `save-the-cat`
   package, which the panel's `render` job runs with the owner's `PATH`; if
   Review reports the renderer unavailable, install that package (see its
   SKILL.md) and preview again. `fountain review <file>` queues a screenplay
   and opens it in the preview in one step.
2. Choose **Annotate** at the bottom of the preview, then click a block or select
   text. Keyboard reviewers can Tab to a block and press Enter. Type feedback and
   choose **Save** (or Cmd/Ctrl+Enter); Escape cancels, and **Exit** (or Escape again)
   goes back to reading.
3. Choose the page's **Send to agent**: the comments saved on the page become the
   panel's draft comments (`page:<annotation id>`). Comments still on the page are
   lost when the preview reloads or the card changes.
4. Drafts stay with the asset when switching cards, reloading, or reopening
   the panel. Clicking a comment's quote returns to the corresponding passage.
   If that passage changed, Review preserves the quote and reports the mismatch.
5. Choose the panel's **Send to agent** to dispatch draft comments. Previously sent
   comments are not sent again. The panel shows that the batch is awaiting the agent.

The editor comes from `overlay/annotations.js`, which `review install` puts in the
panel folder and the panel's `cgi-bin/annotations` serves. If it is missing, the preview
still shows but the panel asks you to run `review install` and Reload.

### Live pages

On a SLICC 7 seven whose sprinkle bridge has `slicc.frame` (slicc-spectrum 2.31.0 and
later, with slicc-extension or a linked slicc CLI that lifts the page's framing headers),
a URL-only card opens the real page in a `<slicc-framebuster>` beside the panel, in the
preview's place. The page runs its own scripts with its own origin and cookies, so EDS
previews decorate and logged-in pages stay logged in. It can't reach the panel, the
agent or SLICC; only annotation batches come back.

1. Annotate with the **Annotate** bar that the annotation editor puts on the page
   (slicc-extension injects it into the frame). Pick an element, comment, **Save**,
   then the page's **Send to agent**.
2. That batch arrives in the panel as draft comments (`page:<annotation id>`), anchored by
   the page URL, CSS selector, element text and rectangle (`anchor.source: "page"`).
3. Review them and choose the panel's **Send to agent**. That sends one
   `submit-revisions` lick with `format: "live"`, as for any other preview.

**Snapshot** switches the card to the static snapshot, which the panel annotates with the
same editor; use it where the page has no annotation editor (with a linked slicc CLI,
nothing injects one into the frame yet) or to select text. **Reload** reopens the live page, **Back** closes
it, and the frame also closes when the panel reloads. If the frame can't open (no `slicc.frame`, a refused or too small frame), the
panel says why and falls back to the snapshot.

Read [INLINE-REVIEW.md](references/INLINE-REVIEW.md) when implementing a renderer,
handling review batches, or troubleshooting anchors and delivery.

## Agent workflow

The cone that opened the panel owns it, receives its licks and sends it messages with `review send`. There is no separate `review` scoop on SLICC 7; delegate with `agent` only for work that needs it.

### Loading items

```bash
review send '{"action":"load-items","items":[
  {"id":"page-1","title":"Security Page","path":"/home/drafts/security.md","previewUrl":"https://preview.example.com/security","liveUrl":"https://www.example.com/security","status":"pending"},
  {"id":"pr-42","title":"PR #42 — Fix nav","path":"","previewUrl":"https://github.com/org/repo/pull/42","liveUrl":"","status":"pending"}
]}'
```

The primary button defaults to **Approve**. For a publication queue, set
`primaryActionLabel:"Publish"` on each item. AEM sources supply this automatically.
The same field works in `load-items`, `ensure-item`, and source contributions:

```bash
review send '{"action":"ensure-item","id":"page-1","primaryActionLabel":"Publish"}'
review ingest --path /home/drafts/draft.md --primary-action-label 'Approve'
```

`review ingest` and `review sweep` accept `--primary-action-label LABEL`; it
overrides the source label. Omitting the field in an upsert preserves the
existing label; sending `""` resets it to Approve. Labels are plain text.
This is presentation metadata: the existing `publish` lick and
`pending`/`published`/`deferred` status protocol remain unchanged. The owning
skill handles that primary action according to its workflow; a label alone
does not add publication behavior. See [the source protocol](references/SOURCE_PROTOCOL.md)
when implementing a producer.

### Opening a document for annotation

```bash
review send '{"action":"open-file","path":"/home/drafts/document.md","title":"Document Title"}'
```

### Updating a single item's status

```bash
review send '{"action":"update-status","id":"page-1","status":"published"}'
```

### Creating or updating a single item (upsert)

`ensure-item` is a true upsert: it creates the card when the `id` is new and
updates it in place when the `id` already exists, without disturbing the rest of
the queue. Only the fields you send (`title`, `path`, `previewUrl`, `liveUrl`, `primaryActionLabel`, `cone`) are
written — anything you omit keeps its current value, and the item's `status` is
never modified, so a published or deferred card does not silently revert to
pending. Existing comments on the card are preserved.

A card whose primary action/Defer lick is still in flight (awaiting `update-status`)
stays disabled across the re-render, so an `ensure-item` cannot re-enable its
buttons and invite a duplicate lick.

```bash
# Repoint an existing card at a readable path, leaving title/status/comments alone
review send '{"action":"ensure-item","id":"page-1","path":"/home/drafts/security.md"}'
```

Use this instead of re-sending `load-items` when you only need to fix one card.

## Lick Events

The sprinkle fires these licks back to its owner cone:

| Action | Data | When |
|--------|------|------|
| `publish` | `{ id, path, url }` | User clicks the primary action (Approve by default, Publish for AEM). Passes Layer-B `target` set to the card's filing `cone` when present. |
| `comment` | `{ id, path, url, comment }` | User submits a comment. Passes `target` from the card's `cone` when present. |
| `defer` | `{ id, path, url }` | User clicks Defer. Passes `target` from the card's `cone` when present. |
| `submit-revisions` | `{ id, path, url, format, batchId, revisions: [{ id, text, note, anchor }] }` | User explicitly sends saved comments to the agent. Passes `target` from the card's `cone` when present. `format` is `live` for a live page, whose anchors carry `source: "page"`, `url` and `selector`. |
| `annotations` | `{ frame, url, documents, annotations }` | Sent by seven itself (not the panel) with slicc-extension, once per batch the page's editor sends. Record-only: the same comments reach the panel as drafts, and the user's `submit-revisions` is the request to act. |
| `toggle-review-mode` | `{ active:bool }` | User toggles the **Pin Review** button |
| `toggle-speck` | `{ active:bool }` | User toggles the **Speck Fix** button |
| `comment-done` | `{ num, done, itemId, cid }` | User clicks the ✓/✗ "done" button on a comment line (only fired for pin comments, which carry `num`) |
| `pins` | `{ url, pins:[...] }` | Reply to a `request-pins` message — the durable marker objects stored for `url` (used to seed the overlay on injection) |

The panel accepts these inbound messages (`review send '<json>'`, each is one inbox line):

| Action | Payload | Effect |
|--------|---------|--------|
| `load-items` | `{ items:[...] }` | Replace the queue |
| `update-status` | `{ id, status }` | Set item status (pending/published/deferred) |
| `open-file` | `{ path, title, id? }` | Open the same iframe preview used by queue cards |
| `revisions-result` | `{ batchId, status: "applied" or "failed", message? }` | Acknowledge a batch; applied comments are retained, failed comments become retryable drafts |
| `add-comment` | `{ id, comment, num? }` | Append a comment to an item's log. A numeric `num` marks it as a *pin* comment (links to a page marker) |
| `ensure-item` | `{ id, title?, previewUrl?, liveUrl?, path?, primaryActionLabel?, cone? }` | Upsert only supplied fields; preserve status, comments, and other cards (see the upsert example above). `cone` is the filing cone folder; cone-bound licks pass it as `slicc.lick({ target })`. |
| `set-comment-done` | `{ id, num, done }` | Set a comment line's done-state directly by `num` (crosses it off / un-crosses). Used to restore done-state when re-populating comment lines from the durable store; complements `comment-done` (the lick fired when the user clicks the ✗ button) |
| `add-pin` | `{ id, comment, num, pin }` | Append the comment and persist the positional marker by `pin.url`; use for page pins |
| `set-pin-done` | `{ url, num, done }` | Persist a pin's done-state in the durable store (echo this when handling a `comment-done` lick for a pin so the store stays in sync) |
| `request-pins` | `{ url }` | Ask the sprinkle to emit a `pins` lick with the durable markers stored for `url` (seed-back before injection) |
| `remove-pin` | `{ url, num }` | Delete a single pin from the durable store for `url` AND remove its comment line from the queue |
| `set-review-mode` | `{ active }` | Sync the Pin Review button state |
| `set-speck` | `{ active }` | Sync the Speck Fix button state |
| `clear-pins` | `{}` | Remove all pin comments (those with `num`, or text starting `📍 PIN #`) from every item, and empty the durable marker store |
| `add-findings` | `{ id, source, summary?, severity?, findings? }` | Attach one integration's result to a card (creates the card if missing). Re-running the same `source` replaces that block; other sources stay. See [Integrations](#integrations). |
| `clear-findings` | `{ id, source? }` | Drop one source's findings on a card, or every source if `source` is omitted. |

### Handling revision batches

For `submit-revisions`, deduplicate by `batchId`, verify each quote/anchor against
the current source, then carry out the requested changes. Edit `path`, never a
rendered HTML snapshot. For a URL-only asset, identify the editable source first;
if it is unavailable, return `failed` with an actionable explanation.

After applying the batch, send `revisions-result` with `status:"applied"`, then
reopen/reload the preview to verify the result. On failure, send `status:"failed"`
with a short `message`; the panel preserves the notes and enables retry. Do not
acknowledge success before checking the actual edited source. See
[the protocol and example](references/INLINE-REVIEW.md).

### Handling other licks

Execute the action in the lick yourself, then push the status update:

```bash
review send '{"action":"update-status","id":"<ID>","status":"<STATUS>"}'
```

A `publish` lick resolves to `"status":"published"`; `defer` resolves to `"status":"deferred"`; `comment` needs no status update.

## External browser pages

For an already-open live tab, expand **Tools for an external browser tab**.
Pin Review records location markers; Speck Fix applies explicitly requested
local-page edits. These tools do not control the queue's preview iframe.
Read [EXTERNAL-PAGES.md](references/EXTERNAL-PAGES.md) for setup, overlay
injection, persistence, and Speck bootstrap. The iframe workflow requires no
webhook, separate tab, or Speck worker. For missing or displaced external pins,
read [PIN-REVIEW-INTERNALS.md](references/PIN-REVIEW-INTERNALS.md); for external
page editing setup, read [SPECK-FIX.md](references/SPECK-FIX.md).

## In-flight indicators and failure recovery

`publish` and `defer` show a pulsing in-flight indicator and disable action buttons until the agent sends a matching `update-status`. The template supports three statuses: `pending`, `published`, `deferred`.

- **Success** — send `update-status` with `"published"` or `"deferred"` to clear the indicator.
- **Failure** — send `update-status` with `"status":"pending"` to revert the card so the user can retry. Report the failure detail to the user in chat (not via the sprinkle message field, which is not rendered):
  ```bash
  review send '{"action":"update-status","id":"page-1","status":"pending"}'
  ```
- **Timeout** — if the agent does not respond in time, push `"status":"pending"` to avoid a stuck UI.

## Integrations

Other skills attach checks to the review backlog the same way monday sources attach inbox items: a `review` sub-command that writes one JSON object to stdout. The contract lives in [`references/SOURCE_PROTOCOL.md`](references/SOURCE_PROTOCOL.md).

```bash
review sources
review ingest --path /home/drafts/page.md --id page-1
review ingest pangram --path /home/drafts/page.md --dry-run
```

`review ingest` discovers `pangram` and `check-llm-cliches` on PATH (both optional; missing commands are skipped), runs `[cmd] review --path PATH`, then `ensure-item` + `add-findings` in the panel. Each source appears as a collapsed disclosure showing its name and severity. Expand it to read the source's summary and finding rows, including summary-only results. Findings and external-tab tools use the same chevron style as Loose ends; mouse, Enter, and Space use native disclosure behavior. The queue works with zero integrations installed.

To add a source: implement `[cmd] review --path PATH [--id ID]`, then either name it (`review ingest mysource --path FILE`) or add it to `KNOWN_INTEGRATIONS` in `scripts/review`.

## AEM Source

Populate the review backlog from an AEM site by diffing the preview and live
content trees. Requires `aem-ext` (the `aem` skill) with a valid credential.

```bash
# Populate backlog with all unpublished and stale pages:
review sweep --org ai-ecoverse --site slicc-website

# Dry-run (print cards, don't touch the sprinkle):
review sweep --org ai-ecoverse --site slicc-website --dry-run

# Enrich a single selected card via the status endpoint:
review ingest aem-ext --path /drafts/wac-demo.md --org ai-ecoverse --site slicc-website
```

`review sweep` calls `aem-ext sweep`, which walks the `preview/` and `live/`
partition trees via the Admin API (O(folders) calls, not O(pages)), follows
`links.next` pagination to avoid the silent 100-item truncation trap, and diffs
the results. Each never-published or stale page becomes an `ensure-item` card
with `previewUrl` set. Binary assets (PDF, images, etc.) are excluded by
default; use `--include-assets` to include them.

For visual review of a card, use Pin Review on the card's `previewUrl` tab —
the only option that provides full rendered fidelity. See
[`references/AEM-SOURCE.md`](references/AEM-SOURCE.md) for the full design
including the renderer options analysis.
