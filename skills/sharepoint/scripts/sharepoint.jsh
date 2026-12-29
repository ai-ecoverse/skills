#!/usr/bin/env jsh
// sharepoint.jsh — Microsoft SharePoint CLI for SLICC agents (read-only)
// Uses MSAL tokens from an open Microsoft 365 browser tab, same extraction
// strategy as the `outlook` skill's outlook.jsh, retargeted at the Graph API
// (graph.microsoft.com) instead of the Outlook REST API.
//
// Usage: sharepoint <command> [args] [--flags]
//
// Commands:
//   sites        Search sites by name
//   site         Resolve a SharePoint URL to a site id
//   drives       List document libraries on a site
//   files        List files/folders in a library
//   read         Read a file's content as text
//   download     Download a file
//   search       Search files/pages/list items
//   lists        List SharePoint lists on a site
//   list-items   List items in a SharePoint list

const browser = require('sliccy:browser');
const C = require('sliccy:color');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  isSharePointHostname,
  parseSiteUrl,
  buildScopedSearchQuery,
} = require('./helpers.js');

const GRAPH_BASE = 'https://graph.microsoft.com/v1.0';
const STATE_DIR = path.join(
  process.env.XDG_STATE_HOME || path.join(process.env.HOME || os.homedir(), '.local', 'state'),
  'sharepoint'
);
const TOKEN_PATH = path.join(STATE_DIR, 'token');
// Any of these tabs can carry an MSAL token whose audience includes
// graph.microsoft.com — SharePoint and the M365 app launcher mint one
// directly, and an open Outlook tab's token frequently does too (same tenant,
// overlapping scope grant), so it's included as a fallback discovery target.
//
// `browser.findTab({ domain })` matches the tab's hostname EXACTLY — it does
// NOT do suffix/substring matching. That's fine for fixed hosts like
// outlook.office.com, but every SharePoint tenant has a different hostname
// (<tenant>.sharepoint.com), so a literal 'sharepoint.com' entry here never
// matches a real tab. Use `urlMatch` (regex) for the wildcard SharePoint case
// instead, and exact `domain` for the fixed Microsoft hosts.
//
// Strategy 2 (network capture in a tab of its own) still needs a real *.sharepoint.com
// tab — Outlook/M365 hosts do not serve `/_layouts/15/sharepoint.aspx/*`.
const M365_EXACT_DOMAINS = [
  'outlook.office.com',
  'outlook.cloud.microsoft',
  'myapps.microsoft.com',
  'office.com',
];
const SHAREPOINT_URL_MATCH = /(^https:\/\/[^/]+\.sharepoint\.com)|(^https:\/\/[^/]+\.sharepoint-df\.com)/i;

// ─── Argument parsing ─────────────────────────────────────────────────────────

const { positional: _allPositional, flags } = process.argv.parseFlags();
const subcommand = _allPositional[0] || '';
const positional = _allPositional.slice(1);

// ─── Helpers ──────────────────────────────────────────────────────────────────

function die(msg) {
  console.error(msg);
  process.exit(1);
}

function out(data) {
  console.log(JSON.stringify(data, null, 2));
}

