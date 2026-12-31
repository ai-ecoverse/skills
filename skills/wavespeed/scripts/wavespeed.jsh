#!/usr/bin/env jsh
// wavespeed.jsh — WaveSpeed AI API client for SLICC.

const cli = require('sliccy:cli');
const fmt = require('sliccy:fmt');
const color = require('sliccy:color');
const skill = require('sliccy:skill');
const time = require('sliccy:time');
const exec = require('sliccy:exec');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');

async function fetchToFile(url, file) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch ${res.status} ${res.statusText}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  await fs.promises.writeFile(file, bytes);
  return bytes.byteLength;
}

async function saveOutput(output, file) {
  if (typeof output === 'string' && /^https?:\/\//.test(output)) await fetchToFile(output, file);
  else await fs.promises.writeFile(file, typeof output === 'string' ? output : JSON.stringify(output, null, 2));
}

const BASE = 'https://api.wavespeed.ai';
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled', 'timeout', 'deleted']);
const WEBHOOK_REDACTED = '<redacted-webhook-url>';
const WEBHOOK_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function str(v) { return typeof v === 'string' ? v : undefined; }
function asList(v) { return v === undefined ? [] : Array.isArray(v) ? v : [v]; }
function isSet(v) { return v !== undefined && v !== false && v !== 'false'; }

// Duration flags are validated before polling starts (and before the submit):
// Number('abc') is NaN, which makes the `Date.now() - start > timeoutMs` check
// permanently false while setTimeout(NaN) behaves like setTimeout(0) — the
// documented bounded wait silently becomes an unbounded tight loop against a
// paid API. A bare `--timeout` (and `--timeout -5`, which argv parsing splits
// into a valueless flag) arrives as boolean true, and Number(true) is 1, so
// booleans are rejected explicitly rather than meaning "one second".
// Webhook URLs are effectively bearer tokens, and everything a
// .jsh prints lands in the agent transcript — CLAUDE.md §7.5. Walk the
// value and replace the live URL wherever the API echoes it back, so --json stays
// useful without publishing a callable endpoint.
function scrubWebhookUrl(value, url) {
  if (!url) return value;
  const forms = [url, encodeURIComponent(url)];
  if (typeof value === 'string') {
    let out = value;
    for (const f of forms) if (out.includes(f)) out = out.split(f).join(WEBHOOK_REDACTED);
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => scrubWebhookUrl(v, url));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrubWebhookUrl(v, url);
    return out;
  }
  return value;
}

