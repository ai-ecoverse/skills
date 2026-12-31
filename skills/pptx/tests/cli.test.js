import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { run, tempDir } from './run.js';

const lib = createRequire(import.meta.url)('../scripts/pptx-lib.js');
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

async function within(fn) {
  const dir = tempDir();
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    return await fn(dir);
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const pptx = (words, options) =>
  run('scripts/pptx.jsh', words, { modules: { 'sliccy:exec': () => {} }, ...options });

const slide = (texts) =>
  lib.slideXml(
    'FFFFFF',
    texts.map((t) => lib.textBox(1, 1, 5, 1, lib.para(lib.textRun(t)))).join('')
  );

const deck = (file, ...slides) => fs.writeFileSync(file, lib.assemblePptx(slides.map(slide)));

const decode = (data) => new TextDecoder().decode(data);
const partsOf = (bytes) =>
  Object.fromEntries(lib.readZip(bytes).map((e) => [e.path, decode(e.data)]));

const texts = async (file) =>
  JSON.parse((await pptx(['read', file, '--json'])).stdout).slides.map((s) => s.text);

const DECK = `
const fs = require('fs');
const slides = [
  slideXml(T.dark, textBox(1, 1, 5, 1, para(textRun('R&D <"Labs"> 日本')))),
  slideXml(T.light.bg, textBox(1, 1, 5, 1, multiPara(['one', 'two']))),
];
console.log('dark', T.dark, T.textMutedDark, T.light.text);
await writePptx(assemblePptx(slides, { title: 'Q&A' }), 'deck.pptx');
`;

test('run builds a deck from a script, and read prints it back', () =>
  within(async (dir) => {
    fs.writeFileSync('deck.js', DECK);
    const r = await pptx(['run', 'deck.js', '--theme', '4']);
    is(r.exitCode, 0, r.stderr);
    const { size } = fs.statSync('deck.pptx');
    is(
      r.stdout,
      `dark 1C1C1C C4B59D 1A1A1A\nwrote ${path.join(dir, 'deck.pptx')} (${size} bytes)\n`
    );
    const back = await pptx(['read', 'deck.pptx']);
    is(back.exitCode, 0, back.stderr);
    is(back.stdout, 'Slide 1: R&D <"Labs"> 日本\nSlide 2: one | two\nTotal: 2 slides\n');
  }));

test('run - reads the script from stdin, and --json keeps stdout for the result', () =>
  within(async (dir) => {
    const r = await pptx(['run', '-', '--json'], { stdin: DECK });
    is(r.exitCode, 0, r.stderr);
    is(JSON.parse(r.stdout), {
      written: [{ file: path.join(dir, 'deck.pptx'), bytes: fs.statSync('deck.pptx').size }],
    });
    ok(r.stderr.startsWith('dark '), r.stderr);
  }));

test('a deck script can shadow what is in scope and require files next to it', () =>
  within(async () => {
    fs.mkdirSync('talk');
    fs.writeFileSync('talk/data.js', "module.exports = ['from', 'data'];");
    fs.writeFileSync(
      'talk/deck.js',
      "const T = { bg: 'ABCDEF' };\nconst rows = require('./data.js');\nwritePptx(assemblePptx([slideXml(T.bg, textBox(1, 1, 5, 1, multiPara(rows)))]), 'a.pptx');"
    );
    const r = await pptx(['run', 'talk/deck.js']);
    is(r.exitCode, 0, r.stderr);
    ok(r.stdout.startsWith('wrote '), 'a write that was not awaited is still reported');
    is(await texts('a.pptx'), [['from', 'data']]);
  }));

test('a failing deck script exits 1 with its line, also with --json', () =>
  within(async () => {
    fs.writeFileSync('bad.js', "const a = 1;\nthrow new Error('no data');\n");
    for (const words of [
      ['run', 'bad.js'],
      ['run', 'bad.js', '--json'],
    ]) {
      const r = await pptx(words);
      is(r.exitCode, 1);
      is(r.stdout, '');
      is(r.stderr, 'pptx: bad.js:2: no data\n');
    }
    const late = await pptx(['run', '-'], { stdin: "writePptx(new Uint8Array(3), 'no/x.pptx');" });
    is(late.exitCode, 1);
    ok(late.stderr.includes('ENOENT'), late.stderr);
  }));

test('fetchImage returns PNG and JPEG bytes, and null for anything else', async () => {
  const answers = {
    'https://x.test/a.png': new Response(PNG),
    'https://x.test/b.jpg': new Response(JPEG),
    'https://x.test/login': new Response('<html>'),
    'https://x.test/404': new Response(PNG, { status: 404 }),
  };
  const saved = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (!answers[url]) throw new TypeError('fetch failed');
    return answers[url];
  };
  const got = [];
  try {
    for (const url of [...Object.keys(answers), 'https://x.test/down'])
      got.push(await lib.fetchImage(url));
  } finally {
    globalThis.fetch = saved;
  }
  is(
    got.map((g) => g && [g.ext, g.bytes.length]),
    [['png', 8], ['jpeg', 4], null, null, null]
  );
});

