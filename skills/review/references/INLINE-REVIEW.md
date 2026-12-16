# Inline asset review

The queue's single Preview button and `open-file` message use the same iframe.
HTML keeps its document styles; Markdown is rendered as a document; `.fountain`
uses `fountain render <path> --json` from Save the Cat. A renderer returns
`{html, title, format, renderer, path}`. The source remains the edit target.

Review uses an iframe with `sandbox="allow-scripts"` and no `allow-same-origin`, so the
preview has an opaque origin of its own and the panel never reaches into its DOM.
It removes scripts, nested frames, event handlers, refresh directives, and unsafe
navigation, then injects one script under a per-preview CSP nonce: the panel's
glue (`previewAnnotator` in `templates/review.shtml`) and mcpcat's annotation editor
(`overlay/annotations.js`). Local image
and stylesheet paths resolve relative to the source. Remote HTML is fetched
through SLICC with relative resources based on its URL. Script-driven state and
interactive embeds are not reproduced; use the external browser tools to review
those live states. The preview does not silently open another tab.

## The injected editor

The glue marks `<body>` `oai-annotation-container-text`, so the editor turns a text
selection into a text comment, and asks the editor (`<channel>:request`) for an element
comment when a block is clicked or a focused block gets Enter. It records the panel
anchor of each pick and adds it to the saved annotation as `review`. Frame and panel
talk only by `postMessage` on a random per-preview channel, and the panel only accepts
messages from its current preview window:

| From | `type` | Meaning |
| --- | --- | --- |
| preview | `ready` | the editor runs; the panel answers with `theme` and `paint` |
| preview | `editor` | an editor message: `annotation`, `discard`, `submit` (with `ids`) or `mode` |
| preview | `jumped` | `found: false` when a comment's passage changed |
| panel | `theme` | the preview's theme CSS |
| panel | `paint` | the anchors of open comments, to mark |
| panel | `jump` | scroll to and select one anchor |

Only `submit` turns annotations into drafts, as for a live page; one with a `review`
anchor keeps it (and no `source: "page"`), so its quote can be found again.

`build/` regenerates `overlay/annotations.js` from the pinned `@ai-ecoverse/mcpcat`
(`cd skills/review/build && npm install && npm run build`), and CI fails when the
committed file differs. The file is mcpcat's `annotationEditor`, Apache-2.0.

## Drafts and anchors

Comments are stored in `state.documents`, keyed by `path:<source path>` or
`url:<source URL>`. Legacy `state.annotations` migrates to its original document.
Switching cards never clears drafts. Initialization waits for saved state; older
standalone hosts that omit `sprinkle-init` hydrate from the same-origin host
store before enabling writes. An inaccessible or corrupt store is never
replaced with an empty queue. Each note contains a stable note ID, original
text, comment, and an anchor:

```json
{
  "selector": "#fountain-7",
  "quote": "Somebody is still out there.",
  "elementText": "Somebody is still out there.",
  "prefix": "",
  "suffix": "",
  "kind": "text",
  "tag": "p",
  "scene": "INT. OBSERVATORY - NIGHT",
  "token": "7"
}
```

HTML/Markdown anchors have empty scene/token fields. DOM paths are hints, not
proof: Review checks the element text before restoring a marker and only falls
back to a unique matching passage. After a changed or ambiguous passage, the
original quote remains in the comment. The agent must also verify source text
before editing. A generated DOM selector never authorizes editing a similarly
positioned element whose content no longer matches.

## Explicit dispatch

Saving notes emits no edit request. Clicking Send to agent emits:

```json
{
  "action": "submit-revisions",
  "data": {
    "id": "review:/home/drafts/draft.fountain",
    "path": "/home/drafts/draft.fountain",
    "url": "",
    "format": "fountain",
    "batchId": "unique-batch-id",
    "revisions": [{"id":"note-id","text":"Somebody is still out there.","note":"Make Mara sound less certain.","anchor":{}}]
  }
}
```

The panel marks these notes as sent before dispatch, disables duplicate sends,
and retains them across reloads. Additional drafts form a new batch. The owning
agent/scoop must record handled batch IDs so replayed events do not apply edits
twice. Acknowledge the batch after checking the source change:

```sh
review send '{"action":"revisions-result","batchId":"unique-batch-id","status":"applied"}'
```

If the source cannot be changed, return a failure. The panel returns those notes
to draft state and displays the explanation so the user can retry:

```sh
review send '{"action":"revisions-result","batchId":"unique-batch-id","status":"failed","message":"The source moved. Restore the file before retrying."}'
```

The source is re-read on Reload; no generated output or stale preview is written
back. For Fountain, edits always target `.fountain`, not an exported `.html`.
