#!/usr/bin/env jsh
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cli = require('sliccy:cli');
const color = require('sliccy:color');
const { createRecorder, folderName, parseSeconds, parseSize, summary } = require('./recorder.js');

const PREFIX = { prefix: 'screen-recorder' };
const HELP = `
screen-recorder — record the screen, a window or a tab, with voice and camera

USAGE
  screen-recorder record [flags]        Record until --duration, stop, or the
                                        user clicks Stop sharing
  screen-recorder stop [<folder>]       Finish a recording that runs elsewhere
  screen-recorder shot <file> [--delay <time>]
                                        One picture: .png, .jpg or .webp
  screen-recorder devices               Cameras and microphones
  screen-recorder list                  Recordings, newest last
  screen-recorder show [<folder>]       One recording (default: the newest)

RECORD FLAGS
  --duration <time>   Stop by itself: 30, 45s, 5m
  --mic [<name>]      Record a microphone with the picture
  --camera [<name>]   Record a camera to its own file
  --url <url>         Open this page in a new tab first, in front
  --size <WxH>        Size of the page in that tab, for example 1280x800
  --driver <script>   Run this shell script on camera; the recording ends with
                      it unless --duration is longer
  --lead <time>       Record this long before the driver starts
  --out <folder>      Default: ~/recordings/<date and time>

  --json              Print JSON (record, stop, devices, list, show)

REQUIRES
  media: cd /opt/user && pnpm add @ai-ecoverse/slicc-media
  The user picks what to share in Chrome's own dialog. Nothing can skip that.
`.trim();

const { positional, flags } = process.argv.parseFlags();
const [command, argument] = positional;
const fail = (text) => cli.die(text, PREFIX);
const root = path.join(os.homedir(), 'recordings');
const recorder = createRecorder({ fs, spawn: childProcess.spawn, env: process.env, say: (line) => process.stderr.write(`${line}\n`) });

function value(name) {
  const given = flags[name];
  if (given === undefined) return undefined;
  if (typeof given !== 'string') fail(`--${name} needs a value`);
  return given;
}

const device = (name) => (flags[name] === true ? 'default' : flags[name]);

function names() {
  const entries = fs.existsSync(root) ? fs.readdirSync(root) : [];
  return entries
    .filter((name) => fs.existsSync(path.join(root, name, 'manifest.json')))
    .sort();
}

function folderOf(given) {
  if (given) return path.resolve(given.includes('/') ? given : path.join(root, given));
  const newest = names().at(-1);
  if (!newest) fail(`no recordings in ${root}`);
  return path.join(root, newest);
}

function print(manifest) {
  if (flags.json) cli.out(manifest);
  else console.log(summary(manifest, color));
}

const COMMANDS = {
  async record() {
    const url = value('url');
    if (url && !/^https?:\/\/\S+$/.test(url)) fail('--url must start with http:// or https://');
    const size = parseSize(value('size'));
    if (size && !url) fail('--size needs --url: it sizes the tab that --url opens');
    const driver = value('driver');
    if (driver && !fs.existsSync(driver)) fail(`no such script: ${driver}`);
    const lead = parseSeconds(value('lead'), '--lead') ?? 0;
    if (lead && !driver) fail('--lead needs --driver');
    const folder = path.resolve(value('out') ?? path.join(root, folderName(new Date())));
    if (fs.existsSync(folder)) fail(`${folder} already exists`);
    const session = recorder.record({
      folder,
      url,
      size,
      driver: driver && path.resolve(driver),
      lead,
      duration: parseSeconds(value('duration'), '--duration'),
      mic: device('mic'),
      camera: device('camera'),
      pid: process.pid,
    });
    process.on('SIGINT', session.stop);
    process.on('SIGTERM', session.stop);
    print(await session.done);
  },

  async stop() {
    const folder = argument ? folderOf(argument) : recorder.running(root);
    if (!folder) fail('no recording is running');
    print(await recorder.stop(folder, process.kill.bind(process)));
  },

  async shot() {
    if (!argument || !/\.(png|jpe?g|webp)$/i.test(argument))
      fail('usage: screen-recorder shot <file.png|.jpg|.webp> [--delay <time>]');
    await recorder.shot(path.resolve(argument), parseSeconds(value('delay'), '--delay'));
    if (flags.json) cli.out({ file: path.resolve(argument) });
    else console.log(`${color.green('✓')} ${argument}`);
  },

  async devices() {
    const found = await recorder.devices();
    if (flags.json) return cli.out(found);
    for (const kind of ['cameras', 'microphones'])
      console.log(`${color.bold(kind)}: ${found[kind].join(', ') || '(none)'}`);
  },

  async list() {
    const found = names();
    if (flags.json) cli.out(found.map((name) => path.join(root, name)));
    else console.log(found.join('\n') || color.dim(`(no recordings in ${root})`));
  },

  async show() {
    const file = path.join(folderOf(argument), 'manifest.json');
    if (!fs.existsSync(file)) fail(`${file} does not exist: the recording did not finish`);
    print(JSON.parse(await fs.promises.readFile(file, 'utf8')));
  },
};

if (!command || command === 'help' || flags.help || flags.h) cli.help(HELP);
if (!Object.hasOwn(COMMANDS, command))
  fail(`unknown command: ${command}\nRun 'screen-recorder --help' for usage.`);
try {
  await COMMANDS[command]();
} catch (error) {
  fail(error.message);
}