test('images are embedded byte for byte', () => {
  const slides = [lib.slideWithImagesXml('FFFFFF', lib.picShape(1, 1, 2, 2, 'rId2'))];
  const images = [{ slideIndex: 1, mediaIndex: 1, bytes: PNG, ext: 'png' }];
  const file = Buffer.from(lib.assemblePptxWithImages(slides, images));
  ok(file.includes(Buffer.from(PNG)));
  ok(partsOf(file)['ppt/slides/_rels/slide1.xml.rels'].includes('../media/image1.png'));
});

test('a deck can have several full-bleed images, and their captions use valid colors', () => {
  const slides = [lib.imageSlideXml('One'), lib.imageSlideXml('Two', 'rId3')];
  const images = [
    { slideIndex: 1, mediaIndex: 1, bytes: PNG, ext: 'png' },
    { slideIndex: 2, mediaIndex: 2, bytes: JPEG, ext: 'jpeg' },
  ];
  const parts = partsOf(lib.assemblePptxWithImages(slides, images));
  for (const [n, media] of [
    [1, 'image1.png'],
    [2, 'image2.jpg'],
  ]) {
    const xml = parts[`ppt/slides/slide${n}.xml`];
    const id = xml.match(/<a:blip r:embed="(rId\d+)"/)[1];
    ok(parts[`ppt/slides/_rels/slide${n}.xml.rels`].includes(`Id="${id}" `), id);
    const rel = parts[`ppt/slides/_rels/slide${n}.xml.rels`].split(`Id="${id}"`)[1];
    ok(rel.split('/>')[0].includes(`../media/${media}`), rel);
    is(
      [...xml.matchAll(/srgbClr val="([^"]*)"/g)].filter(([, v]) => !/^[0-9A-F]{6}$/.test(v)),
      []
    );
    ok(xml.includes('<a:srgbClr val="000000"><a:alpha val="50000"/></a:srgbClr>'), xml);
  }
});

test('replace changes text as it reads, on every slide, and keeps the rest', () =>
  within(async (dir) => {
    deck('in.pptx', ['R&D plan', 'R&D "x"'], ['nothing'], ['about R&D']);
    const r = await pptx(['replace', 'in.pptx', 'out.pptx', 'R&D', '<Lab> $& 1']);
    is(r.exitCode, 0, r.stderr);
    is(r.stdout, `replaced 3 in ${path.join(dir, 'out.pptx')}\n`);
    is(await texts('out.pptx'), [
      ['<Lab> $& 1 plan', '<Lab> $& 1 "x"'],
      ['nothing'],
      ['about <Lab> $& 1'],
    ]);
    is(await texts('in.pptx'), [['R&D plan', 'R&D "x"'], ['nothing'], ['about R&D']]);
    const json = await pptx(['replace', 'out.pptx', 'out.pptx', 'nothing', 'x', '--json']);
    is(JSON.parse(json.stdout).replaced, 1);
  }));

