import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixtures } from '../../skills/pdf/tests/fixtures.js';
import { packFilename } from '../../tools/npm-pack.mjs';
import { BASE, bootKernel, launchKernel, PNPM, packUrl, REPO_ROOT } from './kernel.mjs';

const SKILLS = ['pdf', 'pptx', 'pptx2pdf', 'xlsx'];
const WORK = '/home/work';
const env = { HOME: '/home/cone', NO_COLOR: '1' };
let k;

function sh(script, { stdin, extra = {}, status = 0 } = {}) {
  return k
    .run(['bash', '-c', script], { cwd: WORK, env: { ...env, ...extra }, stdin })
    .then((r) => {
      assert.equal(r.status, status, `${script}\n${r.stdout}\n${r.stderr}`);
      return r;
    });
}

async function install(t) {
  const dir = mkdtempSync(join(tmpdir(), 'documents-pack-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tarballs = SKILLS.map((skill) =>
    packFilename(
      execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dir], {
        cwd: join(REPO_ROOT, 'skills', skill),
        encoding: 'utf8',
      })
    )
  );
  const chrome = await launchKernel({ pack: `${dir}/` });
  t.after(() => chrome.close());
  k = await bootKernel(chrome, t, {
    modules: [...BASE, PNPM],
    append: ['/opt/user/node_modules'],
  });
  const made = await k.bash(
    `mkdir -p /opt/user ${WORK} /home/cone && cd /opt/user && echo '{}' > package.json && echo 'packages: []' > pnpm-workspace.yaml`
  );
  assert.equal(made.status, 0, made.stderr);
  const base = packUrl(chrome);
  const add = await k.run(['pnpm', 'add', ...tarballs.map((t) => base + t)], { cwd: '/opt/user' });
  assert.equal(add.status, 0, `${add.stdout}\n${add.stderr}`);
  for (const [name, bytes] of Object.entries(fixtures()))
    await sh(`base64 -d > ${name}`, { stdin: bytes.toString('base64') });
}

const DECK = `
const zlib = require('zlib');
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const size = Buffer.alloc(4), crc = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([size, body, crc]);
};
const head = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]);
const row = [0, 230, 30, 60, 230, 30, 60];
const bytes = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.from([...row, ...row]))), chunk('IEND', Buffer.alloc(0)),
]);
const slides = [
  slideXml(T.dark, textBox(1, 1, 9, 1, para(textRun('Quarterly R&D review', {size: 4000, color: 'FFFFFF'})))),
  slideWithImagesXml(T.light.bg, picShape(4, 2, 3, 3, 'rId2')),
];
const images = [{slideIndex: 2, mediaIndex: 1, bytes, ext: imageType(bytes)}];
await writePptx(assemblePptxWithImages(slides, images, {title: 'Review'}), 'deck.pptx');
`;

