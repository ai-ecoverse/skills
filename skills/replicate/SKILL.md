---
name: replicate
description: |
  Interact with Replicate.com via its HTTP API — run models, list and inspect models
  and versions, manage predictions and trainings, browse hardware and collections,
  and make raw authenticated API calls. Use when the user wants to run an AI model
  on Replicate, check prediction status, browse available models, manage trainings,
  inspect model schemas, or automate any Replicate workflow from the shell.
  Triggers on "replicate", "run a model on replicate", "replicate prediction",
  "replicate training", "replicate model schema", "list replicate models", or
  any request involving Replicate.com workflows.
allowed-tools: bash
---

# Replicate — CLI Client for Replicate.com

Run AI models, manage predictions and trainings, and interact with the full
Replicate HTTP API from the shell with the `replicate` command.

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `replicate` to the
`#!/usr/bin/env jsh` script `scripts/replicate.jsh`. It needs no other package.

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v replicate
```

## Step 1: Authenticate

Get a token at https://replicate.com/account/api-tokens (format: `r8_...`).

Store it for this session and all future sessions:

```bash
replicate auth login r8_<your-token>
```

Or set it for the current shell only:

```bash
export REPLICATE_API_TOKEN=r8_<your-token>
```

The script resolves the token in priority order:
1. `--token <t>` flag on the command
2. `REPLICATE_API_TOKEN` environment variable
3. Token stored by `replicate auth login`

The stored token is in `$XDG_STATE_HOME/replicate/auth.json` (default
`~/.local/state/replicate/`, directory 0700, file 0600), outside the package folder, so
an update keeps you logged in. A token an older version saved in `scripts/.config` moves
there on first use. `replicate auth` says whether one is stored, `replicate auth token`
prints it masked, and `replicate auth logout` removes it.

## Step 2: Choose What to Do

### Run a model

`replicate run` requires `--confirm` before POSTing (prevents accidental billable runs).
Use `--dry-run` to inspect the resolved request without submitting it. `--confirm`,
`--dry-run`, `--no-wait` and `--json` take no value and can stand anywhere, before the
inputs too. `--confirm=<anything but true or false>` exits 1 and submits nothing.

Inputs are `key=value`, without dashes. `replicate run <model> --prompt x --confirm`, or any
other flag `run` doesn't know, exits 1 and submits nothing. So does `--version` or `--token`
without a value or given twice.

`run --confirm` submits once and never retries. After a 5xx or a dropped connection the
prediction may still exist and be billed, so look for it before you submit again:

```bash
replicate prediction list         # newest first: id, status, model, created_at
replicate prediction get <id>     # the output of the one you find
```

Submit again only if it isn't there. If `run` fails while it waits, the error names the
prediction it already created: follow that id, don't run again.

```bash
# Preview what would be submitted (no prediction created; with --json: {"preview": true, "submitted": false, …})
replicate run black-forest-labs/flux-schnell prompt="a photo of a cat astronaut"

# Actually create the prediction
replicate run black-forest-labs/flux-schnell prompt="a photo of a cat astronaut" --confirm

# Specify a version explicitly
replicate run stability-ai/sdxl:7762fd07 prompt="a lighthouse at dusk" num_outputs=2 --confirm

# Run and get raw JSON output (nonzero exit if failed/canceled)
replicate run stability-ai/sdxl prompt="a lighthouse" --json --confirm

# Run without waiting (returns prediction ID immediately)
replicate run stability-ai/sdxl prompt="test" --no-wait --confirm

# Inspect the full request body without POSTing
replicate run stability-ai/sdxl prompt="test" --dry-run
```

Input values are coerced automatically:
- `num_outputs=2` → number 2
- `disable_safety_checker=true` → boolean true
- `extra={"key":"val"}` → parsed as JSON object
- `prompt="a cat"` → string (quotes optional in shell)

**Forcing a specific type** — use `key:TYPE=value` to override auto-coercion:
- `prompt:str=00123` → string `"00123"` (keeps leading zeros, prevents number coercion)
- `steps:num=5` → number `5`
- `enabled:bool=false` → boolean `false`
- `opts:json={"a":1}` → object `{ a: 1 }`

This is especially useful when a string value looks like a number (`"007"`, `"1e3"`) or
looks like a boolean (`"true"` as a literal string to a text model).

The command uses `Prefer: wait=60` for single-call sync mode (up to 60s), then falls
back to polling every 2 seconds until `succeeded`, `failed`, or `canceled`.

### Inspect a model

```bash
# Model overview
replicate model get stability-ai/sdxl
replicate model get black-forest-labs/flux-schnell

