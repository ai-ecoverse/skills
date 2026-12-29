#!/usr/bin/env jsh
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { parseArgs } = require('node:util');
const cli = require('sliccy:cli');
const exec = require('sliccy:exec');
const lib = require('./pptx-lib.js');

const P = { prefix: 'pptx' };
const THEMES = lib.COLOR_THEMES.length;

const HELP = `
pptx — build, read and edit PowerPoint files

USAGE
  pptx run <deck.js|-> [--theme N]          Run a deck script (- reads it from stdin)
  pptx read <file.pptx>                     Print each slide's text and the slide count
  pptx replace <in> <out> <old> <new>       Replace text on every slide
  pptx add-slide <in> <out> <title> [body]  Append a text slide

DECK SCRIPTS
  A deck script is JavaScript with top-level await. In scope: the slide builders
  (slideXml, textBox, rectShape, para, multiPara, textRun, picShape,
  slideWithImagesXml, imageSlideXml), assemblePptx, assemblePptxWithImages,
  writePptx, fetchImage, the color theme T, and fs, exec and require. See
  references/api-reference.md. It ends with
    await writePptx(assemblePptx(slides, {title: 'My deck'}), 'my-deck.pptx');

FLAGS
  --theme <N>   run: use color theme N (0-${THEMES - 1}) instead of a random one
  --json        machine-readable result
  -h, --help    show this help

  Put -- before an argument that starts with a dash.

EXIT CODES
  0 done · 1 the file can't be read or written, the script failed, or replace
  found nothing · 2 usage error
`.trim();

const usage = (msg) => cli.die(msg, { ...P, exitCode: 2 });

let parsed;
try {
  parsed = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      theme: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (err) {
  usage(err.message);
}
const { values: flags, positionals } = parsed;
const [command, ...args] = positionals;

function report(value, text) {
  if (flags.json) cli.out(value);
  else console.log(text);
}

function deckRequire(file) {
  const local = createRequire(file);
  return (id) => (id.startsWith('sliccy:') ? require(id) : local(id));
}

async function runDeck(source, file, T) {
  const written = [];
  const writes = [];
  const writePptx = (bytes, out) => {
    const write = lib.writePptx(bytes, out).then((line) => {
      written.push({ file: path.resolve(out), bytes: bytes.length });
      return line;
    });
    writes.push(write);
    return write;
  };
  const log = flags.json ? { ...console, log: console.error, info: console.error } : console;
  const scope = { ...lib, writePptx, T, fs, exec, console: log, require: deckRequire(file) };
  const deck = new Function(...Object.keys(scope), `return (async () => {\n${source}\n})()`);
  await deck(...Object.values(scope));
  await Promise.all(writes);
  return written;
}

function deckError(file, err) {
  const line = /<anonymous>:(\d+):\d+/.exec(err?.stack || '');
  return `${file}${line ? `:${line[1] - 3}` : ''}: ${err?.message || err}`;
}

async function cmdRun(file) {
  if (!file) usage('usage: pptx run <deck.js|-> [--theme N]');
  let theme;
  if (flags.theme !== undefined) {
    theme = Number(flags.theme);
    if (!lib.COLOR_THEMES[theme]) usage(`--theme takes a number from 0 to ${THEMES - 1}`);
  }
  const source = fs.readFileSync(file === '-' ? 0 : file, 'utf8');
  const at = path.resolve(file === '-' ? 'stdin.js' : file);
  let written;
  try {
    written = await runDeck(source, at, lib.themeColors(theme));
  } catch (err) {
    cli.die(deckError(file, err), P);
  }
  report({ written }, written.map((w) => `wrote ${w.file} (${w.bytes} bytes)`).join('\n'));
}

function cmdRead(file) {
  if (!file) usage('usage: pptx read <file.pptx>');
  const slides = lib.readDeck(fs.readFileSync(file));
  const lines = slides.map((s) => `Slide ${s.slide}: ${s.text.join(' | ')}`);
  report(
    { file: path.resolve(file), total: slides.length, slides },
    [...lines, `Total: ${slides.length} slides`].join('\n')
  );
}

async function cmdReplace(input, output, find, replacement) {
  if (!find || replacement === undefined) usage('usage: pptx replace <in> <out> <old> <new>');
  const { count, bytes } = lib.replaceText(fs.readFileSync(input), find, replacement);
  if (!count) {
    cli.die(`"${find}" is not in the text of any slide; it may be split across formatting`, P);
  }
  await lib.writePptx(bytes, output);
  const file = path.resolve(output);
  report({ file, replaced: count, bytes: bytes.length }, `replaced ${count} in ${file}`);
}

async function cmdAddSlide(input, output, title, body) {
  if (!title) usage('usage: pptx add-slide <in> <out> <title> [body]');
  const { slides, bytes } = lib.addTextSlide(fs.readFileSync(input), title, body);
  await lib.writePptx(bytes, output);
  const file = path.resolve(output);
  report({ file, slides, bytes: bytes.length }, `added slide ${slides} to ${file}`);
}

const COMMANDS = {
  run: [cmdRun, 1],
  read: [cmdRead, 1],
  replace: [cmdReplace, 4],
  'add-slide': [cmdAddSlide, 4],
};

if (flags.help || !command || command === 'help') cli.help(HELP);
if (!Object.hasOwn(COMMANDS, command)) usage(`unknown command: ${command} (see pptx --help)`);
const [action, most] = COMMANDS[command];
if (args.length > most) usage(`too many arguments for ${command}`);
if (flags.theme !== undefined && command !== 'run') usage('--theme only works with run');
try {
  await action(...args);
} catch (err) {
  cli.die(err.message, P);
}
