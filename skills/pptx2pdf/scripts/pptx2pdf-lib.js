const fs = require('node:fs');
const path = require('node:path');

var EMU_PER_PT = 12700;
var SLIDE_W_PT = 960;
var SLIDE_H_PT = 540;
var TEXT_PAD = 5;

var emuToPt = function (emu) {
  return emu / EMU_PER_PT;
};

var hexToRgb = function (hex, lib) {
  var h = (hex || '000000').replace('#', '').toUpperCase();
  if (h.length !== 6) return lib.rgb(0, 0, 0);
  return lib.rgb(
    parseInt(h.slice(0, 2), 16) / 255,
    parseInt(h.slice(2, 4), 16) / 255,
    parseInt(h.slice(4, 6), 16) / 255
  );
};

var decodeXmlEntities = function (text) {
  if (!text) return text;
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) {
      return String.fromCharCode(parseInt(h, 16));
    })
    .replace(/&#(\d+);/g, function (_, d) {
      return String.fromCharCode(parseInt(d, 10));
    });
};

var attr = function (xml, tag, attribute) {
  var m = xml.match(new RegExp('<' + tag + '[^>]*\\s' + attribute + '="([^"]*)"', 'i'));
  return m ? m[1] : null;
};

var findAll = function (xml, tagName) {
  var open = '<' + tagName + '(?:\\s[^>]*)?';
  var re = new RegExp(open + '\\/>|' + open + '>[\\s\\S]*?<\\/' + tagName + '>', 'g');
  return xml.match(re) || [];
};

var inner = function (xml, tagName) {
  var m = xml.match(new RegExp('<' + tagName + '[^>]*>([\\s\\S]*?)<\\/' + tagName + '>', 'i'));
  return m ? m[1] : null;
};

var sanitizeWinAnsi = function (text) {
  if (!text) return text;
  var winAnsiExtra = new Set([
    0x0152, 0x0153, 0x017d, 0x017e, 0x0160, 0x0161, 0x0178, 0x0192, 0x02c6, 0x02dc, 0x2013, 0x2014,
    0x2018, 0x2019, 0x201a, 0x201c, 0x201d, 0x201e, 0x2020, 0x2021, 0x2026, 0x2030, 0x2039, 0x203a,
    0x20ac, 0x2122,
  ]);
  return text
    .split('')
    .map(function (c) {
      var code = c.charCodeAt(0);
      if (code === 0x09) return '    ';
      if (code >= 0x0a && code <= 0x0d) return ' ';
      if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return '';
      if (code <= 0x00ff || winAnsiExtra.has(code)) return c;
      if (code === 0x25b6) return '>';
      if (code === 0x2022 || code === 0x25cf || code === 0x25a0) return '-';
      if (code === 0x2192) return '->';
      if (code === 0x2190) return '<-';
      if (code === 0x2713 || code === 0x2714) return '+';
      if (code === 0x2715 || code === 0x2716) return 'x';
      if (code === 0x00b7) return '.';
      return '';
    })
    .join('');
};

var fetchFontBytes = async function (url) {
  var res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' fetching ' + url);
  return new Uint8Array(await res.arrayBuffer());
};

