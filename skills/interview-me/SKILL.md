---
name: interview-me
description: >
  Runs a spoken, recorded voice interview about the user (or their work, project, product
  or research) with xAI's Grok realtime voice, grounded in the user's notes and live web
  and X search. Use this skill whenever the user asks to "interview me", start a "voice
  interview", "practice interview", "record and transcribe a conversation", have "an AI
  interview me about X", set up a "spoken Q&A session", rehearse answers out loud, capture
  a "verbal braindump" as a structured transcript, or otherwise wants a short (1-10
  minute), voice-driven, agent-led conversation that ends with a transcript and an audio
  or video recording. Also use it for follow-ups: change the briefing or topic, pick a
  different voice, let the interviewer ask from the user's documents, adjust the length, or
  find a past interview.
allowed-tools: bash
---

# interview-me

A person talks with an AI interviewer over live audio, optionally on camera, for 1 to 10
minutes (default 5). The result is a folder with the recordings and a timed transcript.

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `interview-me` to the
`#!/usr/bin/env jsh` script `scripts/interview-me.jsh`.

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v interview-me
```

It needs:

- **An xAI account:** `jerk xai create` signs in (if `jerk` is missing, run
  `cd ~ && pnpm add -g @ai-ecoverse/slicc-jerk` first). The command keeps the token; the page only
  gets a key that lasts minutes. Interviews cost money on that account.
- **A linked `slicc` CLI** on the user's computer. The interview runs in a normal browser tab
  that this command serves at `http://<port>.kernel.localhost/`, and only that CLI carries the
  address into SLICC.
- **A microphone.** The user allows it, and the cameras, in that tab. Headphones avoid echo.

## Run an interview

1. **Write the briefing** from what the user said, and tell them what you wrote:
   ```bash
   interview-me brief "Ask about the garden robot I'm building: why, what failed, what's next"
   ```
2. **Start it** in the background, because it runs until the interview is saved:
   ```bash
   d=$(mktemp -d); echo "$d"; interview-me start --json > "$d/result.json" 2> "$d/log" &
   ```
   A tab opens. Tell the user to choose **Enable mic & camera** and then **Start interview**.
3. **When the command ends**, read `result.json`: `sessionDir`, `durationMs`, `userTurns` and
   `endReason`. Exit 1 means that nothing was saved, and the log says why.
4. **Read `transcript.md`** in `sessionDir`, and give the user a summary with the best quotes.

Each `start` is one interview. Closing the tab ends it. If that happened during a recording,
the message names the folder with the unfinished parts: `cat …/human/*.part > human.webm` in it
saves them.

## Settings

```bash
interview-me set voice=ara session_minutes=3 x_search=false
interview-me config
interview-me reset
```

| Key | Meaning |
| --- | --- |
| `voice` | the interviewer's voice (default `eve`); the page's **Advanced** tab plays samples |
| `session_minutes` | 1 to 10 |
| `web_search`, `x_search` | `true` or `false` |
| `web_domains`, `x_handles` | limit the search, separated by commas |
| `kb_path` | folder with notes for local mode (default `~/interviews/kb/`) |
| `kb_mode`, `collection` | `local`, or an xAI collection |

`reset` overwrites the settings at once; run `config` first if the user may want them back. A
change also reaches an open page.

## Questions from the user's notes

- **A few notes:** copy `.md` or `.txt` files to `~/interviews/kb/`, or set `kb_path`. The page
  ranks them against the briefing and gives the interviewer up to 12,000 characters.
- **Many notes:** upload them to an xAI collection, which is searched by meaning. That sends the
  files to xAI, so ask the user first.
  ```bash
  interview-me collections ingest ~/notes my-notes      # prints the collection id
  interview-me collections search <id> "a question the notes answer"
  interview-me set collection=<id>
  ```
  `collections list`, `docs`, `rm-doc` and `delete --confirm` manage them.

The page can read only `.md` and `.txt` files in the user's home, and no hidden folders.

## What is saved

`~/interviews/sessions/<time>/`, readable only by the user (`interview-me sessions` lists them):

| File | Content |
| --- | --- |
| `transcript.md`, `transcript.json` | who said what, and when |
| `human.webm` | the user's voice, with the main camera if there is one |
| `agent.webm` | the interviewer's voice |
| `video/angleN.webm`, `sync.json` | every further camera, and how to align them |
| `session.json`, `diagnostics.json` | settings, timing, and warnings such as a silent microphone |

`remotion-clipper` can cut these into clips.

## References

What we learned from the live API, which its documentation doesn't say. Read them before you
change the page:

- `references/server-side-tool-calls.md`: never answer xAI's own tool calls
- `references/transcription-semantics.md`: how transcripts arrive and get merged
- `references/realtime-connection.md`: session keys and session settings
- `references/steering-mid-session.md`: ending an interview gracefully
- `references/multi-camera-recording.md`: cameras, sync and the zero-frame problem