function positiveInt(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function trunc(s, n) {
  s = String(s == null ? '' : s);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function fmtBytes(n) {
  if (n == null) return '';
  const num = Number(n);
  if (!Number.isFinite(num)) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = num;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)}${units[i]}`;
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

// ─── Browser tab discovery ────────────────────────────────────────────────────

let _tab = null;

async function findM365Tab() {
  if (_tab) return _tab;
  // Wildcard SharePoint tenant hostname first — this is the common case for
  // this skill.
  const spTab = await browser.findTab({ urlMatch: SHAREPOINT_URL_MATCH });
  if (spTab) {
    _tab = spTab;
    return _tab;
  }
  for (const domain of M365_EXACT_DOMAINS) {
    const tab = await browser.findTab({ domain });
    if (tab) {
      _tab = tab;
      return _tab;
    }
  }
  return null;
}

// ─── Token extraction (mirrors outlook.jsh's two-strategy approach) ──────────
// Strategy 1: legacy plaintext MSAL cache — read localStorage entries whose key
// mentions an accesstoken and whose target/resource includes graph.microsoft.com.
// Strategy 2: encrypted-cache clients — record a live Authorization header whose
// decoded JWT `aud` targets graph.microsoft.com.

function readMsalCache() {
  let best = null;
  let bestScopes = 0;
  for (const key of Object.keys(localStorage)) {
    if (!key.includes('accesstoken') || !key.includes('graph.microsoft.com')) continue;
    try {
      const entry = JSON.parse(localStorage.getItem(key));
      const scopes = (entry.target || '').split(' ').length;
      const live = !(Number.parseInt(entry.expiresOn || 0, 10) * 1000 < Date.now());
      if (entry.secret && live && scopes > bestScopes) {
        best = entry.secret;
        bestScopes = scopes;
      }
    } catch {}
  }
  return best;
}

async function extractTokenFromCache(tab) {
  const token = await browser.eval(tab, readMsalCache).catch(() => null);
  return typeof token === 'string' && token ? token : null;
}

function decodeJwtPayload(tok) {
  try {
    const parts = tok.split('.');
    if (parts.length !== 3) return null;
    let s = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = s.length % 4;
    if (pad) s += '===='.slice(pad);
    return JSON.parse(Buffer.from(s, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

const TOKEN_EXP_SAFETY_MARGIN_MS = 60 * 1000;

// A Graph-audience token can still lack Sites/Files scopes (e.g. a
// Mail.Read-only token from Outlook that happens to be minted against
// `.default` for the same tenant). A token with no `scp` claim is still
// accepted — nothing to judge it by — mirroring outlook.jsh's own gate.
const SITE_SCOPE_RES = [
  /^sites\./i,
  /^files\./i,
  /(?:^|\/)\.default$/i,
];

function hasSiteScope(claims) {
  const scp = claims && claims.scp;
  if (!scp) return true;
  return String(scp)
    .split(/\s+/)
    .filter(Boolean)
    .some((scope) => SITE_SCOPE_RES.some((re) => re.test(scope)));
}

function isFreshBearerCandidate(candidate) {
  if (!candidate || candidate.split('.').length !== 3) return false;
  const claims = decodeJwtPayload(candidate);
  if (!claims) return false;
  if (!claims.aud || String(claims.aud).indexOf('graph.microsoft.com') === -1) return false;
  if (!hasSiteScope(claims)) return false;
  if (!claims.exp) return false;
  return claims.exp * 1000 > Date.now() + TOKEN_EXP_SAFETY_MARGIN_MS;
}

// Strategy 2 — CDP-level network capture, NOT an in-page fetch/XHR hook.
//
// - The classic SharePoint site UI (the page the user actually has open)
//   talks almost entirely to its own `_api/web/...` REST surface —
//   cookie/SPO-context authenticated, no bearer JWT at all — and only
//   touches `graph.microsoft.com` incidentally. Never click or navigate the
//   user's own tab to force such a call: it visibly moves their page.
// - The SharePoint "shell" pages under `/_layouts/15/sharepoint.aspx/*`
//   (Build, admin panels, etc.) DO reliably call
//   `GET https://graph.microsoft.com/v1.0/me?...` once on load, as part of
//   their own boot sequence — confirmed empirically, deterministic across
//   repeated navigations to that URL.
const CAPTURE_MS = 8000;

function playwright(args, dir) {
  return spawn('playwright-cli', args, {
    env: { ...process.env, XDG_STATE_HOME: dir, XDG_CONFIG_HOME: dir },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
}

function closed(child) {
  return new Promise((resolve) => {
    child.on('error', resolve);
    child.on('close', resolve);
  });
}

function recordGraphTraffic(url, dir) {
  const child = playwright(
    ['record', url, '--filter', 'https://graph.microsoft.com/**', '--include-credentials'],
    dir
  );
  const recording = { child, tab: null, har: null };
  let text = '';
  let ready = false;
  let timer = setTimeout(() => child.kill('SIGKILL'), 4 * CAPTURE_MS);
  child.stdout.on('data', (chunk) => {
    text += chunk;
    if (ready || !text.includes('\n')) return;
    ready = true;
    clearTimeout(timer);
    try {
      const event = JSON.parse(text.slice(0, text.indexOf('\n')));
      recording.tab = event.tab;
      recording.har = event.path;
    } catch {}
    timer = setTimeout(() => child.stdin.end(), CAPTURE_MS);
  });
  recording.done = closed(child).then(() => clearTimeout(timer));
  return recording;
}

async function bearerFromHar(file) {
  const har = JSON.parse(await fs.promises.readFile(file, 'utf8'));
  for (const { request } of har.log.entries.reverse()) {
    const header = request.headers.find((h) => /^authorization$/i.test(h.name));
    const candidate = header?.value.replace(/^bearer\s+/i, '').trim();
    if (isFreshBearerCandidate(candidate)) return candidate;
  }
  return null;
}

async function captureTokenFromNetwork(tab) {
  let hostname;
  try {
    hostname = new URL(await browser.eval(tab, 'location.href')).hostname;
  } catch {
    return null;
  }
  // The shell URL is SPO-only: on an Outlook/M365 host it is a 404 that never
  // mints a Graph bearer, so skip strategy 2 there.
  if (!isSharePointHostname(hostname)) return null;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sharepoint-'));
  const recording = recordGraphTraffic(`https://${hostname}/_layouts/15/sharepoint.aspx/build`, dir);
  const wipe = () => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (recording.har) fs.rmSync(path.dirname(recording.har), { recursive: true, force: true });
  };
  const closeTab = async () => {
    if (recording.tab) await closed(playwright(['tab-close', '--tab', recording.tab], dir));
  };
  let stopping = null;
  const stop = async (code) => {
    recording.child.kill('SIGKILL');
    await recording.done;
    await closeTab();
    wipe();
    process.exit(code);
  };
  const interrupted = (code) => () => {
    stopping ||= stop(code);
  };
  const onInt = interrupted(130);
  const onTerm = interrupted(143);
  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);
  try {
    await recording.done;
    await stopping;
    return recording.har ? await bearerFromHar(recording.har) : null;
  } catch {
    return null;
  } finally {
    await closeTab();
    wipe();
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
  }
}

async function readSavedToken() {
  try {
    const saved = (await fs.promises.readFile(TOKEN_PATH, 'utf8')).trim();
    return isFreshBearerCandidate(saved) ? saved : null;
  } catch {
    return null;
  }
}

async function saveToken(token) {
  await fs.promises.mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
  await fs.promises.chmod(STATE_DIR, 0o700);
  const tmp = `${TOKEN_PATH}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.promises.writeFile(tmp, token, { mode: 0o600 });
    await fs.promises.rename(tmp, TOKEN_PATH);
  } catch (e) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

let _browserProblem = '';

async function acquireToken() {
  const tab = await findM365Tab().catch((e) => {
    _browserProblem = e.message;
    return null;
  });
  const usable = (token) => token && !_rejectedTokens.has(token);
  const cached = tab && (await extractTokenFromCache(tab));
  if (usable(cached)) {
    await saveToken(cached);
    return cached;
  }
  const saved = await readSavedToken();
  if (usable(saved)) return saved;
  const captured = tab && (await captureTokenFromNetwork(tab));
  if (!usable(captured)) return null;
  await saveToken(captured);
  return captured;
}

async function getToken() {
  const token = await acquireToken();
  if (token) return token;

  die(
    'Could not extract a SharePoint/Graph token. Open a SharePoint site (e.g. ' +
    'https://<tenant>.sharepoint.com) in your browser and try again. An Outlook ' +
    'tab alone is enough only when its MSAL cache still holds a plaintext Graph ' +
    'token with Sites/Files scopes — otherwise a SharePoint tab is required. If ' +
    'a SharePoint tab is open and this still fails, the signed-in token may lack ' +
    'Sites.Read.All/Files.Read.All — check with your tenant admin.' +
    (_browserProblem ? `\n(browser: ${_browserProblem})` : '')
  );
}

// ─── API client (auth-retry mirrors outlook.jsh's withAuthRetry) ─────────────

const AUTH_RETRY_STATUSES = [401, 403];
const _rejectedTokens = new Set();
let _refreshedToken = null;

function effectiveToken(token) {
  return _refreshedToken && _rejectedTokens.has(token) ? _refreshedToken : token;
}

async function reacquireToken(badToken) {
  if (badToken) {
    _rejectedTokens.add(badToken);
    try {
      if ((await fs.promises.readFile(TOKEN_PATH, 'utf8')).trim() === badToken) {
        await fs.promises.rm(TOKEN_PATH);
      }
    } catch { /* no cache file, or not writable */ }
  }
  let fresh = null;
  try {
    fresh = await acquireToken();
  } catch { /* no usable tab */ }
  if (!fresh) return null;
  _refreshedToken = fresh;
  return fresh;
}

