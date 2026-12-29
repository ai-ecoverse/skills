import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { fixtures } from './fixtures.js';
import { run, tempDir } from './run.js';

const CASES = JSON.parse(fs.readFileSync(new URL('./guard-cases.json', import.meta.url), 'utf8'));
const MISSING = Object.assign(new Error('spawnSync ENOENT'), { code: 'ENOENT' });

function tools(answers = {}) {
  const calls = [];
  return {
    calls,
    spawnSync: (bin, args) => {
      calls.push([bin, ...args]);
      const answer = answers[bin];
      if (!answer) return { status: null, stdout: '', stderr: '', error: MISSING };
      return { status: 0, stdout: '', stderr: '', ...answer(args) };
    },
  };
}

const says = (stdout) => () => ({ stdout });
const pages = (n) => (args) => {
  for (let i = 1; i <= n; i++) fs.writeFileSync(`${args[args.length - 1]}-${i}.png`, 'png');
  return {};
};

async function pdfText(words, { answers, env = {} } = {}) {
  const dir = tempDir();
  const tmp = path.join(dir, 'tmp');
  fs.mkdirSync(tmp);
  for (const [name, bytes] of Object.entries(fixtures()))
    fs.writeFileSync(path.join(dir, name), bytes);
  const child = tools(answers);
  const argv = words.map((w) => (w.endsWith('.pdf') ? path.join(dir, w) : w));
  const r = await run('scripts/pdf-text.jsh', argv, {
    modules: { child_process: child },
    env: { PDF_TEXT_TMP: tmp, ...env },
  });
  const left = fs.readdirSync(tmp, { recursive: true }).map(String).sort();
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...r, calls: child.calls, dir, tmp, left };
}

test('text comes from poppler in SLICC: pdftotext as UTF-8 without page breaks', async () => {
  const r = await pdfText(['simple-raw.pdf'], {
    answers: { pdftotext: says('Rechnung für Müller\nGesamtbetrag 42 €\n') },
  });
  is(r.exitCode, 0, r.stderr);
  is(r.stdout, 'Rechnung für Müller\nGesamtbetrag 42 €\n');
  is(r.calls, [
    ['pdftotext', '-enc', 'UTF-8', '-nopgbrk', path.join(r.dir, 'simple-raw.pdf'), '-'],
  ]);
  ok(r.stderr.includes('[pdf-text] tier 1a — poppler pdftotext\n'), r.stderr);
  is(r.left, []);
});

test('--layout reaches pdftotext', async () => {
  const r = await pdfText(['--layout', 'simple-raw.pdf'], {
    answers: { pdftotext: says('Invoice   Total\n') },
  });
  is(r.exitCode, 0, r.stderr);
  ok(r.calls[0].includes('-layout'), r.calls[0].join(' '));
  ok(r.stderr.includes('poppler pdftotext -layout'));
});

for (const [name, wanted] of [
  ['simple-raw.pdf', 'Hello World Fixture'],
  ['simple-flate.pdf', 'Line item: Widget x3 at 14.00'],
  ['cid-tounicode.pdf', 'PAIDYID'],
  ['fontnoise.pdf', 'NET AMOUNT PAYABLE 1234.56 EUR'],
]) {
  test(`without poppler, tier 1b reads ${name} itself`, async () => {
    const r = await pdfText([name, '--json']);
    is(r.exitCode, 0, r.stdout);
    const j = JSON.parse(r.stdout);
    is([j.ok, j.tier], [true, '1b']);
    ok(j.text.includes(wanted), j.text);
    ok(j.attempts[0].why.startsWith('pdftotext is not installed'), j.attempts[0].why);
    for (const marker of ['Copyright', 'NotoSans', 'SIL Open Font', 'glyf'])
      ok(!j.text.includes(marker), marker);
  });
}

