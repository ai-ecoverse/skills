#!/usr/bin/env jsh
const cli = require('sliccy:cli');
const c = require('sliccy:color');
const exec = require('sliccy:exec');
const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');
const { randomUUID } = require('crypto');
const { parseArgs } = require('util');

const GRAPH = 'https://graph.microsoft.com/v1.0';
const CAPTURE_URL = 'https://excel.cloud.microsoft/';
const GRAPH_ORIGIN = 'https://graph.microsoft.com';
const PW_SESSION = 'excel-token';
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

// ---------------------------------------------------------------- arg parse ---
function readArgs() {
  try {
    return parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: {
        id: { type: 'boolean' },
        out: { type: 'string' },
        sheet: { type: 'string' },
        data: { type: 'string' },
        top: { type: 'string' },
        token: { type: 'string' },
        refresh: { type: 'boolean' },
        reveal: { type: 'boolean' },
        confirm: { type: 'boolean' },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (err) {
    cli.die(err.message);
  }
}
const { positionals, values: flags } = readArgs();
const [cmd, ...rest] = positionals;

// ------------------------------------------------------------------- output ---
function out(v) {
  if (typeof v === 'string') { process.stdout.write(v.replace(/\n$/, '') + '\n'); return; }
  process.stdout.write(JSON.stringify(v, null, 2) + '\n');
}
function done(value, msg) {
  if (flags.json) out(value);
  else process.stdout.write(c.green('\u2713') + ' ' + msg + '\n');
}
function human(bytes) {
  if (bytes == null) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, n = bytes;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${i === 0 ? n : n.toFixed(1)}${u[i]}`;
}

// ----------------------------------------------------------- token handling ---
function decodeExp(tok) {
  try {
    const p = tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const j = JSON.parse(Buffer.from(p, 'base64').toString('utf8'));
    return { exp: j.exp || 0, upn: j.upn || j.unique_name || '', scp: j.scp || '' };
  } catch { return { exp: 0, upn: '', scp: '' }; }
}

function expiry(exp) {
  return exp ? new Date(exp * 1000).toISOString() : null;
}

function tokenFile() {
  const base = process.env.XDG_STATE_HOME || path.join(process.env.HOME || os.homedir(), '.local', 'state');
  return path.join(base, 'xlsx', 'excel-token.json');
}

async function readCache() {
  try {
    return JSON.parse(await fs.promises.readFile(tokenFile(), 'utf8'));
  } catch { return null; }
}
async function writeCache(obj) {
  const file = tokenFile();
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await fs.promises.chmod(path.dirname(file), 0o700);
    await fs.promises.writeFile(tmp, JSON.stringify(obj), { mode: 0o600 });
    await fs.promises.rename(tmp, file);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    cli.warn(`the token is not cached: ${err.message}`);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function within(promise, ms, fallback) {
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r(fallback), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function pw(...args) {
  return exec.spawn(['playwright-cli', '-s', PW_SESSION, ...args]);
}

function bearerFromHar(har) {
  const entries = (har && har.log && har.log.entries) || [];
  for (const e of entries) {
    const req = e.request || {};
    if (req.method === 'OPTIONS' || !String(req.url || '').startsWith(GRAPH_ORIGIN + '/')) continue;
    for (const h of req.headers || []) {
      if (String(h.name || '').toLowerCase() !== 'authorization') continue;
      const bear = String(h.value || '').trim().match(/^Bearer\s+([A-Za-z0-9._-]+)$/);
      if (bear) return bear[1];
    }
  }
  return null;
}

function startHarHolder(tab, file) {
  const args = ['-s', PW_SESSION, 'har-start', '--tab', tab, '--url-filter', `${GRAPH_ORIGIN}/**`, '--include-credentials', file];
  const child = childProcess.spawn('playwright-cli', args, { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  let markReady;
  const ready = new Promise((r) => { markReady = r; });
  child.stdout.on('data', (chunk) => {
    out += chunk;
    for (const line of out.split('\n')) {
      try { if (JSON.parse(line).event === 'ready') markReady(true); } catch {}
    }
  });
  child.stderr.on('data', (chunk) => { err += chunk; });
  const done = new Promise((r) => {
    const finish = () => { markReady(false); r(); };
    child.on('error', (e) => { err += String(e && e.message); finish(); });
    child.on('close', finish);
  });
  return { ready, done, child, stderr: () => err };
}

async function recordToken(tab, har, holder) {
  try {
    if (!(await within(holder.ready, 30000, false))) {
      await within(holder.done, 2000);
      return { problem: `could not start a HAR recording:\n${holder.stderr()}` };
    }
    await pw('eval', `location.href = ${JSON.stringify(CAPTURE_URL)}`, '--tab', tab);
    const probe = `performance.getEntriesByType('resource').some((e) => e.name.startsWith(${JSON.stringify(GRAPH_ORIGIN + '/')}))`;
    for (let i = 0; i < 40; i++) {
      await sleep(1500);
      const seen = await pw('eval', probe, '--tab', tab);
      if ((seen.stdout || '').trim() === 'true') { await sleep(1500); break; }
    }
    holder.child.stdin.end();
    if ((await within(holder.done, 15000, 'late')) === 'late') {
      return { problem: 'the HAR recording did not finish writing within 15s; retry with --refresh, or pass --token <jwt> / EXCEL_GRAPH_TOKEN.' };
    }
    if (!fs.existsSync(har)) return {};
    return { token: bearerFromHar(JSON.parse(await fs.promises.readFile(har, 'utf8'))) };
  } catch (err) {
    return { problem: `the token capture failed: ${err.message}` };
  }
}

const openedTab = ({ stdout }) => ((stdout || '').match(/targetId:\s*([A-F0-9]+)/) || [])[1];

function onSignals(stop) {
  const handlers = Object.entries(SIGNALS).map(([signal, code]) => [signal, () => stop(code)]);
  for (const [signal, handler] of handlers) process.once(signal, handler);
  return () => {
    for (const [signal, handler] of handlers) process.off(signal, handler);
  };
}

async function captureToken() {
  const opening = pw('open', 'about:blank');
  let closing = null;
  const closeTab = () => {
    closing ??= opening
      .then((opened) => openedTab(opened) && pw('tab-close', '--tab', openedTab(opened)))
      .catch(() => {});
    return within(closing, 8000);
  };
  let wipe = () => {};
  let stopping = null;
  const ignoreSignals = onSignals((code) => {
    stopping ??= (async () => {
      wipe();
      await closeTab();
      process.exit(code);
    })();
  });
  const opened = await opening;
  await stopping;
  const tab = openedTab(opened);
  if (!tab) cli.die(`could not open a capture tab:\n${opened.stderr || opened.stdout}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'excel-har-'));
  const har = path.join(dir, 'capture.har');
  const holder = startHarHolder(tab, har);
  wipe = () => {
    holder.child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  };
  process.on('exit', wipe);
  const { token, problem } = await recordToken(tab, har, holder);
  await stopping;
  wipe();
  await closeTab();
  ignoreSignals();
  await stopping;
  if (problem) cli.die(problem);
  if (!token) {
    cli.die(
      'could not capture a Graph token. Make sure you are signed into Microsoft 365\n' +
      '       in this browser (open ' + CAPTURE_URL + ' and confirm it loads your files),\n' +
      '       or pass one explicitly with --token <jwt> / EXCEL_GRAPH_TOKEN.'
    );
  }
  return token;
}

let _token;
function cacheToken(t) {
  _token = t;
  return t;
}
async function getToken() {
  if (_token) return _token;
  if (flags.token) return cacheToken(String(flags.token));
  if (process.env.EXCEL_GRAPH_TOKEN) return cacheToken(process.env.EXCEL_GRAPH_TOKEN);

  const now = Math.floor(Date.now() / 1000);
  if (!flags.refresh) {
    const cached = await readCache();
    if (cached && cached.token && cached.exp - now > 120) return cacheToken(cached.token);
  }
  const token = await captureToken();
  const { exp } = decodeExp(token);
  await writeCache({ token, exp });
  return cacheToken(token);
}

// ------------------------------------------------------------- graph client ---
async function graph(path, opts = {}) {
  const url = path.startsWith('http') ? path : GRAPH + path;
  const token = await getToken();
  const headers = { Authorization: `Bearer ${token}`, ...(opts.headers || {}) };
  let body = opts.body;
  if (body && typeof body === 'object' && !(body instanceof Uint8Array) && !Buffer.isBuffer(body)) {
    body = JSON.stringify(body);
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
  }
  const res = await fetch(url, { method: opts.method || 'GET', headers, body });
  if (res.status === 404 && opts.missingOk) return null;
  if (!res.ok) {
    let detail = '';
    try { detail = JSON.stringify((await res.json()).error); } catch { try { detail = await res.text(); } catch {} }
    cli.die(`graph ${res.status} ${res.statusText} on ${opts.method || 'GET'} ${path}\n       ${detail}`);
  }
  if (opts.binary) return Buffer.from(await res.arrayBuffer());
  if (res.status === 204) return null;
  const ct = res.headers.get('content-type') || '';
  return ct.includes('json') ? res.json() : res.text();
}

// -------------------------------------------------------- drive addressing ---
// A target is either a drive PATH ("/Reports/Q3.xlsx", "Q3.xlsx") or an item ID
// (opaque, e.g. "01YELWHJ..."). We treat it as an ID when --id is passed or the
// string looks like a bare Graph item id; otherwise as a path.
function looksLikeId(s) {
  return !s.includes('/') && !s.includes('.') && /^[A-Za-z0-9]{20,}$/.test(s);
}
function encPath(p) {
  return String(p).replace(/^\/+/, '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
}
function ref(target) {
  const byId = flags.id || looksLikeId(target);
  const p = byId ? null : encPath(target);
  return {
    byId,
    empty: !byId && p === '',
    meta: byId ? `/me/drive/items/${target}` : p === '' ? '/me/drive/root' : `/me/drive/root:/${p}`,
    content: byId ? `/me/drive/items/${target}/content` : `/me/drive/root:/${p}:/content`,
    children: byId ? `/me/drive/items/${target}/children` : p === '' ? '/me/drive/root/children' : `/me/drive/root:/${p}:/children`,
  };
}

const SELECT = '$select=id,name,size,file,folder,webUrl,lastModifiedDateTime,parentReference';

// Follow @odata.nextLink, collecting up to `limit` items (Infinity = all pages).
async function graphList(firstUrl, limit = Infinity) {
  const items = [];
  let url = firstUrl;
  while (url && items.length < limit) {
    const data = await graph(url);
    for (const it of data.value || []) {
      items.push(it);
      if (items.length >= limit) break;
    }
    url = data['@odata.nextLink'] || null; // absolute URL; graph() passes it through
  }
  return items;
}
function topLimit(fallback) {
  const n = flags.top != null ? parseInt(flags.top, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
function fmtItem(it) {
  const kind = it.folder ? c.cyan('dir ') : 'file';
  const size = it.folder ? `${it.folder.childCount ?? ''} item(s)` : human(it.size);
  return `${kind}  ${c.bold(it.name)}  ${c.dim(size)}  ${c.dim(it.id)}`;
}

// --------------------------------------------------------------- commands ---
async function cmdWhoami() {
  const me = await graph('/me?$select=displayName,userPrincipalName,mail,jobTitle,id');
  const { exp, scp } = decodeExp(await getToken());
  if (flags.json) return out({ ...me, tokenExpires: expiry(exp), scopes: scp.split(' ') });
  out(`${c.bold(me.displayName)}  <${me.mail || me.userPrincipalName}>`);
  out(c.dim(`  ${me.jobTitle || ''}  id ${me.id}`));
  out(c.dim(`  token valid until ${expiry(exp) || 'an unknown time'}`));
}

async function cmdLs(target) {
  const r = ref(target || '');
  // Default to ALL items (paginating), or cap at --top. Page size is bounded by
  // Graph's 200 max, so a folder with >200 children is no longer truncated.
  const limit = topLimit(Infinity);
  const pageSize = Number.isFinite(limit) ? Math.min(limit, 200) : 200;
  const items = await graphList(`${r.children}?${SELECT}&$top=${pageSize}&$orderby=name`, limit);
  if (flags.json) return out(items);
  if (!items.length) { out(c.dim('(empty)')); return; }
  for (const it of items) out(fmtItem(it));
  out(c.dim(`\n${items.length} item(s)`));
}

async function cmdInfo(target) {
  if (!target) cli.die('a path or id is required: excel info <path|id>');
  const it = await graph(`${ref(target).meta}?${SELECT}`);
  if (flags.json) return out(it);
  out(fmtItem(it));
  out(c.dim(`  modified ${it.lastModifiedDateTime}`));
  out(c.dim(`  web      ${it.webUrl}`));
}

async function cmdSearch(query) {
  if (!query) cli.die('a query is required: excel search <query>');
  const q = encodeURIComponent(query.replace(/'/g, "''"));
  const limit = topLimit(25);
  const items = await graphList(`/me/drive/root/search(q='${q}')?${SELECT}&$top=${Math.min(limit, 200)}`, limit);
  if (flags.json) return out(items);
  if (!items.length) { out(c.dim('no matches')); return; }
  for (const it of items) out(fmtItem(it));
  out(c.dim(`\n${items.length} match(es)`));
}

async function cmdDownload(target) {
  if (!target) cli.die('a path or id is required: excel download <path|id> [--out FILE]');
  const r = ref(target);
  const it = await graph(`${r.meta}?$select=id,name,size,folder`);
  if (it.folder) cli.die(`${it.name} is a folder, not a file`);
  const outPath = flags.out || it.name;
  const buf = await graph(r.content, { binary: true });
  await fs.promises.writeFile(outPath, buf);
  done(
    { file: path.resolve(outPath), id: it.id, name: it.name, size: buf.length },
    `downloaded ${c.bold(it.name)} \u2192 ${outPath} (${human(it.size)})`
  );
}

function stopUnconfirmed(action, item, facts, hint) {
  if (flags.json) {
    out({ dryRun: true, action, item });
  } else {
    out(`would ${action}:`);
    out(`  ${fmtItem(item)}`);
    out(c.dim(`  modified ${item.lastModifiedDateTime}`));
    out(c.dim(`  web      ${item.webUrl}`));
    if (facts) out(`  ${facts}`);
  }
  cli.die(`nothing was changed; ${hint}`);
}

async function guardOverwrite(remotePath, size) {
  const existing = await graph(`${ref(remotePath).meta}?${SELECT}`, { missingOk: true });
  if (!existing) return;
  if (existing.folder) cli.die(`${remotePath} is a folder; give the path of the file to write`);
  stopUnconfirmed(
    'replace',
    existing,
    `with the new content (${human(size)})`,
    'run the same command with --confirm to replace the file'
  );
}

async function upload(bytes, remotePath) {
  if (!flags.confirm) await guardOverwrite(remotePath, bytes.length);
  const item = await graph(`${ref(remotePath).content}?${SELECT}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  done(item, `uploaded ${c.bold(item.name)} (${human(item.size ?? bytes.length)}) \u2192 ${item.webUrl}`);
}

async function cmdUpload(localFile, remote) {
  if (!localFile) cli.die('a local file is required: excel upload <localfile> [remotepath]');
  if (!(fs.existsSync(localFile))) cli.die(`no such local file: ${localFile}`);
  await upload(await fs.promises.readFile(localFile), remote || `/${path.basename(localFile)}`);
}

async function cmdRm(target) {
  if (!target) cli.die('a path or id is required: excel rm <path|id>');
  if (rest.length > 1) cli.die(`excel rm takes one target; quote a path with spaces (got: ${rest.join(', ')})`);
  const it = await graph(`${ref(target).meta}?${SELECT},root`);
  if (it.root) cli.die('that is the root of the drive; excel rm does not delete it');
  if (!flags.confirm) {
    const facts = it.folder ? `with everything inside it (${human(it.size)})` : '';
    stopUnconfirmed('delete', it, facts, `to delete it, run: excel rm --id '${it.id}' --confirm`);
  }
  await graph(`/me/drive/items/${encodeURIComponent(it.id)}`, { method: 'DELETE' });
  done({ deleted: target, id: it.id, name: it.name }, `deleted ${c.bold(it.name)}  ${c.dim(it.id)}`);
}

async function cmdMkdir(target) {
  if (!target) cli.die('a folder path is required: excel mkdir <path>');
  const clean = encPath(target).split('/').map(decodeURIComponent);
  const name = clean.pop();
  const parent = clean.length ? `/me/drive/root:/${clean.map(encodeURIComponent).join('/')}:/children` : '/me/drive/root/children';
  const it = await graph(parent, {
    method: 'POST',
    body: { name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' },
  });
  done(it, `created folder ${c.bold(it.name)}  ${c.dim(it.webUrl)}`);
}

async function cmdOpen(target) {
  if (!target) cli.die('a path or id is required: excel open <path|id>');
  const it = await graph(`${ref(target).meta}?$select=name,webUrl`);
  if (!it.webUrl) cli.die(`${target} has no web URL`);
  const opened = await exec.spawn(['playwright-cli', 'open', it.webUrl]);
  if (opened.exitCode !== 0) cli.die(`could not open ${it.webUrl}:\n${opened.stderr || opened.stdout}`);
  done({ name: it.name, webUrl: it.webUrl }, `opened ${c.bold(it.name)} in the browser`);
}

async function buildWorkbook() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'excel-new-'));
  try {
    const file = path.join(dir, 'new.xlsx');
    const sheet = flags.sheet ? ['--sheet', flags.sheet] : [];
    const r = await exec.spawn(['xlsx', 'create', file, '--data', flags.data, ...sheet]);
    return r.exitCode === 0
      ? { bytes: fs.readFileSync(file) }
      : { problem: `xlsx create failed:\n${r.stderr || r.stdout}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function cmdNew(remote) {
  if (!remote) cli.die('a remote path is required: excel new <remotepath.xlsx> --data <src>');
  if (!flags.data) cli.die('--data is required (same format as `xlsx create`)');
  const { bytes, problem } = await buildWorkbook();
  if (problem) cli.die(problem);
  await upload(bytes, remote);
}

async function cmdToken() {
  if (flags.reveal && flags.token) cli.die('--reveal prints the captured token; it never repeats one given with --token');
  if (flags.reveal && process.env.EXCEL_GRAPH_TOKEN) {
    cli.die('--reveal prints the captured token; it never repeats the one in EXCEL_GRAPH_TOKEN. Unset that variable first');
  }
  const token = await getToken();
  const { exp, upn, scp } = decodeExp(token);
  if (exp && exp * 1000 <= Date.now()) cli.die('the token has expired; run excel token --refresh');
  if (flags.reveal) return out(flags.json ? { token, expires: expiry(exp) } : token);
  if (flags.json) return out({ account: upn, expires: expiry(exp), scopes: scp.split(' ') });
  out(`${c.bold(upn)}  ${c.dim(`token valid until ${expiry(exp) || 'an unknown time'}`)}`);
  out(c.dim(`  scopes ${scp}`));
}

// ------------------------------------------------------------------- help ---
const HELP = `${c.bold('excel')} — Excel Online / OneDrive file CRUD via Microsoft Graph

${c.bold('USAGE')}
  excel <command> [args] [flags]

${c.bold('COMMANDS')}
  ls [path]                       List a folder (root if omitted)
  info <path|id>                  Show metadata for a file or folder
  search <query>                  Search your OneDrive
  download <path|id> [--out F]    Download a file (default: same name locally)
  upload <localfile> [remotepath] Upload a file (default: /<basename>);
                                  replacing one needs --confirm
  new <remotepath.xlsx> --data S  Build a workbook (via xlsx) and upload it;
                                  replacing one needs --confirm
  mkdir <path>                    Create a folder
  rm <path|id> --confirm          Delete a file, or a folder with all it holds
  open <path|id>                  Open the item in the browser (Excel for the Web)
  whoami                          Show the signed-in account + token expiry
  token [--refresh]               Show the Graph token's account, expiry and scopes

${c.bold('ADDRESSING')}
  Targets are drive PATHS ("/Reports/Q3.xlsx", "Q3.xlsx") or item IDs.
  Bare id-looking strings are auto-detected; force with --id.

${c.bold('FLAGS')}
  --id                Treat the target as an item ID, not a path
  --out <file>        download: local output path
  --sheet <name>      new: sheet name (default Sheet1)
  --data <src>        new: workbook data (JSON / @file.json / @file.csv)
  --top <n>           ls/search: max results
  --confirm           rm, and upload/new over an existing file: do it. Without it
                      they show the item at stake, change nothing and exit 1
  --token <jwt>       Use an explicit Graph token (skips capture + cache)
  --refresh           Force a fresh token capture (ignore the cache)
  --reveal            token: print the token itself, for another program to read.
                      Not for agents: what a command prints is in their transcript.
                      Only a captured token: exits 1 with --token or EXCEL_GRAPH_TOKEN
  --json              Machine-readable JSON output

${c.bold('AUTH')}
  On first use (and after ~1h) excel opens a throwaway Excel-for-the-Web tab,
  borrows the delegated Graph token Excel itself uses, caches it in
  $XDG_STATE_HOME/xlsx (default ~/.local/state/xlsx), and closes the tab. You must
  be signed into Microsoft 365 in the browser. No admin approval.

${c.bold('EXAMPLES')}
  excel ls
  excel ls /Reports
  excel search budget
  excel download /Reports/Q3.xlsx --out ./q3.xlsx
  excel upload ./q3.xlsx /Reports/Q3.xlsx --confirm
  excel new /Reports/new.xlsx --data '[["Name","Value"],["foo",42]]'
  excel open /Reports/Q3.xlsx
  excel rm /Reports/old.xlsx            # shows what would go
  excel rm /Reports/old.xlsx --confirm
`;

// ------------------------------------------------------------------ router ---
async function main() {
  if (!cmd || flags.help || cmd === 'help') cli.help(HELP);
  switch (cmd) {
    case 'ls': case 'list': return cmdLs(rest[0]);
    case 'info': case 'stat': return cmdInfo(rest[0]);
    case 'search': case 'find': return cmdSearch(rest.join(' '));
    case 'download': case 'dl': case 'get': return cmdDownload(rest[0]);
    case 'upload': case 'put': return cmdUpload(rest[0], rest[1]);
    case 'new': case 'create': return cmdNew(rest[0]);
    case 'mkdir': return cmdMkdir(rest[0]);
    case 'rm': case 'delete': case 'del': return cmdRm(rest[0]);
    case 'open': return cmdOpen(rest[0]);
    case 'whoami': case 'me': return cmdWhoami();
    case 'token': return cmdToken();
    default: cli.die(`unknown command "${cmd}" (run \`excel help\`)`);
  }
}

try {
  await main();
} catch (err) {
  cli.die(err.message);
}
