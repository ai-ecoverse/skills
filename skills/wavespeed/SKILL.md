---
name: wavespeed
description: |
  Generate and edit images, create videos, and synthesize speech with WaveSpeed AI's
  hosted models, through the `wavespeed` CLI. Use when the user wants to generate images
  from text prompts, edit an image, create videos from images, synthesize speech, or work
  with any WaveSpeed AI model. Triggers on requests like
  "generate an image of...", "create a video from this image", "make speech audio",
  "use wavespeed to...", "text to image", "image to video", "text to speech",
  or any mention of WaveSpeed AI, Flux, Wan 2.6, Seedream, or other WaveSpeed-hosted models.
  Also use this skill when the user asks to generate visual or audio content and no other
  generation API or skill is available — WaveSpeed can serve as the fallback generation platform.
allowed-tools: bash
---

# WaveSpeed AI — Generate Images, Videos, and Speech

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `wavespeed` to the
`#!/usr/bin/env jsh` script `scripts/wavespeed.jsh`. It needs no other package.

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v wavespeed
```

## Authentication

```bash
wavespeed auth <key>        # once; keys are at https://wavespeed.ai/accesskey
wavespeed auth --show       # verify (masked)
```

Auth resolves in order: `--key` → `$WAVESPEED_API_KEY` → the stored key. The key is stored in
`$XDG_STATE_HOME/wavespeed/auth.json` (default `~/.local/state/wavespeed/`, directory 0700,
file 0600), outside the package folder, so an update keeps it. A key an older version saved in
`scripts/.config` moves there on first use. The key is never printed in full.

## Workflow

1. **Pick a model** from the table below, or search the catalog: `wavespeed models <term>`.
2. **Read its inputs**: `wavespeed schema <model_id>` prints the required and optional fields,
   types, defaults and allowed values. Parameter names differ between models, so don't guess.
3. **Upload local files** the model needs: `wavespeed upload ./source.jpg` prints a URL to pass
   as the `image` or `audio` input.
4. **Preview**: `wavespeed run <model_id> --input k=v …` prints the price and the exact request,
   and submits nothing. Check both, and get the user's OK for the price.
5. **Submit**: the same command with `--confirm --wait --out <file>`. For a long video, submit
   with `--confirm` alone and use `wavespeed status <task_id>` and `wavespeed get <task_id>`, or
   `--webhook`.
6. **Deliver**: show the user the output URL or the saved file. URLs expire after 7 days.

### Text to image

```bash
wavespeed run wavespeed-ai/flux-dev --input prompt="A cat wearing a space suit, photorealistic" \
  --input size="1024*1024" --input num_inference_steps=28              # preview
wavespeed run wavespeed-ai/flux-dev --input prompt="A cat wearing a space suit, photorealistic" \
  --input size="1024*1024" --input num_inference_steps=28 --confirm --wait --out ~/cat.png
```

### Image to video

```bash
image=$(wavespeed upload ~/source.jpg)
wavespeed run alibaba/wan-2.6/image-to-video --input image="$image" \
  --input prompt="Slowly panning across the scene" --input duration=5 \
  --confirm --wait --poll-interval 5 --timeout 900 --out ~/pan.mp4
```

## Recommended models by task

When the user doesn't name a model, choose a sensible default from this table.

| Task | Recommended Model | Model id | Notes |
|------|-------------------|-----------------|-------|
| **Text-to-image** | Flux Dev | `wavespeed-ai/flux-dev` | Good balance of quality and speed |
| Text-to-image | Seedream 3.0 | `bytedance/seedream-3.0/text-to-image` | High quality, newer |
| Text-to-image | Nano Banana 2 | `google/nano-banana-2/text-to-image` | Google's model, supports web search |
| Text-to-image (fast) | Flux Schnell | `wavespeed-ai/flux-schnell` | Fastest, cheapest ($0.003) |
| **Image-to-video** | Wan 2.6 | `alibaba/wan-2.6/image-to-video` | Reliable, 5-15s duration |
| Image-to-video | Seedance v1.5 Pro | `bytedance/seedance-v1.5-pro/image-to-video` | Higher quality motion |
| Image-to-video | Veo 3.1 | `google/veo-3.1/image-to-video` | Premium quality |
| **Text-to-video** | Wan 2.6 T2V | `alibaba/wan-2.6/text-to-video` | Direct text-to-video |
| Text-to-video | Sora 2 | `openai/sora-2/text-to-video` | OpenAI's video model |
| **Text-to-speech** | Minimax Speech 2.6 HD | `minimax/speech-2.6-hd` | Emotion + voice cloning |
| Text-to-speech | ElevenLabs | `elevenlabs/elevenlabs/text-to-speech` | Multi-language |
| **Image editing** | Seedream Edit | `bytedance/seedream-edit/image-to-image` | Instruction-based editing |
| Image editing | FLUX Kontext | `wavespeed-ai/flux-kontext-max/text-to-image` | Context-aware generation |

The catalog changes. If a model id is unknown, find the current one with
`wavespeed models <provider>`.

## Commands

```
wavespeed auth <key> | --show
wavespeed models [term] [--limit N] [--all]
wavespeed schema <model_id>
wavespeed upload <file>
wavespeed run <model_id> [--input k=v ...] [--json-input <file>] --confirm
              [--wait [--poll-interval s] [--timeout s] [--out path]]
              [--webhook [name]] [--dry-run]