async function httpError(res) {
  const body = await res.text();
  let msg = body;
  let code = null;
  try {
    const parsed = JSON.parse(body);
    msg = parsed.error?.message || body;
    code = parsed.error?.code || null;
  } catch { /* non-JSON error body */ }
  if (!String(msg).trim()) msg = res.statusText || 'request failed';
  const err = new Error(`HTTP ${res.status}: ${msg}`);
  err.status = res.status;
  err.code = code;
  return err;
}

async function withAuthRetry(token, attempt) {
  const first = effectiveToken(token);
  let res = await attempt(first);
  if (!res.ok && AUTH_RETRY_STATUSES.includes(res.status)) {
    const fresh = await reacquireToken(first);
    if (fresh) {
      try { await res.text(); } catch { /* drain discarded body */ }
      res = await attempt(fresh);
    }
  }
  return res;
}

async function graphGet(token, path, params) {
  let url = path.startsWith('http') ? path : `${GRAPH_BASE}${path}`;
  if (params) {
    const qs = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    if (qs) url += (url.includes('?') ? '&' : '?') + qs;
  }
  const res = await withAuthRetry(token, (bearer) =>
    fetch(url, {
      headers: {
        Authorization: `Bearer ${bearer}`,
        Accept: 'application/json',
      },
    })
  );
  if (!res.ok) throw await httpError(res);
  return res.json();
}

