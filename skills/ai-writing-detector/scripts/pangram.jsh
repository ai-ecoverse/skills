#!/usr/bin/env jsh
const fs = require('fs');
const os = require('os');
const path = require('path');
const skill = require('sliccy:skill');
const cli = require('sliccy:cli');

const BASE = 'https://text.external-api.pangram.com';
const DEFAULT_MODEL = 'pangram-4';
const MAX_POLLS = 60;
const POLL_MS = 500;
const BARE = { prefix: '' };
const USAGE = { prefix: '', exitCode: 2 };

const HELP = `Usage: pangram <file|-> [--json] [--model <selector>] [--dashboard] [--no-wait]
       pangram review --path <file> [--id <id>] [--model <selector>] [--dashboard]
       pangram models [--json]
       pangram login [--json]

Detect AI-generated text via Pangram (async POST /task, poll GET /task/{id}).

  --json         machine-readable result (review always prints JSON)
  --model NAME   selector from \`pangram models\` (default: pangram-4)
  --dashboard    request a public dashboard link
  --no-wait      print task_id and exit without polling

Auth: export PANGRAM_API_KEY, or run \`pangram login\` with that env set. login keeps
the key in $XDG_STATE_HOME/ai-writing-detector/pangram.json (default ~/.local/state).
`;

const VALUE_FLAGS = new Set(['model', 'path', 'id']);
const SWITCHES = new Set(['json', 'dashboard', 'no-wait', 'help']);

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h') {
      flags.help = true;
      continue;
    }
    if (arg === '-' || !arg.startsWith('-')) {
      positional.push(arg);
      continue;
    }
    const [, name, inline] = /^--([^=]+)(?:=([\s\S]*))?$/.exec(arg) || [];
    if (SWITCHES.has(name) && inline === undefined) {
      flags[name] = true;
      continue;
    }
    if (!VALUE_FLAGS.has(name)) cli.die(`unknown option: ${arg}`, USAGE);
    const value = inline ?? argv[++i];
    if (!value) cli.die(`--${name} needs a value`, USAGE);
    flags[name] = value;
  }
  return { flags, positional };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function stateFile() {
  const base = process.env.XDG_STATE_HOME || path.join(process.env.HOME || os.homedir(), '.local', 'state');
  return path.join(base, 'ai-writing-detector', 'pangram.json');
}

