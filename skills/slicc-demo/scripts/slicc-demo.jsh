#!/usr/bin/env jsh
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');
const cli = require('sliccy:cli');

const PREFIX = { prefix: 'slicc-demo' };
const PANEL = path.join(os.homedir(), 'sprinkles', 'slicc-demo');
const TEMPLATE = path.join(__dirname, '..', 'templates', 'slicc-demo.shtml');
const MAX_CHARS = 20000;

const HELP = `
slicc-demo — a panel that explains SLICC and shows it live

USAGE
  slicc-demo install                        Put the panel into ~/sprinkles/slicc-demo
  slicc-demo topics                         List the topics on the panel
  slicc-demo detail <topic> [<text>] [--tag <tag>]...
                                            Show text in the open panel. Without <text>,
                                            it is read from stdin. **bold**, \`code\` and
                                            blank lines are formatted.

FLAGS
  --json       Print JSON

FILES
  ~/sprinkles/slicc-demo/slicc-demo.shtml   the panel
  ~/sprinkles/slicc-demo/detail.json        the text it shows
`.trim();

const { positional, flags } = process.argv.parseFlags();
const [command, ...args] = positional;
const fail = (message) => cli.die(message, PREFIX);
const say = (value, text) => (flags.json ? cli.out(value) : console.log(text));

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function replaceFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}`;
  fs.writeFileSync(partial, text);
  fs.renameSync(partial, file);
}

function topics() {
  const names = fs.readFileSync(TEMPLATE, 'utf8').matchAll(/data-topic="([^"]+)"/g);
  return [...Array.from(names, (match) => match[1]), 'Wildcard'];
}

const COMMANDS = {
  install() {
    const target = path.join(PANEL, 'slicc-demo.shtml');
    const html = fs.readFileSync(TEMPLATE, 'utf8');
    const changed = readText(target) !== html;
    if (changed) replaceFile(target, html);
    say({ panel: target, changed }, target);
  },
  topics() {
    const names = topics();
    say(names, names.join('\n'));
  },
  detail([wanted, given]) {
    if (!wanted) fail('usage: slicc-demo detail <topic> [<text>] [--tag <tag>]...');
    const names = topics();
    const topic = names.find((name) => name.toLowerCase() === wanted.toLowerCase());
    if (!topic) fail(`no topic ${wanted}. The topics are: ${names.join(', ')}`);
    if (!fs.existsSync(path.join(PANEL, 'slicc-demo.shtml')))
      fail('the panel is not installed for this user. Run: slicc-demo install');
    const detail = (given ?? fs.readFileSync(0, 'utf8')).trim();
    if (!detail) fail('the text is empty');
    if (detail.length > MAX_CHARS) fail(`the text is over ${MAX_CHARS} characters`);
    const tags = [flags.tag ?? []].flat().filter((tag) => typeof tag === 'string');
    const shown = { id: randomUUID(), topic, detail, tags };
    replaceFile(path.join(PANEL, 'detail.json'), `${JSON.stringify(shown)}\n`);
    say(shown, `${topic}: ${detail.length} characters sent to the panel`);
  },
};

if (flags.help || flags.h || !command || command === 'help') cli.help(HELP);
if (!Object.hasOwn(COMMANDS, command))
  fail(`unknown command: ${command}\nRun 'slicc-demo --help' for usage.`);
try {
  COMMANDS[command](args);
} catch (error) {
  fail(error.message);
}
