#!/usr/bin/env jsh
// replicate.jsh — Replicate.com CLI client.

const cli   = require('sliccy:cli');
const fmt   = require('sliccy:fmt');
const skill = require('sliccy:skill');
const c     = require('sliccy:color');
const fs    = require('fs');
const os    = require('os');
const { randomUUID } = require('crypto');

const BASE = 'https://api.replicate.com/v1';

// ─── helpers ─────────────────────────────────────────────────────────────────

/** Coerce flag values: parseFlags returns boolean true for bare flags;
 *  only return a value when it's actually a string. */
function str(v) { return typeof v === 'string' ? v : undefined; }

function asList(v) { return v === undefined ? [] : Array.isArray(v) ? v : [v]; }

const SWITCHES = ['confirm', 'dry-run', 'no-wait', 'json'];

function parseArgs(argv) {
  for (let i = 2; i < argv.length && argv[i] !== '--'; i++) {
    const bare = argv[i].startsWith('--') && SWITCHES.includes(argv[i].slice(2));
    if (bare && !['true', 'false'].includes(argv[i + 1])) argv[i] += '=true';
  }
  const { positional, flags, passthrough } = argv.parseFlags();
  for (const name of SWITCHES) {
    if (flags[name] === undefined) continue;
    const values = asList(flags[name]).map(String);
    const wrong = values.find((v) => v !== 'true' && v !== 'false');
    if (wrong !== undefined) cli.die(`--${name} takes no value (got "${wrong}"). Nothing was sent.`, { prefix: 'replicate' });
    flags[name] = values.at(-1) === 'true';
  }
  return { positional: [...positional, ...passthrough], flags };
}

// ─── config ──────────────────────────────────────────────────────────────────

let loadedConfig;

function stateDir() {
  const base = process.env.XDG_STATE_HOME || `${process.env.HOME || os.homedir()}/.local/state`;
  return `${base}/replicate`;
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
  if (!legacy.token) return {};
  const moved = { token: legacy.token };
  await writeConfig(moved);
  try {
    await skill.config({ token: null });
  } catch (err) {
    cli.warn(`moved the token to ${stateFile()} but could not clear the old skill config: ${err.message}`);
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
    throw new Error(`${file} is not valid JSON. Delete it and run: replicate auth login <token>`);
  }
  loadedConfig = parsed && typeof parsed === 'object' ? parsed : {};
  return loadedConfig;
}

async function saveConfig(updates) {
  await writeConfig({ ...(await loadConfig()), ...updates });
}

async function getToken(explicit) {
  const t = (typeof explicit === 'string' && explicit) ||
            process.env.REPLICATE_API_TOKEN ||
            (await loadConfig()).token;
  if (!t) {
    throw new Error(
      'No Replicate API token found.\n' +
      '  Option 1: replicate auth login <token>\n' +
      '  Option 2: export REPLICATE_API_TOKEN=r8_...\n' +
      '  Option 3: pass --token <token>\n' +
      '  Get a token at https://replicate.com/account/api-tokens'
    );
  }
  return t;
}

// ─── API ─────────────────────────────────────────────────────────────────────

function unsent(message) {
  return Object.assign(new Error(message), { unsent: true });
}

function unanswered(err) {
  const { code, message } = err?.cause || {};
  if (/^redirect: error\b/.test(message)) {
    return unsent("this SLICC can't refuse redirects yet, so nothing was sent. Reload it to update it, then retry.");
  }
  const redirected = /unexpected redirect/.test(message);
  if (!redirected && code !== 'ECONNREFUSED' && code !== 'EACCES') return err;
  const what = redirected ? 'answered' : "can't be reached, or it answered";
  const retry = redirected ? '' : 'Check the connection and retry. ';
  return new Error(
    `https://api.replicate.com ${what} with a redirect. ${retry}Redirects are not followed, so no other host got the API token. ` +
    'If this keeps happening, the API may have moved: look for an update of this skill.'
  );
}

/**
 * Authenticated JSON fetch against api.replicate.com.
 * method: HTTP verb (GET/POST/PATCH/DELETE)
 * path:   e.g. '/account' or full URL
 * opts.body:    JS object → sent as JSON
 * opts.headers: extra headers (e.g. Prefer)
 * opts.query:   object or [key, value] pairs merged into query string
 * Returns parsed JSON or throws with the API error message.
 */
async function api(token, method, path, { body, headers: extraHeaders, query } = {}) {
  let url;
  if (path.startsWith('http')) {
    // Reject absolute URLs that don't target api.replicate.com to prevent
    // accidentally leaking the bearer token to an arbitrary host.
    let parsed;
    try { parsed = new URL(path); } catch { throw unsent(`Invalid URL: ${path}`); }
    if (parsed.origin !== 'https://api.replicate.com') {
      throw unsent(
        `Refusing to send authenticated request to non-Replicate host: ${parsed.origin}\n` +
        '  Only https://api.replicate.com is allowed.'
      );
    }
    url = path;
  } else {
    url = BASE + (path.startsWith('/') ? path : '/' + path);
  }
  if (query && Object.keys(query).length) {
    const qs = new URLSearchParams(query).toString();
    url += (url.includes('?') ? '&' : '?') + qs;
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept:        'application/json',
    ...extraHeaders,
  };

  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }

  const res = await fetch(url, { method: method || 'GET', headers, body: payload, redirect: 'error' })
    .catch((err) => { throw unanswered(err); });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }

  if (!res.ok) {
    const msg = json?.detail || json?.message || json?.error || text || res.statusText;
    const err = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
    err.status = res.status;
    throw err;
  }
  return json;
}

