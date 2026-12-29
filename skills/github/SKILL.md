---
name: github
description: >
  Interact with GitHub via gh.jsh — a GitHub CLI for SLICC agents that accepts the real
  GitHub CLI's syntax (--title/--body, -R owner/repo, --json [fields], --jq, --help on every
  command) as well as its own positional forms.
  Use for any GitHub task: listing, viewing, diffing, or editing pull requests, checking CI
  and failed job logs, merging/queueing PRs, posting comments, checking out branches,
  viewing issues, workflow runs, releases, searching PRs or issues, managing Actions variables,
  creating branches, pushing file content, archiving/cloning repos, marking PRs ready
  for review, managing org-owned Projects (v2), or calling any GitHub API endpoint directly.
  Trigger on "list open PRs", "show the PR diff", "search issues", "check CI",
  "why did CI fail", "merge this PR", "what issues are open", "has this been filed",
  "show the latest release", "comment on PR #42", "set a repo variable",
  "create a branch", "push this file", "list my GitHub projects", "clone this repo",
  "mark PR ready for review", "merge queue".
allowed_tools:
  - bash
---

# gh — GitHub CLI for SLICC agents

`gh` wraps the GitHub REST API with formatted output, `--json` machine output, and sensible
defaults. No `curl | jq` pipelines.