var FONT_URLS = {
  'source sans pro': [
    'https://cdn.jsdelivr.net/npm/source-sans-pro@3.6.0/TTF/SourceSansPro-Regular.ttf',
    'https://cdn.jsdelivr.net/npm/source-sans-pro@3.6.0/TTF/SourceSansPro-Bold.ttf',
    'https://cdn.jsdelivr.net/npm/source-sans-pro@3.6.0/TTF/SourceSansPro-It.ttf',
    'https://cdn.jsdelivr.net/npm/source-sans-pro@3.6.0/TTF/SourceSansPro-BoldIt.ttf',
  ],
  'open sans': [
    'https://cdn.jsdelivr.net/npm/open-sans-all@0.1.3/fonts/open-sans-regular.ttf',
    'https://cdn.jsdelivr.net/npm/open-sans-all@0.1.3/fonts/open-sans-700.ttf',
    'https://cdn.jsdelivr.net/npm/open-sans-all@0.1.3/fonts/open-sans-italic.ttf',
    'https://cdn.jsdelivr.net/npm/open-sans-all@0.1.3/fonts/open-sans-700italic.ttf',
  ],
  roboto: [
    'https://cdn.jsdelivr.net/npm/roboto-font@0.1.0/fonts/Roboto/roboto-regular-webfont.ttf',
    'https://cdn.jsdelivr.net/npm/roboto-font@0.1.0/fonts/Roboto/roboto-bold-webfont.ttf',
    'https://cdn.jsdelivr.net/npm/roboto-font@0.1.0/fonts/Roboto/roboto-italic-webfont.ttf',
    'https://cdn.jsdelivr.net/npm/roboto-font@0.1.0/fonts/Roboto/roboto-bolditalic-webfont.ttf',
  ],
  lato: [
    'https://cdn.jsdelivr.net/npm/lato-font@3.0.0/fonts/lato-normal/lato-normal.woff',
    'https://cdn.jsdelivr.net/npm/lato-font@3.0.0/fonts/lato-bold/lato-bold.woff',
    'https://cdn.jsdelivr.net/npm/lato-font@3.0.0/fonts/lato-normal-italic/lato-normal-italic.woff',
    'https://cdn.jsdelivr.net/npm/lato-font@3.0.0/fonts/lato-bold-italic/lato-bold-italic.woff',
  ],
  montserrat: [
    'https://cdn.jsdelivr.net/npm/@typopro/web-montserrat@3.7.5/TypoPRO-Montserrat-Regular.ttf',
    'https://cdn.jsdelivr.net/npm/@typopro/web-montserrat@3.7.5/TypoPRO-Montserrat-Bold.ttf',
    'https://cdn.jsdelivr.net/npm/@typopro/web-montserrat@3.7.5/TypoPRO-Montserrat-Italic.ttf',
    'https://cdn.jsdelivr.net/npm/@typopro/web-montserrat@3.7.5/TypoPRO-Montserrat-BoldItalic.ttf',
  ],
  poppins: [
    'https://cdn.jsdelivr.net/npm/@typopro/web-poppins@3.7.5/TypoPRO-Poppins-Regular.ttf',
    'https://cdn.jsdelivr.net/npm/@typopro/web-poppins@3.7.5/TypoPRO-Poppins-Bold.ttf',
    'https://cdn.jsdelivr.net/npm/@typopro/web-poppins@3.7.5/TypoPRO-Poppins-Italic.ttf',
    'https://cdn.jsdelivr.net/npm/@typopro/web-poppins@3.7.5/TypoPRO-Poppins-BoldItalic.ttf',
  ],
  inter: [
    'https://cdn.jsdelivr.net/npm/@fontsource/inter@5.0.0/files/inter-latin-400-normal.woff2',
    'https://cdn.jsdelivr.net/npm/@fontsource/inter@5.0.0/files/inter-latin-700-normal.woff2',
    'https://cdn.jsdelivr.net/npm/@fontsource/inter@5.0.0/files/inter-latin-400-italic.woff2',
    'https://cdn.jsdelivr.net/npm/@fontsource/inter@5.0.0/files/inter-latin-700-italic.woff2',
  ],
};

var registerFontkit = function (pdfDoc) {
  pdfDoc.registerFontkit(require('@pdf-lib/fontkit'));
};