/**
 * Paginate a Replicate list endpoint (cursor-based pagination).
 * Fetches up to maxPages pages; each page has .results[] and optional .next URL.
 * Returns all results concatenated.
 */
async function listAll(token, path, { maxPages = 20, query = {} } = {}) {
  const out = [];
  let url = path.startsWith('http') ? path : BASE + (path.startsWith('/') ? path : '/' + path);
  if (query && Object.keys(query).length) {
    url += (url.includes('?') ? '&' : '?') + new URLSearchParams(query).toString();
  }
  for (let i = 0; i < maxPages; i++) {
    const data = await api(token, 'GET', url);
    const items = data.results || data.models || [];
    out.push(...items);
    if (!data.next) break;
    url = data.next;
  }
  return out;
}

// ─── input parsing (for `run`) ───────────────────────────────────────────────

/**
 * Parse positional key=value inputs into an object.
 *
 * Default auto-coercion (no type suffix):
 *   'true'/'false' → boolean  |  numeric strings → number
 *   values starting with { or [ → JSON.parse  |  everything else → string
 *
 * Explicit type suffix — use key:TYPE=value to force a type and prevent
 * auto-coercion.  The ":TYPE" is stripped from the stored key name:
 *   prompt:str=00123        → { prompt: "00123" }  (keeps leading zeros)
 *   steps:num=5             → { steps: 5 }
 *   flag:bool=true          → { flag: true }
 *   opts:json={"a":1}       → { opts: { a: 1 } }
 */
function parseInputs(args) {
  const inputs = {};
  for (const arg of args) {
    const eq = arg.indexOf('=');
    if (eq < 0) {
      throw new Error(`Invalid input "${arg}" — expected key=value format`);
    }
    const rawKey = arg.slice(0, eq);
    const raw    = arg.slice(eq + 1);

    // Detect optional :type suffix on the key (e.g. "prompt:str")
    const colonIdx = rawKey.lastIndexOf(':');
    const typeSuffix = colonIdx >= 0 ? rawKey.slice(colonIdx + 1).toLowerCase() : null;
    const KNOWN_TYPES = ['str', 'string', 'num', 'number', 'bool', 'boolean', 'json'];
    const hasTypeSuffix = typeSuffix !== null && KNOWN_TYPES.includes(typeSuffix);
    const key = hasTypeSuffix ? rawKey.slice(0, colonIdx) : rawKey;

    let val;
    if (hasTypeSuffix) {
      // Explicit type — honour exactly, no further coercion
      if (typeSuffix === 'str' || typeSuffix === 'string') {
        val = raw;
      } else if (typeSuffix === 'num' || typeSuffix === 'number') {
        const n = Number(raw);
        if (Number.isNaN(n)) throw new Error(`Input "${key}:num=${raw}": "${raw}" is not a valid number`);
        val = n;
      } else if (typeSuffix === 'bool' || typeSuffix === 'boolean') {
        if (raw === 'true') val = true;
        else if (raw === 'false') val = false;
        else throw new Error(`Input "${key}:bool=${raw}": expected "true" or "false"`);
      } else {
        // json
        try { val = JSON.parse(raw); }
        catch { throw new Error(`Input "${key}:json=${raw}": invalid JSON`); }
      }
    } else {
      // Auto-coerce
      if (raw === 'true') val = true;
      else if (raw === 'false') val = false;
      else if (raw !== '' && !Number.isNaN(Number(raw))) val = Number(raw);
      else if (raw.startsWith('{') || raw.startsWith('[')) {
        try { val = JSON.parse(raw); } catch { val = raw; }
      } else val = raw;
    }
    inputs[key] = val;
  }
  return inputs;
}

/**
 * Parse <owner/name[:version]> into { owner, name, version }.
 * Accepts:
 *   owner/name
 *   owner/name:version
 *   owner/name:v1.0  (short tags — passed as-is to the API)
 */
function parseModelRef(ref) {
  const m = ref.match(/^([^/]+)\/([^:/]+)(?::(.+))?$/);
  if (!m) throw new Error(`Invalid model reference "${ref}". Expected owner/name[:version].`);
  return { owner: m[1], name: m[2], version: m[3] || null };
}

// ─── poll ────────────────────────────────────────────────────────────────────

const TERMINAL_STATES = new Set(['succeeded', 'failed', 'canceled']);

/**
 * Poll a prediction until it reaches a terminal state.
 * Prints a progress indicator to stderr.
 */
