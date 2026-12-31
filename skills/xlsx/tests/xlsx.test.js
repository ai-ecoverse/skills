import fs from 'node:fs';
import test, { is, ok } from 'tst';
import { run, tempDir } from './run.js';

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

async function xlsx(...words) {
  const r = await run('scripts/xlsx.jsh', words);
  is(r.exitCode, 0, `${words.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

const json = async (...words) => JSON.parse(await xlsx(...words, '--json'));
const ROWS = '[["Name","Value"],["foo",42],["bär, \\"x\\"",100]]';

test('create, set-cell, add-sheet, read and info work on a real workbook', () =>
  within(async () => {
    is(await xlsx('create', 'b.xlsx', '--data', ROWS), '✓ wrote b.xlsx (3 rows)\n');
    is(fs.readFileSync('b.xlsx').subarray(0, 2).toString(), 'PK');
    is(await xlsx('read', 'b.xlsx'), 'Name,Value\nfoo,42\n"bär, ""x""",100\n');
    is(await xlsx('read', 'b.xlsx', '--tsv', '--range', 'B1:B2'), 'Value\n42\n');
    is(await xlsx('set-cell', 'b.xlsx', 'b2', '43'), '✓ set Sheet1!B2 in b.xlsx\n');
    await xlsx('set-cell', 'b.xlsx', 'C2', '=SUM(B2:B3)', '--formula');
    await xlsx('set-cell', 'b.xlsx', 'B3', '--number', '--', '-5');
    const added = await xlsx('add-sheet', 'b.xlsx', 'Extra', '--data', '[{"k":"a"},{"v":1}]');
    is(added, '✓ added sheet "Extra" to b.xlsx\n');
    is(await json('read', 'b.xlsx', '--sheet', 'Extra', '--raw'), [['k', 'v'], ['a'], [null, 1]]);
    is(await json('to-json', 'b.xlsx', '--sheet', '0'), [
      { Name: 'foo', Value: 43, __EMPTY: 0 },
      { Name: 'bär, "x"', Value: -5 },
    ]);
    is(
      await xlsx('info', 'b.xlsx'),
      'b.xlsx  xlsx\n  Sheet1  3×3  range A1:C3\n  Extra  3×2  range A1:B3\n'
    );
  }));

test('--json reports what each command did, wherever the flag is', () =>
  within(async () => {
    fs.writeFileSync('rows.csv', 'a,b\n1,"x, y"\n');
    is(
      JSON.parse(await xlsx('create', '--json', 'b.xlsx', '--data', '@rows.csv', '--sheet', 'S')),
      { file: 'b.xlsx', sheet: 'S', rows: 2 }
    );
    is(await json('set-cell', 'b.xlsx', 'a3', 'yes', '--bool'), {
      file: 'b.xlsx',
      sheet: 'S',
      cell: 'A3',
      type: 'b',
      value: true,
    });
    is(await json('set-cell', 'b.xlsx', 'B3', 'A2*2', '--formula'), {
      file: 'b.xlsx',
      sheet: 'S',
      cell: 'B3',
      formula: 'A2*2',
    });
    is(await json('add-sheet', 'b.xlsx', 'T', '--data', '[]'), {
      file: 'b.xlsx',
      sheet: 'T',
      rows: 0,
    });
    is(await json('info', 'b.xlsx'), {
      file: 'b.xlsx',
      format: 'xlsx',
      sheets: [
        { name: 'S', rows: 3, cols: 2, range: 'A1:B3' },
        { name: 'T', rows: 0, cols: 0, range: null },
      ],
    });
  }));

test('a byte order mark in a data file stays out of the workbook', () =>
  within(async () => {
    const mark = '\ufeff';
    fs.writeFileSync('rows.csv', `${mark}a,b\n1,2\n`);
    fs.writeFileSync('rows.tsv', `${mark}a\tb\n1\t2\n`);
    fs.writeFileSync('rows.json', `${mark}[{"a":1,"b":2}]`);
    for (const file of ['rows.csv', 'rows.tsv', 'rows.json']) {
      await xlsx('create', 'b.xlsx', '--data', `@${file}`);
      is(await json('read', 'b.xlsx'), [{ a: 1, b: 2 }], file);
    }
  }));

test('the extension picks the format: csv and xls', () =>
  within(async () => {
    await xlsx('create', 'a.csv', '--data', ROWS);
    is(
      fs.readFileSync('a.csv', 'utf8').replace(/^\ufeff/, ''),
      'Name,Value\nfoo,42\n"bär, ""x""",100'
    );
    await xlsx('create', 'a.xls', '--data', ROWS);
    is((await json('info', 'a.xls')).sheets[0].range, 'A1:B3');
    is(await xlsx('to-csv', 'a.xls'), 'Name,Value\nfoo,42\n"bär, ""x""",100\n');
  }));

test('failures exit 1 with the reason on stderr and nothing on stdout, also with --json', () =>
  within(async () => {
    await xlsx('create', 'b.xlsx', '--data', '[[1]]');
    const before = fs.readFileSync('b.xlsx');
    for (const [words, why] of [
      [['read', 'none.xlsx', '--json'], 'no such file: none.xlsx'],
      [['read'], 'a file argument is required'],
      [['read', 'b.xlsx', '--sheet', 'Nope'], 'no sheet named "Nope" (have: Sheet1)'],
      [['read', 'b.xlsx', '--sheet', '4'], 'sheet index 4 out of range (0..0)'],
      [['set-cell', 'b.xlsx', 'A1', 'x', '--number', '--json'], '--number given but "x"'],
      [['set-cell', 'b.xlsx', '1A', 'x'], '"1A" is not a valid cell address'],
      [['set-cell', 'b.xlsx', 'A1', '-5'], "Unknown option '-5'"],
      [['add-sheet', 'b.xlsx', 'Sheet1', '--data', '[]'], 'sheet "Sheet1" already exists'],
      [['create', 'c.xlsx', '--data', '{', '--json'], '--data is not valid JSON'],
      [['create', 'c.xlsx', '--data', '@none.json'], 'no such data file: none.json'],
      [['create', 'no/dir/c.xlsx', '--data', '[]'], 'ENOENT'],
      [['to-csv', 'b.xlsx', '--json'], 'to-csv prints CSV'],
      [['read', 'b.xlsx', '--pretty'], "Unknown option '--pretty'"],
      [['bogus'], 'unknown command "bogus"'],
    ]) {
      const r = await run('scripts/xlsx.jsh', words);
      is(r.exitCode, 1, words.join(' '));
      is(r.stdout, '');
      ok(r.stderr.startsWith(`xlsx: ${why}`), r.stderr);
    }
    ok(before.equals(fs.readFileSync('b.xlsx')));
    is(fs.readdirSync('.'), ['b.xlsx']);
  }));
