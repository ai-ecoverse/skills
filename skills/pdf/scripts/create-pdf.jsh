#!/usr/bin/env jsh
var fs   = require('fs');
var path = require('path');
var cli  = require('sliccy:cli');
var exec = require('sliccy:exec');

var P    = { prefix: 'create-pdf' };
var HELP = [
  'create-pdf — create a PDF from scratch with pdf-lib',
  '',
  'Usage: create-pdf [title] [--output <file.pdf>] [--json]',
  '',
  'Writes a two-page sample document under the title, with a header, a footer and',
  'wrapped text, and downloads it with `open -d`. With no title, it is "My Document".',
  '',
  '  --output <file>  where to write it (default: ./<title>.pdf)',
  '  --json           print the file, its page count and its size as JSON',
  '  -h, --help       show this help',
  '',
  'Exit codes: 0 written (a failed download is only a warning) · 1 usage or IO error'
].join('\n');

var parsed;
try {
  parsed = require('util').parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: { output: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } }
  });
} catch (err) { cli.die(err.message, P); }
var flags = parsed.values;
if (flags.help) cli.help(HELP);

var totalPages = 2;
var title   = parsed.positionals.join(' ') || 'My Document';
var output  = path.resolve(flags.output || title.toLowerCase().replace(/[\s/]+/g, '-') + '.pdf');

async function build(lib) {
  var pdfDoc   = await lib.PDFDocument.create();
  var margin   = 72;
  var bodySize = 13;
  var titSize  = 24;
  var lineGap  = 6;
  var W        = 612;
  var H        = 792;
  var maxW     = W - margin * 2;
  var metaSize = 10;

  var stdFonts = lib.StandardFonts;
  var bodyFont  = await pdfDoc.embedFont(stdFonts.Helvetica);
  var titleFont = await pdfDoc.embedFont(stdFonts.HelveticaBold);
  var metaFont  = await pdfDoc.embedFont(stdFonts.Helvetica);

  var wrapLines = function(text, font, size) {
    var lines = [];
    var paragraphs = text.split('\n');
    for (var pi = 0; pi < paragraphs.length; pi++) {
      var para = paragraphs[pi];
      if (!para.trim()) { lines.push(''); continue; }
      var words = para.split(' ');
      var line  = '';
      for (var wi = 0; wi < words.length; wi++) {
        var word      = words[wi];
        var candidate = line ? line + ' ' + word : word;
        if (font.widthOfTextAtSize(candidate, size) <= maxW) {
          line = candidate;
        } else {
          if (line) lines.push(line);
          line = word;
        }
      }
      if (line) lines.push(line);
    }
    return lines;
  };

  var drawPage = function(pageIndex, pgTitle, pgBody) {
    var page = pdfDoc.addPage([W, H]);
    var curY = H - margin;
    var grey = { type: 'RGB', red: 0.5, green: 0.5, blue: 0.5 };
    var rule = { type: 'RGB', red: 0.8, green: 0.8, blue: 0.8 };

    var hW = metaFont.widthOfTextAtSize(title, metaSize);
    page.drawText(title, { x: (W - hW) / 2, y: H - margin + metaSize + 4, size: metaSize, font: metaFont, color: grey });
    page.drawLine({ start: { x: margin, y: H - margin + 2 }, end: { x: W - margin, y: H - margin + 2 }, thickness: 0.5, color: rule });

    var footerStr = 'Page ' + (pageIndex + 1) + ' of ' + totalPages;
    var fW = metaFont.widthOfTextAtSize(footerStr, metaSize);
    page.drawLine({ start: { x: margin, y: margin - 4 }, end: { x: W - margin, y: margin - 4 }, thickness: 0.5, color: rule });
    page.drawText(footerStr, { x: (W - fW) / 2, y: margin - metaSize - 6, size: metaSize, font: metaFont, color: grey });

    var titleLines = wrapLines(pgTitle, titleFont, titSize);
    for (var tl = 0; tl < titleLines.length; tl++) {
      curY -= titSize;
      if (curY < margin) break;
      page.drawText(titleLines[tl], { x: margin, y: curY, size: titSize, font: titleFont });
      curY -= lineGap;
    }
    curY -= titSize * 0.8;

    var bodyLines = wrapLines(pgBody, bodyFont, bodySize);
    for (var bl = 0; bl < bodyLines.length; bl++) {
      if (!bodyLines[bl]) { curY -= bodySize; continue; }
      curY -= bodySize;
      if (curY < margin) break;
      page.drawText(bodyLines[bl], { x: margin, y: curY, size: bodySize, font: bodyFont });
      curY -= lineGap;
    }
  };

  drawPage(0, title,
    'This document was created with the SLICC pdf skill.\n\nIt is a sample. For a document with your own content, write Markdown and convert it with the pandoc skill: pandoc pdf notes.md'
  );

  drawPage(1, 'Getting Started',
    'Use the pdf skill to:\n\n- Extract text: pdf-text file.pdf\n- Count pages: pdfinfo file.pdf\n- Merge files: qpdf --empty --pages a.pdf b.pdf -- merged.pdf\n- Split pages: qpdf file.pdf --pages . 2-5 -- pages.pdf\n- Rotate pages: qpdf file.pdf --rotate=+90:1-z -- rotated.pdf'
  );

  return pdfDoc.save();
}

var bytes;
try {
  bytes = await build(require('pdf-lib'));
  await fs.promises.writeFile(output, bytes);
} catch (err) { cli.die(err.message, P); }

var got        = await exec.spawn(['open', '-d', output]).catch(function(err) { return { exitCode: 1, stderr: err.message }; });
var downloaded = got.exitCode === 0;
if (!downloaded) cli.warn('not downloaded: ' + (String(got.stderr || '').trim().split('\n')[0] || 'open exited ' + got.exitCode), P);

if (flags.json) cli.out({ file: output, pages: totalPages, bytes: bytes.length, downloaded: downloaded });
else console.log('Created: ' + output);
