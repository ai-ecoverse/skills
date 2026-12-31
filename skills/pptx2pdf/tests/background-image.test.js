import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import zlib from 'node:zlib';
import test, { is, ok } from 'tst';
import { run, tempDir } from './run.js';

const require = createRequire(import.meta.url);
const JSZip = require('jszip');
const { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } = require('pdf-lib');

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const size = Buffer.alloc(4);
  const crc = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([size, body, crc]);
};

const png = (width, height, perMeter) => {
  const head = Buffer.from([0, 0, 0, width, 0, 0, 0, height, 8, 2, 0, 0, 0]);
  const density = Buffer.alloc(9, 1);
  density.writeUInt32BE(perMeter ?? 0, 0);
  density.writeUInt32BE(perMeter ?? 0, 4);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    perMeter ? chunk('pHYs', density) : Buffer.alloc(0),
    chunk('IDAT', zlib.deflateSync(Buffer.alloc((width * 3 + 1) * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

const jpeg = (width, height, unit, density) =>
  Buffer.from([
    ...[0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, unit, 0, density, 0, density, 0, 0],
    ...[0xff, 0xc0, 0, 17, 8, 0, height, 0, width, 3, 1, 17, 0, 2, 17, 0, 3, 17, 0, 0xff, 0xd9],
  ]);

const blip = (fill = '<a:stretch><a:fillRect/></a:stretch>', effects = '', attrs = '') =>
  `<a:blipFill ${attrs}><a:blip r:embed="rId9">${effects}</a:blip>${fill}</a:blipFill>`;
const bg = (fill) => `<p:bg><p:bgPr>${fill}<a:effectLst/></p:bgPr></p:bg>`;
const solid = '<a:solidFill><a:srgbClr val="0D1B2A"/></a:solidFill>';
const part = (root, background = '', shapes = '', rest = '') =>
  `<${root}><p:cSld>${background}<p:spTree>${shapes}</p:spTree></p:cSld>${rest}</${root}>`;
const rels = (links) =>
  `<Relationships>${Object.entries(links)
    .map(
      ([id, target]) =>
        `<Relationship Id="${id}" Type="http://x/${/slideLayout|slideMaster|theme/.exec(target)?.[0] ?? 'image'}" Target="${target}"/>`
    )
    .join('')}</Relationships>`;

const PIC =
  '<p:pic><p:blipFill><a:blip r:embed="rId8"/></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm></p:spPr></p:pic>';

function deck(slides, images) {
  const entries = {
    'ppt/slideLayouts/slideLayout1.xml': part('p:sldLayout', bg(blip())),
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': rels({
      rId1: '../slideMasters/slideMaster1.xml',
      rId9: '../media/layout.png',
    }),
    'ppt/slideLayouts/slideLayout2.xml': part('p:sldLayout'),
    'ppt/slideLayouts/_rels/slideLayout2.xml.rels': rels({
      rId1: '../slideMasters/slideMaster1.xml',
    }),
    'ppt/slideMasters/slideMaster1.xml': part('p:sldMaster', bg(blip())),
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels({
      rId1: '../theme/theme1.xml',
      rId9: '/ppt/media/master.png',
    }),
    'ppt/theme/theme1.xml': `<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:gradFill><a:gsLst/></a:gradFill>${blip()}</a:bgFillStyleLst>`,
    'ppt/theme/_rels/theme1.xml.rels': rels({ rId9: '../media/fill.png' }),
    'ppt/media/slide.png': png(10, 5),
    'ppt/media/layout.png': png(11, 5),
    'ppt/media/master.png': png(12, 5),
    'ppt/media/fill.png': png(13, 5),
    'ppt/media/picture.png': png(14, 5),
    ...images,
  };
  slides.forEach(({ background, layout = 1, shapes, image = 'slide.png' }, i) => {
    entries[`ppt/slides/slide${i + 1}.xml`] = part('p:sld', background, shapes);
    entries[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = rels({
      rId1: `../slideLayouts/slideLayout${layout}.xml`,
      rId8: '../media/picture.png',
      ...(image && { rId9: `../media/${image}` }),
    });
  });
  return entries;
}

const numbers = (line) => line.split(' ').slice(0, -1).map(Number);
const rounded = (values) => values.map((v) => Math.round(v * 100) / 100);

function drawn(source, resources) {
  const lines = source.split('\n').map((line) => line.trim());
  const found = [];
  lines.forEach((line, i) => {
    if (!line.endsWith(' Do')) return;
    const name = PDFName.of(line.slice(1, -3));
    const { dict } = resources.lookup(PDFName.of('XObject')).lookup(name);
    const start = lines.lastIndexOf('q', i);
    const before = lines.slice(start, i);
    found.push({
      width: dict.get(PDFName.of('Width')).asNumber(),
      clip: rounded(numbers(before.find((l) => l.endsWith(' re')) ?? '')),
      place: rounded(numbers(before.findLast((l) => l.endsWith(' cm')))),
    });
  });
  return found;
}

function readPage(page) {
  const resources = page.node.Resources();
  const source = page.node
    .Contents()
    .asArray()
    .map((ref) => page.doc.context.lookup(ref))
    .map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1'))
    .join('\n');
  const states = resources.lookup(PDFName.of('ExtGState'));
  const opacity = states
    ?.entries()
    .map(([, ref]) => page.doc.context.lookup(ref).get(PDFName.of('ca')))
    .filter(Boolean)
    .map(Number);
  const pattern = resources.lookup(PDFName.of('Pattern'))?.lookup(PDFName.of('Background'));
  const list = (key) => rounded(pattern.dict.lookup(PDFName.of(key)).asArray().map(Number));
  return {
    source,
    opacity,
    images: drawn(source, resources),
    tile: pattern && {
      box: list('BBox'),
      step: rounded(['XStep', 'YStep'].map((k) => Number(pattern.dict.get(PDFName.of(k))))),
      matrix: list('Matrix'),
      images: drawn(
        Buffer.from(decodePDFRawStream(pattern).decode()).toString('latin1'),
        pattern.dict.lookup(PDFName.of('Resources'))
      ),
    },
  };
}

async function convert(slides, images = {}) {
  const dir = tempDir();
  const zip = new JSZip();
  for (const [name, content] of Object.entries(deck(slides, images)))
    zip.file(name, content, { createFolders: false });
  const file = path.join(dir, 'deck.pptx');
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  try {
    const r = await run('scripts/pptx2pdf.jsh', [file]);
    is(r.exitCode, 0, r.stderr);
    const pdf = await PDFDocument.load(fs.readFileSync(path.join(dir, 'deck.pdf')));
    const embedded = pdf.context
      .enumerateIndirectObjects()
      .filter(
        ([, o]) =>
          o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')
      ).length;
    return { stdout: r.stdout, embedded, pages: pdf.getPages().map(readPage) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const PAGE = [0, 0, 960, 540];
const FULL = [960, 0, 0, 540, 0, 0];

test('the PDF page shows the background image of the slide, else its layout, else its master', async () => {
  const { pages, embedded, stdout } = await convert([
    { background: bg(blip()), shapes: PIC },
    { layout: 1 },
    { layout: 2 },
    { layout: 2 },
    { background: '<p:bg><p:bgRef idx="1003"><a:schemeClr val="bg1"/></p:bgRef></p:bg>' },
    { background: '<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>' },
    { background: bg(solid) },
  ]);
  is(
    pages.map((page) => page.images.map((image) => image.width)),
    [[10, 14], [11], [12], [12], [13], [], []]
  );
  for (const page of pages.slice(0, 5)) {
    is(page.images[0].clip, PAGE);
    is(page.images[0].place, FULL);
    ok(page.source.indexOf('\nf') < page.source.indexOf(' Do'), 'it covers the background color');
  }
  is(embedded, 5, 'an image used on two slides is stored once');
  ok(!stdout.includes('Skipped'), stdout);
});

test('stretch offsets, cropping and transparency are kept', async () => {
  const { pages } = await convert([
    { background: bg(blip('<a:stretch><a:fillRect l="25000" t="10000" b="-10000"/></a:stretch>')) },
    { background: bg(blip('<a:srcRect l="50000" t="25%"/><a:stretch/>')) },
    { background: bg(blip(undefined, '<a:alphaModFix amt="46000"/>')) },
    { background: bg(blip('<a:srcRect l="60000" r="40000"/><a:stretch/>')) },
  ]);
  is(pages[0].images[0].place, [720, 0, 0, 540, 240, -54]);
  is(pages[0].images[0].clip, [240, -54, 720, 540]);
  is(pages[1].images[0].place, [1920, 0, 0, 720, -960, 0]);
  is(pages[1].images[0].clip, PAGE);
  is(pages[2].opacity, [0.46]);
  is(pages[0].opacity, [1]);
  is(pages[3].images[0].place, FULL);
});

test('a tiled image repeats at its own size, from the aligned edge, mirrored if asked', async () => {
  const tile = (attrs, crop = '', fillAttrs = '') =>
    bg(blip(`${crop}<a:tile ${attrs}/>`, '', fillAttrs));
  const { pages } = await convert(
    [
      { background: tile('') },
      { background: tile('tx="127000" ty="254000" sx="200000" sy="50000" flip="none" algn="tl"') },
      { background: tile('algn="ctr"', '', 'dpi="72"') },
      { background: tile('algn="br" flip="xy"', '', 'dpi="72"') },
      { background: tile('', '<a:srcRect r="50000"/>', 'dpi="72"') },
      { background: tile(''), image: 'dense.png' },
      { background: tile(''), image: 'inch.jpg' },
      { background: tile(''), image: 'cm.jpg' },
    ],
    {
      'ppt/media/slide.png': png(16, 8),
      'ppt/media/dense.png': png(16, 8, 11339),
      'ppt/media/inch.jpg': jpeg(16, 8, 1, 144),
      'ppt/media/cm.jpg': jpeg(16, 8, 2, 100),
    }
  );
  const tiles = pages.map((page) => page.tile);
  for (const page of pages)
    ok(/\/Pattern cs\s+\/Background scn\s+0 0 960 540 re\s+f/.test(page.source));
  is(
    tiles.map(({ box, step, matrix }) => [box.slice(2), step, matrix.slice(4)]),
    [
      [
        [12, 6],
        [12, 6],
        [0, 534],
      ],
      [
        [24, 3],
        [24, 3],
        [10, 517],
      ],
      [
        [16, 8],
        [16, 8],
        [472, 266],
      ],
      [
        [32, 16],
        [32, 16],
        [944, -8],
      ],
      [
        [8, 8],
        [8, 8],
        [0, 532],
      ],
      [
        [4, 2],
        [4, 2],
        [0, 538],
      ],
      [
        [8, 4],
        [8, 4],
        [0, 536],
      ],
      [
        [4.54, 2.27],
        [4.54, 2.27],
        [0, 537.73],
      ],
    ]
  );
  is(tiles[0].images, [{ width: 16, clip: [0, 0, 12, 6], place: [12, 0, 0, 6, 0, 0] }]);
  is(tiles[4].images, [{ width: 16, clip: [0, 0, 8, 8], place: [16, 0, 0, 8, 0, 0] }]);
  is(
    tiles[3].images.map((image) => image.place),
    [
      [16, 0, 0, 8, 0, 8],
      [-16, 0, 0, 8, 32, 8],
      [16, 0, 0, -8, 0, 8],
      [-16, 0, 0, -8, 32, 8],
    ]
  );
});

test('a background image that cannot be drawn is named, and the page is still written', async () => {
  const { pages, stdout } = await convert(
    [
      { background: bg(blip()), image: 'old.gif' },
      { background: bg(blip()), image: '' },
      { background: bg(blip()), image: 'gone.png' },
    ],
    { 'ppt/media/old.gif': 'GIF89a' }
  );
  is(
    pages.map((page) => page.images),
    [[], [], []]
  );
  is(
    stdout.split('\n').filter((line) => line.startsWith('Skipped')),
    [
      'Skipped image ppt/media/old.gif: only PNG and JPEG are supported',
      'Skipped background image of slide 2: it is not in the deck',
      'Skipped image ppt/media/gone.png: it is not in the deck',
    ]
  );
});
