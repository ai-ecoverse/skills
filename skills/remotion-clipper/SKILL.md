---
name: remotion-clipper
description: |
  Use this when the user wants to turn long-form interview, podcast, or talking-head
  recordings into short vertical (1080x1920) clips for TikTok/Reels/Shorts: cutting to
  word-exact boundaries, removing filler words and dead air, and laying out interviewer
  + interviewee footage as split-screen or full-frame portrait shots with Remotion.
  Covers three shot types (`split`, `portrait-interviewer`, `portrait-interviewee`),
  an EDL (edit decision list) JSON schema handing cut points from transcription to
  render, and the `remotion` CLI: `inspect` / `validate` / `stage` / `transcode` /
  `render` / `filmstrip`. Triggers on "clip this interview", "cut this into TikToks",
  "vertical video edit", "split-screen interview", "EDL", ".mp4", ".webm", "crop to
  9:16", "talking-head video export". Also load this to inspect a video or audio file's
  dimensions, duration or codec, or to make a contact sheet of a video, without ffmpeg.
allowed-tools: bash
---

# remotion-clipper

Cuts long interview footage into short vertical clips with three fixed shot layouts,
driven by a small JSON EDL (edit decision list). Everything runs in SLICC and the browser:
no ffmpeg, no other machine, and the footage stays on this computer.

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `remotion` to the
`#!/usr/bin/env jsh` script `scripts/remotion.jsh`, and it depends on
[mediabunny](https://mediabunny.dev) for reading and converting media.

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v remotion
```

`render` also needs the `slicc` CLI linked to SLICC on this computer: it opens a page from
its own server at `http://<port>.kernel.localhost/`, which a browser tab reaches only
through that CLI. The page loads React and Remotion from esm.sh. The other commands need
no tab and no CLI.

## End-to-end workflow

1. **Inspect** the source: `remotion inspect footage.webm --json` — dimensions,
   duration, codec.
2. **Author** the EDL JSON (schema below).
3. **Validate**: `remotion validate edl.json`. If validate fails, fix the EDL and
   re-run validate until it passes. Do not stage or render a failing EDL.
4. **Render**: `d=$(mktemp -d)`, then `remotion render edl.json "$d" --out ~/clip.mp4`. It
   stages the sources in that directory first (`remotion stage` does only that part).
5. **Look at it**: `remotion filmstrip ~/clip.mp4 --frames 6 --width 160` writes
   `~/clip-filmstrip.jpg`. Read that picture before you say the clip is right.

If inspect shows a container or codec you need to convert:
`remotion transcode footage.mp4 out.webm`.

## How render works

`render` opens a tab with a page from its own local server. The page loads the footage,
renders the composition with **`@remotion/web-renderer`**, encodes it with the browser's
WebCodecs and sends the movie back. Trimming and layout live in the composition, so in-points
stay exact and nothing is re-encoded twice.

- **The tab comes to the front on purpose.** Chrome slows a hidden tab about 100 times and
  doesn't load its video. If something else takes the front, the render still ends, but late.
- **It closes by itself**, also on an error or ^C. `--timeout <sec>` limits the render
  (default 1800).
- **"could not load the render page"** means no linked `slicc` CLI: ask the user to run
  `slicc` on this computer, then run the same command again.
- **H.264 needs a level that fits the size.** A bare `isConfigSupported` failure for one
  codec string doesn't mean that the browser lacks the codec.

`references/render-target.md` explains the mechanism.

## The EDL schema

Full write-up + worked example: `references/edl-schema.md`. In short:

```json
{
  "fps": 30, "width": 1080, "height": 1920,
  "segments": [
    { "shot": "portrait-interviewer", "durationSec": 4.6,
      "source": { "src": "/path/to/interviewer-clip.mp4", "inSec": 0 } },
    { "shot": "portrait-interviewee", "durationSec": 2.35,
      "source": { "src": "/path/to/interviewee-footage.webm", "inSec": 12.25 } },
    { "shot": "split", "durationSec": 3.85,
      "top":    { "src": "/path/to/interviewer-clip.mp4", "inSec": 0 },
      "bottom": { "src": "/path/to/interviewee-footage.webm", "inSec": 76.15 },
      "audioFrom": "bottom" }
  ]
}
```

Duration lives ONCE per segment, never per-track — this is what keeps a `split`
shot's two tracks in sync by construction. `audioFrom` (split only) documents intent
but is not wired into the template below; `render` does honour it.

## Subcommands

| Command | What it does |
|---|---|
| `remotion inspect <file> [--json]` | dimensions, duration, codecs, frame rate and count |
| `remotion validate <edl.json> [--no-check-media]` | schema checks, and in-points against the real media |
| `remotion stage <edl.json> <dir>` | copies every source into `<dir>/assets`, plus a rewritten EDL |
| `remotion render <edl.json> <dir> [--index N] [--out <path>]` | renders the whole EDL, or one segment with `--index` |
| `remotion filmstrip <file> [--frames N] [--width N] [--out <path>]` | a JPEG strip of evenly spaced frames with their times |
| `remotion transcode <src> <out> [--container webm\|mp4]` | converts a whole file; it can't trim |

## The project template

`assets/remotion-template/` is a complete, tested `src/` for the three shot types
(`Root.tsx`, `SplitShot.tsx`, `PortraitShot.tsx`, `CenterCropVideo.tsx`, `types.ts`,
`index.ts`, `index.css`) plus a `package.json` pinned to the versions this was built
and rendered against (Remotion 4.0.520), a minimal `remotion.config.ts`, and
`tsconfig.json`. `render` does not need this template — it generates its own harness. The template is
for when you want a Remotion Studio preview, or to render with the official
`remotion-render` skill on a machine that has the Remotion CLI:

```bash
npx create-video@latest --yes --blank my-clipper
cd my-clipper
# copy assets/remotion-template/src/* over the scaffolded src/, and merge the
# package.json dependency versions if you want the exact tested pins
npm i
npx remotion studio    # preview split / portrait-interviewer / portrait-interviewee
```

Cropping is `object-fit: cover` on an `OffthreadVideo` inside a fixed-size box —
mathematically identical to "center-crop to target aspect, then scale" — no manual
crop math anywhere. `stage`'s output (`<dir>/assets/*` plus a rewritten EDL) is
exactly what that project's `public/assets/` needs, and each staged source's rewritten
`src` plus the segment's `inSec`/`durationSec` map directly onto the template's props
shape (`{durationInSeconds, source: {src, inSec}}` or `{..., top, bottom}` for split).

## Known limitations

- **Real footage renders slower than realtime**, because decoding it takes the time: 50s for a
  29.9s cut with two video sources. Text on a plain background is much faster.
- **Every file is read into memory whole**, so a source of several gigabytes can fail.
- **`transcode` can't trim.** Cut in the EDL and render instead.
- **Symlinks in a Remotion project's `public/` break its own `remotion render`** without a
  message. `stage` makes real copies for that reason.