async function readTextUtf8(file) {
  const bytes = await fs.promises.readFile(file);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function positiveSeconds(v, name, dflt) {
  if (v === undefined) return dflt;
  const num = typeof v === 'string' ? Number(v.trim()) : typeof v === 'number' ? v : NaN;
  if (!Number.isFinite(num) || num <= 0) {
    cli.die(`--${name} must be a positive number of seconds (got ${JSON.stringify(v)}). ` +
      `Example: --${name} 5`, { prefix: 'wavespeed' });
  }
  return num;
}

const HELP = `wavespeed — WaveSpeed AI API client

  wavespeed auth <key> | --show
  wavespeed models [term] [--limit N] [--all]
  wavespeed schema <model_id>
  wavespeed upload <file>
  wavespeed run <model_id> [--input k=v ...] [--json-input <file>] --confirm
                [--wait [--poll-interval s] [--timeout s] [--out path]]
                [--webhook [name]] [--dry-run]
  wavespeed status <task_id>
  wavespeed get <task_id> [--out path] [--index n]
  wavespeed reconcile [--status s] [--model id] [--since 24h] [--page-size n] [--page n]
  wavespeed webhook create [--name name] | list | secret [--reveal]
  wavespeed api <METHOD> <path> [--data '<json>'] [--query k=v ...]

Every command takes --json for machine-readable output.

Auth: --key <k> | WAVESPEED_API_KEY | \`wavespeed auth <key>\`, stored in
$XDG_STATE_HOME/wavespeed/auth.json (default ~/.local/state/wavespeed/).

Spending: \`run\` costs real money. WITHOUT --confirm it prints a preview (model,
per-run price, resolved input, webhook target) and submits NOTHING. WITH --confirm
it submits, once: a failed submit is never retried, as the task may exist and be billed.
--dry-run forces preview mode even if --confirm is given.
Inputs go in --input k=v. A bare k=v or an unknown flag (--prompt x) exits 1, unsent.
--poll-interval and --timeout must be positive numbers of seconds.

\`api\` takes a path or a full https://api.wavespeed.ai URL; no other host gets the key.
Only its GETs are retried. It has no --confirm gate: a POST to a model's path bills at once.

Webhooks: \`wavespeed webhook create\` makes a hook on SLICC's ntfy gateway, signed
with your WaveSpeed webhook secret, and prints the \`ntfy sub\` line that turns each
callback into a lick for the cone. Keep that line running, then pass --webhook (or
--webhook <name>, default "wavespeed") to \`run\` instead of polling. If a callback
is lost, \`wavespeed reconcile\` recovers it from task history.`;

// ─── config / auth ──────────────────────────────────────────────────────────

let loadedConfig;

function homeDir() {
  return process.env.HOME || os.homedir();
}

function stateDir() {
  return `${process.env.XDG_STATE_HOME || `${homeDir()}/.local/state`}/wavespeed`;
}

function stateFile() {
  return `${stateDir()}/auth.json`;
}

async function writeConfig(config) {
  const dir = stateDir();
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.promises.chmod(dir, 0o700);
  const file = stateFile();
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.promises.writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    await fs.promises.rename(tmp, file);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  loadedConfig = config;
}

async function migrateLegacyConfig() {
  let legacy;
  try {
    legacy = (await skill.config()) || {};
  } catch {
    return {};
  }
  if (!legacy.apiKey) return {};
  const moved = { apiKey: legacy.apiKey };
  await writeConfig(moved);
  try {
    await skill.config({ apiKey: null });
  } catch (err) {
    cli.warn(`moved the API key to ${stateFile()} but could not clear the old skill config: ${err.message}`, { prefix: 'wavespeed' });
  }
  return moved;
}

async function loadConfig() {
  if (loadedConfig) return loadedConfig;
  const file = stateFile();
  let text;
  try {
    text = await fs.promises.readFile(file, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw new Error(`cannot read ${file}: ${err.message}`);
    loadedConfig = await migrateLegacyConfig();
    return loadedConfig;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON. Delete it and run: wavespeed auth <key>`);
  }
  loadedConfig = parsed && typeof parsed === 'object' ? parsed : {};
  return loadedConfig;
}

async function getKey(explicit) {
  if (typeof explicit === 'string' && explicit) return explicit;
  if (process.env.WAVESPEED_API_KEY) return process.env.WAVESPEED_API_KEY;
  const cfg = await loadConfig();
  if (cfg.apiKey) return cfg.apiKey;
  throw new Error(
    'No WaveSpeed API key. Set one with `wavespeed auth <key>`, pass --key, ' +
    'or export WAVESPEED_API_KEY.');
}

const RETRIED = new Set([429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 4;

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

async function send(url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  try {
    return await fetch(url, { ...init, redirect: 'error', signal: controller.signal });
  } catch (err) {
    throw unanswered(err);
  } finally {
    clearTimeout(timer);
  }
}

function retryDelay(res, attempt) {
  const after = res.headers.get('retry-after')?.trim();
  if (/^\d+(\.\d+)?$/.test(after)) return Number(after) * 1000;
  const until = Date.parse(after) - Date.now();
  return until >= 0 ? until : 500 * 2 ** (attempt - 1);
}

function client(key, { timeoutMs = 120000, retry = true } = {}) {
  const request = async (method, route, { body, params = {} } = {}) => {
    const query = Object.entries(params).map((pair) => pair.map(encodeURIComponent).join('=')).join('&');
    const base = ownUrl(route);
    const url = query ? `${base}${base.includes('?') ? '&' : '?'}${query}` : base;
    const headers = { Authorization: `Bearer ${key}` };
    const init = { method, headers };
    if (body instanceof FormData || typeof body === 'string') init.body = body;
    else if (body !== undefined && body !== null) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    for (let attempt = 1; ; attempt++) {
      const res = await send(url, init, timeoutMs);
      if (!res.ok && retry && RETRIED.has(res.status) && attempt < MAX_ATTEMPTS) {
        await res.body?.cancel();
        await new Promise((resolve) => setTimeout(resolve, retryDelay(res, attempt)));
        continue;
      }
      const text = await res.text();
      if (!res.ok) {
        const message = `HTTP ${res.status} ${res.statusText} ${url}` + (text ? `: ${text.slice(0, 200)}` : '');
        throw Object.assign(new Error(message), { status: res.status });
      }
      try { return JSON.parse(text); } catch { return text; }
    }
  };
  return Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map((verb) =>
    [verb, (route, opts) => request(verb.toUpperCase(), route, opts)]));
}

function unsettled(message, lookup) {
  return `${message}\n  The request was sent once and not retried: the task may still have been created and billed. ` +
    `Look for it with \`${lookup}\` before you send it again.`;
}

async function postOnce(key, route, body, { params, lookup }) {
  try {
    return await client(key, { retry: false }).post(route, { body, params });
  } catch (e) {
    const message = String(e?.message || e);
    throw new Error(e?.status >= 400 && e.status < 500 ? message : unsettled(message, lookup));
  }
}

function ownUrl(route) {
  const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(route);
  let url;
  try { url = new URL(absolute ? route : `${BASE}${route.startsWith('/') ? '' : '/'}${route}`); }
  catch { throw new Error(`invalid URL: ${route}`); }
  if (url.origin !== BASE) {
    throw new Error(`refusing to send the API key to ${url.origin}: only ${BASE} gets it. Nothing was sent.`);
  }
  url.pathname = url.pathname.replace(/(.)\/+$/, '$1');
  return url.href;
}

// ─── model catalog ──────────────────────────────────────────────────────────
// `?search=` on GET /api/v3/models is silently ignored by the API (verified —
// it returns the unfiltered catalog regardless), and `page`/`size` turned out
// to be no-ops too: every page/size combination we tried returned the same
// ~1018-model catalog in one response. We still pass page/size (in case that
// ever changes) and paginate defensively, but the practical behavior today is
// "one ~1.8MB fetch, filter client-side."
async function fetchModels(api) {
  const all = [];
  const seen = new Set();
  for (let page = 1; page <= 10; page++) {
    const j = await api.get('/api/v3/models', { params: { page, size: 500 } });
    const data = (j && j.data) || [];
    if (!data.length) break;
    let added = 0;
    for (const m of data) {
      if (!seen.has(m.model_id)) { seen.add(m.model_id); all.push(m); added++; }
    }
    if (added === 0) break; // server ignored pagination and handed back the same set
    if (data.length < 500) break;
  }
  return all;
}

function findModel(models, modelId) {
  return models.find((m) => m.model_id === modelId);
}

function requestSchemaOf(model) {
  return model && model.api_schema && model.api_schema.api_schemas
    && model.api_schema.api_schemas[0] && model.api_schema.api_schemas[0].request_schema;
}

// ─── input coercion (CLI strings → JSON-typed request body) ───────────────

function coerceScalar(v, propSchema) {
  if (typeof v !== 'string') return v;
  const t = propSchema && propSchema.type;
  if (t === 'boolean') { if (v === 'true') return true; if (v === 'false') return false; return v; }
  if (t === 'integer') { const n = parseInt(v, 10); return Number.isNaN(n) ? v : n; }
  if (t === 'number') { const n = parseFloat(v); return Number.isNaN(n) ? v : n; }
  return v;
}

function coerceValue(raw, propSchema) {
  const isArrayField = propSchema && propSchema.type === 'array';
  if (Array.isArray(raw)) return raw.map((v) => coerceScalar(v, propSchema && propSchema.items));
  if (isArrayField) return [coerceScalar(raw, propSchema.items)];
  return coerceScalar(raw, propSchema);
}

const RUN_SWITCHES = ['confirm', 'dry-run', 'wait', 'json'];
const RUN_FLAGS = [...RUN_SWITCHES, 'input', 'json-input', 'poll-interval', 'timeout', 'out', 'webhook', 'notify', 'key'];

function refuseStrayRunWords(positional, flags, passthrough) {
  const unknown = Object.keys(flags).filter((name) => !RUN_FLAGS.includes(name));
  const swallowed = RUN_SWITCHES.flatMap((name) => asList(flags[name]).map(String))
    .filter((value) => value !== 'true' && value !== 'false');
  const stray = [
    ...unknown.map((name) => (name.length === 1 ? `-${name}` : `--${name}`)),
    ...swallowed, ...positional.slice(2), ...passthrough,
  ];
  if (!stray.length) return;
  cli.die(`run does not know what to do with ${stray.map((word) => JSON.stringify(word)).join(', ')}. Nothing was sent.\n` +
    '  Write every model input as --input key=value.', { prefix: 'wavespeed' });
}

function parseInputFlags(inputFlag) {
  const out = {};
  for (const item of asList(inputFlag)) {
    const eq = String(item).indexOf('=');
    if (eq === -1) throw new Error(`--input must be key=value (got "${item}")`);
    const k = item.slice(0, eq);
    const v = item.slice(eq + 1);
    if (k in out) { if (Array.isArray(out[k])) out[k].push(v); else out[k] = [out[k], v]; }
    else out[k] = v;
  }
  return out;
}

function runError(r) {
  return String(r.stderr || r.stdout || `exit ${r.exitCode}`).trim();
}

async function ntfy(args, stdin) {
  let r;
  if (stdin === undefined) r = await exec.spawn(['slicc', 'ntfy', ...args]);
  else {
    const child = exec.start(['slicc', 'ntfy', ...args]);
    child.stdin.write(stdin);
    child.stdin.end();
    r = await child.done;
  }
  if (r.exitCode === 127) {
    throw new Error("there is no slicc command here: webhooks need SLICC 7's ntfy gateway. Use --wait or `wavespeed reconcile` instead.");
  }
  if (r.exitCode !== 0) throw new Error(`slicc ntfy ${args.slice(0, 2).join(' ')} failed: ${runError(r)}`);
  return r;
}

async function listHooks() {
  const { stdout } = await ntfy(['hook', 'list', '--json']);
  let listed = null;
  try { listed = JSON.parse(stdout); } catch {}
  if (!listed || !Array.isArray(listed.hooks)) throw new Error("slicc ntfy hook list --json didn't print a hook list");
  return listed.hooks.filter((h) => h && typeof h.name === 'string' && typeof h.url === 'string');
}

function publicHook({ name, topic, signed }) {
  return { name, topic, signed: Boolean(signed) };
}

async function writeLickFile(name) {
  const dir = `${homeDir()}/.slicc/webhooks`;
  const file = `${dir}/${name}.json`;
  await fs.promises.mkdir(dir, { recursive: true });
  const message = 'A WaveSpeed task finished (wavespeed run --webhook). Check it with `wavespeed status <id>` before acting.';
  try {
    await fs.promises.writeFile(file, JSON.stringify({ target: 'cone', message }, null, 2) + '\n', { flag: 'wx' });
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
  }
  return file;
}

async function createWebhook(name, getSecret) {
  if (!WEBHOOK_NAME.test(name)) {
    cli.die(`invalid --name "${name}": use 1 to 64 of a-z, 0-9, - and _, starting with a letter or digit.`, { prefix: 'wavespeed' });
  }
  const setup = await ntfy(['setup']);
  if (setup.stderr) process.stderr.write(setup.stderr);
  let hook = (await listHooks()).find((h) => h.name === name);
  if (hook && (!hook.signed || hook.topic !== name)) {
    cli.die(`the ntfy hook "${name}" was not made by wavespeed: it ${hook.signed ? 'posts to another topic' : 'has no signing secret'}. ` +
      `Pick another --name, or delete it with \`slicc ntfy hook rm ${name}\` and retry.`, { prefix: 'wavespeed' });
  }
  const created = !hook;
  if (created) {
    await ntfy(['hook', 'add', name, '--secret-file', '-'], await getSecret());
    hook = { name, topic: name, signed: true };
  }
  return {
    ...publicHook(hook),
    created,
    lick_file: await writeLickFile(name),
    subscribe: `ntfy sub ${name} 'agent send cone --lick=webhook --source ${name} "$NTFY_RAW"'`,
  };
}

// ─── polling (the callback backstop, and the only path when no webhook) ────
// Bounded (timeoutMs), resumable (throws with the task id so the caller can
// re-check later via `wavespeed status`/`get` instead of losing the job), and
// prints a progress line on every status change.
async function pollResult(api, id, { intervalMs = 3000, timeoutMs = 300000 } = {}) {
  const start = Date.now();
  let lastStatus;
  while (true) {
    const j = await api.get(`/api/v3/predictions/${id}/result`);
    const data = j && j.data;
    const status = data && data.status;
    if (!status) throw new Error(`unexpected poll response for ${id}: ${JSON.stringify(j)}`);
    if (status !== lastStatus) {
      process.stderr.write(`[${new Date().toISOString()}] ${id}: ${status}\n`);
      lastStatus = status;
    }
    if (TERMINAL_STATUSES.has(status)) return data;
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `timed out after ${Math.round(timeoutMs / 1000)}s waiting on task ${id} ` +
        `(last status: ${status}). It may still complete — check later with ` +
        `\`wavespeed status ${id}\` or \`wavespeed get ${id}\`.`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

function extFromUrl(url) {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/\.[a-zA-Z0-9]+$/);
    return m ? m[0] : '';
  } catch { return ''; }
}

async function main() {
  const { positional, flags, passthrough } = process.argv.parseFlags();
  const [cmd] = positional;

  if (!cmd || flags.help || flags.h) return cli.help(HELP);

  if (cmd === 'auth') {
    if (flags.show) {
      const cfg = await loadConfig();
      const k = cfg.apiKey;
      const masked = k ? `${k.slice(0, 8)}…${k.slice(-4)}` : null;
      if (flags.json) return cli.out({ stored: Boolean(k), key: masked });
      return cli.out(k ? `Stored key: ${masked}` : 'No key stored (WAVESPEED_API_KEY and --key still work).');
    }
    const key = str(flags.key) || positional[1];
    if (!key) return cli.die('usage: wavespeed auth <key>  (or: wavespeed auth --show)');
    await writeConfig({ ...(await loadConfig()), apiKey: key });
    return cli.out(flags.json ? { stored: true } : 'API key saved.');
  }

  if (cmd === 'webhook' && positional[1] === 'list') {
    const hooks = (await listHooks()).map(publicHook);
    if (flags.json) return cli.out(hooks);
    if (!hooks.length) return cli.out('No webhooks. Make one with `wavespeed webhook create`.');
    return cli.out(fmt.table([['name', 'topic', 'signed'], ...hooks.map((h) => [h.name, h.topic, h.signed ? 'yes' : 'no'])]));
  }

  const key = await getKey(str(flags.key));
  const api = client(key);

  switch (cmd) {
    case 'webhook': {
      const sub = positional[1];
      const readSecret = async () => {
        const j = await api.get('/api/v3/webhook/secret');
        const secret = j?.data?.secret;
        if (typeof secret !== 'string' || !secret) throw new Error('WaveSpeed did not return a webhook secret');
        return secret;
      };
      if (sub === 'create') {
        if (flags.scoop !== undefined) {
          return cli.die('--scoop is gone: on SLICC 7 webhook licks always go to the cone, which can hand them to a scoop. Drop --scoop and retry.', { prefix: 'wavespeed' });
        }
        const made = await createWebhook(flags.name === undefined ? 'wavespeed' : String(flags.name), readSecret);
        if (flags.json) return cli.out(made);
        cli.out(`Webhook "${made.name}" ${made.created ? 'created' : 'already exists'}, signed with your WaveSpeed webhook secret.`);
        cli.out(`Licks go to the cone, through ${made.lick_file}.`);
        cli.out('Callbacks arrive while this runs, so start it in the background:');
        cli.out(`  ${made.subscribe}`);
        return;
      }
      if (sub === 'secret') {
        const secret = await readSecret();
        const shown = flags.reveal ? secret : `${secret.slice(0, 8)}…${secret.slice(-4)}`;
        return cli.out(flags.json ? { secret: shown, revealed: Boolean(flags.reveal) } : shown);
      }
      return cli.die('usage: wavespeed webhook create [--name <name>] | list | secret [--reveal]');
    }

    case 'models': {
      const term = positional[1];
      const models = await fetchModels(api);
      let filtered = models;
      if (term) {
        const q = term.toLowerCase();
        filtered = models.filter((m) => (m.model_id || '').toLowerCase().includes(q));
      }
      const limit = flags.all ? filtered.length : (Number(flags.limit) || 40);
      const shown = filtered.slice(0, limit);
      if (flags.json) return cli.out(shown);
      const rows = [['model_id', 'base_price', 'description']];
      for (const m of shown) {
        rows.push([m.model_id, m.base_price != null ? `$${m.base_price}` : '', fmt.trunc(m.description || '', 70)]);
      }
      cli.out(fmt.table(rows));
      if (shown.length < filtered.length) {
        console.log(color.gray(
          `\n… ${filtered.length - shown.length} more (of ${filtered.length} matching, ${models.length} total). ` +
          `Narrow the term, raise --limit, or pass --all.`));
      } else {
        console.log(color.gray(`\n${filtered.length} model(s)${term ? ` matching "${term}"` : ''} (${models.length} total in the catalog).`));
      }
      return;
    }

    case 'schema': {
      const modelId = positional[1];
      if (!modelId) return cli.die('usage: wavespeed schema <model_id>');
      const models = await fetchModels(api);
      const model = findModel(models, modelId);
      if (!model) return cli.die(`unknown model_id: ${modelId} (try \`wavespeed models ${modelId.split('/')[0]}\`)`);
      const schema = requestSchemaOf(model);
      if (!schema) return cli.die(`model ${modelId} has no published request schema`);
      if (flags.json) return cli.out(schema);
      console.log(color.bold(modelId) + color.gray(`  ($${model.base_price} / run)`));
      if (model.description) console.log(fmt.trunc(model.description, 300));
      console.log();
      const required = new Set(schema.required || []);
      const order = schema['x-order-properties'] || Object.keys(schema.properties || {});
      for (const name of order) {
        const p = (schema.properties || {})[name];
        if (!p) continue;
        const reqLabel = required.has(name) ? color.yellow('required') : color.gray('optional');
        let typeLabel = p.type || 'any';
        if (p.type === 'array') {
          typeLabel = `array<${(p.items && p.items.type) || 'any'}>`;
          if (p.maxItems !== undefined) typeLabel += ` maxItems=${p.maxItems}`;
        }
        if (p.enum) typeLabel += ` enum=[${p.enum.join(', ')}]`;
        const bits = [typeLabel, reqLabel];
        if (p.default !== undefined) bits.push(`default=${JSON.stringify(p.default)}`);
        if (p.minimum !== undefined || p.maximum !== undefined) bits.push(`range=${p.minimum ?? '-inf'}..${p.maximum ?? '+inf'}`);
        console.log(`  ${color.cyan(name)}  ${bits.join('  ')}`);
        if (p.description) console.log(`      ${color.gray(p.description)}`);
      }
      return;
    }

    case 'upload': {
      const file = positional[1];
      if (!file) return cli.die('usage: wavespeed upload <file>');

      let bytes;
      try { bytes = await fs.promises.readFile(file); }
      catch (e) { return cli.die(`upload failed: ${file} could not be read: ${e.message}`, { prefix: 'wavespeed' }); }
      const form = new FormData();
      form.append('file', new Blob([bytes]), path.basename(file));
      let j = await client(key, { timeoutMs: 300000 }).post('/api/v3/media/upload/binary', { body: form });
      if (typeof j === 'string') {
        try { j = JSON.parse(j); }
        catch { return cli.die('upload failed: unparseable response ' + j.slice(0, 200), { prefix: 'wavespeed' }); }
      }
      if (j && j.code && j.code !== 200) {
        return cli.die('upload failed: ' + (j.message || JSON.stringify(j).slice(0, 200)), { prefix: 'wavespeed' });
      }
      if (flags.json) return cli.out(j);
      cli.out(j?.data?.download_url || j);
      console.error(color.gray('Note: uploaded files expire after 7 days.'));
      return;
    }

    case 'run': {
      const modelId = positional[1];
      if (!modelId) return cli.die('usage: wavespeed run <model_id> [--input k=v ...] --confirm [--wait]');
      refuseStrayRunWords(positional, flags, passthrough);

      // Validated up front: a mistyped duration must not reach the submit,
      // let alone the poll loop.
      const intervalMs = positiveSeconds(flags['poll-interval'], 'poll-interval', 3) * 1000;
      const timeoutMs = positiveSeconds(flags.timeout, 'timeout', 300) * 1000;
      const outPath = str(flags.out);
      if (!flags.wait) {
        const idle = ['out', 'poll-interval', 'timeout'].filter((f) => flags[f] !== undefined);
        if (idle.length) cli.warn(`ignoring --${idle.join(', --')}: needs --wait. Save the result later with \`wavespeed get <task_id> --out <path>\`.`, { prefix: 'wavespeed' });
      }

      let body = {};
      const jsonInputFile = str(flags['json-input']);
      if (jsonInputFile) {
        let raw;
        try { raw = await readTextUtf8(jsonInputFile); }
        catch (e) { return cli.die(`--json-input ${jsonInputFile} could not be read: ${e.message}`); }
        try { body = JSON.parse(raw); } catch (e) { return cli.die(`--json-input ${jsonInputFile} is not valid JSON: ${e.message}`); }
      }

      let schema;
      let model;
      try {
        const models = await fetchModels(api);
        model = findModel(models, modelId);
        if (!model) cli.warn(`model_id "${modelId}" not found in the catalog — submitting anyway (may be new/unlisted).`, { prefix: 'wavespeed' });
        else schema = requestSchemaOf(model);
      } catch { /* schema lookup is best-effort; submit proceeds without coercion */ }

      const overrides = parseInputFlags(flags.input);
      for (const [k, v] of Object.entries(overrides)) {
        body[k] = coerceValue(v, schema && schema.properties && schema.properties[k]);
      }

      const webhookFlag = flags.webhook !== undefined ? flags.webhook : flags.notify;
      let webhookUrl;
      let webhookRef;
      if (webhookFlag !== undefined) {
        const name = typeof webhookFlag === 'string' ? webhookFlag : 'wavespeed';
        const hook = (await listHooks()).find((h) => h.name === name);
        if (!hook) return cli.die(`no webhook named "${name}" — create one first: \`wavespeed webhook create --name ${name}\` (\`wavespeed webhook list\` shows yours).`, { prefix: 'wavespeed' });
        webhookUrl = hook.url;
        webhookRef = publicHook(hook);
      }

      // ── spending gate (CLAUDE.md §7.6) ────────────────────
      // `run` bills the user's WaveSpeed balance, so an invocation without
      // --confirm previews and stops. --dry-run wins over --confirm so a caller
      // can re-check the exact request it is about to pay for.
      const dryRun = isSet(flags['dry-run']);
      if (!isSet(flags.confirm) || dryRun) {
        const priceLabel = model && model.base_price != null ? '$' + model.base_price + ' / run' : null;
        if (flags.json) {
          return cli.out({
            preview: true,
            submitted: false,
            reason: dryRun ? '--dry-run' : '--confirm not given',
            model: modelId,
            base_price: (model && model.base_price != null) ? model.base_price : null,
            input: body,
            webhook: webhookRef || null,
          });
        }
        console.log('\n' + color.bold('=== RUN PREVIEW (nothing submitted) ==='));
        console.log(`  model:   ${modelId}` + (priceLabel ? color.gray(`  (${priceLabel})`) : ''));
        if (webhookRef) console.log(`  webhook: ${webhookRef.name}`);
        console.log(`  input:   ${JSON.stringify(body)}`);
        console.log(color.dim('  ' + '─'.repeat(52)));
        console.log('  Submitting spends real money. Nothing was submitted.');
        console.log('  To submit, re-run the same command with --confirm:');
        console.log('    ' + color.cyan(`wavespeed run ${modelId} … --confirm`));
        return;
      }

      const route = `/api/v3/${modelId}` + (webhookUrl ? `?standard_webhook=${encodeURIComponent(webhookUrl)}` : '');
      const lookup = `wavespeed reconcile --model ${modelId} --since 1h`;
      let j;
      try { j = await postOnce(key, route, body, { lookup }); }
      catch (e) { throw new Error(scrubWebhookUrl(e.message, webhookUrl)); }
      const id = j && j.data && j.data.id;
      if (!id) return cli.die(unsettled(`unexpected submit response: ${JSON.stringify(scrubWebhookUrl(j, webhookUrl))}`, lookup));

      // The submission line goes to stderr whenever --json is set, so stdout stays
      // a single parseable JSON document for `| jq`.
      const note = `Submitted ${modelId} → task ${id}` +
        (webhookRef ? `  (webhook: ${webhookRef.name})` : '');
      if (flags.json) process.stderr.write(note + '\n');
      else cli.out(note);

      if (!flags.wait) {
        if (flags.json) return cli.out(scrubWebhookUrl(j, webhookUrl));
        return;
      }

      const data = await pollResult(api, id, { intervalMs, timeoutMs });

      const output = data.outputs && data.outputs[0];
      let saved = null;
      if (outPath && data.status === 'completed' && output !== undefined) {
        try {
          await saveOutput(output, outPath);
          saved = outPath;
        } catch (e) {
          cli.warn(`could not save ${outPath}: ${e.message}`, { prefix: 'wavespeed' });
        }
      }
      // Print the JSON, then still exit nonzero on a terminal non-completed
      // status: the early return here made automated callers read a failed
      // generation as success (CLAUDE.md §6, issue #76).
      if (flags.json) cli.out(scrubWebhookUrl(outPath ? { ...data, saved } : data, webhookUrl));
      if (data.status !== 'completed') {
        return cli.die(`task ${id} ended with status "${data.status}"` + (data.error ? `: ${data.error}` : ''));
      }
      if (!flags.json) cli.out(output);
      if (saved) console.error(color.gray(`Saved to ${saved}`));
      if (outPath && !saved) {
        return cli.die(`the output of task ${id} was not saved. Retry with \`wavespeed get ${id} --out <path>\`.`, { prefix: 'wavespeed' });
      }
      return;
    }

    case 'status': {
      const id = positional[1];
      if (!id) return cli.die('usage: wavespeed status <task_id>');
      const j = await api.get(`/api/v3/predictions/${id}/result`);
      if (flags.json) return cli.out(j);
      const d = j && j.data || {};
      cli.out(`${d.id}  ${d.model || ''}  ${d.status}` + (d.error ? `  error=${d.error}` : ''));
      return;
    }

    case 'get': {
      const id = positional[1];
      if (!id) return cli.die('usage: wavespeed get <task_id> [--out path] [--index n]');
      const j = await api.get(`/api/v3/predictions/${id}/result`);
      const d = j && j.data || {};
      if (d.status !== 'completed') {
        if (flags.json) cli.out(j);
        return cli.die(`task ${id} is "${d.status}", not completed` + (d.error ? `: ${d.error}` : '') +
          ' — poll with `wavespeed status`, or use `wavespeed reconcile` if a webhook callback may have been lost.');
      }
      const idx = Number(flags.index || 0);
      const output = d.outputs && d.outputs[idx];
      if (output === undefined) return cli.die(`task ${id} has no output at index ${idx} (outputs: ${(d.outputs || []).length})`);
      const isUrl = typeof output === 'string' && /^https?:\/\//.test(output);
      let outPath = str(flags.out);
      if (isUrl && !outPath && !flags.json) {
        const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'wavespeed-'));
        outPath = path.join(dir, `output-${idx}${extFromUrl(output)}`);
      }
      if (outPath) await saveOutput(output, outPath);
      if (flags.json) return cli.out({ ...j, selected: output, ...(outPath ? { saved: outPath } : {}) });
      return cli.out(outPath ? `Saved ${outPath}` : output);
    }

    case 'reconcile': {
      // Backstop for a lost webhook callback: list recent predictions by
      // status/model/time instead of needing to remember the task id.
      const body = {
        page: Number(flags.page || 1),
        page_size: Math.min(100, Number(flags['page-size'] || flags.limit || 20)),
      };
      if (str(flags.status)) body.status = flags.status;
      if (str(flags.model)) body.model = flags.model;
      if (str(flags.since)) body.created_after = time.ago(flags.since).toISOString();
      const j = await api.post('/api/v3/predictions', { body });
      if (flags.json) return cli.out(j);
      const items = (j && j.data && j.data.items) || [];
      if (!items.length) return cli.out('No matching predictions.');
      const rows = [['id', 'model', 'status', 'created_at']];
      for (const it of items) rows.push([it.id, fmt.trunc(it.model || '', 34), it.status, fmt.date(it.created_at, 'short')]);
      return cli.out(fmt.table(rows));
    }

    case 'api': {
      const method = (positional[1] || 'GET').toUpperCase();
      const route = positional[2];
      if (!route) return cli.die("usage: wavespeed api <METHOD> <path> [--data '<json>'] [--query k=v ...]");
      let reqBody;
      if (str(flags.data)) { try { reqBody = JSON.parse(flags.data); } catch { reqBody = flags.data; } }
      const params = {};
      for (const q of asList(flags.query)) {
        const eq = String(q).indexOf('=');
        if (eq === -1) continue;
        params[q.slice(0, eq)] = q.slice(eq + 1);
      }
      const url = ownUrl(route);
      if (method === 'POST') return cli.out(await postOnce(key, url, reqBody, { params, lookup: 'wavespeed reconcile --since 1h' }));
      const fn = (method === 'GET' ? api : client(key, { retry: false }))[method.toLowerCase()];
      if (!fn) return cli.die(`unsupported method: ${method}`);
      return cli.out(await fn(url, { body: reqBody, params }));
    }

    default:
      return cli.die(`unknown command: ${cmd}\n\n${HELP}`);
  }
}

try {
  await main();
} catch (e) {
  cli.die((e && e.message) || String(e), { prefix: 'wavespeed' });
}