var loadFonts = async function (pdfDoc, lib, typeface, zip, log) {
  var embeddedFontFiles = Object.keys(zip.files).filter(function (f) {
    return /^ppt\/fonts\/.+\.(ttf|otf|fntdata)$/i.test(f);
  });
  if (embeddedFontFiles.length >= 1) {
    try {
      registerFontkit(pdfDoc);
      var pick = function (kws) {
        var f =
          embeddedFontFiles.find(function (n) {
            var lo = n.toLowerCase();
            return kws.every(function (k) {
              return lo.includes(k);
            });
          }) || embeddedFontFiles[0];
        return zip.file(f).async('uint8array');
      };
      var variants = await Promise.all([
        pick(['regular']),
        pick(['bold']),
        pick(['italic']),
        pick(['bold', 'italic']),
      ]);
      log('Using PPTX-embedded font: ' + typeface);
      return {
        regular: await pdfDoc.embedFont(variants[0], { subset: true }),
        bold: await pdfDoc.embedFont(variants[1], { subset: true }),
        italic: await pdfDoc.embedFont(variants[2], { subset: true }),
        boldItalic: await pdfDoc.embedFont(variants[3], { subset: true }),
      };
    } catch (e) {
      log('PPTX-embedded font failed: ' + e.message);
    }
  }

  if (typeface) {
    var urls = FONT_URLS[typeface.toLowerCase()];
    if (urls) {
      try {
        registerFontkit(pdfDoc);
        const variants = await Promise.all(urls.map(fetchFontBytes));
        log('Embedded font: ' + typeface);
        return {
          regular: await pdfDoc.embedFont(variants[0], { subset: true }),
          bold: await pdfDoc.embedFont(variants[1], { subset: true }),
          italic: await pdfDoc.embedFont(variants[2], { subset: true }),
          boldItalic: await pdfDoc.embedFont(variants[3], { subset: true }),
        };
      } catch (e) {
        log('Font CDN failed (' + typeface + '): ' + e.message + ' — using Helvetica');
      }
    } else {
      log('Font not in table: ' + typeface + ' — using Helvetica');
    }
  }

  return {
    regular: await pdfDoc.embedFont(lib.StandardFonts.Helvetica),
    bold: await pdfDoc.embedFont(lib.StandardFonts.HelveticaBold),
    italic: await pdfDoc.embedFont(lib.StandardFonts.HelveticaOblique),
    boldItalic: await pdfDoc.embedFont(lib.StandardFonts.HelveticaBoldOblique),
  };
};

var readPart = async function (zip, name) {
  return name && zip.file(name) ? zip.file(name).async('string') : '';
};

var relatedPart = async function (zip, name, kind) {
  if (!name) return null;
  var dir = path.posix.dirname(name);
  var rels = await readPart(zip, dir + '/_rels/' + path.posix.basename(name) + '.rels');
  var rel = findAll(rels, 'Relationship').find(function (r) {
    return (attr(r, 'Relationship', 'Type') || '').endsWith('/' + kind);
  });
  var target = rel && attr(rel, 'Relationship', 'Target');
  return target ? path.posix.resolve('/' + dir, target).slice(1) : null;
};

var themeColor = function (name, parts) {
  var override = [parts.slide, parts.layout]
    .map(function (xml) {
      return attr(xml, 'a:overrideClrMapping', name);
    })
    .find(Boolean);
  var slot = inner(parts.theme, 'a:' + (override || attr(parts.master, 'p:clrMap', name) || name));
  return slot && (attr(slot, 'a:srgbClr', 'val') || attr(slot, 'a:sysClr', 'lastClr'));
};

var withLuminance = function (hex, color) {
  var mod = attr(color, 'a:lumMod', 'val');
  var off = attr(color, 'a:lumOff', 'val');
  if (!mod && !off) return hex;
  var rgb = [0, 2, 4].map(function (at) {
    return parseInt(hex.slice(at, at + 2), 16) / 255;
  });
  var from = (Math.max(...rgb) + Math.min(...rgb)) / 2;
  var to = Math.min(1, Math.max(0, (from * (mod || 100000) + Number(off || 0)) / 100000));
  var room = 1 - Math.abs(2 * from - 1);
  var scale = room ? (1 - Math.abs(2 * to - 1)) / room : 0;
  return rgb
    .map(function (v) {
      var byte = Math.round((to + (v - from) * scale) * 255);
      return byte.toString(16).padStart(2, '0').toUpperCase();
    })
    .join('');
};