// Raw bytes — used by `download` and non-JSON `read` content fetches.
async function graphGetBinary(token, path) {
  const url = path.startsWith('http') ? path : `${GRAPH_BASE}${path}`;
  const res = await withAuthRetry(token, (bearer) =>
    fetch(url, { headers: { Authorization: `Bearer ${bearer}` } })
  );
  if (!res.ok) throw await httpError(res);
  return res;
}

async function graphPost(token, path, body) {
  const url = path.startsWith('http') ? path : `${GRAPH_BASE}${path}`;
  const res = await withAuthRetry(token, (bearer) =>
    fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearer}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    })
  );
  if (!res.ok) throw await httpError(res);
  return res.json();
}

// ─── Commands ─────────────────────────────────────────────────────────────────

async function cmdSites() {
  const query = flags.search;
  if (!query) die('sharepoint sites requires --search "<query>"');
  const token = await getToken();
  const data = await graphGet(token, '/sites', { search: query });
  const sites = data.value || [];
  if (flags.json) return out(sites);
  if (!sites.length) {
    console.log('No matching sites.');
    return;
  }
  for (const s of sites) {
    console.log(`${C.bold(s.displayName || s.name || '(unnamed)')}  ${C.dim(s.id)}`);
    console.log(`  ${s.webUrl || ''}`);
  }
}

async function cmdSite() {
  const input = positional[0];
  if (!input) die('sharepoint site requires a URL, e.g. https://contoso.sharepoint.com/sites/Marketing');
  const { hostname, path: sitePath } = parseSiteUrl(input);
  const token = await getToken();
  const graphPath = sitePath ? `/sites/${hostname}:${sitePath}` : `/sites/${hostname}`;
  const site = await graphGet(token, graphPath);
  if (flags.json) return out(site);
  console.log(`${C.bold(site.displayName || site.name)}`);
  console.log(`id:     ${site.id}`);
  console.log(`webUrl: ${site.webUrl}`);
}