async function pollPrediction(token, prediction, { intervalMs = 2000, timeoutMs = 300_000 } = {}) {
  const start = Date.now();
  let pred = prediction;
  if (TERMINAL_STATES.has(pred.status)) return pred;

  process.stderr.write(c.dim(`Waiting for prediction ${pred.id}…`));
  let dots = 0;
  while (!TERMINAL_STATES.has(pred.status)) {
    if (Date.now() - start > timeoutMs) {
      process.stderr.write('\n');
      throw new Error(`Timed out waiting for prediction ${pred.id} after ${timeoutMs / 1000}s`);
    }
    await new Promise(r => setTimeout(r, intervalMs));
    pred = await api(token, 'GET', `/predictions/${pred.id}`);
    dots++;
    if (dots % 5 === 0) process.stderr.write(c.dim('.'));
  }
  process.stderr.write('\n');
  return pred;
}

// ─── formatters ──────────────────────────────────────────────────────────────

function statusIcon(status) {
  if (status === 'succeeded')  return c.green('✓');
  if (status === 'failed')     return c.red('✗');
  if (status === 'canceled')   return c.yellow('⊘');
  if (status === 'processing') return c.cyan('⟳');
  return c.dim('○');
}

function fmtPrediction(p) {
  const lines = [
    `  ${statusIcon(p.status)} ${c.bold(p.id)}  ${c.dim(p.status)}`,
    `  ${c.dim('model')}    ${p.model || ''}` + (p.version ? c.dim(`  v:${p.version.slice(0, 8)}`) : ''),
    `  ${c.dim('created')}  ${p.created_at || ''}`,
  ];
  if (p.urls?.get) lines.push(`  ${c.dim('url')}      ${p.urls.get}`);
  if (p.error) lines.push(`  ${c.red('error')}    ${p.error}`);
  return lines.join('\n');
}

function printOutput(output) {
  if (output === null || output === undefined) return;
  if (typeof output === 'string') { console.log(output); return; }
  if (Array.isArray(output)) {
    for (const item of output) console.log(typeof item === 'string' ? item : JSON.stringify(item));
    return;
  }
  console.log(JSON.stringify(output, null, 2));
}

// ─── subcommands ─────────────────────────────────────────────────────────────

async function cmdAuth(positional, flags) {
  const sub = positional[0];
  if (sub === 'login' || sub === 'store') {
    const token = str(flags.token) || positional[1];
    if (!token) return cli.die('usage: replicate auth login <token>  (get one at https://replicate.com/account/api-tokens)');
    if (!token.startsWith('r8_')) {
      process.stderr.write(c.yellow('Warning: token does not start with r8_ — verify it is a valid Replicate API token.\n'));
    }
    await saveConfig({ token });
    if (flags.json) return cli.out({ stored: true });
    return console.log(c.green('✓ API token saved.'));
  }
  if (sub === 'logout') {
    const cfg = await loadConfig();
    const had = Boolean(cfg.token);
    if (had) await saveConfig({ token: undefined });
    if (flags.json) return cli.out({ stored: false, removed: had });
    return console.log(had ? c.green('✓ Token removed.') : c.dim('No token stored.'));
  }
  if (sub === 'token' || sub === 'status' || sub === 'show') {
    const cfg = await loadConfig();
    const t = cfg.token;
    if (flags.json) return cli.out({ stored: Boolean(t), token: t ? `${t.slice(0, 6)}…${t.slice(-4)}` : null });
    if (!t) return console.log(c.dim('No token stored. Run: replicate auth login <token>'));
    return console.log(`Stored token: ${c.cyan(t.slice(0, 6))}…${c.dim(t.slice(-4))}`);
  }
  // bare `replicate auth` → show status
  const cfg = await loadConfig();
  const stored = !!cfg.token;
  const envSet = !!process.env.REPLICATE_API_TOKEN;
  if (flags.json) return cli.out({ stored, env: envSet });
  console.log('');
  console.log(`  ${c.dim('token stored')}  ${stored ? c.green('yes') : c.dim('no')}`);
  console.log(`  ${c.dim('env var set')}   ${envSet  ? c.green('yes') : c.dim('no')}`);
  if (!stored && !envSet) {
    console.log(`\n  ${c.yellow('Not authenticated.')} Run: replicate auth login <token>`);
  }
}

async function cmdAccount(token, flags) {
  const data = await api(token, 'GET', '/account');
  if (flags.json) return cli.out(data);
  console.log('');
  console.log(`  ${c.cyan(c.bold(data.username || data.name || '?'))}`);
  if (data.name && data.name !== data.username) console.log(`  ${c.dim(data.name)}`);
  console.log(`  ${c.dim('type')}  ${data.type || '?'}`);
  if (data.github_url) console.log(`  ${c.dim('github')} ${data.github_url}`);
}