test('replace never touches markup, and writes nothing when no text matches', () =>
  within(async () => {
    deck('in.pptx', ['hello']);
    for (const find of ['a:t', 'Source Sans Pro', 'p:sp']) {
      const r = await pptx(['replace', 'in.pptx', 'out.pptx', find, 'x', '--json']);
      is(r.exitCode, 1, find);
      is(r.stdout, '');
      ok(r.stderr.includes('is not in the text of any slide'), r.stderr);
    }
    is(fs.existsSync('out.pptx'), false);
  }));

test('add-slide appends an escaped, placed slide with fresh ids', () =>
  within(async (dir) => {
    deck('in.pptx', ['one'], ['two']);
    const r = await pptx(['add-slide', 'in.pptx', 'out.pptx', 'Q&A', 'a < b', '--json']);
    is(r.exitCode, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    is([j.file, j.slides], [path.join(dir, 'out.pptx'), 3]);
    is(await texts('out.pptx'), [['one'], ['two'], ['Q&A', 'a < b']]);
    const again = await pptx(['add-slide', 'out.pptx', 'out.pptx', '--', '--dashed']);
    is(again.exitCode, 0, again.stderr);
    is((await texts('out.pptx'))[3], ['--dashed']);
    const parts = partsOf(fs.readFileSync('out.pptx'));
    const ids = [...parts['ppt/presentation.xml'].matchAll(/<p:sldId id="(\d+)" r:id="(rId\d+)"/g)];
    is(
      ids.map((m) => Number(m[1])),
      [256, 257, 258, 259]
    );
    is(new Set(ids.map((m) => m[2])).size, 4);
    const rels = parts['ppt/_rels/presentation.xml.rels'];
    is(rels.split(`Id="${ids[3][2]}"`).length, 2);
    ok(rels.includes('Target="slides/slide4.xml"'));
    ok(parts['[Content_Types].xml'].includes('/ppt/slides/slide4.xml'));
    const added = parts['ppt/slides/slide3.xml'];
    ok(added.includes('<a:masterClrMapping/>'));
    is(added.split('<a:off x="609600"').length, 3, 'title and body have a position');
  }));

test('add-slide leaves the place to a layout that has the placeholders', () => {
  const bytes = lib.assemblePptx([slide(['one'])]);
  const holders = '<p:sp><p:ph type="ctrTitle"/><p:ph idx="1"/></p:sp></p:spTree>';
  const entries = lib
    .readZip(bytes)
    .map((e) =>
      e.path === 'ppt/slideLayouts/slideLayout1.xml'
        ? { ...e, data: Buffer.from(decode(e.data).replace('</p:spTree>', holders)) }
        : e
    );
  const parts = partsOf(lib.addTextSlide(lib.buildZip(entries), 'T', 'B').bytes);
  ok(!parts['ppt/slides/slide2.xml'].includes('<a:off x="609600"'));
});

test('files that are not decks, missing files and usage errors fail, also with --json', () =>
  within(async () => {
    fs.writeFileSync('text.pptx', 'hello');
    fs.writeFileSync('cut.pptx', lib.assemblePptx([slide(['x'])]).subarray(0, 900));
    for (const [words, code] of [
      [['read', 'text.pptx', '--json'], 1],
      [['read', 'cut.pptx'], 1],
      [['read', 'missing.pptx', '--json'], 1],
      [['add-slide', 'text.pptx', 'o.pptx', 'T'], 1],
      [['read'], 2],
      [['read', 'a', 'b'], 2],
      [['run'], 2],
      [['run', 'x.js', '--theme', '7'], 2],
      [['read', 'x.pptx', '--theme', '1'], 2],
      [['replace', 'a', 'b', 'c'], 2],
      [['bogus'], 2],
      [['read', 'text.pptx', '--bogus'], 2],
    ]) {
      const r = await pptx(words);
      is(r.exitCode, code, words.join(' '));
      is(r.stdout, '');
      ok(r.stderr.startsWith('pptx: '), r.stderr);
    }
    is(fs.readdirSync('.').sort(), ['cut.pptx', 'text.pptx']);
  }));
