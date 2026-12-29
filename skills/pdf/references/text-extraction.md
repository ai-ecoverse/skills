# Text extraction from PDFs in SLICC

Run `pdf-text <file.pdf>`. It tries two text tiers, validates each result, and
tells you which tier produced the text. If it exits 3, no tier produced text it
was willing to vouch for: believe it, and read the reasons it printed.

```bash
pdf-text invoice.pdf                  # both text tiers, then page images
pdf-text invoice.pdf --layout         # keep column layout
pdf-text invoice.pdf --tier1-only     # text or nothing, no page images
pdf-text invoice.pdf --json           # provenance + per-tier rejection reasons
pdf-text invoice.pdf --pages 2-3      # restrict first (needs qpdf)
```

## `pdftotext` fails silently

Measured on slicc-kernel with poppler 26.12.0 (2026-12-29), on the PDFs that
`tests/fixtures.js` builds:

| Fixture | Page content | exit | stdout |
|---|---|---|---|
| `simple-raw.pdf` | `/Type1` text layer | 0 | the correct text |
| `cid-nounicode.pdf` | CID text, no `/ToUnicode` | 0 | mojibake |
| `scan.pdf` | raster image only | 0 | nothing |

A caller that checks only "exit 0 and non-empty stdout" carries mojibake forward
as data. For `cid-nounicode.pdf` the output is `$QH`, `7H` and two bytes `0x03`;
those C0 bytes are the tell.

So there are two distinct silent failures, and they mean different things:

- **non-empty but unusable**: the glyphs cannot be mapped to Unicode (a CID font
  with no `/ToUnicode`).
- **empty from every tier**: there is no text layer at all (a scan). The page is
  pixels, and SLICC has no OCR engine.

`pdf-text` prints the matching diagnosis, so a scanned PDF is never misreported as
a font problem.

## Why text cannot always be recovered: CID fonts and `/ToUnicode`

A PDF content stream does not store characters. It stores **glyph selectors** for
whatever font is current. For a simple font (`/Type1` + `/WinAnsiEncoding`) the
byte `0x41` means glyph "A", so byte == character and extraction is trivial.

With a **Type0 / `Identity-H`** font, which almost every modern PDF generator
emits, each glyph is a **2-byte index into the embedded font subset**. Index
`0x0024` is "whatever the 36th glyph of this particular subset happens to be".
Nothing in the content stream says it is `P` or `$` or anything else. The bridge
back to Unicode is the optional `/ToUnicode` CMap, a stream of `beginbfchar` /
`beginbfrange` mappings hanging off the font dictionary.

Same font, same glyph indices, one fixture with a `/ToUnicode` and one without:

| Fixture | `/ToUnicode`? | `pdftotext` | `pdf-text` |
|---|---|---|---|
| `cid-tounicode.pdf` | present | `PAIDYID` (correct) | tier 1a, accepted |
| `cid-nounicode.pdf` | absent | mojibake | rejected, page images |

## The tiers

### Tier 1a: poppler `pdftotext`

`pdftotext -enc UTF-8 -nopgbrk [-layout] file.pdf -`. Page breaks are off because
the guard counts a form feed as a control character.

### Tier 1b: independent zlib inflation

Used when 1a is rejected, or when poppler is not installed:

- parse indirect objects and inflate stream bodies with `zlib.inflateSync`,
  falling back to `zlib.inflateRawSync` for a missing or short zlib header;
- resolve each `/Page`'s `/Contents`, so only real content streams are read and an
  embedded font program is never mistaken for page text;
- build a per-page font table from `/Resources /Font`, and parse each font's
  `/ToUnicode` CMap (`beginbfchar` and `beginbfrange`);
- walk the content stream tracking `Tf` for the current font, and decode `Tj`,
  `TJ`, `'` and `"` operands through that font's CMap, 2 bytes at a time for
  `Identity-H` and 1 byte otherwise;
- inside `TJ`, a kerning number `<= -100` thousandths of an em is emitted as a word
  space, otherwise words run together (`HelloWorldFixture`);
- count glyph codes that had **no** CMap entry. Any such code means the output is
  guesswork, so tier 1b refuses the result even if it looks plausible.

It does not read object streams, so on many PDF 1.5+ files it reports that it
found no `/Page` objects.

### Tier 2: page images, and say so

`pdftoppm -r 150 -png`. This produces **images, never text**, and `pdf-text`
labels it that way and still exits 3. The images stay in the folder it prints. If
the glyphs come out as tofu boxes, the embedded subset font is unmappable.

## The garbage guard

A wrong answer that looks like data is worse than a clean failure. Every text
tier's output goes through the same check, and is only returned if it passes.

| Signal | Threshold | Catches |
|---|---|---|
| font-program markers | any match | a font read instead of page content |
| control-character density | > 2 % | `Identity-H` glyph indices (high byte lands in C0) |
| printable/Latin ratio | < 85 % | binary noise |
| zero alphabetic words | — | digits/punctuation-only output |
| word density (letters in words ÷ bytes) | < 35 % | sparse mojibake |
| vowel share of 3+ letter words | < 50 %, needs ≥ 6 such words | consonant soup from glyph indices |
| empty / whitespace-only | — | silent extraction failure |

Font-program markers are matched case-insensitively: a `Copyright <year>` notice,
`SIL Open Font License` / `Reserved Font Name`, family and tool names (`NotoSans`,
`DejaVu`, `LiberationSans`, `FontForge`), CMap resource names
(`Adobe-Identity-UCS`), raw CMap keywords (`begincmap`, `endbfchar`,
`beginbfrange`, `begincodespacerange`), TrueType table tags (`glyf`, `hmtx`,
`maxp`, `fpgm`, `prep`), and PostScript font headers (`%!PS-AdobeFont`).

The vowel test catches mojibake that happens to contain no control characters, e.g.
`Qhk Trz Wgm Bdx Ktp Nvf`.

The guard is biased toward rejection. It knows Latin text only: a correct
extraction in Cyrillic, Greek, Arabic or CJK fails the printable/Latin ratio. For
those, run `pdftotext` yourself and check the result by eye. The recorded cases it
is tested against are in `tests/guard-cases.json`.

## Debugging aids

| Env var | Effect |
|---|---|
| `PDF_TEXT_SKIP=1a,1b` | skip text tiers, to exercise one in isolation |
| `PDF_TEXT_TMP=<dir>` | where the scratch folder for page subsets and page images goes |