async function cmdModelGet(token, ref, flags) {
  const { owner, name } = parseModelRef(ref);
  const m = await api(token, 'GET', `/models/${owner}/${name}`);
  if (flags.json) return cli.out(m);
  console.log('');
  console.log(`  ${c.cyan(c.bold(`${m.owner}/${m.name}`))}`);
  if (m.description) console.log(`  ${c.dim(m.description)}`);
  console.log(`  ${c.dim('url')}            ${m.url || ''}`);
  console.log(`  ${c.dim('visibility')}     ${m.visibility || ''}`);
  console.log(`  ${c.dim('run_count')}      ${(m.run_count || 0).toLocaleString()}`);
  if (m.latest_version) {
    console.log(`  ${c.dim('latest_version')} ${m.latest_version.id}`);
    console.log(`  ${c.dim('version_date')}   ${m.latest_version.created_at || ''}`);
  }
}

async function cmdModelVersions(token, ref, flags) {
  const { owner, name } = parseModelRef(ref);
  const data = await api(token, 'GET', `/models/${owner}/${name}/versions`);
  const versions = data.results || [];
  if (flags.json) return cli.out(versions);
  if (!versions.length) return console.log(c.dim('  No versions found.'));
  console.log('');
  const rows = [['version_id', 'created_at']];
  for (const v of versions) rows.push([v.id, v.created_at || '']);
  console.log(fmt.table(rows));
}

async function cmdModelSchema(token, ref, flags) {
  const { owner, name, version: versionArg } = parseModelRef(ref);
  let versionId = versionArg;

  if (!versionId) {
    const m = await api(token, 'GET', `/models/${owner}/${name}`);
    versionId = m.latest_version?.id;
    if (!versionId) throw new Error(`No latest_version found for ${owner}/${name}. Specify a version: ${owner}/${name}:<version_id>`);
  }

  const v = await api(token, 'GET', `/models/${owner}/${name}/versions/${versionId}`);
  if (flags.json) return cli.out(v.openapi_schema || {});

  const inputProps  = v.openapi_schema?.components?.schemas?.Input?.properties  || {};
  const outputProps = v.openapi_schema?.components?.schemas?.Output?.properties || {};
  const required    = v.openapi_schema?.components?.schemas?.Input?.required    || [];

  console.log('');
  console.log(`  ${c.cyan(c.bold(`${owner}/${name}`))}  ${c.dim(`v:${versionId.slice(0, 16)}…`)}`);
  console.log('');
  console.log(`  ${c.bold('Inputs:')}`);
  if (!Object.keys(inputProps).length) {
    console.log(`  ${c.dim('  (no documented inputs)')}`);
  } else {
    for (const [key, prop] of Object.entries(inputProps)) {
      const req  = required.includes(key) ? c.yellow(' *required') : '';
      const type = prop.type || prop.allOf?.[0]?.type || '?';
      const desc = prop.description ? c.dim(`  — ${prop.description.split('\n')[0].slice(0, 60)}`) : '';
      const def  = prop.default !== undefined ? c.dim(`  default=${JSON.stringify(prop.default)}`) : '';
      console.log(`    ${c.cyan(key.padEnd(28))} ${c.dim(type.padEnd(10))}${req}${def}${desc}`);
    }
  }
  console.log('');
  console.log(`  ${c.bold('Output:')}`);
  const outputType = v.openapi_schema?.components?.schemas?.Output?.type || 'unknown';
  console.log(`    ${c.dim('type: ' + outputType)}`);
  if (Object.keys(outputProps).length) {
    for (const [k, p] of Object.entries(outputProps)) {
      console.log(`    ${c.cyan(k)}  ${c.dim(p.type || '?')}`);
    }
  }
}

async function cmdModelsList(token, flags) {
  const models = await listAll(token, '/models', { maxPages: 1 });
  if (flags.json) return cli.out(models);
  if (!models.length) return console.log(c.dim('  No models found.'));
  console.log('');
  const rows = [['owner/name', 'run_count', 'visibility', 'description']];
  for (const m of models) {
    rows.push([
      `${m.owner}/${m.name}`,
      (m.run_count || 0).toLocaleString(),
      m.visibility || '',
      fmt.trunc(m.description || '', 50),
    ]);
  }
  console.log(fmt.table(rows));
}

async function cmdModelsSearch(token, query, flags) {
  if (!query) return cli.die('usage: replicate models search <query>');
  const limit = str(flags.limit) || '10';
  const data = await api(token, 'GET', '/search', { query: { query, limit } });
  const models = data.models || [];
  if (flags.json) return cli.out(data);
  if (!models.length) {
    console.log(c.dim(`  No results for "${query}".`));
    return;
  }
  console.log('');
  for (const { model: m, metadata } of models) {
    const score = metadata?.score ? c.dim(` score=${metadata.score.toFixed(2)}`) : '';
    console.log(`  ${c.cyan(c.bold(`${m.owner}/${m.name}`))}${score}`);
    if (m.description) console.log(`    ${c.dim(m.description.slice(0, 80))}`);
    if (metadata?.tags?.length) console.log(`    ${c.dim('tags: ' + metadata.tags.join(', '))}`);
  }
}