test('the document skills work on Seven, installed from their packages', async (t) => {
  await install(t);

  await t.test(
    'xlsx creates, edits and reads a workbook with the SheetJS that pnpm installed',
    async () => {
      await sh(`xlsx create book.xlsx --data '[["Name","Value"],["foo",42]]'`);
      await sh(`xlsx set-cell book.xlsx B3 '=SUM(B2:B2)' --formula`);
      await sh(`xlsx add-sheet book.xlsx Extra --data '[{"k":"ü"}]'`);
      assert.equal((await sh('xlsx read book.xlsx --sheet Extra')).stdout, 'k\nü\n');
      const info = JSON.parse((await sh('xlsx info book.xlsx --json')).stdout);
      assert.deepEqual(
        info.sheets.map((s) => [s.name, s.range]),
        [
          ['Sheet1', 'A1:B3'],
          ['Extra', 'A1:A2'],
        ]
      );
    }
  );

  await t.test('a deck goes from pptx through pptx2pdf to pdf-text', async () => {
    await sh('pptx run -', { stdin: DECK });
    await sh(`pptx replace deck.pptx deck.pptx 'R&D' 'P&L'`);
    await sh(`pptx add-slide deck.pptx deck.pptx 'Next steps' 'Ship it on Monday'`);
    assert.equal(
      (await sh('pptx read deck.pptx')).stdout,
      'Slide 1: Quarterly P&L review\nSlide 2: \nSlide 3: Next steps | Ship it on Monday\nTotal: 3 slides\n'
    );
    const pdf = JSON.parse((await sh('pptx2pdf deck.pptx --json')).stdout);
    assert.deepEqual([pdf.file, pdf.pages], [`${WORK}/deck.pdf`, 3]);
    assert.match((await sh('pdfimages -list deck.pdf')).stdout, /^\s+2\s+0 image\s+2\s+2\s+rgb/m);
    const read = JSON.parse((await sh('pdf-text deck.pdf --json')).stdout);
    assert.equal(read.tier, '1a');
    assert.match(read.text, /Quarterly P&L review[\s\S]*Next steps[\s\S]*Ship it on Monday/);
  });

  await t.test(
    'create-pdf writes a PDF that pdf-text reads, and says that no page took the download',
    async () => {
      const made = await sh(`create-pdf 'Größe & Preis' --output sample.pdf --json`);
      assert.deepEqual(
        [JSON.parse(made.stdout).pages, JSON.parse(made.stdout).downloaded],
        [2, false]
      );
      assert.match(made.stderr, /^create-pdf: not downloaded: /);
      assert.match((await sh('pdf-text sample.pdf --pages 1')).stdout, /Größe & Preis/);
    }
  );

  await t.test(
    'pdf-text refuses glyph indices and a scan, and leaves their page images',
    async () => {
      const cid = await sh('pdf-text cid-nounicode.pdf', { status: 3 });
      assert.equal(cid.stdout, '');
      assert.match(cid.stderr, /subset CID font with no \/ToUnicode CMap/);
      const image = /echo '<img:(\/tmp\/pdf-text-[^/]+\/page-1\.png)>'/.exec(cid.stderr);
      assert.ok(image, cid.stderr);
      assert.equal((await sh(`head -c 4 ${image[1]} | tail -c 3`)).stdout, 'PNG');
      const scan = await sh('pdf-text scan.pdf --tier1-only', { status: 3 });
      assert.match(scan.stderr, /NO TEXT LAYER/);
      const good = await sh('pdf-text cid-tounicode.pdf; pdf-text fontnoise.pdf');
      assert.equal(good.stdout, 'PAIDYID\nNET AMOUNT PAYABLE 1234.56 EUR\n');
    }
  );

  await t.test('the poppler and qpdf commands in the pdf skill work', async () => {
    const pages = async (file) => (await sh(`qpdf --show-npages ${file}`)).stdout.trim();
    await sh('qpdf --empty --pages simple-raw.pdf ledger.pdf -- merged.pdf');
    assert.equal(await pages('merged.pdf'), '6');
    await sh('qpdf merged.pdf --pages . 4-z -- from4.pdf');
    assert.equal(await pages('from4.pdf'), '3');
    await sh('qpdf --split-pages ledger.pdf page_%d.pdf && ls page_1.pdf page_5.pdf');
    await sh('qpdf ledger.pdf --rotate=+90:1-z -- rotated.pdf');
    assert.match((await sh('pdfinfo rotated.pdf')).stdout, /^Pages: +5$[\s\S]*^Page rot: +90$/m);
    await sh('pdftoppm -r 50 -png -f 1 -l 1 ledger.pdf shot && ls shot-1.png');
    const cut = await sh('pdf-text ledger.pdf --pages 3-end');
    assert.deepEqual(cut.stdout.match(/PAGE \d/g), ['PAGE 3', 'PAGE 4', 'PAGE 5']);
    const left = (await sh('ls -d /tmp/pdf-text-*/pages.pdf 2>/dev/null || true')).stdout;
    assert.equal(left, '');
  });

  await t.test(
    'excel lifts the token from a recording by a real child process and keeps it private',
    async () => {
      const claims = {
        exp: Math.floor(Date.now() / 1000) + 3600,
        upn: 'ada@example.com',
        scp: 'Files',
      };
      const token = `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
      const url = 'https://graph.microsoft.com/v1.0/me';
      const headers = [{ name: 'authorization', value: `Bearer ${token}` }];
      const har = JSON.stringify({
        log: { entries: [{ request: { method: 'GET', url, headers } }] },
      });
      const fake = `#!/usr/bin/env bash
shift 2
case $1 in
  open) echo 'Opened [targetId: AB12CD34]' ;;
  har-start)
    echo '{"event":"ready"}'
    cat > /dev/null
    printf %s "$FAKE_HAR" > "\${@: -1}" ;;
  eval) echo true ;;
  tab-close) echo "$*" >> ${WORK}/closed ;;
esac
`;
      await sh('mkdir -p fake && cat > fake/playwright-cli && chmod +x fake/playwright-cli', {
        stdin: fake,
      });
      const extra = { FAKE_HAR: har };
      const run = `PATH=${WORK}/fake:$PATH excel token --json`;
      const first = await sh(run, { extra });
      assert.equal(JSON.parse(first.stdout).account, 'ada@example.com');
      assert.ok(!`${first.stdout}${first.stderr}`.includes(token));
      assert.equal((await sh('cat closed')).stdout, 'tab-close --tab AB12CD34\n');
      const state = '/home/cone/.local/state/xlsx';
      const modes = await sh(
        `stat -c %a ${state} ${state}/*; ls -d /tmp/excel-har-* 2>/dev/null || true`
      );
      assert.equal(modes.stdout, '700\n600\n');
      await sh(run, { extra });
      assert.equal((await sh('cat closed')).stdout, 'tab-close --tab AB12CD34\n');
    }
  );
});
