import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { run, tempDir } from './run.js';

const BYTES = new Uint8Array([37, 80, 68, 70, 45]);

function pdfLib() {
  const drawn = [];
  const font = { widthOfTextAtSize: (t, s) => String(t).length * s * 0.5 };
  const page = {
    drawText: (text) => {
      if (/[^\x20-\xff]/.test(text)) throw new Error(`WinAnsi cannot encode "${text}"`);
      drawn.push(text);
    },
    drawLine: () => {},
  };
  return {
    drawn,
    StandardFonts: { Helvetica: 'H', HelveticaBold: 'HB' },
    PDFDocument: {
      create: async () => ({
        embedFont: async () => font,
        addPage: () => page,
        save: async () => BYTES,
      }),
    },
  };
}

async function createPdf(words, { open = { exitCode: 0, stdout: '', stderr: '' } } = {}) {
  const dir = tempDir();
  const cwd = process.cwd();
  const spawned = [];
  const lib = pdfLib();
  process.chdir(dir);
  let r;
  try {
    r = await run('scripts/create-pdf.jsh', words, {
      modules: {
        'pdf-lib': lib,
        'sliccy:exec': {
          spawn: async (argv) => {
            spawned.push(argv);
            if (open instanceof Error) throw open;
            return open;
          },
        },
      },
    });
  } finally {
    process.chdir(cwd);
  }
  const files = Object.fromEntries(
    fs.readdirSync(dir).map((f) => [f, Array.from(fs.readFileSync(path.join(dir, f)))])
  );
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...r, dir, files, spawned, drawn: lib.drawn };
}

test('create-pdf writes ./<title>.pdf with pdf-lib from node_modules and downloads it', async () => {
  const r = await createPdf(['Quarterly', 'Report Q3/Q4']);
  is(r.exitCode, 0, r.stderr);
  is(r.files, { 'quarterly-report-q3-q4.pdf': Array.from(BYTES) });
  const file = path.join(r.dir, 'quarterly-report-q3-q4.pdf');
  is(r.spawned, [['open', '-d', file]]);
  is(r.stdout, `Created: ${file}\n`);
  ok(r.drawn.includes('Quarterly Report Q3/Q4'));
  ok(r.drawn.includes('Page 2 of 2'));
  for (const gone of ['pdftk', '/mnt', '/shared'])
    ok(!r.drawn.join('\n').includes(gone), `the sample text drops ${gone}`);
});

test('--output and --json', async () => {
  const r = await createPdf(['--json', 'Memo', '--output=out.pdf']);
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), {
    file: path.join(r.dir, 'out.pdf'),
    pages: 2,
    bytes: 5,
    downloaded: true,
  });
});

test('a download that fails is a warning: the PDF is written', async () => {
  for (const open of [{ exitCode: 1, stderr: 'open: no page answers\n' }, new Error('ENOENT')]) {
    const r = await createPdf(['Memo', '--json'], { open });
    is(r.exitCode, 0);
    ok(r.stderr.startsWith('create-pdf: not downloaded: '), r.stderr);
    is(JSON.parse(r.stdout).downloaded, false);
    is(Object.keys(r.files), ['memo.pdf']);
  }
});

test('a title the standard fonts cannot draw, a missing folder and an unknown flag exit 1', async () => {
  for (const [words, why] of [
    [['日本'], 'create-pdf: WinAnsi cannot encode'],
    [['Memo', '--output', 'no/such/dir.pdf'], 'create-pdf: ENOENT'],
    [['Memo', '--color'], "create-pdf: Unknown option '--color'"],
  ]) {
    const r = await createPdf([...words, '--json']);
    is(r.exitCode, 1, words.join(' '));
    ok(r.stderr.startsWith(why), r.stderr);
    is(r.stdout, '');
    is(r.files, {});
    is(r.spawned, []);
  }
});