async function cmdPredictionGet(token, id, flags) {
  if (!id) return cli.die('usage: replicate prediction get <id>');
  const p = await api(token, 'GET', `/predictions/${id}`);
  if (flags.json) return cli.out(p);
  console.log('');
  console.log(fmtPrediction(p));
  if (p.output) {
    console.log(`\n  ${c.bold('Output:')}`);
    if (Array.isArray(p.output)) {
      p.output.forEach((o, i) => { console.log(`    [${i}] ${o}`); });
    } else {
      console.log('  ' + (typeof p.output === 'string' ? p.output : JSON.stringify(p.output, null, 2)));
    }
  }
  if (p.logs) {
    console.log(`\n  ${c.dim('─── logs ───')}`);
    const lines = p.logs.split('\n').slice(-10);
    for (const l of lines) console.log(`  ${c.dim(l)}`);
  }
}

async function cmdPredictionList(token, flags) {
  const preds = await listAll(token, '/predictions', { maxPages: 1 });
  if (flags.json) return cli.out(preds);
  if (!preds.length) return console.log(c.dim('  No predictions found.'));
  console.log('');
  const rows = [['id', 'status', 'model', 'created_at']];
  for (const p of preds) {
    rows.push([p.id, p.status || '', p.model || '', p.created_at?.slice(0, 19) || '']);
  }
  console.log(fmt.table(rows));
}

async function cmdPredictionCancel(token, id, flags) {
  if (!id) return cli.die('usage: replicate prediction cancel <id>');
  const p = await api(token, 'POST', `/predictions/${id}/cancel`);
  if (flags.json) return cli.out(p);
  console.log(c.green(`✓ Prediction ${id} cancel requested`) + c.dim(`  status: ${p.status}`));
}

async function cmdTrainingGet(token, id, flags) {
  if (!id) return cli.die('usage: replicate training get <id>');
  const t = await api(token, 'GET', `/trainings/${id}`);
  if (flags.json) return cli.out(t);
  console.log('');
  const icon = statusIcon(t.status);
  console.log(`  ${icon} ${c.bold(t.id)}  ${c.dim(t.status)}`);
  if (t.model) console.log(`  ${c.dim('model')}    ${t.model}`);
  if (t.version) console.log(`  ${c.dim('version')}  ${t.version}`);
  console.log(`  ${c.dim('created')}  ${t.created_at || ''}`);
  if (t.output) {
    console.log(`\n  ${c.bold('Output (weights/version):')}`);
    console.log('  ' + JSON.stringify(t.output, null, 2));
  }
  if (t.error) console.log(`  ${c.red('error')}    ${t.error}`);
}

async function cmdTrainingList(token, flags) {
  const trainings = await listAll(token, '/trainings', { maxPages: 1 });
  if (flags.json) return cli.out(trainings);
  if (!trainings.length) return console.log(c.dim('  No trainings found.'));
  console.log('');
  const rows = [['id', 'status', 'model', 'created_at']];
  for (const t of trainings) {
    rows.push([t.id, t.status || '', t.model || '', t.created_at?.slice(0, 19) || '']);
  }
  console.log(fmt.table(rows));
}

async function cmdDeploymentList(token, flags) {
  const deps = await listAll(token, '/deployments', { maxPages: 1 });
  if (flags.json) return cli.out(deps);
  if (!deps.length) return console.log(c.dim('  No deployments found.'));
  console.log('');
  const rows = [['name', 'owner', 'current_release.model', 'current_release.hardware']];
  for (const d of deps) {
    const cr = d.current_release || {};
    rows.push([
      d.name || '',
      d.owner || '',
      cr.model || '',
      cr.hardware || '',
    ]);
  }
  console.log(fmt.table(rows));
}

async function cmdHardwareList(token, flags) {
  const hw = await api(token, 'GET', '/hardware');
  if (flags.json) return cli.out(hw);
  console.log('');
  const rows = [['sku', 'name']];
  for (const h of (hw || [])) rows.push([h.sku || '', h.name || '']);
  console.log(fmt.table(rows));
}

async function cmdCollectionsList(token, flags) {
  const data = await api(token, 'GET', '/collections');
  const cols = data.results || [];
  if (flags.json) return cli.out(cols);
  if (!cols.length) return console.log(c.dim('  No collections found.'));
  console.log('');
  const rows = [['slug', 'name', 'description']];
  for (const col of cols) {
    rows.push([col.slug || '', col.name || '', fmt.trunc(col.description || '', 60)]);
  }
  console.log(fmt.table(rows));
}

async function cmdCollectionsGet(token, slug, flags) {
  if (!slug) return cli.die('usage: replicate collections get <slug>');
  const data = await api(token, 'GET', `/collections/${slug}`);
  if (flags.json) return cli.out(data);
  const models = data.models || [];
  console.log('');
  console.log(`  ${c.cyan(c.bold(data.name || slug))}`);
  if (data.description) console.log(`  ${c.dim(data.description)}`);
  console.log('');
  if (!models.length) { console.log(c.dim('  (no models)')); return; }
  const rows = [['owner/name', 'run_count', 'description']];
  for (const m of models) {
    rows.push([`${m.owner}/${m.name}`, (m.run_count || 0).toLocaleString(), fmt.trunc(m.description || '', 55)]);
  }
  console.log(fmt.table(rows));
}

