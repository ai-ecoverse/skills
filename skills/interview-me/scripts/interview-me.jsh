#!/usr/bin/env jsh
const fs = require('fs');
const os = require('os');
const path = require('path');
const cli = require('sliccy:cli');
const color = require('sliccy:color');
const { createXai } = require('./xai.js');
const { KEYS, MINUTES, apply, defaults } = require('./settings.js');

const PREFIX = { prefix: 'interview-me' };
const DATA = path.join(os.homedir(), 'interviews');
const STATE = path.join(
  process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'),
  'interview-me'
);
const CONFIG = path.join(STATE, 'config.json');
const KB = path.join(DATA, 'kb');
const REACH_MS = 60_000;

const HELP = `
interview-me — a spoken interview with xAI's Grok, recorded and transcribed

USAGE
  interview-me start [--no-open]         Open the interview page and wait until the
                                         interview is saved
  interview-me brief "<text>"            What the interview is about
  interview-me brief --file <path>
  interview-me set <key>=<value> ...     ${Object.keys(KEYS).slice(0, 5).join(', ')},
                                         ${Object.keys(KEYS).slice(5).join(', ')}
  interview-me config                    Print the settings
  interview-me reset                     Back to the defaults
  interview-me sessions                  Saved interviews, newest last

  interview-me collections list
  interview-me collections create <name>
  interview-me collections ingest <folder> [<name>|<collection_id>]
  interview-me collections docs <collection_id>
  interview-me collections search <collection_id> "<query>"
  interview-me collections rm-doc <collection_id> <file_id>
  interview-me collections delete <collection_id> --confirm

  --json prints JSON. session_minutes is ${MINUTES.min} to ${MINUTES.max} (default ${MINUTES.usual}).

FILES
  ~/interviews/sessions/<time>/   recordings, transcript.md, transcript.json
  ~/interviews/kb/                .md and .txt notes to ask informed questions from

REQUIRES
  An xAI account: jerk xai create. A linked slicc CLI, so that a browser tab can
  open the page. A microphone.
`.trim();

const fail = (text) => cli.die(text, PREFIX);
const { positional, flags } = process.argv.parseFlags();
const [command, ...args] = positional;
const say = (value, text) => (flags.json ? cli.out(value) : console.log(text));

const signIn = () => require('sliccy:skill').token('xai');
const xai = createXai({ fetch, token: signIn });
const ask = async (method, route, body) =>
  JSON.parse((await xai({ method, path: route, body })).toString('utf8'));
const route = (...parts) => `/${parts.map(encodeURIComponent).join('/')}`;