async function writeState(state) {
  const file = stateFile();
  const dir = path.dirname(file);
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.promises.chmod(dir, 0o700);
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.promises.writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    await fs.promises.rename(tmp, file);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

async function migrateLegacyKey() {
  const legacy = (await skill.config().catch(() => null)) || {};
  const key = String(legacy.apiKey || legacy.api_key || '').trim();
  if (!key) return '';
  await writeState({ apiKey: key });
  try {
    await skill.config({ apiKey: null, api_key: null });
  } catch (err) {
    cli.warn(`copied the key to ${stateFile()} but could not clear the old skill config: ${err.message}`);
  }
  return key;
}

async function storedKey() {
  const file = stateFile();
  let text;
  try {
    text = await fs.promises.readFile(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return migrateLegacyKey();
    throw err;
  }
  try {
    return String(JSON.parse(text).apiKey || '').trim();
  } catch {
    cli.die(`${file} is not valid JSON. Run \`pangram login\` again with PANGRAM_API_KEY set.`, USAGE);
  }
}

async function apiKey() {
  const key = (process.env.PANGRAM_API_KEY || '').trim() || (await storedKey());
  if (!key) {
    cli.die('No Pangram API key. Export PANGRAM_API_KEY or run `pangram login` with that env set.', USAGE);
  }
  return key;
}

function unanswered(err) {
  const { code, message } = err?.cause || {};
  if (/^redirect: error\b/.test(message)) {
    return new Error("this SLICC can't refuse redirects yet, so nothing was sent. Reload it to update it, then retry.");
  }
  const redirected = /unexpected redirect/.test(message);
  if (!redirected && code !== 'ECONNREFUSED' && code !== 'EACCES') return err;
  const what = redirected ? 'answered' : "can't be reached, or it answered";
  const retry = redirected ? '' : 'Check the connection and retry. ';
  return new Error(
    `${BASE} ${what} with a redirect. ${retry}Redirects are not followed, so no other host got the API key. ` +
      'If this keeps happening, the API may have moved: look for an update of this skill.'
  );
}

async function pangramFetch(route, key, body) {
  const res = await fetch(BASE + route, {
    redirect: 'error',
    method: body ? 'POST' : 'GET',
    headers: { 'x-api-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).catch((err) => {
    throw unanswered(err);
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  if (!res.ok) {
    const message = json?.message || json?.error || json?.headline || text.slice(0, 240) || 'request failed';
    throw Object.assign(new Error(message), { status: res.status });
  }
  return json;
}

const submit = (key, text, flags) =>
  pangramFetch('/task', key, {
    text,
    model: flags.model || DEFAULT_MODEL,
    public_dashboard_link: !!flags.dashboard,
  });

async function poll(key, taskId) {
  let stage;
  for (let i = 0; i < MAX_POLLS; i++) {
    const last = await pangramFetch(`/task/${encodeURIComponent(taskId)}`, key);
    stage = last?.stage;
    if (stage === 'STAGE_SUCCESS') return last;
    if (stage === 'STAGE_FAILED') throw new Error(last.headline || 'Pangram task failed');
    await sleep(POLL_MS);
  }
  throw new Error(`Pangram task ${taskId} still ${stage || 'unknown'} after ${MAX_POLLS} polls`);
}

function severityOf(result) {
  const short = (result && result.prediction_short) || '';
  if (short === 'AI') return 'fail';
  if (short === 'Mixed') return 'warn';
  return 'info';
}

function pct(n) {
  if (typeof n !== 'number' || Number.isNaN(n)) return 'n/a';
  return Math.round(n * 100) + '%';
}

function findingsFrom(result) {
  const windows = (result && result.windows) || [];
  return windows
    .filter((w) => w && w.label && w.label !== 'Human Written')
    .map((w) => ({
      severity: w.confidence === 'High' ? 'fail' : 'warn',
      title: w.label,
      body:
        (w.confidence ? w.confidence + ' confidence' : '') +
        (typeof w.ai_assistance_score === 'number'
          ? ' · score ' + w.ai_assistance_score.toFixed(2)
          : ''),
      start: w.start_index,
      end: w.end_index,
      line: undefined,
    }));
}

function formatMarkdown(filePath, result) {
  const lines = [];
  lines.push('# Pangram analysis');
  lines.push('');
  lines.push('**File:** `' + filePath + '`');
  lines.push('**Headline:** ' + (result.headline || result.prediction_short || '—'));
  lines.push('**Prediction:** ' + (result.prediction_short || '—'));
  if (result.prediction) lines.push('**Detail:** ' + result.prediction);
  lines.push(
    '**Mix:** AI ' +
      pct(result.fraction_ai) +
      ' · assisted ' +
      pct(result.fraction_ai_assisted) +
      ' · human ' +
      pct(result.fraction_human)
  );
  if (result.dashboard_link) lines.push('**Dashboard:** ' + result.dashboard_link);
  lines.push('');
  const windows = result.windows || [];
  if (windows.length) {
    lines.push('## Windows');
    lines.push('');
    for (const w of windows) {
      const score =
        typeof w.ai_assistance_score === 'number' ? w.ai_assistance_score.toFixed(2) : '—';
      lines.push(
        '- ' +
          (w.label || 'n/a') +
          ' (' +
          (w.confidence || '?') +
          ', ' +
          score +
          ') [' +
          w.start_index +
          ',' +
          w.end_index +
          ')'
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

function contribution(filePath, id, result) {
  const short = result.prediction_short || result.headline || 'unknown';
  return {
    source: 'pangram',
    id: id || ('pangram:' + filePath),
    path: filePath,
    title: String(filePath).split('/').pop(),
    summary:
      short +
      ' · AI ' +
      pct(result.fraction_ai) +
      ' · assisted ' +
      pct(result.fraction_ai_assisted) +
      ' · human ' +
      pct(result.fraction_human),
    severity: severityOf(result),
    findings: findingsFrom(result),
    ts: new Date().toISOString(),
    meta: {
      prediction_short: result.prediction_short,
      headline: result.headline,
      fraction_ai: result.fraction_ai,
      fraction_ai_assisted: result.fraction_ai_assisted,
      fraction_human: result.fraction_human,
      version: result.version,
    },
  };
}

async function readInput(filePath) {
  if (filePath !== '-') return fs.promises.readFile(filePath, 'utf8');
  return process.stdin.isTTY ? '' : fs.readFileSync(0, 'utf8');
}

async function submitFile(filePath, flags) {
  const key = await apiKey();
  const text = await readInput(filePath);
  if (!text.trim()) cli.die('Input is empty.', USAGE);
  const taskId = (await submit(key, text, flags))?.task_id;
  if (!taskId) cli.die('Pangram POST /task returned no task_id', BARE);
  return { key, taskId };
}

async function analyseFile(filePath, flags) {
  const { key, taskId } = await submitFile(filePath, flags);
  process.stderr.write(`[pangram] task ${taskId}\n`);
  return poll(key, taskId);
}

async function cmdLogin(flags) {
  const key = (process.env.PANGRAM_API_KEY || '').trim();
  if (!key) {
    cli.die(
      'Set PANGRAM_API_KEY in the environment, then re-run `pangram login`. The key is not accepted as a flag.',
      USAGE
    );
  }
  await writeState({ apiKey: key });
  if (flags.json) cli.out({ stored: stateFile() });
  else process.stderr.write(`[pangram] stored API key in ${stateFile()}\n`);
}

async function cmdModels(flags) {
  const body = await pangramFetch('/models', await apiKey());
  if (flags.json) cli.out(body);
  else cli.out((body?.models || []).join('\n'));
}

async function cmdReview(positional, flags) {
  const filePath = flags.path || positional[1];
  if (!filePath) cli.die('usage: pangram review --path PATH [--id ID]', USAGE);
  if (flags['no-wait']) cli.die('pangram review needs the result: drop --no-wait', USAGE);
  console.log(JSON.stringify(contribution(filePath, flags.id, await analyseFile(filePath, flags))));
}

async function cmdAnalyse(filePath, flags) {
  if (flags['no-wait']) {
    const { taskId } = await submitFile(filePath, flags);
    cli.out(flags.json ? { task_id: taskId, stage: 'submitted' } : taskId);
    return;
  }
  const result = await analyseFile(filePath, flags);
  if (flags.json) cli.out(result);
  else process.stdout.write(formatMarkdown(filePath, result));
}

const { positional, flags } = parseArgs(process.argv.slice(2));
const cmd = positional[0];
if (flags.help || cmd === 'help') cli.help(HELP);
if (!cmd) cli.die(HELP.trimEnd(), USAGE);

try {
  if (cmd === 'login') await cmdLogin(flags);
  else if (cmd === 'models') await cmdModels(flags);
  else if (cmd === 'review') await cmdReview(positional, flags);
  else await cmdAnalyse(cmd, flags);
} catch (err) {
  const status = err?.status ? ` (HTTP ${err.status})` : '';
  cli.die(`${err?.message || err}${status}`, { prefix: '', exitCode: err?.status === 401 ? 2 : 1 });
}
