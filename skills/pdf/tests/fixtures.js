import zlib from 'node:zlib';

const SIMPLE_FONT =
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
const CATALOG = { dict: '<< /Type /Catalog /Pages 2 0 R >>' };
const ONE_PAGE = { dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' };
const FLATE = ' /Filter /FlateDecode';
const deflate = (text) => zlib.deflateSync(Buffer.from(text, 'latin1'));

function pageDict(resources) {
  return {
    dict: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${resources} /Contents 4 0 R >>`,
  };
}

const FONT_PAGE = pageDict('/Resources << /Font << /F1 5 0 R >> >>');

function assemble(objs) {
  const chunks = [];
  const offsets = {};
  let pos = 0;
  const push = (b) => {
    const buf = Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1');
    chunks.push(buf);
    pos += buf.length;
  };
  push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  const order = Object.keys(objs)
    .map(Number)
    .sort((a, b) => a - b);
  for (const n of order) {
    const o = objs[n];
    offsets[n] = pos;
    if (o.stream === undefined) {
      push(`${n} 0 obj\n${o.dict}\nendobj\n`);
      continue;
    }
    const data = Buffer.isBuffer(o.stream) ? o.stream : Buffer.from(o.stream, 'latin1');
    push(`${n} 0 obj\n<< /Length ${data.length}${o.extra || ''} >>\nstream\n`);
    push(data);
    push('\nendstream\nendobj\n');
  }
  const xref = pos;
  const size = order[order.length - 1] + 1;
  push(`xref\n0 ${size}\n0000000000 65535 f \n`);
  for (let n = 1; n < size; n++) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

function simple(compress) {
  const content =
    'BT /F1 18 Tf 72 700 Td (INVOICE ACME CORP) Tj ET\n' +
    'BT /F1 12 Tf 72 670 Td (Total Due 4242 USD) Tj ET\n' +
    'BT /F1 12 Tf 72 650 Td [(Hello) -500 (World) -500 (Fixture)] TJ ET\n' +
    'BT /F1 12 Tf 72 630 Td (Line item: Widget x3 at 14.00) Tj ET\n';
  return assemble({
    1: CATALOG,
    2: ONE_PAGE,
    3: FONT_PAGE,
    4: compress ? { stream: deflate(content), extra: FLATE } : { stream: content },
    5: { dict: SIMPLE_FONT },
  });
}

const GLYPHS = [
  ['0024', 'P'],
  ['0051', 'A'],
  ['0048', 'I'],
  ['0003', 'D'],
  ['0037', 'Y'],
  ['0048', 'I'],
  ['0003', 'D'],
];

function cid(withToUnicode) {
  const name = 'AAAAAA+NotoSans-BoldItalic';
  const map = new Map(GLYPHS);
  const lines = [...map].map(
    ([glyph, char]) => `<${glyph}> <${char.charCodeAt(0).toString(16).padStart(4, '0')}>\n`
  );
  return assemble({
    1: CATALOG,
    2: ONE_PAGE,
    3: FONT_PAGE,
    4: { stream: `BT /F1 18 Tf 72 700 Td <${GLYPHS.map((g) => g[0]).join('')}> Tj ET\n` },
    5: {
      dict: `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [6 0 R]${withToUnicode ? ' /ToUnicode 8 0 R' : ''} >>`,
    },
    6: {
      dict: `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 7 0 R /DW 600 >>`,
    },
    7: {
      dict: `<< /Type /FontDescriptor /FontName /${name} /Flags 4 /ItalicAngle -12 /Ascent 1069 /Descent -293 /CapHeight 714 /StemV 80 /FontBBox [-619 -293 1500 1069] >>`,
    },
    ...(withToUnicode && {
      8: {
        stream: `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${lines.length} beginbfchar\n${lines.join('')}endbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`,
      },
    }),
  });
}

function fontNoise() {
  const program =
    'Copyright 2012 Google Inc. All Rights Reserved.\0NotoSans-BoldItalic\0' +
    'This Font Software is licensed under the SIL Open Font License, Version 1.1.\0' +
    'glyf hmtx maxp loca head cvt fpgm prep name post\0';
  return assemble({
    1: CATALOG,
    2: ONE_PAGE,
    3: FONT_PAGE,
    4: {
      stream: deflate('BT /F1 14 Tf 72 700 Td (NET AMOUNT PAYABLE 1234.56 EUR) Tj ET\n'),
      extra: FLATE,
    },
    5: {
      dict: '<< /Type /Font /Subtype /TrueType /BaseFont /AAAAAA+NotoSans /Encoding /WinAnsiEncoding /FontDescriptor 6 0 R >>',
    },
    6: {
      dict: '<< /Type /FontDescriptor /FontName /AAAAAA+NotoSans /Flags 4 /FontFile2 7 0 R >>',
    },
    7: { stream: deflate(program), extra: `${FLATE} /Length1 4000` },
  });
}

function scan() {
  return assemble({
    1: CATALOG,
    2: ONE_PAGE,
    3: pageDict('/Resources << /XObject << /Im0 5 0 R >> >>'),
    4: { stream: 'q\n612 0 0 792 0 0 cm\n/Im0 Do\nQ\n' },
    5: {
      stream: deflate('\x00\xff\xff\x00'),
      extra: ` /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8${FLATE}`,
    },
  });
}

function ledger(count) {
  const objs = { 1: CATALOG };
  const font = 3 + 2 * count;
  const kids = [];
  for (let p = 0; p < count; p++) {
    kids.push(`${3 + p} 0 R`);
    objs[3 + p] = {
      dict: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${3 + count + p} 0 R >>`,
    };
    objs[3 + count + p] = {
      stream: deflate(`BT /F1 14 Tf 60 750 Td (PAGE ${p + 1} LEDGER SUMMARY) Tj ET\n`),
      extra: FLATE,
    };
  }
  objs[2] = { dict: `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${count} >>` };
  objs[font] = { dict: SIMPLE_FONT };
  return assemble(objs);
}

export function fixtures() {
  return {
    'simple-raw.pdf': simple(false),
    'simple-flate.pdf': simple(true),
    'cid-tounicode.pdf': cid(true),
    'cid-nounicode.pdf': cid(false),
    'fontnoise.pdf': fontNoise(),
    'scan.pdf': scan(),
    'ledger.pdf': ledger(5),
  };
}
