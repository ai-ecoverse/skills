---
name: elevenlabs
description: Text-to-speech, speech-to-text, and the raw ElevenLabs API from the command line. Use when the user wants realistic AI voices, to speak/read text aloud with a specific voice, generate voiceovers or narration, list or pick ElevenLabs voices, transcribe an audio or video file to text (with word timestamps or speaker diarization), or call any ElevenLabs API endpoint. Provides `eleven` (raw API + convenience), `say-11` (an ElevenLabs-backed drop-in for the built-in `say`), and `hear-11` (Scribe speech-to-text, a file-based counterpart to `hear`). Triggers on "ElevenLabs", "text to speech", "TTS", "read this aloud", "say this in <voice>", "voiceover", "narration", "clone a voice", "transcribe", "speech to text", "STT", "Scribe".
metadata:
  tags: elevenlabs, tts, text-to-speech, stt, speech-to-text, voice, audio, transcription, scribe
allowed-tools: bash
---

# ElevenLabs

Three commands, backed by the ElevenLabs API:

- **`eleven`** — raw API client + convenience subcommands (voices, models, tts, stt, api passthrough).
- **`say-11`** — speak text aloud (or to a file) with an ElevenLabs voice. Drop-in for the built-in `say`.
- **`hear-11`** — transcribe an audio/video **file** with ElevenLabs Scribe. File-based counterpart to `hear`.

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `eleven`, `say-11` and `hear-11` to the
`#!/usr/bin/env jsh` scripts in `scripts/`. It needs no other package.

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v eleven say-11 hear-11
```

Playback uses `afplay`, which SLICC 7 has (`@ai-ecoverse/slicc-audio`). It plays in SLICC's tab,
which may ask for a click first.

## Setup (API key)

Store the key once:

```bash
eleven auth <your-key>      # or: export ELEVENLABS_API_KEY=<key>, or pass --key <key>
eleven auth --show          # verify (masked)
```

Auth priority for every command: `--key` flag → `ELEVENLABS_API_KEY` env → stored key.

The key and your defaults are in `$XDG_STATE_HOME/elevenlabs/config.json` (default
`~/.local/state/elevenlabs/`, directory 0700, file 0600), outside the package folder, so an update
keeps them. A key an older version saved in `scripts/.config` moves there on first use.

Note: API keys are scoped. A key without the `user_read` permission will 401 on `eleven user`
but still work for TTS/STT/voices — that's expected.

## say-11 — speak text (replaces `say`)

Same interface as the built-in `say`:

```bash
say-11 "Hello there"                     # synthesize + play aloud (default voice: Rachel)
say-11 -v Sarah "Reading in Sarah's voice"   # -v = voice name (partial match) or voice_id
say-11 -o out.mp3 "Save instead of play"     # -o writes MP3 to a file
say-11 -o out.mp3 --play "Save and play"     # --play with -o does both
say-11 -r 1.25 "A little faster"             # -r playback rate, 0.25 to 4 (applied via afplay)
say-11 -m eleven_turbo_v2_5 "Low latency"    # -m model id
say-11 --list                                # list voices
```

Output is MP3 (ElevenLabs' native format). On success it plays and prints nothing to stdout
(a short byte note goes to stderr), matching `say`'s quiet behavior. When `afplay` fails, `say-11`
exits 1 and names the file it kept the audio in, so you can play it without paying for it again.

## hear-11 — transcribe a file (Scribe STT)

```bash
hear-11 recording.mp3                     # prints the transcript
hear-11 -i recording.m4a -l en            # -i file, -l language hint (ISO 639)
hear-11 clip.mp4 --words                  # word-level timestamps
hear-11 meeting.mp3 --diarize             # label speakers (speaker_0, speaker_1, …)
hear-11 clip.wav --json                   # full JSON (words, timings, speakers)
```

**Does NOT record the microphone** — ElevenLabs STT needs a file. For live mic input use the
built-in `hear`, which transcribes it itself.

## eleven — raw API + convenience

```bash
eleven voices [--search rachel]           # list / filter voices
eleven models                             # list TTS models
eleven tts "text" [--voice v] [--model m] [--lang xx] [--out f] [--format fmt] [--play]
eleven stt <file> [--model m] [--lang xx] [--diarize] [--num-speakers n]
eleven user                               # subscription (needs user_read scope)
eleven config [--voice <id|name>] [--model <id>] [--stability n] [--similarity n] [--style n]  # per-user defaults
eleven config --clear-settings            # forget stability / similarity / style
eleven api <METHOD> <path> [--data '<json>'] [--query k=v ...] [--out <file>]   # any endpoint
```

`--json` works on every command, `say-11` and `hear-11` included. For audio it prints
`{"file", "bytes", "played"}`. Without `--out`, `file` is in a new temporary folder, or `null` once
played.

Examples:

```bash
# Binary responses (e.g. text-to-speech audio) are written to a file, not printed:
eleven api POST /text-to-speech/21m00Tcm4TlvDq8ikWAM --data '{"text":"hi","model_id":"eleven_multilingual_v2"}' --out ~/hi.mp3

eleven api GET /voices/settings/default
eleven api POST /text-to-speech/21m00Tcm4TlvDq8ikWAM --data '{"text":"hi","model_id":"eleven_multilingual_v2"}'
eleven config --voice "George" --model eleven_multilingual_v2   # persist defaults
```

`eleven api` takes a path or a full `https://api.elevenlabs.io` URL. Any other host, a regional one
or plain `http:` included, is refused before anything is sent.

Redirects are never followed, so no other host gets the key: a command that meets one exits 1. In a
browser the error can't tell a redirect from an unreachable host, so it names both. A trailing `/`
is dropped from the path, because ElevenLabs only redirects such paths.

## Defaults

- Voice: `21m00Tcm4TlvDq8ikWAM` (Rachel) unless overridden or set via `eleven config --voice`.
- Voice settings (stability / similarity_boost / style, each 0–1) can be tuned per call
  (`say-11 --stability 0.3 --style 0.4 --similarity 0.9`) or persisted per user via `eleven config`.
  Lower stability = more expressive/variable; higher similarity = closer to the source voice;
  higher style = more expressive delivery. These are personal settings, not skill defaults.
- TTS model: `eleven_multilingual_v2` (auto-detects language). Alternatives: `eleven_turbo_v2_5`
  / `eleven_flash_v2_5` (low latency), `eleven_v3` (newest).
- STT model: `scribe_v1`.

## Notes / gotchas

- Rotate the key with `eleven auth <newkey>`.
- `eleven stt` and `hear-11` read the whole file into memory and upload it in one request.
- `-v`, `-o`, `-r`, `-l`, `-i`, `-m` are single-dash value flags of `say-11` and `hear-11` only.
  `eleven` takes long flags (`--voice`, `--out`).
