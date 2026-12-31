import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { is, ok } from 'tst';
import { run, tempDir } from './run.js';

const LIB = fileURLToPath(new URL('../scripts/pptx2pdf-lib.js', import.meta.url));
const PDF = new Uint8Array([37, 80, 68, 70]);

const slide = (text) =>
  `<p:sld><p:cSld><p:bg><a:srgbClr val="0D1B2A"/></p:bg><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="9144000" cy="914400"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr sz="4000" b="1"><a:srgbClr val="FFFFFF"/></a:rPr><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:blipFill><a:blip r:embed="rId2"/></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm></p:spPr></p:pic></p:spTree></p:cSld></p:sld>`;
const RELS =
  '<Relationships><Relationship Id="rId2" Type="http://x/image" Target="../media/image1.png"/></Relationships>';

const DECK = {
  'ppt/slides/slide10.xml': slide('Ten'),
  'ppt/slides/slide2.xml': slide('R&amp;D ▶ go'),
  'ppt/slides/_rels/slide2.xml.rels': RELS,
  'ppt/media/image1.png': 'png',
  'ppt/theme/theme1.xml': '<a:majorFont><a:latin typeface="Comic Sans"/></a:majorFont>',
};

function libraries({ entries = DECK, badImage = false } = {}) {
  const seen = { loaded: null, pages: [], backgrounds: [] };
  const encode = (text) => {
    const bad = /[^ -~\u00a0-\u00ff\u2013\u20ac]/.exec(text);
    if (bad) throw new Error(`WinAnsi cannot encode ${JSON.stringify(bad[0])}`);
    return text;
  };
  const font = (name) => ({ name, widthOfTextAtSize: (t, s) => encode(t).length * s * 0.5 });
  const zip = {
    files: entries,
    file: (name) => (name in entries ? { async: async () => entries[name] } : null),
  };
  return {
    seen,
    jszip: {
      loadAsync: async (bytes) => {
        seen.loaded = Array.from(bytes);
        if (!entries) throw new Error("Can't find end of central directory");
        return zip;
      },
    },
    'pdf-lib': {
      rgb: (...c) => c,
      StandardFonts: {
        Helvetica: 'Helvetica',
        HelveticaBold: 'Helvetica-Bold',
        HelveticaOblique: 'Helvetica-Oblique',
        HelveticaBoldOblique: 'Helvetica-BoldOblique',
      },
      PDFDocument: {
        create: async () => ({
          embedFont: async (name) => font(name),
          embedPng: async () => {
            if (badImage) throw new Error('not a PNG');
            return 'image';
          },
          addPage: () => {
            const page = [];
            const at = seen.pages.push(page) - 1;
            return {
              drawRectangle: ({ color }) => {
                seen.backgrounds[at] ??= color.map((v) => Math.round(v * 255));
              },
              drawImage: (image) => page.push(image),
              drawText: (text, o) => page.push(`${encode(text)}/${o.font.name}/${o.size}`),
            };
          },
          save: async () => PDF,
        }),
      },
    },
  };
}

function loadLib(stubs) {
  const mod = new Module(LIB);
  mod.filename = LIB;
  const real = createRequire(LIB);
  new Function('require', 'module', 'exports', fs.readFileSync(LIB, 'utf8'))(
    (id) => stubs[id] ?? real(id),
    mod,
    mod.exports
  );
  return mod.exports;
}

async function convert(words, options) {
  const dir = tempDir();
  const cwd = process.cwd();
  fs.writeFileSync(path.join(dir, 'deck.pptx'), Buffer.from([80, 75, 3, 4]));
  const libs = libraries(options);
  process.chdir(dir);
  try {
    const r = await run('scripts/pptx2pdf.jsh', words, {
      modules: { './pptx2pdf-lib.js': loadLib(libs) },
    });
    const files = fs.readdirSync(dir).sort();
    const pdf = files.find((f) => f !== 'deck.pptx');
    return { ...r, dir, files, pdf: pdf && Array.from(fs.readFileSync(pdf)), ...libs.seen };
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a deck becomes a PDF next to it, slides in number order', async () => {
  const r = await convert(['deck.pptx']);
  is(r.exitCode, 0, r.stderr);
  is(r.loaded, [80, 75, 3, 4]);
  is(r.files, ['deck.pdf', 'deck.pptx']);
  is(r.pdf, Array.from(PDF));
  is(r.pages, [['image', 'R&D > go/Helvetica-Bold/40'], ['Ten/Helvetica-Bold/40']]);
  is(r.stdout.split('\n').slice(0, 3), [
    'Font not in table: Comic Sans — using Helvetica',
    'Rendered slide 1 of 2',
    'Rendered slide 2 of 2',
  ]);
  ok(
    r.stdout.endsWith(`PDF written: ${path.join(r.dir, 'deck.pdf')} (2 pages, 4 bytes)\n`),
    r.stdout
  );
});

const bg = (color) => `<p:bg><p:bgPr><a:solidFill>${color}</a:solidFill></p:bgPr></p:bg>`;
const part = (root, inside = '', rest = '') =>
  `<${root}><p:cSld>${inside}<p:spTree><p:sp><p:spPr><a:srgbClr val="FF0000"/></p:spPr></p:sp></p:spTree></p:cSld>${rest}</${root}>`;
const rels = (...links) =>
  `<Relationships>${links.map(([kind, target], i) => `<Relationship Id="rId${i + 1}" Type="http://x/${kind}" Target="${target}"/>`).join('')}</Relationships>`;
const scheme = (name, inside) =>
  inside ? `<a:schemeClr val="${name}">${inside}</a:schemeClr>` : `<a:schemeClr val="${name}"/>`;