# List all versions
replicate model versions stability-ai/sdxl

# Show input/output schema (from OpenAPI spec in the version)
replicate model schema stability-ai/sdxl
replicate model schema stability-ai/sdxl:7762fd07cf82c948538e41f63f77d685e02b063e37e496e96eefd46c929f9bdc
```

### Browse public models

```bash
# First page of public models
replicate models list

# Search models (beta — uses /v1/search)
replicate models search "flux lora portrait"
replicate models search "text to speech" --limit 20    # default 10
```

### Manage predictions

```bash
# List your predictions
replicate prediction list

# Show a specific prediction (with output URLs and tail of logs)
replicate prediction get <prediction_id>

# Cancel a running prediction
replicate prediction cancel <prediction_id>
```

### Manage trainings

```bash
replicate training list
replicate training get <training_id>
```

### Hardware, deployments, collections

```bash
replicate hardware list         # Available GPU/CPU SKUs for model creation
replicate deployment list       # Your deployments
replicate collections list      # Curated model collections
replicate collections get generating-images   # Models in a collection
```

### Account

```bash
replicate account               # Show authenticated account info
```

## Step 3: Output

By default the script outputs human-readable formatted text. Add `--json` to any
command to get raw JSON (useful for piping to `jq`):

```bash
replicate prediction list --json | jq '.[0].output'
replicate model get stability-ai/sdxl --json | jq .latest_version.id
```

## Raw API Access

Call any endpoint with `replicate api`:

```bash
# GET with a path
replicate api /account
replicate api GET /models/stability-ai/sdxl
replicate api /models/stability-ai/sdxl/versions

# POST with a JSON body
replicate api POST /predictions --data '{"version":"...","input":{"prompt":"test"}}'

# Query parameters: repeat --query
replicate api /search --query query=flux --query limit=5
```

`replicate api POST` has no `--confirm` gate: a `POST /predictions` bills at once.
After a 5xx or a dropped connection it prints the same hint as `run`: check
`replicate prediction list` before you send it again.

Absolute URLs passed to `replicate api` must target `https://api.replicate.com`.
Any other host is rejected to prevent the bearer token being sent elsewhere. For the same reason no
command follows a redirect: it exits 1. In a browser the error can't tell a redirect from an
unreachable host, so it names both.

## Limitations

- **File inputs** (`@path/to/file`) are not supported in this script. Upload files to
  a public URL first, then pass the URL as the input value.
- **Streaming output** (`--stream`) is not implemented. For models that stream token-by-token
  text output, the polling mode captures the final assembled output.
- **Model creation / version push** requires the Cog CLI; this script focuses on the
  inference and management API surface.
- **The `run` code path has not been live-verified** because running models costs real money.
  The create-prediction and poll logic is patterned directly from the official CLI source
  and Replicate HTTP API docs. Live-verify it yourself with an inexpensive model such as
  `replicate run replicate/hello-world text="test"` (free tier, ~1s).

## Error Handling

| HTTP | Meaning | Action |
|------|---------|--------|
| 401  | Invalid token | `replicate auth login <new-token>` |
| 403  | Billing required or private model | Add payment method at replicate.com/billing |
| 404  | Model / version / prediction not found | Check the identifier |
| 422  | Invalid inputs | Run `replicate model schema <owner/name>` to see valid params |
| 429  | Rate limited | Wait a few seconds and retry |
| 5xx or dropped connection | Server or network error | After `run` or a `POST`: check `replicate prediction list` first, and submit again only if the prediction isn't there. A read is safe to repeat. See replicatestatus.com |

## References

- HTTP API docs: https://replicate.com/docs/reference/http
- Official CLI source (Go): https://github.com/replicate/cli
- API token management: https://replicate.com/account/api-tokens
- Replicate docs: https://replicate.com/docs
