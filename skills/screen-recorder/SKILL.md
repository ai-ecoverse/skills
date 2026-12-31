---
name: screen-recorder
description: Record the screen, a window or a browser tab to WebM, with the user's voice and camera if wanted, and optionally while a script drives the page on camera. Use when the user wants a screencast, a screen recording, a demo video, a product walkthrough, a bug reproduction video, a talking-head clip or a timed screenshot. Also use for "record my screen", "capture this window", "make a screencast", "record a demo", "film this bug", "record me talking over the browser", "start recording", "stop the recording", "take a screenshot in N seconds". Each recording is a folder with one WebM per picture and a manifest.json (sizes, durations, offsets, where to trim), ready for an editor such as remotion-clipper. Not for converting existing video (use media or remotion-clipper), not for interviewing the user (use interview-me), and not for a screenshot of a web page (use playwright-cli screenshot).
allowed-tools: bash
---

# screen-recorder

Records the screen with SLICC's own capture prompts. **The user always picks what to share**: a
recording waits until they click **Choose what to share** in SLICC's tab and pick a screen,
window or tab in Chrome's dialog. Say so before you start, and say what to pick.

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `screen-recorder` to the
`#!/usr/bin/env jsh` script `scripts/screen-recorder.jsh`. It records with
[slicc-media](https://github.com/ai-ecoverse/slicc-media)'s `media`.

```sh
cd /opt/user && pnpm add <this skill's folder> @ai-ecoverse/slicc-media
command -v screen-recorder media
```

## Record

```bash
screen-recorder record --duration 60s                     # the screen alone
screen-recorder record --duration 5m --mic --camera       # with voice, and the camera in its own file
screen-recorder devices                                   # names for --mic and --camera
screen-recorder show                                      # the newest recording
```

- **Without `--duration`** it runs until the user clicks **Stop sharing** or **Stop**. To end it
  yourself, start it in the background and run `screen-recorder stop`, which waits for the files:
  ```bash
  d=$(mktemp -d); screen-recorder record --mic > "$d/out" 2> "$d/err" &
  # later, from any shell
  screen-recorder stop
  ```
- **`--mic` records the voice into `screen.webm`**, in step with the picture. `--camera` adds
  `camera.webm`. The first use of each asks for the browser's permission.
- **Use headphones or leave the system sound off** when the user talks: a shared tab's sound
  isn't recorded, but a microphone hears the speakers.
- Never record without the user knowing. The voice and the camera need their yes first.

## Record a scripted demo

```bash
screen-recorder record --url https://example.com --size 1280x800 --driver ./demo.sh --lead 3s
```

It opens the page in front, waits for the user's pick, records 3 seconds and then runs the
script. The recording ends with the script. The script gets `REC_TAB`, the tab's id, and
`REC_DIR`, the recording's folder:

```sh
playwright-cli snapshot --tab "$REC_TAB" > "$REC_DIR/page.txt"
sleep 2
playwright-cli eval 'scrollTo({ top: 800, behavior: "smooth" })' --tab "$REC_TAB"
sleep 2
```

- Ask the user to share the **window** or the **screen**. SLICC refuses a tab it can't identify.
- Test the script once without recording, and pause between steps so that viewers can follow.
- `--size` resizes the whole browser window, SLICC's tab included, if it is in the same one.

## Check the result

`record`, `stop` and `show` print the files, and `--json` prints the manifest. Recordings are in
`~/recordings/<date and time>/`, which only their owner can read.

| Field | Meaning |
| --- | --- |
| `tracks[]` | per file: `width`, `height`, `durationSec`, codecs, `bytes` |
| `tracks[].startOffsetMs` | when the file started, compared with `screen.webm`; the camera starts first, so it is negative. Accurate to about a quarter of a second |
| `trimStartSec` | where the driver started: cut everything before it |
| `stopReason` | `duration`, `user`, `driver` or `stopped` |
| `driver` | the script's exit status and length. 0 doesn't prove that the page did what you wanted |

**Look at the video before you call it good**, for example with
`remotion filmstrip screen.webm`. No `manifest.json` means that the recording didn't finish.

## Cut and hand over

```bash
media -ss 3 -i screen.webm -c:v libvpx-vp9 -c:a libopus cut.webm    # exact
media -i screen.webm -vn -c:a pcm_s16le voice.wav                   # the voice alone
```

Don't trim with `-c copy`: it cuts at a key frame, which can be seconds away. `remotion-clipper`
takes these files for captions, layouts and vertical clips.

## One picture

`screen-recorder shot ~/screen.png --delay 5s` waits 5 seconds after the user's pick, which
leaves time to open a menu. It uses SLICC's own `screencapture`.