wavespeed status <task_id>
wavespeed get <task_id> [--out path] [--index n]
wavespeed reconcile [--status s] [--model id] [--since 24h] [--page-size n] [--page n]
wavespeed webhook create [--name name] | list | secret [--reveal]
wavespeed api <METHOD> <path> [--data '<json>'] [--query k=v ...]
```

Every command takes `--json`.

- `models` filters `model_id` itself, because the API ignores `?search=` and returns the whole
  catalog (~1020 models).
- `get` without `--out` saves to a new temporary folder and prints the path. With `--json` it
  downloads only when `--out` is given.
- `reconcile` lists recent tasks by status, model and age, for when a task id or a callback was
  lost.
- `api` reaches any other endpoint of `https://api.wavespeed.ai`, by path or full URL. Any other
  host, plain `http:` included, is refused before anything is sent. A trailing `/` is dropped from
  the path, because WaveSpeed only redirects such paths.
  It has no `--confirm` gate: a `POST` to a model's path bills at once. Only `GET`s are retried.

Redirects are never followed for a request with the key, so no other host gets it: a command that
meets one exits 1. In a browser the error can't tell a redirect from an unreachable host, so it
names both. Outputs are downloaded without the key, and there redirects are followed.

### `run` spends money and requires `--confirm`

- **Without `--confirm`** it prints a preview — model id, the catalog price per run, the
  fully resolved request body, the webhook — and **submits nothing** (exit 0).
  With `--json` the preview is `{"preview":true,"submitted":false,...}`, so a scripted
  caller can tell a preview from a submission.
- **With `--confirm`** it submits, once. WaveSpeed has no idempotency key, and a submit that fails
  with a 5xx, a timeout or a dropped connection
  [may still have been created and billed](https://wavespeed.ai/docs/errors-retries-timeouts).
  `run` then exits 1 and names the `wavespeed reconcile` command that looks for the task. Run that
  first, and submit again only if the task isn't there.
- `--dry-run` forces preview mode even when `--confirm` is present, for re-checking a
  request before paying for it.
- Every model input goes in `--input k=v` or `--json-input`. A bare `prompt=x`, a flag `run`
  doesn't know (`--prompt x`) or a value after `--confirm` exits 1 and sends nothing.

### Exit codes, machine-readable output, flag validation

- `run --wait --json` writes **only** the final JSON to stdout; the submission line and
  per-status progress go to stderr, so `wavespeed run ... --wait --json | jq` works. With
  `--out` the JSON also has `saved`, the file.
- A terminal `failed`/`cancelled`/`timeout`/`deleted` status still prints the JSON and then
  **exits nonzero**, and so does `get --json` on a task that isn't completed.
- `--poll-interval` and `--timeout` must be positive numbers of seconds. They and `--out` need
  `--wait`; without it `run` warns and ignores them.
- `--json-input` is decoded as UTF-8, so non-ASCII prompts ("Grüße aus Potsdam", emoji) reach
  the API intact.

### Array inputs

Repeat `--input` for array-typed fields; a single occurrence of an array field is still
wrapped correctly:

```bash
wavespeed run alibaba/wan-2.6/reference-to-video-flash \
  --input reference_files=<url1> --input reference_files=<url2> \
  --input audio=<url> --input duration=5 --input enable_audio=false --confirm --wait
```

### Webhooks instead of polling

A webhook reports a long job's completion as a lick for the cone:

```bash
wavespeed webhook create                 # once; prints the ntfy sub line to keep running
ntfy sub wavespeed 'agent send cone --lick=webhook --source wavespeed "$NTFY_RAW"' &
wavespeed run alibaba/wan-2.6/image-to-video --input image=<url> --webhook --confirm
```

- `webhook create` runs `slicc ntfy setup`, makes a hook on SLICC's gateway (`ntfy.sliccy.ai`),
  signed with your account's WaveSpeed webhook secret, and writes `~/.slicc/webhooks/<name>.json`.
  The gateway refuses a callback without a valid WaveSpeed signature. Running it again reuses the
  hook. If `slicc ntfy setup` prints a policy for root to add, add it first.
- Callbacks arrive only while `ntfy sub` runs. To keep it across reloads, move it to a
  `subscribe:` entry in ntfy's `client.yml` and add `@reboot ntfy sub --from-config` to your crontab.
- After you rotate the WaveSpeed secret, delete the hook (`slicc ntfy hook rm <name>`) and create
  it again.
- Licks always go to the cone, so `--scoop` is refused. The cone can hand the result to a scoop.
- The hook URL is a secret: no command prints it, and it is redacted from `--json` output and
  errors. `webhook secret` prints the signing secret masked; `--reveal` prints it in full, so
  don't use that in an agent session.
- Treat a callback as a notification: check it with `wavespeed status <task_id>`. If one never
  comes, use `wavespeed reconcile --since 24h`.

## Generation gotchas

- **`enable_audio` vs your own audio.** On the wan reference-to-video models, `audio` only
  *guides* lip motion; with `enable_audio: true` (the default) the model **synthesises its
  own output audio**. Set `enable_audio: false` and mux your real track in afterwards.
- **Output aspect follows input aspect** on `sync/lipsync-3/avatar`: a 768x1363 still yields
  a 768x1363 video. Feed it a portrait still for vertical output instead of cropping.
- **A contact sheet is not a multi-reference trick.** Stitching four poses into one image
  made `lipsync-3/avatar` animate all four faces in unison. Models that genuinely accept
  multiple references expose an array field — check `schema` first.
- Uploaded files and outputs expire after 7 days.

## Error handling

| HTTP code | Meaning | Action |
|-----------|---------|--------|
| 401 | Bad API key | Ask the user to check their API key |
| 429 | Rate limited | Reads and uploads are retried automatically. A submit isn't: no task was created, so wait and run it again |
| 400 | Bad parameters | Compare the inputs with `wavespeed schema <model_id>` |
| 5xx | Server error | Reads and uploads are retried automatically; then report it to the user. After a failed submit, run `wavespeed reconcile` before you submit again |