async function readConfig() {
  let saved = {};
  try {
    saved = JSON.parse(await fs.promises.readFile(CONFIG, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`cannot read ${CONFIG}: ${error.message}`);
  }
  return { ...defaults(`${KB}/`), ...saved };
}

async function writeConfig(config) {
  await fs.promises.mkdir(STATE, { recursive: true, mode: 0o700 });
  const partial = `${CONFIG}.${process.pid}`;
  await fs.promises.writeFile(partial, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await fs.promises.rename(partial, CONFIG);
  return config;
}

function show(config) {
  if (flags.json) return cli.out(config);
  for (const [key, value] of Object.entries(config))
    console.log(`  ${color.dim(key.padEnd(18))} ${Array.isArray(value) ? value.join(', ') : (value ?? '')}`);
}

async function start() {
  const { createInterviewServer } = require('./server.js');
  const exec = require('sliccy:exec');
  await signIn();
  await fs.promises.mkdir(KB, { recursive: true, mode: 0o700 });
  await fs.promises.mkdir(path.join(DATA, 'sessions'), { recursive: true, mode: 0o700 });
  await writeConfig(await readConfig());
  const server = createInterviewServer({
    dataDir: DATA,
    configFile: CONFIG,
    stateFile: path.join(STATE, 'page.json'),
    readConfig,
    xai,
  });
  const interrupted = { saved: false, reason: 'interrupted' };
  process.on('SIGINT', () => server.stop(interrupted));
  process.on('SIGTERM', () => server.stop(interrupted));
  const port = await server.listen();
  const pattern = process.env.SLICC_PAGE_LOOPBACK_URL || 'http://{port}.kernel.localhost';
  const url = `${pattern.replace('{port}', port)}/${server.token}/`;
  process.stderr.write(`interview-me: the interview page is ${url}\n`);
  if (flags.open !== false && !flags['no-open']) {
    const opened = await exec.spawn(['playwright-cli', 'open', url]);
    if (opened.exitCode)
      cli.warn(`could not open a tab (${opened.stderr.trim()}); open the address yourself`, PREFIX);
    else
      setTimeout(() => {
        if (!server.reached())
          server.stop({
            saved: false,
            reason:
              'the tab could not load the page. It reaches this command only while a slicc CLI on this computer is linked to SLICC: run `slicc` there, then start again',
          });
      }, REACH_MS).unref?.();
  }
  const result = await server.outcome;
  const parts = await server.close();
  if (result.saved && parts) cli.warn(`some recordings could not be assembled; their parts are in ${parts}`, PREFIX);
  if (!result.saved)
    fail(
      `no interview was saved: ${result.reason}${parts ? `\n  Unfinished recordings are in ${parts}` : ''}`
    );
  say(
    result,
    `${color.green('✓')} ${result.sessionDir}\n  ${Math.round(result.durationMs / 1000)}s, ${result.userTurns} answers, ended by: ${result.endReason}`
  );
}

async function ingest([folder, target]) {
  if (!folder) fail('usage: interview-me collections ingest <folder> [<name>|<collection_id>]');
  const names = (await fs.promises.readdir(folder)).filter((name) => /\.(md|txt)$/i.test(name));
  if (!names.length) fail(`${folder} has no .md or .txt files`);
  const id = target?.startsWith('collection_') ? target : await create(target || path.basename(folder));
  const files = [];
  for (const name of names) {
    const bytes = await fs.promises.readFile(path.join(folder, name));
    const stored = JSON.parse(
      (await xai({ method: 'POST', path: '/files', upload: { name, bytes } })).toString('utf8')
    );
    const body = { file_id: stored.id, collection_id: id, fields: {} };
    await ask('POST', route('collections', id, 'documents', stored.id), body);
    files.push({ name, fileId: stored.id });
    if (!flags.json) console.log(`  ${name}`);
  }
  say(
    { collectionId: id, files },
    `${color.green('✓')} ${files.length} file(s) in ${id}\n  Use it: interview-me set collection=${id}`
  );
}

async function create(name) {
  const body = { collection_name: name, field_definitions: [] };
  const { collection_id: id } = await ask('POST', '/collections', body);
  if (!id) throw new Error('xAI returned no collection id');
  return id;
}

const COLLECTIONS = {
  async list() {
    const { collections = [] } = await ask('GET', '/collections');
    say(
      collections,
      collections
        .map((each) => `  ${each.collection_id}  ${each.collection_name} (${each.documents_count ?? 0})`)
        .join('\n') || '  No collections.'
    );
  },
  async create([name]) {
    if (!name) fail('usage: interview-me collections create <name>');
    const id = await create(name);
    say({ collectionId: id }, `${id}\n  Use it: interview-me set collection=${id}`);
  },
  ingest,
  async docs([id]) {
    if (!id) fail('usage: interview-me collections docs <collection_id>');
    const { documents = [] } = await ask('GET', route('collections', id, 'documents'));
    say(
      documents,
      documents
        .map(
          ({ file_metadata: file, chunk_count: chunks }) =>
            `  ${file.file_id}  ${file.name}  ${file.processing_status}, ${chunks ?? 0} chunks`
        )
        .join('\n') || '  No documents.'
    );
  },
  async search([id, query]) {
    if (!id || !query) fail('usage: interview-me collections search <collection_id> "<query>"');
    const body = { query, limit: 5, source: { collection_ids: [id] } };
    const { matches = [] } = await ask('POST', '/documents/search', body);
    say(
      matches,
      matches
        .map((match) => `  ${match.score?.toFixed?.(2)}  ${match.chunk_content.slice(0, 200)}`)
        .join('\n') || '  No matches.'
    );
  },
  async 'rm-doc'([id, file]) {
    if (!id || !file) fail('usage: interview-me collections rm-doc <collection_id> <file_id>');
    await ask('DELETE', route('collections', id, 'documents', file));
    say({ removed: file }, `${color.green('✓')} removed ${file}`);
  },
  async delete([id]) {
    if (!id) fail('usage: interview-me collections delete <collection_id> --confirm');
    if (!flags.confirm) fail(`this deletes ${id} and its documents. Run it again with --confirm.`);
    await ask('DELETE', route('collections', id));
    say({ deleted: id }, `${color.green('✓')} deleted ${id}`);
  },
};

const COMMANDS = {
  start,
  async brief([text]) {
    if (flags.file === true || (!text && !flags.file))
      fail('usage: interview-me brief "<text>" | brief --file <path>');
    const brief = flags.file ? await fs.promises.readFile(flags.file, 'utf8') : text;
    show(await writeConfig({ ...(await readConfig()), brief: brief.trim() }));
  },
  async set(pairs) {
    if (!pairs.length) fail('usage: interview-me set <key>=<value> ...');
    const config = apply(await readConfig(), pairs);
    if (config.kbMode === 'collection' && !config.collectionId)
      fail('kb_mode=collection needs a collection: interview-me set collection=<collection_id>');
    show(await writeConfig(config));
  },
  config: async () => show(await readConfig()),
  reset: async () => show(await writeConfig(defaults(`${KB}/`))),
  async sessions() {
    const folder = path.join(DATA, 'sessions');
    const names = fs.existsSync(folder) ? (await fs.promises.readdir(folder)).sort() : [];
    const found = names.map((name) => path.join(folder, name));
    say(found, found.join('\n') || '  No interviews yet.');
  },
  async collections([verb, ...rest]) {
    if (!Object.hasOwn(COLLECTIONS, verb ?? ''))
      fail(`usage: interview-me collections ${Object.keys(COLLECTIONS).join('|')}`);
    await COLLECTIONS[verb](rest);
  },
};

if (!command || command === 'help' || flags.help || flags.h) cli.help(HELP);
if (!Object.hasOwn(COMMANDS, command))
  fail(`unknown command: ${command}\nRun 'interview-me --help' for usage.`);
try {
  await COMMANDS[command](args);
} catch (error) {
  fail(error.message);
}