var backgroundOf = function (parts) {
  var sources = [parts.slide, parts.layout, parts.master];
  for (var i = 0; i < sources.length; i++) {
    var bg = inner(sources[i], 'p:bg');
    if (!bg) continue;
    var color = findAll(bg, 'a:(?:srgb|scheme)Clr')[0];
    if (!color) return 'FFFFFF';
    var hex =
      attr(color, 'a:srgbClr', 'val') || themeColor(attr(color, 'a:schemeClr', 'val'), parts);
    return hex ? withLuminance(hex, color) : 'FFFFFF';
  }
  return 'FFFFFF';
};

var parseSlide = function (parts, relsXml) {
  var slideXml = parts.slide;
  var slide = { background: backgroundOf(parts), shapes: [], images: {} };

  if (relsXml) {
    findAll(relsXml, 'Relationship').forEach(function (rel) {
      var id = attr(rel, 'Relationship', 'Id');
      var target = attr(rel, 'Relationship', 'Target');
      var type = attr(rel, 'Relationship', 'Type') || '';
      if (id && target && type.includes('image'))
        slide.images[id] = target.replace(/^\.\.\//, 'ppt/');
    });
  }

  var spTree = inner(slideXml, 'p:spTree') || slideXml;

  findAll(spTree, 'p:sp').forEach(function (sp) {
    var xfrm = parseXfrm(sp);
    if (!xfrm) return;
    var spPr = inner(sp, 'p:spPr') || '';
    var hasSolidFill = /<a:solidFill/.test(spPr) && !/<a:noFill/.test(spPr);
    slide.shapes.push({
      type: 'text',
      xfrm: xfrm,
      fill: hasSolidFill ? attr(spPr, 'a:srgbClr', 'val') : null,
      paragraphs: parseParagraphs(sp),
    });
  });

  findAll(spTree, 'p:pic').forEach(function (pic) {
    var xfrm = parseXfrm(pic);
    var rId = attr(pic, 'a:blip', 'r:embed') || attr(pic, 'a:blip', 'embed');
    if (xfrm && rId) slide.shapes.push({ type: 'image', xfrm: xfrm, rId: rId });
  });

  return slide;
};

var parseXfrm = function (xml) {
  var xfrm = inner(xml, 'a:xfrm') || inner(xml, 'p:xfrm');
  if (!xfrm) return null;
  return {
    x: parseInt(attr(xfrm, 'a:off', 'x') || '0'),
    y: parseInt(attr(xfrm, 'a:off', 'y') || '0'),
    cx: parseInt(attr(xfrm, 'a:ext', 'cx') || '0'),
    cy: parseInt(attr(xfrm, 'a:ext', 'cy') || '0'),
  };
};

var parseParagraphs = function (xml) {
  return findAll(xml, 'a:p').map(function (para) {
    var align = attr(para, 'a:pPr', 'algn') || 'l';
    var runs = findAll(para, 'a:r').map(function (run) {
      var m = run.match(/<a:t[^>]*>([^<]*)<\/a:t>/i);
      var text = m ? decodeXmlEntities(m[1]) : '';
      var bold = /<a:b\s*\/>|<a:b>/.test(run) || attr(run, 'a:rPr', 'b') === '1';
      var italic = attr(run, 'a:rPr', 'i') === '1';
      var sizeHpr = parseInt(attr(run, 'a:rPr', 'sz') || '0');
      return {
        text: text,
        bold: bold,
        italic: italic,
        size: sizeHpr > 0 ? sizeHpr / 100 : 18,
        color: attr(run, 'a:srgbClr', 'val') || '000000',
      };
    });
    return { align: align, runs: runs };
  });
};

var pickFont = function (fonts, run) {
  if (!run) return fonts.regular;
  if (run.bold && run.italic) return fonts.boldItalic;
  if (run.bold) return fonts.bold;
  if (run.italic) return fonts.italic;
  return fonts.regular;
};

var wrapText = function (text, font, size, maxW) {
  if (maxW <= 0 || font.widthOfTextAtSize(text, size) <= maxW) return [text];
  var words = text.split(' '),
    lines = [],
    line = '';
  for (var i = 0; i < words.length; i++) {
    var word = words[i];
    var candidate = line ? line + ' ' + word : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxW) {
      line = candidate;
    } else {
      if (line) lines.push(line);
      if (font.widthOfTextAtSize(word, size) > maxW) {
        var chunk = '';
        for (var ci = 0; ci < word.length; ci++) {
          var next = chunk + word[ci];
          if (font.widthOfTextAtSize(next, size) <= maxW) {
            chunk = next;
          } else {
            if (chunk) lines.push(chunk);
            chunk = word[ci];
          }
        }
        line = chunk;
      } else {
        line = word;
      }
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [text];
};

var renderSlide = async function (pdfDoc, slide, fonts, embeddedImages, useEmbedded) {
  var lib = require('pdf-lib');
  var page = pdfDoc.addPage([SLIDE_W_PT, SLIDE_H_PT]);

  page.drawRectangle({
    x: 0,
    y: 0,
    width: SLIDE_W_PT,
    height: SLIDE_H_PT,
    color: hexToRgb(slide.background, lib),
  });

  var ordered = slide.shapes.slice().sort(function (a, b) {
    return (a.type === 'image' ? 0 : 1) - (b.type === 'image' ? 0 : 1);
  });

  for (var i = 0; i < ordered.length; i++) {
    var shape = ordered[i];
    var sx = emuToPt(shape.xfrm.x);
    var sw = emuToPt(shape.xfrm.cx);
    var sh = emuToPt(shape.xfrm.cy);
    var sy = SLIDE_H_PT - emuToPt(shape.xfrm.y) - sh;

    if (shape.type === 'image') {
      var img = embeddedImages[shape.rId];
      if (img) page.drawImage(img, { x: sx, y: sy, width: sw, height: sh });
    } else if (shape.type === 'text') {
      if (shape.fill)
        page.drawRectangle({
          x: sx,
          y: sy,
          width: sw,
          height: sh,
          color: hexToRgb(shape.fill, lib),
        });

      var boxTop = SLIDE_H_PT - emuToPt(shape.xfrm.y);
      var boxBot = boxTop - sh;
      var curY = boxTop - TEXT_PAD;

      for (var pi = 0; pi < shape.paragraphs.length; pi++) {
        var para = shape.paragraphs[pi];
        var rawText = para.runs
          .map(function (r) {
            return r.text;
          })
          .join('');
        var lineText = useEmbedded ? rawText : sanitizeWinAnsi(rawText);
        if (!lineText.trim()) {
          curY -= 6;
          continue;
        }

        var firstRun = para.runs[0];
        var fontSize = firstRun ? firstRun.size : 18;
        var font = pickFont(fonts, firstRun);
        var maxLineW = sw - TEXT_PAD * 2;
        var wrapped = wrapText(lineText, font, fontSize, maxLineW);

        for (var wli = 0; wli < wrapped.length; wli++) {
          var wLine = wrapped[wli];
          curY -= fontSize;
          if (curY < boxBot || curY > SLIDE_H_PT) break;

          var lineW = font.widthOfTextAtSize(wLine, fontSize);
          var lineX = sx + TEXT_PAD;
          if (para.align === 'ctr' || para.align === 'center') lineX = sx + (sw - lineW) / 2;
          else if (para.align === 'r') lineX = sx + sw - lineW - TEXT_PAD;

          if (para.runs.length <= 1 || wli > 0) {
            var rr = para.runs[0] || firstRun;
            page.drawText(wLine, {
              x: lineX,
              y: curY,
              size: fontSize,
              font: font,
              color: hexToRgb((rr && rr.color) || '000000', lib),
            });
          } else {
            var runX = lineX;
            for (var ri = 0; ri < para.runs.length; ri++) {
              var run = para.runs[ri];
              var rText = useEmbedded ? run.text : sanitizeWinAnsi(run.text);
              if (!rText) continue;
              var rFont = pickFont(fonts, run);
              var rSize = run.size || fontSize;
              var rMaxW = sx + sw - runX - TEXT_PAD;
              if (rMaxW <= 0) break;
              if (rFont.widthOfTextAtSize(rText, rSize) > rMaxW)
                rText = wrapText(rText, rFont, rSize, rMaxW)[0];
              if (!rText) continue;
              page.drawText(rText, {
                x: runX,
                y: curY,
                size: rSize,
                font: rFont,
                color: hexToRgb(run.color || '000000', lib),
              });
              runX += rFont.widthOfTextAtSize(rText, rSize);
            }
          }
          curY -= 3;
        }
      }
    }
  }
};

var convertPptxToPdf = async function (inputPath, outputPath, { log = () => {} } = {}) {
  var lib = require('pdf-lib');
  var JSZip = require('jszip');
  var zip = await JSZip.loadAsync(await fs.promises.readFile(inputPath));

  var slideFiles = Object.keys(zip.files)
    .filter(function (f) {
      return /^ppt\/slides\/slide\d+\.xml$/.test(f);
    })
    .sort(function (a, b) {
      return parseInt(a.match(/\d+/)[0]) - parseInt(b.match(/\d+/)[0]);
    });

  if (!slideFiles.length) throw new Error('no slides in ' + inputPath + ': is it a .pptx?');

  var typeface = '';
  var tf = Object.keys(zip.files).filter(function (f) {
    return f.includes('theme');
  });
  if (tf.length) {
    var themeXml = await zip.file(tf[0]).async('string');
    var tm = themeXml.match(/a:majorFont[^>]*>[\s]*<a:latin\s+typeface="([^"]+)"/i);
    if (tm) typeface = tm[1];
  }

  var pdfDoc = await lib.PDFDocument.create();
  var fonts = await loadFonts(pdfDoc, lib, typeface, zip, log);
  var useEmbedded = !!zip.files && typeface && fonts.regular.name !== 'Helvetica';

  for (var s = 0; s < slideFiles.length; s++) {
    var slideNum = slideFiles[s].match(/\d+/)[0];
    var slideXml = await zip.file(slideFiles[s]).async('string');
    var relsPath = 'ppt/slides/_rels/slide' + slideNum + '.xml.rels';
    var relsXml = zip.file(relsPath) ? await zip.file(relsPath).async('string') : null;
    var layout = await relatedPart(zip, slideFiles[s], 'slideLayout');
    var master = await relatedPart(zip, layout, 'slideMaster');
    var parts = {
      slide: slideXml,
      layout: await readPart(zip, layout),
      master: await readPart(zip, master),
      theme: await readPart(zip, await relatedPart(zip, master, 'theme')),
    };
    var slide = parseSlide(parts, relsXml);

    var embeddedImages = {};
    for (var rId in slide.images) {
      var imgPath = slide.images[rId];
      if (!zip.file(imgPath)) continue;
      var imgBytes = await zip.file(imgPath).async('uint8array');
      try {
        if (/\.png$/i.test(imgPath)) embeddedImages[rId] = await pdfDoc.embedPng(imgBytes);
        else if (/\.(jpg|jpeg)$/i.test(imgPath))
          embeddedImages[rId] = await pdfDoc.embedJpg(imgBytes);
      } catch (e) {
        log('Skipped image ' + imgPath + ': ' + e.message);
      }
    }

    await renderSlide(pdfDoc, slide, fonts, embeddedImages, useEmbedded);
    log('Rendered slide ' + (s + 1) + ' of ' + slideFiles.length);
  }

  var pdfBytes = await pdfDoc.save();
  await fs.promises.writeFile(outputPath, pdfBytes);
  return { file: path.resolve(outputPath), pages: slideFiles.length, bytes: pdfBytes.length };
};

module.exports = { convertPptxToPdf };
