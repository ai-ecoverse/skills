---
name: pptx
description: Generates, reads, and edits PowerPoint files (.pptx). Handles full presentations with text, images, themes, and precise slide positioning. Use when the user asks to create, build, or generate a PowerPoint presentation, slide deck, or .pptx file; when they want to read, extract text from, or inspect an existing .pptx; when they need to edit, update, replace text in, or add slides to a PowerPoint file; or when they mention slides, ppt, slide deck export, or pptx output. Does not generate speaker notes or custom slide layouts.
allowed-tools: bash
trigger-phrases:
  - create a pptx
  - generate pptx file
  - make powerpoint file
  - export to pptx
  - read pptx
  - edit pptx
  - extract text from pptx
  - add slide to pptx
  - pptx with images
---

# PPTX Skill

> **Note**: This skill generates `.pptx` files. For content strategy and presentation structure guidance, see the `presentations` skill.

The `pptx` command creates, reads and edits decks. It needs no Python and no other
library.

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `pptx` to the
`#!/usr/bin/env jsh` script `scripts/pptx.jsh`, which loads `scripts/pptx-lib.js`
next to it. Its dependency brings the `open` command.

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v pptx
```

## Create a presentation

Write a **deck script** and run it with `pptx run <deck.js>` (or `pptx run -` to
read it from stdin). It is JavaScript with top-level `await`, and these are in scope:

- `slideXml(bgColor, shapes)` — a slide with a background color and shape content
- `textBox(x, y, w, h, paragraphs, opts)` — text box at a position
- `rectShape(x, y, w, h, fill, opts)` — rectangle
- `para(runs, opts)` / `multiPara(texts, opts)` — paragraph(s)
- `textRun(text, opts)` — styled text segment
- `assemblePptx(slides, meta)` and `await writePptx(bytes, path)` — build and write the file

Positions and sizes are in **inches** (a 16:9 slide is `13.33 x 7.5`). Colors come
from the theme `T` (e.g. `T.dark`, `T.accentBar`, `T.textMutedDark`), which is random
per deck unless you pass `--theme 0` to `--theme 6`, with a light palette under
`T.light.*`. Use **dark text on light backgrounds**. All functions, options and
colors are in [`references/api-reference.md`](references/api-reference.md).

```bash
pptx run - <<'EOF'
const slides = [];

slides.push(slideXml(T.dark, [
  rectShape(0, 0, 13.33, 0.06, T.accentBar),
  textBox(1, 2.2, 11, 1.0, para(textRun('My Title', {size: 4000, color: 'FFFFFF', bold: true}), {align: 'center'})),
  textBox(1, 3.5, 11, 0.5, para(textRun('Subtitle', {size: 1600, color: T.textMutedDark}), {align: 'center'})),
].join('')));

slides.push(slideXml(T.light.bg, [
  rectShape(0, 0, 13.33, 0.06, T.accentBar),
  textBox(0.8, 0.7, 11, 0.6, para(textRun('Slide Title', {size: 2200, color: T.light.text, bold: true}))),
  textBox(0.8, 1.6, 11, 4.5, multiPara(['Point one', 'Point two'], {size: 1200, color: T.light.textMuted, lnSpc: 150000})),
].join('')));

await writePptx(assemblePptx(slides, {title: 'My Presentation'}), 'my-presentation.pptx');
EOF
```

### Verify the output

Read the deck back before you deliver it. The slide count must equal the number of
slides you pushed, and every title must appear:

```bash
pptx read my-presentation.pptx   # expect "Total: 2 slides"
```

If the count is wrong or a slide is empty, fix the deck script and run it again.

## Add images to slides

Use `picShape()` in a `slideWithImagesXml()` slide for a positioned image, and
`imageSlideXml()` for one that fills the slide. `await fetchImage(url)` downloads a
PNG or JPEG and returns `null` for anything else, so check the result and draw a
placeholder `rectShape` instead. Complete examples, also for local files, are in
[`references/images.md`](references/images.md).

## Read an existing .pptx

```bash
pptx read file.pptx          # one line of text per slide, then "Total: N slides"
pptx read file.pptx --json   # {file, total, slides: [{slide, text: [...]}]}
```

## Edit an existing .pptx

```bash
pptx replace in.pptx out.pptx "Old Title" "New Title"
pptx add-slide in.pptx out.pptx "Slide Title" "Body text"
pptx read out.pptx           # verify every edit
```

`replace` exits 1 and writes nothing when no slide has the text. Details and limits:
[`references/editing-pptx.md`](references/editing-pptx.md).

## Deliver the result

```bash
open -d my-presentation.pptx   # downloads it to the user's computer
```

Every command takes `--json`. Exit codes: **0** done, **1** a file or script
problem, or nothing to replace, **2** a usage error.
