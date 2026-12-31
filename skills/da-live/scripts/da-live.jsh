#!/usr/bin/env jsh
const fs = require('fs');
const path = require('path');
const cli = require('sliccy:cli');
const color = require('sliccy:color');
const { createSource, parseTarget, typeOf } = require('./source.js');
const { checkRows, describe, recalculate, sheetsOf, withRows } = require('./sheet.js');

const PREFIX = { prefix: 'da-live' };
const HELP = `
da-live — read and write Adobe Document Authoring (da.live) content

USAGE
  da-live list <org>[/<site>[/<folder>]]      List sites, folders and files
  da-live get <target> [<file>]               Print a file, or save it to <file>
  da-live put <file> <target>                 Create or replace a page, sheet or image
  da-live delete <target> --confirm           Delete one file

  da-live schema <target> [--sheet <name>]    The row keys of a sheet
  da-live write <target> '<rows-json>' [--sheet <name>]
                                              Replace the rows of one sheet
  da-live recalc <target>                     Fix total, limit and offset

TARGET
  <org>/<site>/<path>.<ext>, for example acme/site/data/team.json, or the page's
  da.live address. The three sheet commands also take a local .json file: start
  its path with / or ./

FLAGS
  --json       Print JSON
  --confirm    Needed to delete

REQUIRES
  A tab on https://da.live, signed in. The requests run in that tab, so the
  token never leaves it. Without a browser, set DA_TOKEN to an IMS user token.
`.trim();

const { positional, flags } = process.argv.parseFlags();
const [command, ...args] = positional;

function usage(text) {
  cli.die(`usage: da-live ${text}`, PREFIX);
}

let source = null;
function remote() {
  source ??= createSource({
    token: process.env.DA_TOKEN,
    fetch,
    browser: () => require('sliccy:browser'),
  });
  return source;
}

const isLocal = (target) => /^\.{0,2}\//.test(target);

async function readSheet(target) {
  const local = isLocal(target);
  const { bytes, etag } = local
    ? { bytes: await fs.promises.readFile(target) }
    : await remote().get(parseTarget(target, { file: true }));
  let sheet;
  try {
    sheet = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error(`${target} is not JSON, so it is not a sheet`);
  }
  const save = async (next) => {
    const text = Buffer.from(JSON.stringify(next, null, 2));
    if (local) await fs.promises.writeFile(target, text);
    else await remote().put(parseTarget(target, { file: true }), text, { etag });
  };
  return { sheet, save };
}

function flagText(name) {
  const value = flags[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') cli.die(`--${name} needs a value`, PREFIX);
  return value;
}

const COMMANDS = {
  async list([target]) {
    if (!target) usage('list <org>[/<site>[/<folder>]]');
    const items = await remote().list(parseTarget(target));
    if (flags.json) return cli.out(items);
    if (!items.length) console.log(color.dim('  Nothing here.'));
    for (const { name, ext, path: full } of items)
      console.log(`  ${ext ? `${name}.${ext}` : color.cyan(`${name}/`)}  ${color.dim(full)}`);
  },

  async get([target, file]) {
    if (!target) usage('get <target> [<file>]');
    const { bytes } = await remote().get(parseTarget(target, { file: true }));
    if (!file) return process.stdout.write(bytes);
    await fs.promises.writeFile(file, bytes);
    if (flags.json) cli.out({ target, file, bytes: bytes.length });
    else console.log(`${color.green('✓')} ${file} (${bytes.length} bytes)`);
  },

  async put([file, target]) {
    if (!file || !target) usage('put <file> <target>');
    const to = parseTarget(target, { file: true });
    const [from, wanted] = [path.extname(file), path.extname(to.path)].map((ext) =>
      ext.toLowerCase()
    );
    if (from !== wanted)
      cli.die(`${file} and ${target} have different types (${from || 'none'}, ${wanted})`, PREFIX);
    typeOf(to.path);
    const result = await remote().put(to, await fs.promises.readFile(file));
    if (flags.json) return cli.out(result);
    console.log(`${color.green('✓')} ${target}`);
    if (result.source?.editUrl) console.log(color.dim(`  ${result.source.editUrl}`));
  },

  async delete([target]) {
    if (!target) usage('delete <target> --confirm');
    const what = parseTarget(target, { file: true });
    if (!flags.confirm)
      cli.die(`this deletes ${what.org}/${what.path}. Run it again with --confirm.`, PREFIX);
    await remote().remove(what);
    if (flags.json) cli.out({ target, deleted: true });
    else console.log(`${color.green('✓')} deleted ${target}`);
  },

  async schema([target]) {
    if (!target) usage('schema <target> [--sheet <name>]');
    const { sheet } = await readSheet(target);
    const sheets = describe(sheet, flagText('sheet'));
    if (flags.json) return cli.out(sheets);
    for (const { name, keys, rows } of sheets)
      console.log(
        `${color.bold(name ?? 'keys')}: ${keys ? keys.join(', ') : '(no rows)'} ${color.dim(`(${rows} rows)`)}`
      );
  },

  async write([target, text]) {
    if (!target || !text) usage("write <target> '<rows-json>' [--sheet <name>]");
    let rows;
    try {
      rows = JSON.parse(text);
    } catch (error) {
      cli.die(`the rows are not valid JSON: ${error.message}`, PREFIX);
    }
    const name = flagText('sheet');
    const { sheet, save } = await readSheet(target);
    checkRows(sheet, name, rows);
    await save(withRows(sheet, name, rows));
    if (flags.json) cli.out({ target, sheet: name ?? null, rows: rows.length });
    else
      console.log(
        `${color.green('✓')} wrote ${rows.length} row(s) to ${target}${name ? ` (sheet ${name})` : ''}`
      );
  },

  async recalc([target]) {
    if (!target) usage('recalc <target>');
    const { sheet, save } = await readSheet(target);
    const next = recalculate(sheet);
    await save(next);
    const totals = sheetsOf(next).map(({ name, sheet: each }) => ({ name, total: each.total }));
    if (flags.json) cli.out({ target, sheets: totals });
    else console.log(`${color.green('✓')} ${target}: ${totals.map(({ total }) => total).join(', ')} rows`);
  },
};

if (!command || command === 'help' || flags.help || flags.h) cli.help(HELP);
if (!Object.hasOwn(COMMANDS, command))
  cli.die(`unknown command: ${command}\nRun 'da-live --help' for usage.`, PREFIX);
try {
  await COMMANDS[command](args);
} catch (error) {
  cli.die(error.message, PREFIX);
}