async function cmdDrives() {
  const siteId = positional[0];
  if (!siteId) die('sharepoint drives requires a site id (see: sharepoint site <url>)');
  const token = await getToken();
  const data = await graphGet(token, `/sites/${siteId}/drives`);
  const drives = data.value || [];
  if (flags.json) return out(drives);
  if (!drives.length) {
    console.log('No document libraries on this site.');
    return;
  }
  for (const d of drives) {
    const used = d.quota ? fmtBytes(d.quota.used) : '';
    console.log(`${C.bold(d.name)}  ${C.dim(d.id)}${used ? `  (${used} used)` : ''}`);
    console.log(`  ${d.webUrl || ''}`);
  }
}

async function resolveItemByPath(token, siteId, driveId, itemPath) {
  const encoded = itemPath.split('/').map(encodeURIComponent).join('/');
  const item = await graphGet(token, `/sites/${siteId}/drives/${driveId}/root:/${encoded}`);
  return item.id;
}

async function cmdFiles() {
  const siteId = positional[0];
  if (!siteId) die('sharepoint files requires a site id');
  const driveId = flags.drive;
  if (!driveId) die('sharepoint files requires --drive <drive-id> (see: sharepoint drives <site-id>)');
  const token = await getToken();

  let basePath;
  if (flags.item) {
    basePath = `/sites/${siteId}/drives/${driveId}/items/${flags.item}/children`;
  } else if (flags.path) {
    const encoded = String(flags.path).split('/').map(encodeURIComponent).join('/');
    basePath = `/sites/${siteId}/drives/${driveId}/root:/${encoded}:/children`;
  } else {
    basePath = `/sites/${siteId}/drives/${driveId}/root/children`;
  }

  const results = [];
  const MAX_ITEMS = 5000;

  async function walk(path, prefix) {
    if (results.length >= MAX_ITEMS) return;
    const data = await graphGet(token, path, { $top: 200 });
    for (const item of data.value || []) {
      const isFolder = !!item.folder;
      results.push({
        name: prefix ? `${prefix}/${item.name}` : item.name,
        id: item.id,
        type: isFolder ? 'folder' : 'file',
        size: item.size,
        lastModifiedDateTime: item.lastModifiedDateTime,
        webUrl: item.webUrl,
      });
      if (flags.recursive && isFolder && results.length < MAX_ITEMS) {
        await walk(`/sites/${siteId}/drives/${driveId}/items/${item.id}/children`, results[results.length - 1].name);
      }
    }
  }

  await walk(basePath, '');

  if (results.length >= MAX_ITEMS) {
    console.error(`(stopped after ${MAX_ITEMS} items — narrow with --path or drop --recursive)`);
  }

  if (flags.json) return out(results);
  if (!results.length) {
    console.log('No files/folders found.');
    return;
  }
  for (const r of results) {
    const marker = r.type === 'folder' ? C.dim('[dir] ') : '      ';
    const size = r.type === 'folder' ? '' : fmtBytes(r.size);
    console.log(`${marker}${r.name}  ${C.dim(r.id)}${size ? `  ${size}` : ''}`);
  }
}

const TEXT_EXTS = ['.txt', '.md', '.csv', '.json', '.html', '.htm'];
const OFFICE_PREVIEW_EXTS = ['.docx', '.pptx', '.pdf'];

