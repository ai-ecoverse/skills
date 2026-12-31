---
name: pptx2pdf
description: |
  Convert PPTX files to PDF, preserving slide background colors and images, text
  styles, colors, alignment, word-wrap, and embedded PNG/JPEG images, with the
  `pptx2pdf` command. No LibreOffice or other external tools required.
  Use when the user asks to convert a presentation to PDF, export slides as PDF,
  or download a PPTX as PDF. Triggers on phrases like "convert ppt to pdf",
  "export presentation as pdf", "turn this pptx into a pdf", "save slides as pdf".
allowed-tools: bash
---

# pptx2pdf

Converts a PPTX file to a PDF with one 960×540 pt page per slide. It keeps:

- slide backgrounds, from the slide, its layout, its master or the theme: colors (theme
  colors too) and PNG/JPEG images, stretched or tiled, with their offsets, cropping and
  transparency
- text styling (bold, italic, color, alignment, word-wrap)
- PNG/JPEG pictures on the slide itself

Not supported: charts, SmartArt, grouped shapes, gradients (a gradient background gets its
first color), recolored images (drawn in their own colors), shapes and pictures placed on
a layout or master, and slide sizes other than 13.33×7.5 in (shapes keep their size, while
a background image is stretched to the page).

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `pptx2pdf` to the
`#!/usr/bin/env jsh` script `scripts/pptx2pdf.jsh`, which loads
`scripts/pptx2pdf-lib.js` next to it. Its dependencies are `pdf-lib`,
`@pdf-lib/fontkit`, `jszip`, and the `open` command.

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v pptx2pdf
```

## Usage

```bash
pptx2pdf deck.pptx               # writes deck.pdf next to it
pptx2pdf deck.pptx out.pdf       # or where you say
pptx2pdf deck.pptx --json        # {file, pages, bytes}
```

Exit codes: **0** written, **1** the deck can't be read, has no slides, or the PDF
can't be written, **2** a usage error.

### Verify the output

1. The page count it reports must equal the deck's slide count (`pptx read deck.pptx`
   from the pptx skill prints it).
2. Look at a page before you deliver the PDF. With the pdf skill installed:

   ```bash
   pdftoppm -r 60 -png deck.pdf page
   echo "<img:$PWD/page-1.png>"    # attaches the image to the command's result
   ```

3. If a page is missing text or an image, check the messages: they name the font that
   was used and every image that was skipped.
4. Deliver it: `open -d deck.pdf` downloads it to the user's computer.

## Fonts

The deck's heading font is used for all text. It comes from the first of these that
works, and the command says which:

1. font files embedded in the deck
2. cdn.jsdelivr.net, for Source Sans Pro, Open Sans, Roboto, Lato, Montserrat, Poppins
   and Inter
3. Helvetica. Symbols it doesn't have (▶ ● ✓) become ASCII (`>` `-` `+`), a tab becomes
   four spaces, and other characters outside Western European text are left out.

## When it fails

- `Can't find end of central directory`: the input is not a PPTX, or it is
  password-protected. Ask for an unprotected copy. Old `.ppt` files aren't supported.
- Unexpected rendering or a missing shape: read `scripts/pptx2pdf-lib.js`.
  `parseSlide` picks the elements and `renderSlide` draws them.
