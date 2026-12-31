#!/usr/bin/env jsh
const { parseArgs } = require('node:util');
const cli = require('sliccy:cli');
const { convertPptxToPdf } = require('./pptx2pdf-lib.js');

const P = { prefix: 'pptx2pdf' };

const HELP = `
pptx2pdf — convert a PowerPoint file to PDF

USAGE
  pptx2pdf <in.pptx> [out.pdf] [--json]

  Without out.pdf, the PDF goes next to the input, with .pdf as its extension.

FLAGS
  --json       print the file, its page count and its size as JSON
  -h, --help   show this help

  Background colors and PNG/JPEG background images come from the slide, its
  layout, its master or the theme. One that can't be drawn is named.

  Fonts come from the deck itself, else from cdn.jsdelivr.net for a few common
  families, else Helvetica is used.

EXIT CODES
  0 written · 1 the deck can't be read, has no slides, or the PDF can't be
  written · 2 usage error
`.trim();

const usage = (msg) => cli.die(msg, { ...P, exitCode: 2 });

let parsed;
try {
  parsed = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
} catch (err) {
  usage(err.message);
}
const { values: flags, positionals } = parsed;
if (flags.help || !process.argv[2]) cli.help(HELP);
if (positionals.length < 1 || positionals.length > 2) {
  usage('usage: pptx2pdf <in.pptx> [out.pdf] [--json]');
}

const [input, output = `${input.replace(/\.pptx$/i, '')}.pdf`] = positionals;
try {
  const log = flags.json ? console.error : console.log;
  const result = await convertPptxToPdf(input, output, { log });
  if (flags.json) cli.out(result);
  else console.log(`PDF written: ${result.file} (${result.pages} pages, ${result.bytes} bytes)`);
} catch (err) {
  cli.die(err.message, P);
}