test('glyph indices are refused, and the page image is left for looking at', async () => {
  const r = await pdfText(['cid-nounicode.pdf'], {
    answers: { pdftotext: says('$QH\x037H\x03\n\n'), pdftoppm: pages(1) },
  });
  is(r.exitCode, 3);
  is(r.stdout, '');
  ok(r.stderr.includes('tier 1a (pdftotext): REJECTED — control-character density'), r.stderr);
  ok(r.stderr.includes('7 glyph codes had no /ToUnicode mapping'));
  ok(r.stderr.includes('subset CID font with no /ToUnicode CMap'));
  ok(!r.stderr.includes('NO TEXT LAYER'));
  ok(!r.stderr.includes('$QH'), 'the mojibake is never printed');
  is(
    r.left.filter((f) => f.endsWith('.png')).map((f) => path.basename(f)),
    ['page-1.png']
  );
  const image = path.join(
    r.tmp,
    r.left.find((f) => f.endsWith('.png'))
  );
  ok(r.stderr.includes(`echo '<img:${image}>'`), r.stderr);
  for (const gone of ['ssh', 'follower', 'pdftk']) ok(!r.stderr.includes(gone), gone);
});

test('--tier1-only renders no page image; --json still exits 3', async () => {
  const r = await pdfText(['cid-nounicode.pdf', '--tier1-only', '--json'], {
    answers: { pdftotext: says('$QH\x037H\x03\n\n'), pdftoppm: pages(1) },
  });
  is(r.exitCode, 3);
  const j = JSON.parse(r.stdout);
  is([j.ok, j.text, j.raster], [false, null, []]);
  is(
    j.attempts.map((a) => a.tier),
    ['1a', '1b']
  );
  is(
    r.calls.map((c) => c[0]),
    ['pdftotext']
  );
  is(r.left, []);
});

test('a scan has no text layer, which is not blamed on a font', async () => {
  const r = await pdfText(['scan.pdf'], {
    answers: { pdftotext: says('\n'), pdftoppm: pages(1) },
  });
  is(r.exitCode, 3);
  ok(r.stderr.includes('NO TEXT LAYER'));
  ok(r.stderr.includes('no OCR engine'));
  ok(!r.stderr.includes('subset CID font with no'));
});

test('--pages cuts with qpdf, and the cut file is gone afterwards', async () => {
  const cut = (args) => {
    fs.writeFileSync(args[args.length - 1], fixtures()['simple-raw.pdf']);
    return { status: 3 };
  };
  const r = await pdfText(['ledger.pdf', '--pages', '3-end', '--json'], { answers: { qpdf: cut } });
  is(r.exitCode, 0, r.stderr);
  const [bin, from, ...rest] = r.calls[0];
  is([bin, from], ['qpdf', path.join(r.dir, 'ledger.pdf')]);
  is(rest.slice(0, 4), ['--pages', '.', '3-z', '--']);
  is(r.calls[1][r.calls[1].length - 2], rest[4]);
  is(JSON.parse(r.stdout).notes, ['restricted to pages 3-end']);
  is(r.left, []);
});

test('a page range qpdf refuses fails and leaves nothing behind', async () => {
  const r = await pdfText(['ledger.pdf', '--pages=9'], {
    answers: { qpdf: () => ({ status: 2, stderr: 'number 9 out of range\n' }) },
  });
  is(r.exitCode, 1);
  is(r.stderr, 'pdf-text: could not extract pages 9: number 9 out of range\n');
  is(r.left, []);
});

test('usage errors exit 1 and run nothing', async () => {
  for (const words of [
    [],
    ['nope.pdf'],
    ['simple-raw.pdf', 'scan.pdf'],
    ['simple-raw.pdf', '--no-ssh'],
    ['simple-raw.pdf', '--pages', '9z'],
    ['simple-raw.pdf', '--pages'],
  ]) {
    const r = await pdfText(words);
    is(r.exitCode, 1, words.join(' '));
    is(r.stdout, '');
    ok(r.stderr);
    is(r.calls, []);
  }
});

test('the garbage guard gives every recorded case its verdict', async () => {
  ok(CASES.length > 10);
  for (const c of CASES) {
    const r = await pdfText(['simple-raw.pdf', '--json', '--tier1-only'], {
      answers: { pdftotext: says(c.text) },
      env: { PDF_TEXT_SKIP: '1b' },
    });
    const j = JSON.parse(r.stdout);
    is([j.ok, r.exitCode], c.expectOk ? [true, 0] : [false, 3], c.name);
  }
});