Run `gh --help`, `gh <command> --help` or `gh <command> <subcommand> --help` — every command
is self-documenting, and help plus `gh version` work without a GitHub token. Full reference:
[`references/COMMANDS.md`](references/COMMANDS.md).

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `gh` to the
`#!/usr/bin/env jsh` script `scripts/gh.jsh`, which loads the `pr-watch-filter.js`,
`assign-field.js` and `pr-edit.js` modules next to it. It needs no other package.

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v gh
```

## Authentication

```bash
jerk github create                                 # sign in through gh
gh auth                                            # which account gh uses
```

Precedence: `skill.token('github')` (jerk's `github` provider, where `GH_TOKEN` and
`GITHUB_TOKEN` win) → `git config github.token` → `$GITHUB_TOKEN`. Extra scopes when
needed: `workflow` (editing `.github/workflows/`), `delete_repo`, `admin:org`, `project`
(all `project` subcommands):

```bash
jerk github create --scope workflow
```

## Syntax

Both syntaxes work for every command — the upstream flag form and this CLI's positional form:

```bash
gh pr create --title "T" --body "B" --head my-branch --base main -R owner/repo
gh pr create "T" "B" my-branch --base=main owner/repo
```

| Situation | Behaviour |
|---|---|
| Flag and positional both usable | The flag wins |
| Same value twice (`-R owner/repo` **and** trailing `owner/repo`) | Error, never a silent pick |
| Unrecognised flag | Warned on stderr and passed through as a positional; `pr edit` rejects it before mutation |
| `--` | Ends flag parsing |

Repo defaults to the current git remote `origin`; override with `-R owner/repo` or the
trailing positional. `--json [fields]` (+ `--jq`/`-q`) is available on the read commands and
`pr edit`; bare `--json` emits all fields, unknown fields error with the valid list.

## Workflows

### Open a PR

```bash
gh branch create my-feature owner/repo
gh content put src/index.js ./index.js "Add entry point" --branch my-feature -R owner/repo
gh pr create --title "My title" --body "PR body" --head my-feature -R owner/repo
```

`pr create` prints the new PR number — capture it and reuse that exact number below.

### Read a PR diff

```bash
gh pr diff <num> -R owner/repo
```

Prints a unified diff of the files the PR changes. A missing PR exits 1 with a clear error
and empty stdout. Use this before merge, and when checking a diff for accidentally-committed
secrets.

### Search issues (including duplicate-check)

```bash
gh search issues "playwright upload binary" -R owner/repo
gh issue list --search "playwright upload binary" -R owner/repo
```

`search issues` queries GitHub issue search. `issue list --search` maps onto the same API
instead of returning an unfiltered list.

### Edit a PR

```bash
gh pr edit <num> --title "New title" --body-file ./body.md --base main -R owner/repo
gh pr edit <num> --add-label ready --remove-assignee old-user -R owner/repo
gh pr edit <num> --add-reviewer user --add-reviewer org/team --milestone v2.0 -R owner/repo
gh pr edit <num> --title "New title" --json number,title,url -R owner/repo
```

`pr edit` requires a numeric PR number and at least one edit flag. It supports title,
body/body-file, base, milestone changes, and additive/removal label, assignee, and reviewer
updates; body files are sent verbatim, including a trailing newline. `--json [fields]` returns
the updated PR, and unknown flags are rejected before mutation. See the command reference for
the exact flag list. Project flags and implicit, branch, or URL selectors are not supported.

### Check CI, and diagnose it when red

```bash
gh pr checks <num> -R owner/repo                     # per-check status
gh pr view <num> --json statusCheckRollup,mergeable  # machine-readable
gh run list -R owner/repo                            # find the run id
gh run view <run_id> --log-failed -R owner/repo      # the failing job's log
```

`gh pr checks` exits `0` when everything passed, `1` on failure (or no checks at all) and
`8` while checks are still running — so the merge can be gated on it:

```bash
gh pr checks <num> -R owner/repo && gh pr merge <num> --squash --delete-branch -R owner/repo
```

### Merge, including through a merge queue

```bash
gh pr merge <num> -R owner/repo                    # queue if the base has one, else merge directly
gh pr merge <num> --merge-action direct_merge      # or merge_queue; --admin also bypasses rules
gh pr merge <num> --auto -R owner/repo             # merge when requirements are met
gh pr merge-status <num> <uuid> --wait             # follow a request later (shim-only)
gh pr queue [branch] --json -R owner/repo          # queue entries: position, state (shim-only)
```

`pr merge` uses GitHub's async merge API, pinned to the head it just read (a push in between
cancels the merge), and waits up to `--timeout` (120 s) for the result:

| Exit | Result |
|---|---|
| `0` | merged (prints the merge commit), or enqueued — in the queue, **not merged yet** |
| `1` | failed (prints GitHub's message), or not mergeable (closed, draft) |
| `8` | still pending — prints the `gh pr merge-status` command to check later (24 h) |

`--disable-auto` leaves the queue or disables auto-merge. `--delete-branch` runs only after a
merge. `--sync` forces the old synchronous merge (e.g. GitHub Enterprise Server).

### Stay in the loop on a PR without polling

```bash
gh pr watch <num>      # the PR's review, comment and CI events become licks in the cone
gh pr unwatch <num>    # tear it down once the PR is merged or closed
gh pr ready <num>      # mark a draft PR ready for review; --undo reverts to draft
```

`pr watch` needs SLICC 7 (`slicc` and the `ntfy` package) and a token that may manage the
repo's webhooks. It makes a signed hook on SLICC's ntfy gateway and registers it as a GitHub
repo webhook, so it mutates the repo. It writes `~/.slicc/webhooks/<name>.json` (target
cone), adds the topic to the one `gh pr watch-event` entry under `subscribe:` in ntfy's
`client.yml`, and keeps `ntfy sub --from-config` running, with an `@reboot` crontab line for
reloads. Events are filtered to the target PR before they reach the cone; `--filter <js>`
adds a predicate on `{body, headers}` that must also pass. Running it again changes nothing
but `--filter`. `--scoop` is refused: webhooks go to the cone. Before reacting to a lick,
re-check the PR's live state; see
[`references/webhook-pr-monitoring.md`](references/webhook-pr-monitoring.md) for the
self-echo-detection pattern and the stop condition.

## Mutating and destructive operations

`pr edit`, `pr merge`, `pr close`, `pr ready`, `issue close`, `branch delete`, `repo archive`,
`content put`, `vars set` and `pr watch`/`pr unwatch` change remote state. Before running one, confirm the
target with its read counterpart (`gh pr view <num>`, `gh pr checks <num>`,
`gh branch`/`gh repo view`) — and never act on a PR number you have not just read back.

## MCP server passthrough

`gh mcp` is an authenticated passthrough to GitHub's remote MCP server at
`api.githubcopilot.com/mcp/`. It exposes Copilot-specific tools (e.g.
`assign_copilot_to_issue`, `request_copilot_review`, `create_pull_request_with_copilot`)
that have no REST API equivalent.

```bash
gh mcp tools                                        # list available MCP tools
gh mcp call get_me                                  # invoke a tool
gh mcp call get_file_contents -F owner=octocat -F repo=Hello-World -F path=README.md
gh mcp server-card                                  # show the MCP server card
gh mcp raw tools/list --init                        # raw JSON-RPC escape hatch
```

**Auth:** the managed `skill.token('github')` is domain-locked to `api.github.com` and
cannot reach `api.githubcopilot.com`. Provide a PAT separately:

```bash
export GITHUB_MCP_TOKEN="ghp_…"
# or persistently:
git config gh-mcp-token "ghp_…"
```

See [`references/mcp.md`](references/mcp.md) for the full subcommand reference.

## References

- [`references/COMMANDS.md`](references/COMMANDS.md) — every command, flag and `--json` field
- [`references/webhook-pr-monitoring.md`](references/webhook-pr-monitoring.md) — event-driven PR watching
- [`references/gotchas.md`](references/gotchas.md) — quirks when bypassing `gh` for raw API calls

| Symptom | Quick fix |
|---|---|
| Hand-built JSON body → `400 Problems parsing JSON` | Use `gh api --input file.json`, `-f key=value` or `-F key=@file` |
| Uploaded files arrive as mojibake | Read the bytes with `fs.promises.readFile(path)`, send `.toString('base64')` |
| Need to commit a symlink | Git Data API with `mode: 120000` |
