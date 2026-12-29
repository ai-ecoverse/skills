---
name: pdf
description: Read, merge, split, rotate and rasterise PDF files in SLICC with poppler (pdftotext, pdftoppm, pdfinfo) and qpdf, plus `pdf-text` for validated text extraction. Text extraction succeeds on simple fonts and on any PDF carrying a /ToUnicode CMap; for subset CID fonts without one it refuses to return glyph-index mojibake and renders the pages as images instead, and it reports a scanned/image-only PDF as having no text layer instead of guessing. No Python required. Use when the user asks to work with PDFs or .pdf files, extract or read text from a PDF, merge, split, rotate or burst documents, check page count or metadata, or convert a PDF page to an image. Not OCR of scanned pages, not PDF form filling, and not PPTX conversion (use the pptx2pdf skill).
allowed-tools: bash
triggers:
  - "extract text from pdf"
  - "extract text from this pdf"
  - "read this pdf"
  - "what does this pdf say"
  - "pdf text came out as garbage"
  - "merge pdfs"
  - "combine pdfs"
  - "split pdf"
  - "extract pages from pdf"
  - "rotate pdf"
  - "pdf page count"
  - "how many pages in this pdf"
  - "pdf metadata"
  - "burst pdf into pages"
  - ".pdf file"
---

# PDF Skill

`pdf-text` extracts text and checks it. Poppler and qpdf do everything else.

## Install (SLICC 7)

This skill is an npm package. Its `package.json` `bin` has `pdf-text` and
`create-pdf`, and its dependencies bring `pdftotext`, `pdftoppm`, `pdfinfo` and
the other poppler tools, `qpdf`, and `open`.

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v pdf-text pdfinfo qpdf
```

On a host, `npm install -g` this folder and install poppler and qpdf with your
package manager.

## Quick start

```bash
pdf-text invoice.pdf                               # extract text, validated, reports its tier
pdfinfo file.pdf                                   # Pages, Title, Author, page size
qpdf --empty --pages a.pdf b.pdf -- merged.pdf     # merge
pdftoppm -r 150 -png file.pdf page                 # -> page-1.png, page-2.png, ...
```

## Extract text

Use `pdf-text`, not `pdftotext` directly. It tries two text tiers, checks each
result for garbage, and reports which tier produced the output:

1. **1a**: poppler's `pdftotext`, which honours `/ToUnicode`
2. **1b**: its own `zlib` inflation of page content streams + `/ToUnicode` decoding

If nothing trustworthy comes out, tier **2** renders the pages with `pdftoppm`,
labels the images as *not text*, and exits **3**.

```bash
pdf-text file.pdf [--layout] [--tier1-only] [--json] [--pages N-M]
```

`--layout` preserves columns · `--tier1-only` never renders page images ·
`--json` gives provenance and per-tier rejection reasons · `--pages N-M`
restricts first (1-based, `3-end` works).

Exit codes: **0** text extracted · **3** nothing trustworthy · **1** usage/IO error.

When it exits 3, look at the page images it lists. In SLICC,
`echo '<img:/path/page-1.png>'` attaches one to the command's result.

### Why not `pdftotext` on its own?

It exits 0 and prints plausible output even when it has failed:

| Page content | stdout | means |
|---|---|---|
| text layer, simple font | correct text | fine |
| CID text, no `/ToUnicode` | mojibake such as `$QH7H` | the bytes are glyph selectors, not characters |
| raster image only (a scan) | **empty** | **no text layer**: nothing can decode it |

`pdf-text` guards every tier and tells the two failures apart: unusable bytes get
the CID diagnosis, empty output everywhere is reported as a missing text layer.

## Merge, split, rotate, rasterise

```bash
qpdf --empty --pages a.pdf b.pdf -- merged.pdf
qpdf --show-npages merged.pdf                       # verify the page count
qpdf file.pdf --pages . 4-z -- from4.pdf            # page 4 to the end
qpdf --split-pages file.pdf page_%d.pdf             # burst, zero-padded
qpdf file.pdf --rotate=+90:1-z -- rotated.pdf       # clockwise; -90, 180 work too
pdftoppm -r 150 -png -f 1 -l 1 file.pdf page        # only page 1
open -d merged.pdf                                  # download it to the user's computer
```

qpdf's ranges are 1-based and `z` is the last page. Check the page count before
using a range, and check it again on the result.

## Create a PDF

`create-pdf [title] [--output <file.pdf>] [--json]` writes a two-page sample
document under that title and downloads it. For a document with your own content,
write Markdown and use the pandoc skill (`pandoc pdf notes.md`).

## Troubleshooting

- **Text came out as symbols, boxes or consonant soup**: a subset CID font with no
  `/ToUnicode`. `pdf-text` refuses it; read the page images it renders, or ask for
  a PDF exported with a text layer.
- **`pdf-text` says NO TEXT LAYER**: the page is a raster (a scan). SLICC has no
  OCR engine. Read the page images it points at, or OCR them elsewhere.
- **`pdf-text` exits 3**: believe it and read the per-tier reasons (`--json` has
  them machine-readably). It found nothing it could vouch for.
- **`Incorrect password`**: decrypt first, `qpdf --decrypt --password=… in.pdf out.pdf`.

## Reference

- [references/text-extraction.md](references/text-extraction.md): why CID fonts
  defeat text extraction, how each tier works, the garbage guard's thresholds, and
  the debugging variables.
- For PPTX → PDF, use the `pptx2pdf` skill.