async function cmdRead() {
  const siteId = positional[0];
  if (!siteId) die('sharepoint read requires a site id');
  const driveId = flags.drive;
  if (!driveId) die('sharepoint read requires --drive <drive-id>');
  if (!flags.item && !flags.path) die('sharepoint read requires --item <item-id> or --path "<path>"');
  const token = await getToken();

  let itemId = flags.item;
  if (!itemId) {
    itemId = await resolveItemByPath(token, siteId, driveId, String(flags.path));
  }

  const meta = await graphGet(token, `/sites/${siteId}/drives/${driveId}/items/${itemId}`);
  const name = meta.name || '';
  const downloadHint =
    `sharepoint download ${shellQuote(siteId)} --drive ${shellQuote(driveId)} ` +
    `--item ${shellQuote(itemId)} --out ${shellQuote(`./${name}`)}`;
  const ext = (name.match(/\.[^.]+$/) || [''])[0].toLowerCase();

  if (ext === '.xlsx') {
    const sheetName = flags.sheet;
    let worksheet = sheetName;
    if (!worksheet) {
      const sheets = await graphGet(token, `/sites/${siteId}/drives/${driveId}/items/${itemId}/workbook/worksheets`);
      worksheet = (sheets.value && sheets.value[0] && sheets.value[0].name) || 'Sheet1';
    }
    const range = await graphGet(
      token,
      `/sites/${siteId}/drives/${driveId}/items/${itemId}/workbook/worksheets/${encodeURIComponent(worksheet)}/usedRange`
    );
    if (flags.json) return out(range.values || []);
    for (const row of range.values || []) {
      console.log(row.map((c) => trunc(c, 30)).join('  |  '));
    }
    return;
  }

  if (TEXT_EXTS.includes(ext)) {
    const res = await graphGetBinary(token, `/sites/${siteId}/drives/${driveId}/items/${itemId}/content`);
    const text = await res.text();
    if (flags.json) return out({ name, text });
    console.log(text);
    return;
  }

  if (OFFICE_PREVIEW_EXTS.includes(ext)) {
    try {
      const res = await graphGetBinary(
        token,
        `/sites/${siteId}/drives/${driveId}/items/${itemId}/content?format=text`
      );
      const text = await res.text();
      if (flags.json) return out({ name, text });
      console.log(text);
    } catch (e) {
      die(
        `Could not get a text preview of "${name}" (${e.message}). This tenant may have ` +
        `format conversion disabled. Use: ${downloadHint}`
      );
    }
    return;
  }

  die(
    `"${name}" is not a text-convertible format (detected: ${ext || 'unknown'}). ` +
    `Use: ${downloadHint}`
  );
}