function themed(slides) {
  const deck = {
    'ppt/slideLayouts/slideLayout1.xml': part('p:sldLayout', bg('<a:srgbClr val="00FF00"/>')),
    'ppt/slideLayouts/slideLayout2.xml': part('p:sldLayout'),
    'ppt/slideLayouts/_rels/slideLayout2.xml.rels': rels([
      'slideMaster',
      '../slideMasters/slideMaster1.xml',
    ]),
    'ppt/slideMasters/slideMaster1.xml': part(
      'p:sldMaster',
      `<p:bg><p:bgRef idx="1001">${scheme('bg1')}</p:bgRef></p:bg>`,
      '<p:clrMap bg1="dk2" tx1="lt1" accent1="accent1"/>'
    ),
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels(['theme', '/ppt/theme/theme2.xml']),
    'ppt/theme/theme1.xml': '<a:dk2><a:srgbClr val="FF00FF"/></a:dk2>',
    'ppt/theme/theme2.xml':
      '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="102030"/></a:dk2><a:accent1><a:srgbClr val="4472C4"/></a:accent1>',
  };
  slides.forEach(([inside, layout, rest], i) => {
    deck[`ppt/slides/slide${i + 1}.xml`] = part('p:sld', inside, rest);
    deck[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = rels([
      'slideLayout',
      `../slideLayouts/slideLayout${layout}.xml`,
    ]);
  });
  return deck;
}

test('a background comes from the slide, its layout or its master, in theme colors too', async () => {
  const slides = [
    ['', 2, [16, 32, 48]],
    ['', 1, [0, 255, 0]],
    [bg('<a:srgbClr val="0D1B2A"/>'), 2, [13, 27, 42]],
    [bg(scheme('accent1')), 2, [68, 114, 196]],
    [bg(scheme('tx1')), 2, [255, 255, 255]],
    [bg(scheme('accent1', '<a:lumMod val="50000"/>')), 2, [32, 56, 100]],
    [bg(scheme('accent1', '<a:lumMod val="40000"/><a:lumOff val="60000"/>')), 2, [180, 199, 231]],
    [bg(scheme('dk1', '<a:lumMod val="50000"/><a:lumOff val="50000"/>')), 2, [128, 128, 128]],
    ['<p:bg><p:bgPr><a:blipFill/></p:bgPr></p:bg>', 2, [255, 255, 255]],
    ['', 2, [68, 114, 196], '<a:overrideClrMapping bg1="accent1"/>'],
  ];
  const entries = themed(slides.map(([inside, layout, , rest]) => [inside, layout, rest]));
  const r = await convert(['deck.pptx'], { entries });
  is(r.exitCode, 0, r.stderr);
  slides.forEach(([inside, , color], i) => {
    is(r.backgrounds[i], color, `slide ${i + 1} ${inside}`);
  });
});

test('--json prints only the result on stdout, wherever the flag is', async () => {
  const r = await convert(['--json', 'deck.pptx', 'it\'s "out".pdf']);
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), { file: path.join(r.dir, 'it\'s "out".pdf'), pages: 2, bytes: 4 });
  ok(r.stderr.includes('Rendered slide 2 of 2'));
});

test('an image that cannot be embedded is named, and the slide is still drawn', async () => {
  const r = await convert(['deck.pptx'], { badImage: true });
  is(r.exitCode, 0);
  ok(r.stdout.includes('Skipped image ppt/media/image1.png: not a PNG\n'), r.stdout);
  is(r.pages[0], ['R&D > go/Helvetica-Bold/40']);
});

test('a tab becomes spaces, and no character Helvetica lacks stops the conversion', async () => {
  const lacking = Array.from({ length: 0xa0 }, (_, code) => code).filter(
    (code) => code < 0x09 || (code > 0x0d && code < 0x20) || code >= 0x7f
  );
  const r = await convert(['deck.pptx'], {
    entries: {
      'ppt/slides/slide1.xml': slide('Name\tValue'),
      'ppt/slides/slide2.xml': slide('a&#9;b&#x9;c'),
      'ppt/slides/slide3.xml': slide('one\ntwo\vsix'),
      'ppt/slides/slide4.xml': slide(`x${String.fromCharCode(...lacking)}y \u{1f600}é – €`),
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(r.pages, [
    ['Name    Value/Helvetica-Bold/40'],
    ['a    b    c/Helvetica-Bold/40'],
    ['one two six/Helvetica-Bold/40'],
    ['xy é – €/Helvetica-Bold/40'],
  ]);
});

test('not a deck, no slides, a missing file and usage errors fail and write nothing', async () => {
  for (const [words, code, why, options] of [
    [['deck.pptx', '--json'], 1, "Can't find end of central directory", { entries: null }],
    [['deck.pptx', '--json'], 1, 'no slides in deck.pptx', { entries: { 'a.xml': '' } }],
    [['missing.pptx'], 1, 'ENOENT'],
    [['deck.pptx', 'no/dir.pdf', '--json'], 1, 'ENOENT'],
    [['deck.pptx', 'a.pdf', 'b.pdf'], 2, 'usage: '],
    [['--json'], 2, 'usage: '],
    [['deck.pptx', '--fast'], 2, "Unknown option '--fast'"],
  ]) {
    const r = await convert(words, options);
    is(r.exitCode, code, words.join(' '));
    ok(!r.stdout.includes('PDF written') && !r.stdout.includes('{'), r.stdout);
    ok(r.stderr.includes(`pptx2pdf: ${why}`), r.stderr);
    is(r.files, ['deck.pptx']);
  }
});