const RUN_FLAGS = [...SWITCHES, 'version', 'token'];

function refuseStrayFlags(flags) {
  const stray = Object.keys(flags).filter((name) => !RUN_FLAGS.includes(name));
  if (!stray.length) return;
  const typed = stray.map((name) => (name.length === 1 ? `-${name}` : `--${name}`)).join(', ');
  throw new Error(
    `replicate run does not know ${typed}. Nothing was sent.\n` +
    `  Write model inputs as key=value, without dashes: ${stray[0]}=<value>`
  );
}

function refuseUnclearValues(flags) {
  for (const name of ['version', 'token']) {
    const value = flags[name];
    if (value === undefined || str(value)?.trim()) continue;
    throw new Error(`--${name} takes one value${Array.isArray(value) ? ', but it was given more than once' : ', but none was given'}. Nothing was sent.`);
  }
}

function unsettled(message) {
  return `${message}\n  The request was sent once and not retried: the prediction may still have been created and billed. ` +
    'Look for it with `replicate prediction list` before you run this again.';
}

async function submitPrediction(token, endpoint, options) {
  try {
    return await api(token, 'POST', endpoint, options);
  } catch (err) {
    if (err.unsent || err.status < 500) throw err;
    throw new Error(unsettled(err.message + (err.status ? ` (HTTP ${err.status})` : '')));
  }
}

async function createPrediction(token, endpoint, options) {
  const prediction = await submitPrediction(token, endpoint, options);
  if (!prediction?.id) throw new Error(unsettled('Replicate answered without a prediction id'));
  return prediction;
}

async function cmdRun(token, positional, flags) {
  refuseStrayFlags(flags);
  refuseUnclearValues(flags);
  // positional[0] = owner/name[:version], rest = key=value inputs
  const ref = positional[0];
  if (!ref) return cli.die(
    'usage: replicate run <owner/name[:version]> [key=value ...] [--confirm] [--dry-run]\n' +
    '       replicate run black-forest-labs/flux-schnell prompt="a cat" --confirm'
  );

  const { owner, name, version: versionFromRef } = parseModelRef(ref);
  const versionOverride = str(flags.version) || versionFromRef;

  // Parse key=value inputs from remaining positional args
  const inputArgs = positional.slice(1);
  const inputs = parseInputs(inputArgs);

  // Determine version: explicit > from ref > from model latest_version
  let versionId = versionOverride;
  if (!versionId) {
    // Fetch model to get latest version — needed for POST /v1/predictions body
    try {
      const model = await api(token, 'GET', `/models/${owner}/${name}`);
      versionId = model.latest_version?.id;
    } catch (_) {
      // Non-fatal: model lookup failed, try without version (official model API path)
    }
  }

  // Build request body
  let reqBody;
  let endpoint;
  if (versionId) {
    // Standard path: POST /v1/predictions with explicit version
    reqBody = { version: versionId, input: inputs };
    endpoint = '/predictions';
  } else {
    // Official model path: POST /v1/models/<owner>/<name>/predictions
    reqBody = { input: inputs };
    endpoint = `/models/${owner}/${name}/predictions`;
  }

  const noWait = Boolean(flags['no-wait']);

  // ── Dry-run: print request body and exit without POSTing ─────────────────
  if (flags['dry-run']) {
    const dryOut = {
      endpoint: `POST https://api.replicate.com/v1${endpoint}`,
      body: reqBody,
    };
    if (!flags.json) {
      console.log(c.dim('Dry run — no prediction created.'));
      console.log(JSON.stringify(dryOut, null, 2));
    } else {
      cli.out(dryOut);
    }
    return;
  }

  // ── Confirmation guard: require --confirm before actually POSTing ─────────
  if (!flags.confirm) {
    const modelLabel = `${owner}/${name}` + (versionId ? ` (v:${versionId.slice(0, 16)}…)` : '');
    if (flags.json) {
      cli.out({
        preview: true,
        submitted: false,
        model: modelLabel,
        endpoint: `POST https://api.replicate.com/v1${endpoint}`,
        body: reqBody,
        message: 'Pass --confirm to create this prediction.',
      });
    } else {
      console.log('');
      console.log(c.yellow('  Preview — no prediction created yet.'));
      console.log(`  ${c.dim('model')}     ${modelLabel}`);
      console.log(`  ${c.dim('endpoint')}  POST /v1${endpoint}`);
      console.log(`  ${c.dim('inputs')}    ${JSON.stringify(inputs)}`);
      console.log('');
      console.log(`  Re-run with ${c.cyan('--confirm')} to create the prediction.`);
      console.log(`  Add ${c.cyan('--dry-run')} to print the full request body without POSTing.`);
    }
    return;
  }

  const preferHeader = noWait ? {} : { 'Prefer': 'wait=60' };

  // Progress always goes to stderr so stdout in --json mode stays clean JSON
  console.error(c.dim(`Creating prediction for ${owner}/${name}${versionId ? ` (v:${versionId.slice(0, 12)}…)` : ''}…`));

  let prediction = await createPrediction(token, endpoint, {
    body: reqBody,
    headers: preferHeader,
  });

  if (noWait) {
    if (flags.json) {
      cli.out(prediction);
      return;
    }
    console.log(`Prediction created: https://replicate.com/p/${prediction.id}  ${c.dim('(not waiting — use: replicate prediction get ' + prediction.id + ')')}`);
    return;
  }

  // If the Prefer: wait=60 sync response didn't finish, poll
  if (!TERMINAL_STATES.has(prediction.status)) {
    const { id } = prediction;
    try {
      prediction = await pollPrediction(token, prediction);
    } catch (err) {
      throw new Error(
        `${err.message}${err.status ? ` (HTTP ${err.status})` : ''}\n` +
        `  Prediction ${id} was created and may be billed. Follow it with \`replicate prediction get ${id}\`; do not run this again.`
      );
    }
  }

  if (flags.json) {
    cli.out(prediction);
    if (prediction.status !== 'succeeded') process.exit(1);
    return;
  }

  if (prediction.status === 'succeeded') {
    printOutput(prediction.output);
  } else if (prediction.status === 'failed') {
    console.error(c.red('Prediction failed') + (prediction.error ? `: ${prediction.error}` : ''));
    if (prediction.logs) {
      const logLines = prediction.logs.split('\n').slice(-20);
      console.error(c.dim(logLines.join('\n')));
    }
    process.exit(1);
  } else if (prediction.status === 'canceled') {
    console.error(c.yellow('Prediction was canceled.'));
    process.exit(1);
  }
}

