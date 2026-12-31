# How `remotion render` works

## The parts

`remotion render` starts an HTTP server on the kernel's loopback and opens
`http://<port>.kernel.localhost/<secret>/` in a tab with `playwright-cli`. The page:

1. reads `cfg.json` (the EDL, source sizes and codecs) and loads every source into a Blob;
2. checks `canRenderMediaOnWeb` for the codecs and the size;
3. reports `ready`, and waits until the command has brought the tab to the front;
4. runs `renderMediaOnWeb` and sends the movie back in one POST.

The command writes it to `<out>.part`, compares the size and renames it, so a failed render
never replaces an earlier one. The secret in the path keeps other pages out.

The page needs a real DOM, so `@remotion/web-renderer` can't run in the script itself.
`inspect`, `filmstrip` and `transcode` can: mediabunny and WebCodecs work in jsh's worker.
jsh doesn't count a running WebCodecs job as pending work and would exit 0 in the middle, so
`media.js` holds a timer until the job is done.

A tab reaches `*.kernel.localhost` through the linked `slicc` CLI, on port 80 or, when that
is taken, 17180. `SLICC_PAGE_LOOPBACK_URL` holds the pattern to use. Publishing with `serve`
would work without the CLI, but it puts the footage behind a public URL, so `render` doesn't.

## The import map

`@remotion/web-renderer` imports bare `react` and `react-dom`. The map in
`assets/remotion-harness/index.html` sends every bare name to one pinned esm.sh build, with
the shared packages marked external. A second copy of React or Remotion breaks Remotion's
context, so change all the versions together.

## Measured (2026-09, SLICC 6; the renderer is the same)

| what | time |
|---|---|
| 4.6 s of text on a background, 1080x1920, tab in front | 0.4 s |
| a small clip with the tab in front, and hidden | 146 ms and 17,097 ms |
| 29.9 s cut, 7 segments, two video sources | 50 s |

## Traps

- **Codec levels:** `avc1.42E01E` is level 3.0 and covers 640x480 but not 1080x1920.
  `avc1.42E034` and `avc1.640028` cover both.
- **Frame rates:** a source's own rate has nothing to do with the EDL's `fps`. `inSec` is in
  seconds for that reason.
- **Recordings without a duration:** a browser's own recordings have none in their header.
  `inspect` reads the whole file then, which is still fast.