async function cmdDownload() {
  const siteId = positional[0];
  if (!siteId) die('sharepoint download requires a site id');
  const driveId = flags.drive;
  if (!driveId) die('sharepoint download requires --drive <drive-id>');
  const outPath = flags.out;
  if (typeof outPath !== 'string') die('sharepoint download requires --out <file>');
  if (!flags.item && !flags.path) die('sharepoint download requires --item <item-id> or --path "<path>"');
  const token = await getToken();

  let itemId = flags.item;
  if (!itemId) {
    itemId = await resolveItemByPath(token, siteId, driveId, String(flags.path));
  }

  const res = await graphGetBinary(token, `/sites/${siteId}/drives/${driveId}/items/${itemId}/content`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.promises.writeFile(outPath, buf);
  if (flags.json) return out({ path: outPath, bytes: buf.length });
  console.log(`Downloaded ${fmtBytes(buf.length)} to ${outPath}`);
}

async function cmdSearch() {
  const query = positional[0];
  if (!query) die('sharepoint search requires a query string');
  const token = await getToken();
  const entities = flags.entity
    ? [].concat(flags.entity)
    : ['driveItem', 'listItem', 'site'];
  const limit = positiveInt(flags.limit, 25);

  const request = {
    entityTypes: entities,
    query: { queryString: query },
    from: 0,
    size: limit,
  };
  if (flags.site) {
    // KQL path: needs a SharePoint URL, not a Graph composite site id. Agents
    // pass the id from `sharepoint site` / `sites`, so resolve webUrl first.
    // A raw https URL is accepted as-is for callers that already have one.
    let scopeUrl = String(flags.site);
    if (!/^https?:\/\//i.test(scopeUrl)) {
      const site = await graphGet(token, `/sites/${scopeUrl}`);
      scopeUrl = site.webUrl || '';
      if (!scopeUrl) {
        die(`could not resolve webUrl for site id ${flags.site}`);
      }
    }
    try {
      request.query.queryString = buildScopedSearchQuery(query, scopeUrl);
    } catch (e) {
      die(e.message);
    }
  }

  const data = await graphPost(token, '/search/query', { requests: [request] });
  const hits = (data.value && data.value[0] && data.value[0].hitsContainers && data.value[0].hitsContainers[0] && data.value[0].hitsContainers[0].hits) || [];

  if (flags.json) return out(hits);
  if (!hits.length) {
    console.log('No results.');
    return;
  }
  for (const h of hits) {
    const r = h.resource || {};
    const title = r.name || r.title || r.displayName || '(untitled)';
    console.log(`${C.bold(title)}`);
    if (r.webUrl) console.log(`  ${r.webUrl}`);
    if (h.summary) console.log(`  ${C.dim(trunc(h.summary, 160))}`);
  }
}

async function cmdLists() {
  const siteId = positional[0];
  if (!siteId) die('sharepoint lists requires a site id');
  const token = await getToken();
  const data = await graphGet(token, `/sites/${siteId}/lists`);
  const lists = data.value || [];
  if (flags.json) return out(lists);
  if (!lists.length) {
    console.log('No lists on this site.');
    return;
  }
  for (const l of lists) {
    console.log(`${C.bold(l.displayName)}  ${C.dim(l.id)}`);
  }
}

async function cmdListItems() {
  const siteId = positional[0];
  if (!siteId) die('sharepoint list-items requires a site id');
  const listId = flags.list;
  if (!listId) die('sharepoint list-items requires --list <list-id>');
  const token = await getToken();
  const limit = positiveInt(flags.limit, 50);

  const data = await graphGet(token, `/sites/${siteId}/lists/${listId}/items`, {
    expand: 'fields',
    $top: limit,
  });
  const items = data.value || [];
  if (flags.json) return out(items.map((i) => i.fields || {}));
  if (!items.length) {
    console.log('No items in this list.');
    return;
  }
  for (const item of items) {
    const f = item.fields || {};
    const title = f.Title || f.LinkTitle || item.id;
    const rest = Object.entries(f)
      .filter(([k]) => !['Title', 'LinkTitle', '@odata.etag', 'id'].includes(k))
      .slice(0, 4)
      .map(([k, v]) => `${k}=${trunc(v, 24)}`)
      .join('  ');
    console.log(`${C.bold(String(title))}  ${C.dim(item.id)}`);
    if (rest) console.log(`  ${rest}`);
  }
}

function showHelp() {
  console.log(`
sharepoint — read-only Microsoft SharePoint CLI (via Microsoft Graph)

Usage: sharepoint <command> [args] [--flags]

Commands:
  sites --search <query>            Search sites by name
  site <url>                        Resolve a URL to a site id
  drives <site-id>                  List document libraries on a site
  files <site-id> --drive <id>      List files/folders in a library
  read <site-id> --drive <id>       Read a file as text
  download <site-id> --drive <id> --out <file>
                                    Download a file
  search <query>                    Search files/pages/list items
  lists <site-id>                   List SharePoint lists on a site
  list-items <site-id> --list <id>  List items in a SharePoint list

Every command takes --json. Errors go to stderr and exit non-zero.
Full reference: references/COMMANDS.md in this skill folder.

Authentication:
  Token is extracted automatically from an open SharePoint/Outlook/M365
  browser tab (MSAL), and kept until it expires in
  $XDG_STATE_HOME/sharepoint/token (default ~/.local/state/sharepoint/token).
`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

try {
  switch (flags.help || flags.h ? 'help' : subcommand) {
    case 'sites':
      await cmdSites();
      break;
    case 'site':
      await cmdSite();
      break;
    case 'drives':
      await cmdDrives();
      break;
    case 'files':
      await cmdFiles();
      break;
    case 'read':
      await cmdRead();
      break;
    case 'download':
      await cmdDownload();
      break;
    case 'search':
      await cmdSearch();
      break;
    case 'lists':
      await cmdLists();
      break;
    case 'list-items':
      await cmdListItems();
      break;
    case 'help':
    case '':
      showHelp();
      break;
    default:
      console.error(`Unknown command: ${subcommand}`);
      showHelp();
      process.exit(1);
  }
} catch (e) {
  console.error(`sharepoint: ${e.message}`);
  process.exit(1);
}
