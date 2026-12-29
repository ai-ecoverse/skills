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
  const seen = { loaded: null, pages: [] };
  const font = (name) => ({ name, widthOfTextAtSize: (t, s) => t.length * s * 0.5 });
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
            seen.pages.push(page);
            return {
              drawRectangle: () => {},
              drawImage: (image) => page.push(image),
              drawText: (text, o) => page.push(`${text}/${o.font.name}/${o.size}`),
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