async function cmdApi(token, positional, flags) {
  let method = 'GET', path;
  if (positional.length >= 2 && /^(GET|POST|PUT|PATCH|DELETE)$/i.test(positional[0])) {
    method = positional[0].toUpperCase();
    path = positional[1];
  } else {
    path = positional[0];
  }
  if (!path) return cli.die('usage: replicate api [METHOD] <path-or-url> [--data <json>] [--query k=v ...]');

  let body;
  const rawData = str(flags.data) || str(flags.d);
  if (rawData) {
    try { body = JSON.parse(rawData); } catch { body = rawData; }
  }

  const query = asList(flags.query).map((q) => {
    const [k, ...rest] = String(q).split('=');
    return [k, rest.join('=')];
  });

  const submits = method === 'POST' && path.split(/[?#]/)[0].split('/').filter(Boolean).at(-1) === 'predictions';
  const result = submits
    ? await submitPrediction(token, path, { body, query })
    : await api(token, method, path, { body, query });
  cli.out(result);
}

// ─── HELP ─────────────────────────────────────────────────────────────────────

const HELP = `
replicate — Replicate.com CLI client

USAGE
  replicate auth                       Show whether a token is stored or in the environment
  replicate auth login <token>         Store API token
  replicate auth logout                Remove stored token
  replicate auth token                 Show masked stored token

  replicate account                    Authenticated account info

  replicate model get <owner/name>     Model details
  replicate model versions <owner/name>    List versions
  replicate model schema <owner/name>  Input/output schema
  replicate models list                List public models (first page)
  replicate models search <query> [--limit n]   Search public models (beta)

  replicate prediction get <id>        Prediction details
  replicate prediction list            Your predictions
  replicate prediction cancel <id>     Cancel a prediction

  replicate training get <id>          Training details
  replicate training list              Your trainings

  replicate deployment list            Your deployments

  replicate hardware list              Available hardware SKUs

  replicate collections list           Curated model collections
  replicate collections get <slug>     Models in a collection

  replicate run <owner/name[:version]> [key=value ...] --confirm
    Create a prediction and wait for output.
    --confirm is required to actually POST (prevents accidental billable runs).
    --dry-run prints the resolved request body and exits without POSTing.
    It is submitted once. After a 5xx or a dropped connection the prediction may exist
    and be billed: check \`replicate prediction list\` before you run it again.
    Inputs are key=value. Any other --flag (--prompt x) exits 1 and submits nothing.

    Input values are auto-coerced: numbers, booleans (true/false), JSON ({...}/[...]),
    or strings. Use key:TYPE=value to force a specific type:
      prompt:str=00123      → string "00123"  (prevents number coercion)
      steps:num=5           → number 5
      enabled:bool=false    → boolean false
      opts:json={"k":1}     → object { k: 1 }

    Example: replicate run black-forest-labs/flux-schnell prompt="a cat" --confirm
    Flags: --json (emit raw JSON, nonzero exit on failure)  --no-wait
           --version <id> (override version)  --token <t>
           Without a value, or given twice, --version and --token exit 1 and submit nothing.
           --confirm  --dry-run

  replicate api [METHOD] <path-or-url> [--data '<json>'] [--query k=v ...]
    Authenticated raw API call. METHOD defaults to GET.
    Absolute URLs must target https://api.replicate.com (credential leak guard).
    A POST to .../predictions bills at once and is sent once. After a 5xx or a dropped
    connection, check \`replicate prediction list\` before you send it again.
    Example: replicate api /account
    Example: replicate api GET /models/stability-ai/sdxl

AUTH
  Token priority: --token <t>  |  REPLICATE_API_TOKEN env  |  stored token
  Stored in $XDG_STATE_HOME/replicate/auth.json (default ~/.local/state/replicate/)
  Get a token at https://replicate.com/account/api-tokens

FLAGS
  --json       Output raw JSON (--json + failed prediction → nonzero exit)
               --json, --confirm, --dry-run and --no-wait take no value and can stand
               anywhere: the next word stays an input
  --token <t>  Override token for this call
  --help       Show this help
`.trim();

// ─── main ─────────────────────────────────────────────────────────────────────

async function main() {
  const { positional, flags } = parseArgs(process.argv);
  // positional includes all positional words starting with the command.
  // rest = everything after the first word (sub-action + args).
  const cmd = positional[0];
  const rest = positional.slice(1);

  if (!cmd || flags.help || flags.h) return cli.help(HELP);

  // auth does not need a token
  if (cmd === 'auth') return await cmdAuth(rest, flags);

  // all other commands need a token — resolve it
  // --token may appear as a flag value; str() guards against bare boolean true
  const token = await getToken(str(flags.token));

  // normalize aliases so `replicate predictions` → `replicate prediction list`
  // and `replicate models` → `replicate model list`
  const sub0 = rest[0]; // first positional after the subcommand (e.g. "list", "get", …)

  try {
    switch (cmd) {
      // ── account ──
      case 'account':
      case 'whoami':
        return await cmdAccount(token, flags);

      // ── model(s) ──
      case 'model':
      case 'models': {
        const action = sub0;
        if (!action || action === 'list') return await cmdModelsList(token, flags);
        if (action === 'search')          return await cmdModelsSearch(token, rest[1], flags);
        if (action === 'get')             return await cmdModelGet(token, rest[1], flags);
        if (action === 'versions')        return await cmdModelVersions(token, rest[1], flags);
        if (action === 'schema')          return await cmdModelSchema(token, rest[1], flags);
        // `replicate models <owner/name>` — treat bare owner/name as "get"
        if (action && action.includes('/') && !['list','search','get','versions','schema'].includes(action))
          return await cmdModelGet(token, action, flags);
        return cli.die(`unknown model subcommand: ${action}\nRun 'replicate model --help' for usage.`);
      }

      // ── prediction(s) ──
      case 'prediction':
      case 'predictions': {
        const action = sub0;
        if (!action || action === 'list') return await cmdPredictionList(token, flags);
        if (action === 'get')             return await cmdPredictionGet(token, rest[1], flags);
        if (action === 'cancel')          return await cmdPredictionCancel(token, rest[1], flags);
        // bare id — treat as "get"
        if (action && /^[a-z0-9]{25,30}$/.test(action)) return await cmdPredictionGet(token, action, flags);
        return cli.die(`unknown prediction subcommand: ${action}`);
      }

      // ── training(s) ──
      case 'training':
      case 'trainings': {
        const action = sub0;
        if (!action || action === 'list') return await cmdTrainingList(token, flags);
        if (action === 'get')             return await cmdTrainingGet(token, rest[1], flags);
        if (action && /^[a-z0-9]{25,30}$/.test(action)) return await cmdTrainingGet(token, action, flags);
        return cli.die(`unknown training subcommand: ${action}`);
      }

      // ── deployment(s) ──
      case 'deployment':
      case 'deployments':
        return await cmdDeploymentList(token, flags);

      // ── hardware ──
      case 'hardware':
        return await cmdHardwareList(token, flags);

      // ── collections ──
      case 'collection':
      case 'collections': {
        const action = sub0;
        if (!action || action === 'list') return await cmdCollectionsList(token, flags);
        if (action === 'get')             return await cmdCollectionsGet(token, rest[1], flags);
        // bare slug
        if (action && !['list','get'].includes(action)) return await cmdCollectionsGet(token, action, flags);
        return cli.die(`unknown collections subcommand: ${action}`);
      }

      // ── run (alias for prediction create) ──
      case 'run':
        return await cmdRun(token, rest, flags);

      // ── raw API ──
      case 'api':
        return await cmdApi(token, rest, flags);

      default:
        // If the first positional looks like owner/name, treat as `model get`
        if (cmd.includes('/')) return await cmdModelGet(token, cmd, flags);
        return cli.die(`unknown command: ${cmd}\nRun 'replicate --help' for usage.`);
    }
  } catch (err) {
    cli.die(err.message + (err.status ? ` (HTTP ${err.status})` : ''), { prefix: 'replicate' });
  }
}

await main().catch((e) => {
  cli.die(e.message, { prefix: 'replicate' });
});
