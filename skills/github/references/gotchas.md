# GitHub skill — gotchas

Quirks that bite when you go beyond `gh`'s own commands and call the GitHub API by hand. The
skill's main commands route around all of these, so most users never hit them — but if you're
scripting workflows directly, read this first.

## Send JSON bodies through `gh api`

`gh api` builds request bodies itself: `-f`/`--raw-field key=value` builds raw string fields,
while `-F`/`--field` converts booleans, null, and integers and supports `key=@file` (UTF-8) or
`key=@-` (stdin). `--input file.json` (or `--input -`) sends a whole JSON document as the body.
Body fields imply POST unless `-X`/`--method` is explicit. Use `-f key=@mention` for a literal
value beginning with `@`. (`gh api` also accepts `-q`/`--jq` for response filtering.)

For ref manipulation, use the GitHub Git Data API (`gh api /repos/owner/repo/git/refs -X POST …`).

## Reach for `--json` before `gh api` + `--jq`

Most read commands now support `--json [fields]` (+ `--jq`), so structured output rarely needs
the raw passthrough any more:

```bash
gh pr view 42 --json statusCheckRollup,reviews,comments,mergeable
gh pr checks 42 --json name,state,bucket
gh run view 123 --json jobs --jq '.jobs[] | select(.conclusion=="failure") | .name'
```

`--jq` shells out to the real `jq` when it is available and falls back to a built-in
`.a.b` / `.a[].b` path evaluator otherwise, so simple filters work either way. Field names
are matched shape-insensitively (`statusCheckRollup` == `status_check_rollup`) and an unknown
field errors with the list of valid ones — no silent empty output.

## `--help` works on every command

`gh <cmd> --help`, `gh <cmd> <sub> --help` and `gh help <cmd> [<sub>]` all print scoped usage
and exit 0. Help (and `gh version` / `--version`) is intercepted before token resolution
and before argument validation, so `gh pr watch --help` prints usage rather than
complaining about a missing GitHub token or PR number.

## Uploading binary or non-ASCII content via the Contents API

`PUT /repos/owner/repo/contents/<path>` requires a base64-encoded `content` field. `btoa()`
takes Latin-1 only, so `btoa(await fs.promises.readFile(path, 'utf8'))` throws on an em-dash
or emoji, and a binary file read as text is no longer the same bytes. Read the bytes and let
`Buffer` encode them:

```javascript
const fs = require('fs');
const b64 = (await fs.promises.readFile('/tmp/file.md')).toString('base64');

const r = await fetch(`https://api.github.com/repos/owner/repo/contents/${path}`, {
  method: 'PUT',
  headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
  body: JSON.stringify({ message: 'commit msg', content: b64, sha: existingSha, branch })
});
```

`gh content put` reads the local file as UTF-8 text, so use it for text files and the snippet
above for binaries. Verify an upload by fetching
`https://raw.githubusercontent.com/owner/repo/<branch>/<path>` and comparing bytes.

## Creating symlinks via the Contents API

`PUT /repos/owner/repo/contents/<path>` always creates a regular file (mode `100644`). It cannot create a symlink. To add one, use the Git Data API:

Do not use this to wire up tile membership in `ai-ecoverse/skills`: tracked `tiles/*/skills/**` paths are rejected by `tools/check-tessl-layout.mjs`, and a skill joins a tile by being listed in that tile's `.tessl-plugin/plugin.json` only.

```bash
# 1. Get current branch HEAD and tree
HEAD=$(gh api /repos/owner/repo/git/ref/heads/<branch> --jq .object.sha)
TREE=$(gh api /repos/owner/repo/git/commits/$HEAD --jq .tree.sha)

# 2. Create a blob with the symlink target (just the target path text)
BLOB=$(gh api /repos/owner/repo/git/blobs -X POST \
  -f content="../README.md" -f encoding=utf-8 --jq .sha)

# 3. Build a new tree on top of the current tree, with mode 120000 (symlink)
NEW_TREE=$(gh api /repos/owner/repo/git/trees -X POST \
  -f base_tree=$TREE \
  -f tree[0][path]="docs/link-to-readme" \
  -f tree[0][mode]=120000 \
  -f tree[0][type]=blob \
  -f tree[0][sha]=$BLOB \
  --jq .sha)

# 4. Commit and move the ref
COMMIT=$(gh api /repos/owner/repo/git/commits -X POST \
  -f message="add docs/link-to-readme symlink" \
  -f tree=$NEW_TREE -f parents[]=$HEAD --jq .sha)
gh api /repos/owner/repo/git/refs/heads/<branch> -X PATCH -f sha=$COMMIT
```

Mode `120000` is the magic number for symlinks in the Git tree object. The blob content is the literal target path string, no special encoding.
