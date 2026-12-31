#!/usr/bin/env jsh
// teams.jsh — Microsoft Teams access via Graph + Substrate Search APIs.
// The `teams` command: SLICC 7 and the host run it under jsh (package.json bin).
//
// Operates against the authenticated browser session on teams.microsoft.com via
// page-context fetch through the sliccy:browser bridge. The user must be logged into
// Teams in their browser; the script never reads, prints, or stores the MSAL
// session token — every API call runs inside the page and only the API response
// leaves the browser context.
//
// Usage: teams <subcommand> [args] [--since=<duration>] [--top=<n>]
// Subcommands: teams, channels, history, activity, post, thread, user, info, search, unanswered, digest, monday
//
// jsh runtime migration (issue #177):
//  - Browser access uses the sliccy:browser bridge (findTab / evalAsync)
//    instead of the legacy browser tab-list / eval shell-outs.
//  - Argument parsing uses process.argv.parseFlags() instead of a manual loop.
//  - Capability bridges are obtained explicitly via require('sliccy:<name>').

const browser = require('sliccy:browser');
const exec = require('sliccy:exec');
// Single POSIX-shell-quote a value for safe interpolation into an exec()
// command line (exec runs through the jsh shell bridge).
function escapeShellArg(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}


// Teams moved to teams.cloud.microsoft (2026); the older hosts still redirect there.
const TEAMS_HOSTS = ['teams.cloud.microsoft', 'teams.microsoft.com', 'teams.live.com'];
const TEAMS_URL = 'https://teams.cloud.microsoft/';
const GRAPH_BASE = 'https://graph.microsoft.com/v1.0';
const GRAPH_BETA = 'https://graph.microsoft.com/beta';
// NOTE: Channel message reads must use GRAPH_BETA. The delegated token from the Teams
// browser session does not include ChannelMessage.Read.All, so the v1.0 messages endpoint
// returns 403. The beta endpoint works with the scopes the Teams session provides.
const SUBSTRATE_SEARCH_URL = 'https://substrate.office.com/search/api/v2/query';
// Audience markers used to locate the right MSAL access token in localStorage.
const GRAPH_AUDIENCE = 'graph.microsoft.com';
const SUBSTRATE_AUDIENCE = 'substrate.office.com';

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

const { positional: _allPositional, flags } = process.argv.parseFlags();
const subcommand = _allPositional[0] || '';
const positional = _allPositional.slice(1);

const sinceDuration = flags.since || null;
const topN = flags.top ? parseInt(flags.top, 10) : null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseDuration(dur) {
  if (!dur) return null;
  const match = dur.match(/^(\d+)(m|h|d|w)$/);
  if (!match) return null;
  const n = parseInt(match[1], 10);
  const unit = match[2];
  const ms = { m: 60000, h: 3600000, d: 86400000, w: 604800000 };
  return ms[unit] * n;
}

function sinceDate(dur, fallbackHours) {
  const ms = dur ? parseDuration(dur) : fallbackHours * 3600000;
  if (!ms) {
    console.error(`Invalid duration: ${dur}. Use format like 24h, 7d, 2w`);
    process.exit(1);
  }
  return new Date(Date.now() - ms).toISOString();
}

function die(msg) {
  console.error(msg);
  process.exit(1);
}

function out(data) {
  console.log(JSON.stringify(data, null, 2));
}

// Runs an array of async factory functions with bounded concurrency.
// Returns results in the same order as the input array.
async function pooled(concurrency, fns) {
  const results = new Array(fns.length);
  let next = 0;
  async function worker() {
    while (next < fns.length) {
      const i = next++;
      results[i] = await fns[i]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, fns.length) }, worker));
  return results;
}

// ---------------------------------------------------------------------------
// Tab discovery + page-context fetch + authentication
// ---------------------------------------------------------------------------
//
// All API calls run inside the Teams tab via the sliccy:browser bridge, so the
// origin is the Teams host and browser session state is available.
//
// AUTH (issue #201): Teams v2 stores every MSAL token in localStorage as an
// *encrypted* blob, so it can't be read at rest. Instead an idempotent
// page-context fetch/XHR hook records the multi-resource (FOCI) refresh token
// the Teams client posts to the AAD token endpoint (POST …/oauth2/v2.0/token),
// one per client id, and __getToken replays it in-page for the Graph or
// Substrate scope. Teams makes those requests while the page loads, so the
// first call reloads teams' own background tab and installs the hook in the new
// document right away (reloadAndHook). Refresh and access tokens are minted and
// used inside the page; only API responses leave it.

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// JS prepended to every teamsFetch eval: an idempotent refresh-token capture
// hook plus __getToken(audience), which mints/caches a bearer token for the
// requested audience by replaying the captured refresh token in-page.
const AUTH_PREAMBLE = `
  const __TEAMS_WEB_CLIENT = '5e3ce6c0-2b1f-4285-8d4b-75ee78787346';
  const __AUD_SCOPE = {
    'graph.microsoft.com': 'https://graph.microsoft.com/.default',
    'substrate.office.com': 'https://substrate.office.com/.default'
  };
  if (!window.__sliccTeamsHook) {
    window.__sliccTeamsHook = true;
    const __grab = (bodyStr, u) => {
      try {
        if (!bodyStr || String(u).indexOf('/oauth2/v2.0/token') === -1) return;
        const p = new URLSearchParams(bodyStr);
        const rt = p.get('refresh_token');
        const cid = p.get('client_id');
        if (!rt || !cid) return;
        // Teams signs in with more than one client (the Teams web client, and others
        // for embedded apps). Keep one sign-in per client and prefer the Teams web
        // client: the last token request is often another client's.
        const all = window.__sliccTeamsAuthAll = window.__sliccTeamsAuthAll || {};
        all[cid] = { rt: rt, clientId: cid, authority: String(u).split('/oauth2/')[0] };
        window.__sliccTeamsAuth = all[__TEAMS_WEB_CLIENT] || all[cid];
      } catch (e) {}
    };
    const __of = window.fetch;
    // Our own token exchanges go around the hook (see __getToken), so the hook
    // never records a refresh token we just used over the rotated one.
    window.__sliccTeamsFetch = __of;
    window.fetch = function (input, init) {
      try {
        const u = (typeof input === 'string') ? input : (input && input.url) || '';
        let b = init && init.body;
        if (b && typeof b !== 'string' && b.toString) b = b.toString();
        if (typeof b === 'string') __grab(b, u);
      } catch (e) {}
      return __of.apply(this, arguments);
    };
    const __os = XMLHttpRequest.prototype.send;
    const __ou = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (m, u) { this.__su = u; return __ou.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (b) {
      try { if (typeof b === 'string') __grab(b, this.__su || ''); } catch (e) {}
      return __os.apply(this, arguments);
    };
  }
  window.__sliccTok = window.__sliccTok || {};
  async function __getToken(a) {
    const c = window.__sliccTok[a];
    if (c && c.exp > (Date.now() / 1000) + 60) return c.token;
    const all = window.__sliccTeamsAuthAll || {};
    const cands = Object.values(all).sort((x, y) => (y.clientId === __TEAMS_WEB_CLIENT) - (x.clientId === __TEAMS_WEB_CLIENT));
    if (!cands.length && window.__sliccTeamsAuth && window.__sliccTeamsAuth.rt) cands.push(window.__sliccTeamsAuth);
    if (!cands.length) return null;
    const scope = __AUD_SCOPE[a] || ('https://' + a + '/.default');
    const __stop = (au, why) => Object.assign(new Error(new URL(au.authority).origin + why + " Check the connection and retry. Redirects are not followed, so no other host got the refresh token."), { unreached: true });
    let unreached = null;
    for (const au of cands) {
      const bd = new URLSearchParams({ client_id: au.clientId, grant_type: 'refresh_token', refresh_token: au.rt, scope: scope, client_info: '1' });
      let tr;
      try {
        tr = await (window.__sliccTeamsFetch || fetch)(au.authority + '/oauth2/v2.0/token', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: bd.toString() });
      } catch (e) {
        unreached = unreached || __stop(au, " can't be reached, or it answered with a redirect.");
        continue;
      }
      if (tr.type === 'opaqueredirect') throw __stop(au, ' answered with a redirect.');
      let tj;
      try { tj = await tr.json(); } catch (e) { continue; }
      if (!tj || !tj.access_token) continue;
      if (tj.refresh_token) au.rt = tj.refresh_token; // rotated
      let exp = Math.floor(Date.now() / 1000) + (tj.expires_in || 3600);
      try { exp = JSON.parse(atob(tj.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp || exp; } catch (e) {}
      window.__sliccTok[a] = { token: tj.access_token, exp: exp };
      return tj.access_token;
    }
    if (unreached) throw unreached;
    return null;
  }
`;

let _tabId = null;

// Per-user state (SLICC 7 and the host): $TEAMS_STATE_DIR, $XDG_STATE_HOME/teams
// or ~/.local/state/teams. SLICC 6 kept files in /shared.
function stateDir(env) {
  if (env.TEAMS_STATE_DIR) return env.TEAMS_STATE_DIR;
  if (env.XDG_STATE_HOME) return `${env.XDG_STATE_HOME}/teams`;
  const home = env.HOME || require('os').homedir();
  return `${home}/.local/state/teams`;
}
const STATE_DIR = stateDir(process.env || {});

function _readState(name) {
  try { return JSON.parse(require('fs').readFileSync(`${STATE_DIR}/${name}`, 'utf8')); } catch (e) { return {}; }
}
function _writeState(name, value) {
  try {
    const fs = require('fs');
    fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${STATE_DIR}/${name}`, JSON.stringify(value, null, 2), { mode: 0o600 });
  } catch (e) { /* state is best-effort */ }
}

function isTeamsHost(host) {
  return TEAMS_HOSTS.includes(String(host || ''));
}

// The tab teams works in. Getting a sign-in means reloading the tab (see
// reloadAndHook), so teams uses a background tab of its own and never reloads
// one of the user's: --tab=<targetId> if given, else the tab it opened before
// (its id is kept in STATE_DIR/tab.json), else a new one on TEAMS_URL.
async function findTeamsTab() {
  if (typeof flags.tab === 'string' && flags.tab) return { targetId: flags.tab };
  const saved = _readState('tab.json');
  if (saved.targetId) {
    try {
      const host = await browser.eval({ targetId: saved.targetId }, '(() => location.host)()');
      if (isTeamsHost(host)) return { targetId: saved.targetId };
    } catch (e) { /* gone */ }
  }
  let tab;
  try {
    // A matchUrl no tab has, so ensureTab always opens a new background tab.
    tab = await browser.ensureTab(TEAMS_URL, { matchUrl: /^slicc-teams-never-matches$/ });
  } catch (e) {
    die(`Could not open a Teams tab (${e && e.message ? e.message : e}). Is the browser connected?`);
  }
  const targetId = _targetId(tab);
  for (let i = 0; i < 60; i++) {
    let host = '';
    try { host = await browser.eval({ targetId }, '(() => location.host)()'); } catch (e) {}
    if (isTeamsHost(host)) {
      _writeState('tab.json', { targetId });
      return { targetId };
    }
    if (/login\.microsoftonline|login\.live/.test(String(host))) {
      die(`The Teams tab is asking you to sign in. Sign in to ${TEAMS_URL} in the browser, then retry.`);
    }
    await sleep(500);
  }
  die(`Teams did not load in its tab. Open ${TEAMS_URL}, sign in, then retry.`);
}

// `playwright-cli tab-list` lines: `<n>: [<targetId>] <url> "<title>"[ (active)]`.
function parseTabList(text) {
  const tabs = [];
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*\d+:\s*\[([A-Fa-f0-9]+)\]\s+(\S+)(?:\s+"(.*)")?/.exec(line);
    if (m) tabs.push({ targetId: m[1], url: m[2], title: m[3] || '' });
  }
  return tabs;
}

function hostOf(url) {
  try { return new URL(url).host; } catch (e) { return ''; }
}

// Every open Teams tab. sliccy:browser's findTab returns only the first match,
// and teams' own background tab is on the same host, so list them all.
async function listTeamsTabs() {
  let r;
  try { r = await exec.spawn(['playwright-cli', 'tab-list']); } catch (e) { r = null; }
  if (!r || r.exitCode !== 0) return null;
  return parseTabList(r.stdout).filter((t) => isTeamsHost(hostOf(t.url)));
}

// Live captions and the in-call chat are in the user's own meeting tab, and
// they need no token, so these commands use it as it is and never reload it:
// --tab=<targetId>, else a Teams tab other than teams' own whose title names a
// meeting or a call, else the first such tab.
function pickMeetingTab(tabs, own) {
  const theirs = (tabs || []).filter((t) => t.targetId !== own);
  if (!theirs.length) return null;
  return theirs.find((t) => /meeting|call|besprechung|anruf/i.test(String(t.title || ''))) || theirs[0];
}

async function findMeetingTab() {
  if (typeof flags.tab === 'string' && flags.tab) return { targetId: flags.tab };
  const own = _readState('tab.json').targetId;
  let tabs = await listTeamsTabs();
  if (tabs === null) {
    // No playwright-cli: fall back to the first Teams tab per host.
    tabs = [];
    for (const host of TEAMS_HOSTS) {
      const t = await browser.findTab({ urlMatch: new RegExp(`^https://${host.replace(/\./g, '\\.')}/`) });
      if (t) tabs.push({ targetId: _targetId(t), url: t.url, title: t.title });
    }
  }
  const tab = pickMeetingTab(tabs, own);
  if (!tab) die(`No Teams meeting tab found. Join the meeting in ${TEAMS_URL}, or pass --tab=<targetId>.`);
  return { targetId: tab.targetId };
}

async function ensureTab() {
  if (!_tabId) _tabId = await findTeamsTab();
  return _tabId;
}

// The browser bridge takes a TabHandle, but playwright-cli needs the raw
// targetId string. TabHandle exposes .targetId; fall back to the value itself.
function _targetId(tab) {
  return (tab && tab.targetId) ? tab.targetId : String(tab);
}

// Bootstrap (SLICC 7): the page hook in AUTH_PREAMBLE only sees token requests
// made after it is installed, and Teams makes them while the page loads (about
// 1–3 s in). SLICC 7's request capture leaves login.microsoftonline.com out, so
// the old CDP request-buffer seed has nothing to read. Instead, reload the tab
// and install the hook in the new document right away, then wait for the first
// token request. The refresh token stays in the page.
async function reloadAndHook(tab) {
  try { await browser.eval(tab, "(() => { window.__sliccTeamsOld = 1; location.reload(); return 'ok'; })()"); } catch (e) {}
  const install = `(() => { if (window.__sliccTeamsOld) return 'old'; ${AUTH_PREAMBLE}; return 'hooked'; })()`;
  let hooked = false;
  for (let i = 0; i < 100 && !hooked; i++) {
    try { hooked = (await browser.eval(tab, install)) === 'hooked'; } catch (e) { /* navigating */ }
    if (!hooked) await sleep(150);
  }
  if (!hooked) return false;
  for (let i = 0; i < 40; i++) {
    let have = false;
    try { have = await browser.eval(tab, "(() => !!(window.__sliccTeamsAuthAll && window.__sliccTeamsAuthAll['5e3ce6c0-2b1f-4285-8d4b-75ee78787346']))()"); } catch (e) {}
    if (have === true || have === 'true') return true;
    await sleep(500);
  }
  return false;
}

// Run the API call in the page. Returns { status, ok, data } or { error }.
async function _runFetchEval(tab, method, url, body, aud) {
  const jsCode = `
    (async () => {
      try {
        ${AUTH_PREAMBLE}
        const aud = ${JSON.stringify(aud)};
        const tok = await __getToken(aud);
        if (!tok) return { error: 'NEED_RT' };
        const opts = { method: ${JSON.stringify(method)}, headers: { 'Authorization': 'Bearer ' + tok, 'Accept': 'application/json' } };
        ${body !== undefined && body !== null ? `opts.headers['Content-Type'] = 'application/json'; opts.body = ${JSON.stringify(JSON.stringify(body))};` : ''}
        const resp = await fetch(${JSON.stringify(url)}, opts);
        if (resp.status === 401) { try { delete window.__sliccTok[aud]; } catch (e) {} }
        const text = await resp.text();
        let data = null;
        try { data = JSON.parse(text); } catch (e) { data = text; }
        return { status: resp.status, ok: resp.ok, data: data };
      } catch (e) {
        return { error: e.unreached ? 'TOKEN_UNREACHED' : 'FETCH_ERROR', message: e.message };
      }
    })()
  `.trim();
  let parsed;
  try {
    parsed = await browser.evalAsync(tab, jsCode);
  } catch (e) {
    die('eval failed: ' + (e && e.message ? e.message : String(e)));
  }
  // evalAsync returns the value directly. Defensively parse if a raw JSON
  // string comes back instead (older bridge builds).
  if (typeof parsed === 'string') {
    const raw = parsed.trim();
    try { parsed = JSON.parse(raw); }
    catch (e) {
      try { parsed = JSON.parse(JSON.parse(raw)); }
      catch (e2) { die('Failed to parse response: ' + raw.slice(0, 500)); }
    }
  }
  if (parsed === null || parsed === undefined) {
    die('Failed to parse response: empty result');
  }
  return parsed;
}

async function teamsFetch(method, url, body, audience) {
  const tab = await ensureTab();
  const aud = audience || GRAPH_AUDIENCE;
  let parsed = await _runFetchEval(tab, method, url, body, aud);
  if (parsed.error === 'NEED_RT') {
    // The page hook has not captured a refresh token yet: reload the tab once
    // and catch the token requests Teams makes while it loads.
    if (!(await reloadAndHook(tab))) {
      die(
        `Could not obtain a Teams sign-in from the tab. Make sure Teams is signed in at ${TEAMS_URL} ` +
        'and finishes loading, then retry.'
      );
    }
    parsed = await _runFetchEval(tab, method, url, body, aud);
    if (parsed.error === 'NEED_RT') {
      die(
        'Authentication failed: captured a refresh token but the token exchange ' +
        'did not return an access token. Refresh the Teams tab and retry.'
      );
    }
  }
  // One retry on 401 (the in-page token cache was cleared above).
  if (parsed.status === 401) {
    parsed = await _runFetchEval(tab, method, url, body, aud);
  }
  if (parsed.error === 'TOKEN_UNREACHED') die(parsed.message);
  return parsed;
}

// ---------------------------------------------------------------------------
// Graph API client (page-context)
// ---------------------------------------------------------------------------

async function graphGet(path, params, retries) {
  if (retries === undefined) retries = 3;
  let url = path.startsWith('http') ? path : `${GRAPH_BASE}${path}`;
  if (params) {
    const qs = new URLSearchParams(params).toString();
    url += (url.includes('?') ? '&' : '?') + qs;
  }
  const r = await teamsFetch('GET', url, null, GRAPH_AUDIENCE);
  if (r.error === 'NOT_AUTHENTICATED') {
    die('No Graph access token in Teams localStorage. Make sure Teams is fully loaded and signed in.');
  }
  if (r.error === 'FETCH_ERROR') die('Page fetch error: ' + r.message);
  if (r.status === 401) {
    die('401 Unauthorized — Teams session expired. Refresh the Teams tab and sign in again.');
  }
  if (r.status === 403) {
    die('403 Forbidden — insufficient permissions. The Teams session token lacks required Graph scopes. See reference.md.');
  }
  if (r.status === 429) {
    if (retries > 0) {
      await new Promise((rs) => setTimeout(rs, 5000));
      return graphGet(path, params, retries - 1);
    }
    die('429 Too Many Requests — rate limited. Wait a moment and retry.');
  }
  if (!r.ok) {
    die(`Graph API error ${r.status}: ${typeof r.data === 'string' ? r.data : JSON.stringify(r.data)}`);
  }
  return r.data;
}

async function graphPost(path, body) {
  const url = path.startsWith('http') ? path : `${GRAPH_BETA}${path}`;
  const r = await teamsFetch('POST', url, body, GRAPH_AUDIENCE);
  if (r.error === 'NOT_AUTHENTICATED') {
    die('No Graph access token in Teams localStorage. Make sure Teams is fully loaded and signed in.');
  }
  if (r.error === 'FETCH_ERROR') die('Page fetch error: ' + r.message);
  if (r.status === 401) {
    die('401 Unauthorized — Teams session expired. Refresh the Teams tab and sign in again.');
  }
  if (!r.ok) {
    die(`Graph API error ${r.status}: ${typeof r.data === 'string' ? r.data : JSON.stringify(r.data)}`);
  }
  return r.data;
}

// Non-fatal POST — returns {ok, status, data} instead of die(). Used for
// optional endpoints (Search API) where failure should trigger a fallback.
async function graphPostSafe(path, body) {
  const url = path.startsWith('http') ? path : `${GRAPH_BETA}${path}`;
  const r = await teamsFetch('POST', url, body, GRAPH_AUDIENCE);
  if (r.error || !r.ok) return { ok: false, status: r.status || 0, data: null };
  return { ok: true, status: r.status, data: r.data };
}

// Generic safe POST for any bearer-token API (substrate search).
async function apiPostSafe(url, body, audience) {
  const r = await teamsFetch('POST', url, body, audience || GRAPH_AUDIENCE);
  if (r.error || !r.ok) return { ok: false, status: r.status || 0, data: null };
  return { ok: true, status: r.status, data: r.data };
}

// Generic safe GET for any bearer-token API.
async function apiGetSafe(url, audience) {
  const r = await teamsFetch('GET', url, null, audience || GRAPH_AUDIENCE);
  if (r.error || !r.ok) return { ok: false, status: r.status || 0, data: null };
  return { ok: true, status: r.status, data: r.data };
}

async function graphGetAllPages(path, params, maxPages, useBeta) {
  maxPages = maxPages || 10;
  const base = useBeta ? GRAPH_BETA : GRAPH_BASE;
  const results = [];
  let url = path.startsWith('http') ? path : `${base}${path}`;
  if (params) {
    const qs = new URLSearchParams(params).toString();
    url += (url.includes('?') ? '&' : '?') + qs;
  }
  let pages = 0;
  while (url && pages < maxPages) {
    const data = await graphGet(url);
    if (data.value) results.push(...data.value);
    url = data['@odata.nextLink'] || null;
    pages++;
  }
  return results;
}

// ---------------------------------------------------------------------------
// Teams/channel resolution (name → ID)
// ---------------------------------------------------------------------------

async function getTeams() {
  return graphGetAllPages('/me/joinedTeams');
}

async function resolveTeam(nameOrId) {
  const teams = await getTeams();
  const lower = nameOrId.toLowerCase();
  const exact = teams.find((t) => t.id === nameOrId);
  if (exact) return exact;
  const match = teams.find((t) => t.displayName.toLowerCase().includes(lower));
  if (!match) die(`Team not found: "${nameOrId}". Run \`teams teams\` to list available teams.`);
  return match;
}

async function getChannels(teamId) {
  return graphGetAllPages(`/teams/${teamId}/channels`);
}

async function resolveChannel(teamId, nameOrId) {
  const channels = await getChannels(teamId);
  const lower = nameOrId.toLowerCase();
  const exact = channels.find((c) => c.id === nameOrId);
  if (exact) return exact;
  const match = channels.find((c) => c.displayName.toLowerCase().includes(lower));
  if (!match)
    die(
      `Channel not found: "${nameOrId}". Run \`teams channels ${teamId}\` to list available channels.`
    );
  return match;
}

// ---------------------------------------------------------------------------
// Teams subcommand
// ---------------------------------------------------------------------------

async function cmdTeams() {
  const teams = await getTeams();
  out(
    teams.map((t) => ({
      id: t.id,
      name: t.displayName,
      description: t.description || '',
    }))
  );
}

// ---------------------------------------------------------------------------
// Channels subcommand
// ---------------------------------------------------------------------------

async function cmdChannels() {
  const term = flags.search ? flags.search.toLowerCase() : null;

  if (!positional[0] && !term) {
    die('Usage: teams channels <teamNameOrId> [--search=term]\n       teams channels --search=term   (search across all teams)');
  }

  if (positional[0]) {
    const team = await resolveTeam(positional[0]);
    let channels = await getChannels(team.id);
    if (term) channels = channels.filter(c => c.displayName.toLowerCase().includes(term));
    out(channels.map((c) => ({ id: c.id, name: c.displayName, description: c.description || '', membershipType: c.membershipType, team: team.displayName })));
  } else {
    const teams = await getTeams();
    const results = [];
    for (const t of teams) {
      try {
        const channels = await getChannels(t.id);
        const matched = channels.filter(c => c.displayName.toLowerCase().includes(term));
        results.push(...matched.map(c => ({ id: c.id, name: c.displayName, description: c.description || '', membershipType: c.membershipType, team: t.displayName })));
      } catch { /* skip inaccessible teams */ }
    }
    out(results);
  }
}

// ---------------------------------------------------------------------------
// History subcommand
// ---------------------------------------------------------------------------

async function cmdHistory() {
  if (positional.length < 2) die('Usage: teams history <team> <channel> [--since=24h] [--top=50]');
  const team = await resolveTeam(positional[0]);
  const channel = await resolveChannel(team.id, positional[1]);
  const since = sinceDate(sinceDuration, 24);
  const top = topN || 50;

  const messages = await graphGetAllPages(`/teams/${team.id}/channels/${channel.id}/messages`,
    { $top: String(top) },
    5,
    true  // use beta endpoint  v1.0 requires ChannelMessage.Read.All which the delegated token lacks
  );

  const cutoff = new Date(since).getTime();
  const filtered = messages.filter((m) => {
    const ts = new Date(m.createdDateTime).getTime();
    return ts >= cutoff && m.messageType === 'message';
  });

  out(
    filtered.map((m) => ({
      id: m.id,
      from: m.from?.user?.displayName || m.from?.application?.displayName || 'unknown',
      date: m.createdDateTime,
      body: m.body?.content ? stripHtml(m.body.content).slice(0, 500) : '',
      replyCount: m.replies?.length || 0,
      hasAttachments: (m.attachments || []).length > 0,
      importance: m.importance,
      reactions: (m.reactions || []).map((r) => r.reactionType),
      team: team.displayName,
      channel: channel.displayName,
    }))
  );
}

// ---------------------------------------------------------------------------
// Post subcommand
// ---------------------------------------------------------------------------

async function cmdPost() {
  // --live: post into the CURRENTLY ACTIVE meeting's chat (visible to all
  // participants) instead of a team channel. No team/channel needed.
  if (flags.live) {
    // parseFlags() may capture the message as the value of --live (when it is a
    // single quoted arg) or leave it in positional; combine both to be safe.
    const message = [(typeof flags.live === 'string' ? flags.live : ''), ...positional].join(' ').trim();
    if (!message) die('Usage: teams post --live <message>   (posts to the active meeting chat)');
    const tab = await findMeetingTab();
    const res = await postToMeetingChat(tab, message);
    if (res === 'no-meeting-chat') {
      die('Could not open the meeting\'s in-call chat ("Meeting chat" pane). Make sure you are in the meeting (its "Chat" control must be available) and retry.');
    }
    if (res === 'no-input') {
      die('Opened the meeting chat but could not find its message box. Retry in a moment.');
    }
    out({ target: 'live-meeting-chat', result: res, message });
    return;
  }

  if (positional.length < 3) die('Usage: teams post <team> <channel> <message> [--reply-to=<message-id>]');
  const team = await resolveTeam(positional[0]);
  const channel = await resolveChannel(team.id, positional[1]);
  const message = positional.slice(2).join(' ');
  const replyTo = flags['reply-to'] || null;

  const body = { body: { contentType: 'text', content: message } };

  let result;
  if (replyTo) {
    result = await graphPost(
      token,
      `/teams/${team.id}/channels/${channel.id}/messages/${replyTo}/replies`,
      body
    );
  } else {
    result = await graphPost(`/teams/${team.id}/channels/${channel.id}/messages`, body);
  }

  out({
    id: result.id,
    date: result.createdDateTime,
    from: result.from?.user?.displayName || 'unknown',
    body: message,
    replyTo: replyTo || null,
    team: team.displayName,
    channel: channel.displayName,
    webUrl: result.webUrl || '',
  });
}

// ---------------------------------------------------------------------------
// Thread subcommand
// ---------------------------------------------------------------------------

async function cmdThread() {
  if (positional.length < 3) die('Usage: teams thread <team> <channel> <message-id> [--top=50]');
  const team = await resolveTeam(positional[0]);
  const channel = await resolveChannel(team.id, positional[1]);
  const messageId = positional[2];
  const top = topN || 50;

  const replies = await graphGetAllPages(`/teams/${team.id}/channels/${channel.id}/messages/${messageId}/replies`,
    { $top: String(top) },
    5,
    true
  );

  out(
    replies
      .filter(r => r.messageType === 'message')
      .map(r => ({
        id: r.id,
        from: r.from?.user?.displayName || r.from?.application?.displayName || 'unknown',
        date: r.createdDateTime,
        body: r.body?.content ? stripHtml(r.body.content).slice(0, 500) : '',
        reactions: (r.reactions || []).map(rx => rx.reactionType),
      }))
  );
}

// ---------------------------------------------------------------------------
// User subcommand
// ---------------------------------------------------------------------------

async function cmdUser() {
  if (!positional[0]) die('Usage: teams user <user-id-or-display-name>');
  const query = positional.join(' ');

  let user;
  if (query.match(/^[0-9a-f-]{36}$/i) || query.includes('@')) {
    user = await graphGet(`/users/${encodeURIComponent(query)}`);
  } else {
    const results = await graphGet('/users', {
      $filter: `startswith(displayName,'${query.replace(/'/g, "''")}')`,
      $top: '5',
      $select: 'id,displayName,mail,userPrincipalName,jobTitle,department,officeLocation',
    });
    if (!results.value || results.value.length === 0) {
      die(`User not found: "${query}"`);
    }
    user = results.value[0];
    if (results.value.length > 1) {
      console.error(`Multiple users found, showing first match. Use a user ID for exact lookup.`);
    }
  }

  out({
    id: user.id,
    name: user.displayName,
    email: user.mail || user.userPrincipalName,
    title: user.jobTitle || '',
    department: user.department || '',
    office: user.officeLocation || '',
  });
}

// ---------------------------------------------------------------------------
// Info subcommand
// ---------------------------------------------------------------------------

async function cmdInfo() {
  if (positional.length < 2) die('Usage: teams info <team> <channel>');
  const team = await resolveTeam(positional[0]);
  const channel = await resolveChannel(team.id, positional[1]);

  const info = await graphGet(`/teams/${team.id}/channels/${channel.id}`);
  out({
    id: info.id,
    name: info.displayName,
    description: info.description || '',
    membershipType: info.membershipType,
    webUrl: info.webUrl || '',
    team: team.displayName,
    teamId: team.id,
  });
}

function stripHtml(html) {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------
// Activity subcommand
// ---------------------------------------------------------------------------

async function cmdActivity() {
  const since = sinceDate(sinceDuration, 24); // default 24h
  const limit = topN || 25;

  const me = await graphGet('/me');
  const displayName = me.displayName;

  // 1. Try Substrate Search first (Teams internal search  most reliable)
  console.error('[activity] Trying Substrate Search API...');
  const substrate = await trySubstrateSearch(displayName, limit);
  if (substrate.ok && substrate.results.length > 0) {
    console.error(`[activity] Substrate Search returned ${substrate.results.length} results.`);
    const sinceMs = new Date(since).getTime();
    const filtered = substrate.results.filter(
      (m) => !m.date || new Date(m.date).getTime() >= sinceMs
    );
    out(filtered);
    return;
  }
  if (!substrate.ok) {
    console.error('[activity] Substrate Search unavailable.');
  } else {
    console.error('[activity] Substrate Search returned no results.');
  }

  // 2. Try Graph Search API
  console.error('[activity] Trying Graph Search API...');
  const graph = await tryGraphSearch(displayName, limit);
  if (graph.ok && graph.results.length > 0) {
    console.error(`[activity] Graph Search returned ${graph.results.length} results.`);
    const sinceMs = new Date(since).getTime();
    const filtered = graph.results.filter(
      (m) => !m.date || new Date(m.date).getTime() >= sinceMs
    );
    out(filtered);
    return;
  }
  if (!graph.ok) {
    console.error('[activity] Graph Search API returned error. Falling back to scan...');
  } else {
    console.error('[activity] Graph Search returned no results. Falling back to scan...');
  }

  // 3. Fall back to channel scan + chat scan in parallel
  await cmdActivityFallback(me, since);
}

async function cmdActivityFallback(me, since) {
  const maxTeams = parseInt(flags['max-teams'] || '10', 10);
  const concurrency = parseInt(flags['concurrency'] || '5', 10);
  const limit = topN || 25;
  const cutoff = new Date(since).getTime();

  // Run channel scan and chat scan in parallel
  const [channelMentions, chatMentions] = await Promise.all([
    scanChannelsForMentions(me, cutoff, limit, maxTeams, concurrency),
    scanChatsForMentions(me, cutoff, limit, concurrency),
  ]);

  // Merge, deduplicate by date+from, sort by date descending
  const allMentions = [...channelMentions, ...chatMentions];
  allMentions.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  // Deduplicate by date + from (rough)
  const seen = new Set();
  const deduped = allMentions.filter((m) => {
    const key = `${m.date}|${m.from}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  out(deduped.slice(0, limit));
}

// Scan team channels for mentions of the current user.
async function scanChannelsForMentions(me, cutoff, limit, maxTeams, concurrency) {
  const allTeams = await getTeams();
  const teamsToScan = allTeams.slice(0, maxTeams);

  console.error(`[activity] Scanning channels in ${teamsToScan.length} teams...`);

  // Fetch all channels in parallel
  const teamChannels = await pooled(concurrency, teamsToScan.map((team) => async () => {
    try {
      const channels = await getChannels(team.id);
      return { team, channels: channels.slice(0, 3) };
    } catch {
      return { team, channels: [] };
    }
  }));

  // Fetch messages for all channels in parallel
  const channelTasks = teamChannels.flatMap(({ team, channels }) =>
    channels.map((channel) => async () => {
      try {
        const messages = await graphGetAllPages(`/teams/${team.id}/channels/${channel.id}/messages`,
          { $top: '25' },
          1,
          true  // use beta endpoint
        );
        return { team, channel, messages };
      } catch {
        return { team, channel, messages: [] };
      }
    })
  );

  console.error(`[activity] Scanning ${channelTasks.length} channels in parallel...`);
  const channelResults = await pooled(concurrency, channelTasks);

  const mentions = [];
  for (const { team, channel, messages } of channelResults) {
    for (const m of messages) {
      if (m.messageType !== 'message') continue;
      if (new Date(m.createdDateTime).getTime() < cutoff) continue;
      const hasMention = (m.mentions || []).some(
        (mention) => mention.mentioned?.user?.id === me.id
      );
      const bodyText = m.body?.content ? stripHtml(m.body.content) : '';
      if (hasMention || bodyText.toLowerCase().includes(me.displayName.toLowerCase())) {
        mentions.push({
          from: m.from?.user?.displayName || 'unknown',
          date: m.createdDateTime,
          body: bodyText.slice(0, 500),
          team: team.displayName,
          channel: channel.displayName,
          source: 'channel-scan',
        });
        if (mentions.length >= limit) break;
      }
    }
    if (mentions.length >= limit) break;
  }

  if (allTeams.length > maxTeams) {
    console.error(
      `[activity] Scanned ${maxTeams} of ${allTeams.length} teams. Use --max-teams=N to scan more.`
    );
  }

  return mentions;
}

// Scan 1:1 and group chats for mentions of the current user.
// Uses /me/chats + /me/chats/{id}/messages (requires Chat.Read scope).
async function scanChatsForMentions(me, cutoff, limit, concurrency) {
  console.error('[activity] Scanning chats/DMs...');

  // Fetch recent chats (ordered by last message)
  const chatsResult = await apiGetSafe(`${GRAPH_BASE}/me/chats?$top=50&$orderby=lastMessagePreview/createdDateTime desc&$expand=lastMessagePreview`
  );

  if (!chatsResult.ok) {
    console.error(`[activity] Chat scan unavailable (${chatsResult.status}). Skipping DMs.`);
    return [];
  }

  const chats = (chatsResult.data?.value || []).filter((chat) => {
    // Only scan chats that had recent activity within our time window
    const lastMsg = chat.lastMessagePreview?.createdDateTime;
    if (!lastMsg) return false;
    return new Date(lastMsg).getTime() >= cutoff;
  });

  if (chats.length === 0) {
    console.error('[activity] No recent chat activity in time window.');
    return [];
  }

  console.error(`[activity] Scanning ${chats.length} recent chats for mentions...`);

  // Fetch messages for each chat in parallel
  const chatTasks = chats.map((chat) => async () => {
    try {
      const url = `${GRAPH_BASE}/me/chats/${chat.id}/messages?$top=25`;
      const resp = await apiGetSafe(url);
      if (!resp.ok) return { chat, messages: [] };
      return { chat, messages: resp.data?.value || [] };
    } catch {
      return { chat, messages: [] };
    }
  });

  const chatResults = await pooled(concurrency, chatTasks);

  const mentions = [];
  for (const { chat, messages } of chatResults) {
    for (const m of messages) {
      if (m.messageType !== 'message') continue;
      if (new Date(m.createdDateTime).getTime() < cutoff) continue;
      // Skip messages from self
      if (m.from?.user?.id === me.id) continue;
      const hasMention = (m.mentions || []).some(
        (mention) => mention.mentioned?.user?.id === me.id
      );
      const bodyText = m.body?.content ? stripHtml(m.body.content) : '';
      const mentionsMe = hasMention || bodyText.toLowerCase().includes(me.displayName.toLowerCase());
      // In DMs/group chats, all messages are implicitly "to" you, so include all
      // unless the user specifically asked for @mentions only
      if (mentionsMe || chat.chatType === 'oneOnOne') {
        const chatLabel = chat.topic || chat.chatType === 'oneOnOne' ? 'DM' : 'Group Chat';
        mentions.push({
          from: m.from?.user?.displayName || 'unknown',
          date: m.createdDateTime,
          body: bodyText.slice(0, 500),
          chat: chat.topic || chatLabel,
          chatType: chat.chatType,
          source: 'chat-scan',
        });
        if (mentions.length >= limit) break;
      }
    }
    if (mentions.length >= limit) break;
  }

  console.error(`[activity] Found ${mentions.length} mentions in chats/DMs.`);
  return mentions;
}

// ---------------------------------------------------------------------------
// Substrate Search helper
// ---------------------------------------------------------------------------

// Try Substrate Search API (the internal search engine Teams v2 uses).
// Returns { ok, results } where results is an array of normalized hits.
async function trySubstrateSearch(query, size) {

  const body = {
    EntityRequests: [
      {
        entityType: 'Message',
        query: { queryString: query },
        from: 0,
        size: size || 25,
      },
    ],
  };

  const result = await apiPostSafe(SUBSTRATE_SEARCH_URL, body, SUBSTRATE_AUDIENCE);
  if (!result.ok) return { ok: false, results: [] };

  // Substrate response shape: { EntitySets: [{ ResultSets: [{ Results: [...] }] }] }
  const entitySets = result.data?.EntitySets || result.data?.entitySets || [];
  const resultSets = entitySets[0]?.ResultSets || entitySets[0]?.resultSets || [];
  const hits = resultSets[0]?.Results || resultSets[0]?.results || [];

  const results = hits.map((hit) => {
    const source = hit.Source || hit.source || {};
    return {
      summary: hit.HitHighlightedSummary || hit.Summary || '',
      from: source.From || source.from || source.Creator || source.creator || 'unknown',
      date: source.ItemDate || source.LastModifiedTime || source.itemDate || '',
      body: (source.Preview || source.preview || hit.HitHighlightedSummary || '').slice(0, 500),
      webUrl: source.WebUrl || source.webUrl || source.Path || '',
      source: 'substrate',
    };
  });

  return { ok: true, results };
}

// Try Graph Search API with chatMessage entity type.
// Returns { ok, results } where results is an array of normalized hits.
async function tryGraphSearch(query, size) {
  const searchBody = {
    requests: [
      {
        entityTypes: ['chatMessage'],
        query: { queryString: query },
        from: 0,
        size: size || 25,
      },
    ],
  };

  const searchResult = await graphPostSafe('/search/query', searchBody);
  if (!searchResult.ok) return { ok: false, results: [] };

  const hits = searchResult.data?.value?.[0]?.hitsContainers?.[0]?.hits || [];
  const results = hits.map((hit) => {
    const resource = hit.resource || {};
    return {
      summary: hit.summary || '',
      from: resource.from?.emailAddress?.name || 'unknown',
      date: resource.createdDateTime || resource.lastModifiedDateTime || '',
      body: resource.body?.content ? stripHtml(resource.body.content).slice(0, 500) : hit.summary || '',
      webUrl: resource.webUrl || '',
      source: 'graph',
    };
  });

  return { ok: true, results };
}

// Channel scan fallback for search: scan channels and filter client-side by query.
async function searchChannelFallback(query, since) {
  const maxTeams = parseInt(flags['max-teams'] || '10', 10);
  const concurrency = parseInt(flags['concurrency'] || '5', 10);
  const limit = topN || 25;
  const cutoff = since ? new Date(since).getTime() : 0;
  const queryLower = query.toLowerCase();
  const allTeams = await getTeams();
  const teamsToScan = allTeams.slice(0, maxTeams);

  console.error(`[search] Falling back to channel scan across ${teamsToScan.length} teams...`);

  // Fetch all channels in parallel
  const teamChannels = await pooled(concurrency, teamsToScan.map((team) => async () => {
    try {
      const channels = await getChannels(team.id);
      return { team, channels: channels.slice(0, 3) };
    } catch {
      return { team, channels: [] };
    }
  }));

  // Fetch messages for all channels in parallel
  const channelTasks = teamChannels.flatMap(({ team, channels }) =>
    channels.map((channel) => async () => {
      try {
        const messages = await graphGetAllPages(`/teams/${team.id}/channels/${channel.id}/messages`,
          { $top: '25' },
          1,
          true
        );
        return { team, channel, messages };
      } catch {
        return { team, channel, messages: [] };
      }
    })
  );

  console.error(`[search] Scanning ${channelTasks.length} channels...`);
  const channelResults = await pooled(concurrency, channelTasks);

  const results = [];
  for (const { team, channel, messages } of channelResults) {
    for (const m of messages) {
      if (m.messageType !== 'message') continue;
      if (cutoff && new Date(m.createdDateTime).getTime() < cutoff) continue;
      const bodyText = m.body?.content ? stripHtml(m.body.content) : '';
      if (bodyText.toLowerCase().includes(queryLower)) {
        results.push({
          from: m.from?.user?.displayName || 'unknown',
          date: m.createdDateTime,
          body: bodyText.slice(0, 500),
          team: team.displayName,
          channel: channel.displayName,
          source: 'channel-scan',
        });
        if (results.length >= limit) break;
      }
    }
    if (results.length >= limit) break;
  }

  if (allTeams.length > maxTeams) {
    console.error(
      `[search] Scanned ${maxTeams} of ${allTeams.length} teams. Use --max-teams=N to scan more.`
    );
  }

  return results;
}

// ---------------------------------------------------------------------------
// Search subcommand  cascading: substrate → Graph → channel scan fallback
// ---------------------------------------------------------------------------

async function cmdSearch() {
  if (!positional[0]) die('Usage: teams search <query> [--since=7d]');
  const query = positional.join(' ');
  const since = sinceDuration ? sinceDate(sinceDuration, 24) : null;
  const size = topN || 25;

  // 1. Try Substrate Search (Teams internal search engine)
  console.error('[search] Trying Substrate Search API...');
  const substrate = await trySubstrateSearch(query, size);
  if (substrate.ok && substrate.results.length > 0) {
    console.error(`[search] Substrate Search returned ${substrate.results.length} results.`);
    const filtered = since
      ? substrate.results.filter((m) => !m.date || new Date(m.date).getTime() >= new Date(since).getTime())
      : substrate.results;
    out(filtered);
    return;
  }
  if (!substrate.ok) {
    console.error('[search] Substrate Search unavailable (no token or API error).');
  } else {
    console.error('[search] Substrate Search returned no results.');
  }

  // 2. Try Graph Search API
  console.error('[search] Trying Graph Search API...');
  const graph = await tryGraphSearch(query, size);
  if (graph.ok && graph.results.length > 0) {
    console.error(`[search] Graph Search returned ${graph.results.length} results.`);
    const filtered = since
      ? graph.results.filter((m) => !m.date || new Date(m.date).getTime() >= new Date(since).getTime())
      : graph.results;
    out(filtered);
    return;
  }
  if (!graph.ok) {
    console.error('[search] Graph Search API returned error (likely missing chatMessage search scope).');
  } else {
    console.error('[search] Graph Search returned no results.');
  }

  // 3. Fall back to channel scan
  const results = await searchChannelFallback(query, since);
  out(results);
}

// ---------------------------------------------------------------------------
// Unanswered subcommand
// ---------------------------------------------------------------------------

async function cmdUnanswered() {
  if (positional.length < 2) die('Usage: teams unanswered <team> <channel> [--since=48h]');
  const team = await resolveTeam(positional[0]);
  const channel = await resolveChannel(team.id, positional[1]);
  const since = sinceDate(sinceDuration, 48);

  const messages = await graphGetAllPages(`/teams/${team.id}/channels/${channel.id}/messages`,
    { $top: '50', $expand: 'replies($top=1)' },
    5,
    true  // use beta endpoint
  );

  const cutoff = new Date(since).getTime();
  const unanswered = messages.filter((m) => {
    if (m.messageType !== 'message') return false;
    if (new Date(m.createdDateTime).getTime() < cutoff) return false;
    const replyCount = m.replies?.length || 0;
    return replyCount === 0;
  });

  out(
    unanswered.map((m) => ({
      id: m.id,
      from: m.from?.user?.displayName || 'unknown',
      date: m.createdDateTime,
      body: m.body?.content ? stripHtml(m.body.content).slice(0, 500) : '',
      importance: m.importance,
      team: team.displayName,
      channel: channel.displayName,
    }))
  );
}

// ---------------------------------------------------------------------------
// Digest subcommand
// ---------------------------------------------------------------------------

async function cmdDigest() {
  const since = sinceDate(sinceDuration, 24);
  const cutoff = new Date(since).getTime();
  const maxTeams = parseInt(flags['max-teams'] || '10', 10);
  const concurrency = parseInt(flags['concurrency'] || '5', 10);
  const allTeams = await getTeams();
  const teamsToScan = allTeams.slice(0, maxTeams);

  console.error(`[digest] Fetching channels for ${teamsToScan.length} of ${allTeams.length} teams in parallel...`);

  // Step 1: fetch all channels in parallel
  const teamChannels = await pooled(concurrency, teamsToScan.map((team) => async () => {
    try {
      const channels = await getChannels(team.id);
      return { team, channels };
    } catch {
      return { team, channels: [] };
    }
  }));

  // Step 2: fetch messages for all channels in parallel (1 page of 25 for speed)
  const channelTasks = teamChannels.flatMap(({ team, channels }) =>
    channels.map((channel) => async () => {
      try {
        const messages = await graphGetAllPages(`/teams/${team.id}/channels/${channel.id}/messages`,
          { $top: '25' },
          1,
          true  // use beta endpoint
        );
        return { team, channel, messages };
      } catch {
        return { team, channel, messages: [] };
      }
    })
  );

  console.error(`[digest] Fetching messages for ${channelTasks.length} channels in parallel...`);
  const channelResults = await pooled(concurrency, channelTasks);

  // Step 3: build digest from results
  const digest = [];
  for (const { team, channel, messages } of channelResults) {
    const recent = messages.filter(
      (m) => m.messageType === 'message' && new Date(m.createdDateTime).getTime() >= cutoff
    );
    if (recent.length === 0) continue;

    const authors = new Set(recent.map((m) => m.from?.user?.displayName || 'unknown'));
    const hasAttachments = recent.some((m) => (m.attachments || []).length > 0);
    const allReactions = recent.flatMap((m) => (m.reactions || []).map((r) => r.reactionType));
    const topMessages = recent.slice(0, 3).map((m) => ({
      from: m.from?.user?.displayName || 'unknown',
      date: m.createdDateTime,
      preview: m.body?.content ? stripHtml(m.body.content).slice(0, 200) : '',
    }));

    digest.push({
      team: team.displayName,
      channel: channel.displayName,
      messageCount: recent.length,
      uniqueAuthors: authors.size,
      authors: [...authors],
      hasAttachments,
      reactionSummary: countOccurrences(allReactions),
      topMessages,
    });
  }

  digest.sort((a, b) => b.messageCount - a.messageCount);

  if (allTeams.length > maxTeams) {
    console.error(
      `[digest] Results cover ${maxTeams} of ${allTeams.length} teams. Use --max-teams=N to scan more.`
    );
  }

  out(digest);
}

function countOccurrences(arr) {
  const counts = {};
  for (const item of arr) {
    counts[item] = (counts[item] || 0) + 1;
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Help
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Transcribe subcommand — turn on live captions and capture the transcript
// ---------------------------------------------------------------------------
//
// Teams' official meeting transcript/recording is NOT reachable with the
// delegated Graph token this skill uses (the Teams web session lacks the
// OnlineMeetingTranscript.Read.All / OnlineMeetingRecording.Read.All /
// OnlineMeetings.Read scopes — every such call 403s). So this captures the
// live *captions* instead, which only require your own in-meeting view.
//
// `start` navigates the meeting menu to turn on "Show live captions" and then
// installs a tiny in-page collector: a 300ms poller on the caption virtual-list
// that commits each finalized phrase into a window buffer which survives across
// evals, so nothing is lost as caption rows scroll out of the small live view.
// `flush` appends newly-finalized phrases to a transcript file.

const CAP_LIST_TID = 'closed-caption-v2-virtual-list-content';

// Idempotent in-page collector installer; returns the current buffer + state.
// Capture is EVENT-DRIVEN via a MutationObserver on the caption virtual-list
// (not interval polling), so caption rows that appear and scroll away quickly —
// e.g. rapid distinct utterances — are not missed between samples. A row is
// committed once it is no longer the last (in-progress) row, or after a short
// pause (debounce) for the trailing utterance. A low-frequency guardian re-
// attaches the observer if the (virtualized) list element is replaced.
const CAP_COLLECTOR_JS = `
  (() => {
    const LIST_SEL = '[data-tid="${CAP_LIST_TID}"]';
    const CAP_SEL = '[data-tid="closed-caption-text"]';
    // Each spoken utterance is its OWN <span data-tid="closed-caption-text"> whose
    // text grows as it is recognized, then finalizes when the NEXT utterance's
    // span appears. The speaker name sits ~2 ancestors up ("Name\\n<text>").
    // (NB: the virtual list has a single wrapper child, so we must iterate the
    // caption-text spans, not list.children.)
    const capElements = () => {
      const list = document.querySelector(LIST_SEL);
      return list ? Array.from(list.querySelectorAll(CAP_SEL)) : [];
    };
    const parseCap = (el) => {
      const text = (el.innerText || '').trim();
      if (!text) return { author: '', text: '' };
      let author = '';
      let n = el.parentElement;
      for (let d = 0; d < 5 && n; d++) {
        const full = (n.innerText || '').trim();
        if (full.length > text.length && full.endsWith(text)) {
          author = full.slice(0, full.length - text.length).trim().split('\\n')[0].trim();
          break;
        }
        n = n.parentElement;
      }
      return { author, text };
    };
    if (!window.__sliccCapInstalled) {
      window.__sliccCapInstalled = true;
      window.__sliccCaps = [];
      // One buffer entry per caption-text ELEMENT; SUPERSEDE its text as that
      // utterance grows. Deliver each utterance to the ntfy URL exactly once, when
      // it finalizes (no longer the last element) or after a debounce pause.
      window.__capMeta = new WeakMap(); // caption span -> { idx, text, fired }
      const fire = (idx) => {
        const p = window.__sliccCaps[idx];
        if (p && window.__sliccCapWebhook) {
          try { fetch(window.__sliccCapWebhook, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) }); } catch (e) {}
        }
      };
      const touch = (el, isLast) => {
        const { author, text } = parseCap(el);
        if (!text) return;
        let meta = window.__capMeta.get(el);
        if (!meta) {
          const idx = window.__sliccCaps.push({ author: author, text: text, ts: Date.now() }) - 1;
          meta = { idx: idx, text: text, fired: false };
          window.__capMeta.set(el, meta);
        } else if (text !== meta.text) {
          window.__sliccCaps[meta.idx].text = text; // supersede as the utterance grows
          if (author) window.__sliccCaps[meta.idx].author = author;
          meta.text = text;
        }
        if (!isLast && !meta.fired) { meta.fired = true; fire(meta.idx); }
      };
      window.__capProcess = () => {
        try {
          const els = capElements();
          if (!els.length) return;
          const lastIdx = els.length - 1;
          els.forEach((el, i) => touch(el, i === lastIdx));
          // Debounce: after a pause, fire the trailing utterance so it isn't left
          // undelivered (its text is already kept current via supersede above).
          clearTimeout(window.__capTrailTimer);
          window.__capTrailTimer = setTimeout(() => {
            const e2 = capElements();
            if (!e2.length) return;
            const last = e2[e2.length - 1];
            touch(last, true);
            const meta = window.__capMeta.get(last);
            if (meta && !meta.fired) { meta.fired = true; fire(meta.idx); }
          }, 1400);
        } catch (e) {}
      };
      window.__capAttach = () => {
        const list = document.querySelector(LIST_SEL);
        if (!list) return;
        if (window.__capList === list && window.__sliccCapObserver) return; // already observing
        if (window.__sliccCapObserver) { try { window.__sliccCapObserver.disconnect(); } catch (e) {} }
        window.__capList = list;
        window.__sliccCapObserver = new MutationObserver(() => window.__capProcess());
        window.__sliccCapObserver.observe(list, { childList: true, subtree: true, characterData: true });
        window.__capProcess();
      };
      // Guardian only re-attaches when the list appears / is replaced — the
      // MutationObserver does the actual (event-driven) capturing.
      window.__sliccCapTimer = setInterval(() => window.__capAttach(), 1000);
      window.__capAttach();
    }
    let pending = null;
    try {
      const els = capElements();
      if (els.length) pending = parseCap(els[els.length - 1]);
    } catch (e) {}
    return JSON.stringify({
      buffer: window.__sliccCaps,
      pending: pending,
      captionsRendering: !!document.querySelector(LIST_SEL)
    });
  })()
`;

// Coerce an evalAsync result that may arrive as a boolean or a "true"/"false" string.
function _asBool(v) {
  return v === true || v === 'true';
}

// Walk the meeting overflow menu to enable "Show live captions".
// Returns: 'already-on' | 'enabled' | 'clicked-unconfirmed' | 'not-in-meeting'
//        | 'no-language-menu' | 'no-caption-toggle'.
async function enableLiveCaptions(tab) {
  const rendering0 = await browser.evalAsync(tab, `(() => !!document.querySelector('[data-tid="${CAP_LIST_TID}"]'))()`);
  if (_asBool(rendering0)) return 'already-on';

  const clickedMore = await browser.evalAsync(tab, `(() => {
    const b = Array.from(document.querySelectorAll('button,[role="button"]'))
      .find(x => (x.getAttribute('aria-label') || '') === 'More' || (x.innerText || '').trim() === 'More');
    if (!b) return 'no-more';
    b.click();
    return 'ok';
  })()`);
  if (clickedMore === 'no-more') return 'not-in-meeting';
  await sleep(1200);

  const langOpened = await browser.evalAsync(tab, `(() => {
    const it = Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find(e => (e.innerText || '').trim().startsWith('Language and speech'));
    if (!it) return 'no-langspeech';
    it.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    it.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    it.click();
    return 'ok';
  })()`);
  if (langOpened === 'no-langspeech') return 'no-language-menu';
  await sleep(1200);

  const toggled = await browser.evalAsync(tab, `(() => {
    const it = Array.from(document.querySelectorAll('[role="menuitemcheckbox"]'))
      .find(e => (e.innerText || '').trim().startsWith('Show live captions'));
    if (!it) return 'no-toggle';
    if (it.getAttribute('aria-checked') === 'true') return 'already-on';
    it.click();
    return 'clicked';
  })()`);
  if (toggled === 'no-toggle') return 'no-caption-toggle';
  if (toggled === 'already-on') return 'already-on';

  // Captions can take several seconds to render after toggling — especially
  // right after joining a meeting — so poll for the panel (up to ~12s) rather
  // than giving up after a single short wait.
  for (let i = 0; i < 8; i++) {
    await sleep(1500);
    const rendering1 = await browser.evalAsync(tab, `(() => !!document.querySelector('[data-tid="${CAP_LIST_TID}"]'))()`);
    if (_asBool(rendering1)) return 'enabled';
  }
  return 'clicked-unconfirmed';
}

// --- Copilot mode helpers: ntfy wiring, snapshots, meeting-chat posting ---
//
// SLICC 6 created a webhook per scoop with its webhook command. SLICC 7 has none:
// its event transport is ntfy (the gateway at ntfy.sliccy.ai). With
// --ntfy=<url>, the in-page collector POSTs each finalized phrase as JSON to that
// URL: an ntfy.sliccy.ai hook URL (https://ntfy.sliccy.ai/hook/<id>), or a topic
// URL that accepts anonymous publishes. A subscriber turns them into work:
//   ntfy sub <topic> 'agent send cone --lick=webhook --source teams "$NTFY_RAW"'
// `teams transcribe follow --command '<cmd>'` does the same locally, no network.

const TRANSCRIBE_STATE = 'transcribe.json';
const DEFAULT_SHOTS_DIR = `${STATE_DIR}/copilot-shots`;

function _readTranscribeState() { return _readState(TRANSCRIBE_STATE); }
function _writeTranscribeState(st) { _writeState(TRANSCRIBE_STATE, st); }

// Captions leave the meeting only for an https URL the caller named.
function ntfyUrl(v) {
  let u;
  try { u = new URL(String(v)); } catch (e) { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  return u.toString();
}

const NTFY_HOOK = 'teams';
const NTFY_SUB = `ntfy sub ${NTFY_HOOK} 'agent send cone --lick=webhook --source ${NTFY_HOOK} "$NTFY_RAW"'`;

async function sliccNtfy(args) {
  const r = await exec.spawn(['slicc', 'ntfy', ...args]);
  if (r.exitCode === 127) die('A bare --ntfy needs SLICC\'s `slicc ntfy`, which this shell lacks. Pass --ntfy=<https URL> instead.');
  return { ok: r.exitCode === 0, out: String(r.stdout || ''), why: String(r.stderr || '').trim() || `exit ${r.exitCode}` };
}

async function ntfyHook() {
  const r = await sliccNtfy(['hook', 'list', '--json']);
  if (!r.ok) die(`slicc ntfy hook list failed: ${r.why}`);
  let list;
  try { list = JSON.parse(r.out); } catch (e) { die('slicc ntfy hook list --json printed something that isn\'t JSON.'); }
  const hooks = list && Array.isArray(list.hooks) ? list.hooks : [];
  return hooks.find((h) => h && h.name === NTFY_HOOK) || null;
}

async function autoNtfy() {
  const setup = await sliccNtfy(['setup']);
  if (!setup.ok) die(`slicc ntfy setup failed: ${setup.why}`);
  let hook = await ntfyHook();
  if (!hook) {
    const add = await sliccNtfy(['hook', 'add', NTFY_HOOK, '--topic', NTFY_HOOK]);
    hook = add.ok ? { name: NTFY_HOOK, topic: NTFY_HOOK, url: add.out.trim(), signed: false } : await ntfyHook();
    if (!hook) die(`slicc ntfy hook add ${NTFY_HOOK} failed: ${add.why}`);
  }
  if (hook.signed) die(`The ntfy hook ${NTFY_HOOK} has a secret, and the gateway refuses the collector's unsigned posts. Delete it with \`slicc ntfy hook rm ${NTFY_HOOK}\` and run again, or pass --ntfy=<https URL>.`);
  if (hook.topic !== NTFY_HOOK) die(`The ntfy hook ${NTFY_HOOK} posts to another topic. Delete it with \`slicc ntfy hook rm ${NTFY_HOOK}\` and run again.`);
  const url = ntfyUrl(hook.url);
  if (!url) die(`slicc ntfy gave the hook ${NTFY_HOOK} a URL that isn't https.`);
  return url;
}

function ntfyWebhookFile() {
  const fs = require('fs');
  const dir = `${process.env.HOME || require('os').homedir()}/.slicc/webhooks`;
  const file = `${dir}/${NTFY_HOOK}.json`;
  const body = JSON.stringify({ target: 'cone', message: 'A phrase from the Teams meeting (teams copilot mode)' }, null, 2) + '\n';
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, body, { mode: 0o600, flag: 'wx' });
    return { file, written: true };
  } catch (e) {
    if (e.code !== 'EEXIST') die(`Can't write ${file}: ${e.message}`);
    return { file, written: false };
  }
}

// Point the in-page collector at a URL (POSTed per finalized phrase), or '' to stop.
async function setCollectorWebhook(tab, url) {
  await browser.evalAsync(tab, `(() => { window.__sliccCapWebhook = ${JSON.stringify(url || '')}; return 'ok'; })()`);
}

// The environment a follow --command gets for one phrase. The text is the
// speaker's: a command must use it quoted ("$TEAMS_TEXT") and never evaluate it.
function phraseEnv(c) {
  return {
    TEAMS_TEXT: String((c && c.text) || ''),
    TEAMS_AUTHOR: String((c && c.author) || ''),
    TEAMS_TS: c && c.ts ? new Date(c.ts).toISOString() : '',
    TEAMS_RAW: JSON.stringify(c || {}),
  };
}

// Run one callback as `sh -c '<command>'`, one at a time, with the phrase in the
// environment. Resolves with its exit status.
function runPhraseCommand(command, c) {
  const { spawn } = require('child_process');
  return new Promise((resolve) => {
    const child = spawn('sh', ['-c', command], { stdio: 'inherit', env: { ...process.env, ...phraseEnv(c) } });
    child.on('error', (e) => { console.error(`teams: could not run the command: ${e.message}`); resolve(127); });
    child.on('close', (code) => resolve(code === null ? 1 : code));
  });
}

// Guards for values interpolated into sliccy:exec shell commands (the exec bridge
// runs a real shell). Reject anything outside a strict safe set.
function _safeName(v, what) {
  if (!/^[A-Za-z0-9._-]+$/.test(String(v == null ? '' : v))) {
    die(`Invalid ${what}: only letters, digits and . _ - are allowed (got "${v}").`);
  }
  return String(v);
}
function _safePath(v, what) {
  if (!/^[A-Za-z0-9._/-]+$/.test(String(v == null ? '' : v))) {
    die(`Invalid ${what}: only letters, digits and . _ - / are allowed (got "${v}").`);
  }
  return String(v);
}

// Detect whether a screen share is active in the meeting.
// VALIDATE-LIVE: selectors may need tuning against a real Teams meeting.
async function isScreenSharing(tab) {
  const r = await browser.evalAsync(tab, `(() => {
    const sels = ['[data-tid*="screenshare" i]','[data-tid*="screen-share" i]','[data-tid="shared-content"]','[data-tid="ScreenShareStage"]','[aria-label*="is sharing" i]','[aria-label*="presenting" i]'];
    for (const s of sels) { try { if (document.querySelector(s)) return true; } catch (e) {} }
    const ctrls = Array.from(document.querySelectorAll('button,[role="button"]'));
    if (ctrls.some((b) => /stop (sharing|presenting)/i.test((b.getAttribute('aria-label') || b.innerText || '')))) return true;
    return false;
  })()`);
  return _asBool(r);
}

// Screenshot the Teams window; keep only if different from the last kept shot
// (md5 dedupe). The whole pipeline runs in the exec shell context so the
// screenshot file and md5sum share one filesystem view.
// VALIDATE-LIVE: confirm `playwright-cli screenshot --tab` is available in exec
// and writes where md5sum can read it.
async function takeSnapshot(tab, shotsDir) {
  const fs = require('fs');
  const tid = _targetId(tab);
  const dir = _safePath(shotsDir || DEFAULT_SHOTS_DIR, '--shots-dir'); // guard exec interpolation
  const ts = Date.now();

  // Capture ONLY the share-PREVIEW node: draw the largest shared-screen <video>
  // to an in-page canvas and export a PNG dataURL. This scopes the frame (and
  // therefore the dedupe) to the shared content itself — captions, chat, roster,
  // and clock churn elsewhere in the window are excluded. Falls back to a full
  // window screenshot if no capturable video is present.
  let dataUrl = '';
  try {
    let r = await browser.evalAsync(tab, `(() => {
      const vids = Array.from(document.querySelectorAll('video'));
      let best = null, area = 0;
      for (const v of vids) { const b = v.getBoundingClientRect(); const a = b.width * b.height; if (a > area && b.width > 200 && b.height > 150) { area = a; best = v; } }
      if (!best) return '';
      try {
        const vw = best.videoWidth || Math.round(best.getBoundingClientRect().width);
        const vh = best.videoHeight || Math.round(best.getBoundingClientRect().height);
        if (!vw || !vh) return '';
        const scale = Math.min(1, 1280 / vw);
        const c = document.createElement('canvas');
        c.width = Math.round(vw * scale); c.height = Math.round(vh * scale);
        c.getContext('2d').drawImage(best, 0, 0, c.width, c.height);
        return c.toDataURL('image/png');
      } catch (e) { return 'TAINTED'; }
    })()`);
    dataUrl = (typeof r === 'string') ? r : String(r);
  } catch (e) { dataUrl = ''; }

  if (dataUrl && dataUrl.startsWith('data:image')) {
    const b64 = dataUrl.split(',')[1] || '';
    // djb2 hash of the pixel payload → dedupe key (changes only when the shared content changes).
    let h = 5381;
    for (let i = 0; i < b64.length; i++) { h = ((h << 5) + h + b64.charCodeAt(i)) >>> 0; }
    const sig = h + ':' + b64.length;
    let last = '';
    try { last = fs.readFileSync(dir + '/.last-sig', 'utf8').trim(); } catch (e) {}
    if (sig === last) return { saved: false, reason: 'unchanged' };
    try {
      try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const outfile = dir + '/shot-' + ts + '.png';
      fs.writeFileSync(outfile, arr);
      fs.writeFileSync(dir + '/.last-sig', sig);
      return { saved: true, path: outfile, scoped: true };
    } catch (e) { return { saved: false, reason: 'save_failed' }; }
  }

  // Fallback: full-window screenshot + md5 dedupe (exec shell context). `dir` is
  // validated by _safePath above; quote every expansion as defense-in-depth.
  const script =
    `mkdir -p '${dir}'; tmp='${dir}/.tmp-${ts}.png'; ` +
    `playwright-cli screenshot --tab=${escapeShellArg(tid)} --filename="$tmp" >/dev/null 2>&1 || { echo SNAP_ERR; exit 0; }; ` +
    `nm=$(md5sum "$tmp" 2>/dev/null | awk '{print $1}'); ` +
    `lm=$(cat '${dir}/.last-md5' 2>/dev/null); ` +
    `if [ -n "$nm" ] && [ "$nm" = "$lm" ]; then rm -f "$tmp"; echo SNAP_UNCHANGED; exit 0; fi; ` +
    `final='${dir}/shot-${ts}.png'; mv "$tmp" "$final"; echo "$nm" > '${dir}/.last-md5'; echo "SNAP_SAVED $final"`;
  const r = await exec(script);
  const o = (r.stdout || '').trim();
  if (o.includes('SNAP_SAVED')) return { saved: true, path: o.split('SNAP_SAVED ')[1].split(/\s/)[0], scoped: false };
  if (o.includes('SNAP_UNCHANGED')) return { saved: false, reason: 'unchanged' };
  return { saved: false, reason: 'screenshot_failed' };
}

// Post a message into the CURRENTLY ACTIVE meeting's chat via the DOM.
// Visible to ALL participants. VALIDATE-LIVE: the meeting-chat input selector and
// send mechanism vary by Teams build; tune against a real meeting.
async function postToMeetingChat(tab, message) {
  // Post into the MEETING's own in-call chat. Implemented EVAL-FREE via
  // playwright-cli (accessibility snapshot + real CDP click/type), because:
  //  - Teams' CKEditor ignores in-page DOM edits (execCommand/paste land as
  //    orphan nodes; real keystrokes are required), and
  //  - while a meeting is active the tab's Runtime.evaluate context is often
  //    detached (evalAsync throws), but the a11y/input CDP domains keep working.
  // Targeting rule: the in-call chat opens under a heading "Meeting chat" via a
  // button labelled EXACTLY "Chat". The app rail's "Chat (⌃⇧2)" is a DIFFERENT
  // control that shows a DM — we must NOT use it. If we can't reach the
  // "Meeting chat" pane, we abort rather than risk posting to the wrong chat.
  const tid = _targetId(tab);
  const snap = async () => ((await exec(`playwright-cli snapshot --tab=${escapeShellArg(tid)}`)).stdout || '');
  const refOf = (txt, re) => { const m = txt.match(re); return m ? m[1] : null; };

  let s = await snap();

  // Ensure the Meeting chat pane is open (its distinctive heading).
  if (!/heading "Meeting chat"/.test(s)) {
    const chatRef = refOf(s, /button "Chat"\s*\[ref=(e\d+)\]/); // EXACT "Chat" = in-call control
    if (!chatRef) return 'no-meeting-chat';
    await exec(`playwright-cli click ${escapeShellArg(chatRef)} --tab=${escapeShellArg(tid)}`);
    await sleep(1800);
    s = await snap();
    if (!/heading "Meeting chat"/.test(s)) return 'no-meeting-chat';
  }

  const boxRef = refOf(s, /textbox "Type a message"\s*\[ref=(e\d+)\]/);
  if (!boxRef) return 'no-input';

  const esc = String(message).replace(/'/g, `'\\''`);
  await exec(`playwright-cli click ${escapeShellArg(boxRef)} --tab=${escapeShellArg(tid)}`);
  await exec(`playwright-cli type '${esc}' --tab=${escapeShellArg(tid)}`);
  await sleep(400);

  // Re-resolve the Send button AFTER typing (it only becomes present/enabled
  // once the box has content), then click it; fall back to Enter.
  const s2 = await snap();
  const sendRef = refOf(s2, /button "Send[^"]*"\s*\[ref=(e\d+)\]/);
  if (sendRef) await exec(`playwright-cli click ${escapeShellArg(sendRef)} --tab=${escapeShellArg(tid)}`);
  else await exec(`playwright-cli press Enter --tab=${escapeShellArg(tid)}`);
  await sleep(500);

  // Confirm: the message now appears as a "Sent …" entry in the chat log.
  const probe = message.slice(0, 24);
  const s3 = await snap();
  return (/\bSent\b/.test(s3) && s3.includes(probe)) ? 'sent' : 'send-unconfirmed';
}

async function cmdTranscribe() {
  const fs = require('fs');
  const sub = (positional[0] || 'start').toLowerCase();
  const outFile = flags.out || flags.o || 'teams-transcript.md';
  const idxFile = outFile + '.idx';
  const tab = await findMeetingTab(); // the user's meeting tab; never reloaded

  async function readCollector() {
    let raw = await browser.evalAsync(tab, CAP_COLLECTOR_JS);
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch (e) {} }
    if (!raw || typeof raw !== 'object') raw = {};
    return { buffer: raw.buffer || [], pending: raw.pending || null, captionsRendering: !!raw.captionsRendering };
  }

  // Append newly-finalized phrases to the transcript file. Returns the fresh entries.
  function flushToFile(buffer) {
    if (!fs.existsSync(outFile)) {
      fs.writeFileSync(outFile, `# Teams Meeting Transcript\n\nCaptured live via Teams captions. Started ${new Date().toISOString()}\n\n`);
    }
    let idx = 0;
    try { idx = parseInt(fs.readFileSync(idxFile, 'utf8').trim(), 10) || 0; } catch (e) { idx = 0; }
    // Catch-up guard: if the in-page buffer is SHORTER than our saved index, the
    // collector was reinstalled (new session / tab reload) and the buffer reset.
    // Re-flush from 0 so a fresh session's phrases are never silently skipped.
    if (idx > buffer.length) idx = 0;
    const fresh = buffer.slice(idx);
    if (fresh.length) {
      const lines = fresh.map((c) => {
        const t = new Date(c.ts).toISOString().slice(11, 19);
        return `**[${t}] ${c.author || '?'}:** ${c.text}`;
      }).join('\n\n');
      fs.appendFileSync(outFile, lines + '\n\n');
      fs.writeFileSync(idxFile, String(buffer.length));
    }
    return fresh;
  }

  switch (sub) {
    case 'start': {
      if (flags.scoop) {
        die("--scoop used SLICC 6's webhook command, which SLICC 7 doesn't have. Use --ntfy (SLICC's ntfy.sliccy.ai hook) with an `ntfy sub` subscriber, or `teams transcribe follow --command '<cmd>'`.");
      }
      let url = null;
      let hook = null;
      if (flags.ntfy === true) {
        url = await autoNtfy();
        hook = ntfyWebhookFile();
      } else if (flags.ntfy !== undefined && flags.ntfy !== false) {
        url = ntfyUrl(flags.ntfy);
        if (!url) die('--ntfy takes an https URL, e.g. --ntfy=https://ntfy.sliccy.ai/hook/<id>, or no value to use SLICC\'s hook teams');
      }
      const status = await enableLiveCaptions(tab);
      if (status === 'not-in-meeting') {
        die('No active meeting found in the Teams tab. Join a meeting first, then run: teams transcribe start');
      }
      await readCollector(); // install the collector
      if (status === 'enabled' || status === 'already-on') {
        console.log('Live transcription started — captions are on and the collector is running.');
      } else if (status === 'clicked-unconfirmed') {
        console.log('Requested live captions (panel not confirmed yet). Collector is running; it will pick up phrases as soon as captions render.');
      } else {
        console.log(`Could not fully enable captions (${status}). Turn on "More (...) -> Language and speech -> Show live captions" manually, then run: teams transcribe start`);
      }

      // Copilot mode: --ntfy=<url> POSTs each finalized phrase to an ntfy URL.
      const prev = _readTranscribeState();
      const state = { outFile, shotsDir: _safePath(flags['shots-dir'] || DEFAULT_SHOTS_DIR, '--shots-dir') };
      if (url) {
        await setCollectorWebhook(tab, url);
        state.ntfyUrl = url;
        console.log(`Copilot mode: each finalized phrase is POSTed to ${url}.`);
        if (hook) {
          console.log(`${hook.written ? 'Wrote' : 'Kept'} ${hook.file}; a subscriber turns each phrase into a lick for the cone:`);
          console.log(`  ${NTFY_SUB}`);
        }
      } else if (prev.ntfyUrl) {
        // Plain restart: keep sending where the previous start sent, until stop.
        state.ntfyUrl = prev.ntfyUrl;
        await setCollectorWebhook(tab, prev.ntfyUrl);
        console.log(`Copilot mode kept: still POSTing to ${prev.ntfyUrl}. Run 'teams transcribe stop' to end it.`);
      }
      _writeTranscribeState(state);

      const outFlag = (flags.out || flags.o) ? ` --out=${outFile}` : '';
      console.log(`Transcript file: ${outFile}`);
      console.log(`Flush new lines:  teams transcribe flush${outFlag}`);
      console.log(`Live status/tail: teams transcribe status`);
      console.log(`Stream + flush:   teams transcribe follow${outFlag}`);
      console.log(`Stop capturing:   teams transcribe stop${outFlag}`);
      break;
    }

    case 'flush': {
      const { buffer } = await readCollector();
      const fresh = flushToFile(buffer);
      console.log(`Flushed ${fresh.length} new phrase(s). Total captured: ${buffer.length}. -> ${outFile}`);
      break;
    }

    case 'status': {
      const { buffer, pending, captionsRendering } = await readCollector();
      console.log(`Captions rendering: ${captionsRendering ? 'yes' : 'no'}`);
      console.log(`Buffered phrases:   ${buffer.length}`);
      if (pending && pending.text) console.log(`Live (in progress): [${pending.author || '?'}] ${pending.text}`);
      break;
    }

    case 'stop': {
      const { buffer } = await readCollector();
      const fresh = flushToFile(buffer);
      await browser.evalAsync(tab, `(() => { if (window.__sliccCapTimer) clearInterval(window.__sliccCapTimer); if (window.__capTrailTimer) clearTimeout(window.__capTrailTimer); if (window.__sliccCapObserver) { try { window.__sliccCapObserver.disconnect(); } catch (e) {} } window.__sliccCapObserver = null; window.__capList = null; window.__sliccCapInstalled = false; window.__sliccCapWebhook = null; return 'stopped'; })()`);
      const st = _readTranscribeState();
      if (st.ntfyUrl) console.log(`Copilot mode ended: no more phrases go to ${st.ntfyUrl}.`);
      _writeTranscribeState({});
      console.log(`Stopped. Flushed final ${fresh.length} phrase(s). Total captured: ${buffer.length}. -> ${outFile}`);
      console.log('(Live captions remain toggled on in the meeting UI — turn them off manually if you want.)');
      break;
    }

    case 'follow': {
      const status = await enableLiveCaptions(tab);
      if (status === 'not-in-meeting') {
        die('No active meeting found in the Teams tab. Join a meeting first, then run: teams transcribe follow');
      }
      const intervalSec = flags.interval ? Math.max(1, parseInt(flags.interval, 10)) : 5;
      const maxMin = flags.max ? parseInt(flags.max, 10) : 180;
      const idleStopMin = flags['idle-stop'] ? parseInt(flags['idle-stop'], 10) : 30;
      console.log(`Following live transcript — flushing every ${intervalSec}s to ${outFile}. This blocks; press Ctrl-C to stop.\n`);
      const startT = Date.now();
      let lastNew = Date.now();
      while (true) {
        const { buffer } = await readCollector();
        const fresh = flushToFile(buffer);
        for (const c of fresh) {
          const t = new Date(c.ts).toISOString().slice(11, 19);
          if (typeof flags.command === 'string' && flags.command) await runPhraseCommand(flags.command, c);
          else console.log(`[${t}] ${c.author || '?'}: ${c.text}`);
        }
        if (fresh.length) lastNew = Date.now();
        if (Date.now() - lastNew > idleStopMin * 60000) { console.log(`\nNo captions for ${idleStopMin} min — stopping.`); break; }
        if (Date.now() - startT > maxMin * 60000) { console.log('\nMax duration reached — stopping.'); break; }
        await sleep(intervalSec * 1000);
      }
      break;
    }

    default:
      die(`Unknown transcribe subcommand: ${sub}. Use one of: start | flush | status | follow | stop`);
  }

  // --snapshot flag: composes with any subcommand (except follow, which loops).
  // Captures a deduped screenshot of the Teams window IF a screen share is active.
  // A copilot agent typically calls `teams transcribe flush --snapshot` per phrase it gets.
  if (flags.snapshot && sub !== 'follow') {
    const st = _readTranscribeState();
    const shotsDir = flags['shots-dir'] || st.shotsDir || DEFAULT_SHOTS_DIR;
    const sharing = await isScreenSharing(tab);
    if (!sharing) {
      console.log('Snapshot: skipped (no screen share detected).');
    } else {
      const snap = await takeSnapshot(tab, shotsDir);
      if (snap.saved) console.log(`Snapshot: ${snap.path}`);
      else if (snap.reason === 'unchanged') console.log('Snapshot: unchanged since last frame (skipped).');
      else console.log('Snapshot: capture failed.');
    }
  }
}

// ---------------------------------------------------------------------------
// monday subcommand (cross-tool inbox aggregator source)
// ---------------------------------------------------------------------------
//
// Contract (monday skill, references/SOURCE_PROTOCOL.md):
//   teams monday --limit N --depth N --date Nd
//   → one JSON array on stdout, NOTHING else on stdout, all logging on stderr,
//     exit 0 (an empty result is `[]`, not an error). Items carry a stable
//     source-prefixed `id` plus `ts`, `source`, `title`, `url`, `participants`
//     and `body`. `importance`/`urgency`/`summary` are added by `monday`.
//
// Data sources (in page context, same auth model as every other subcommand):
//   1. Teams chat service (IC3) — `<regionGtms.chatService>/v1/users/ME/...`,
//      authenticated with a skypeToken obtained from
//      POST teams.microsoft.com/api/authsvc/v1.0/authz. This is what the Teams
//      web client itself uses for 1:1/group chats. Graph `/me/chats` cannot be
//      used: the delegated browser token has no Chat.Read* scope (verified —
//      Graph returns 403 "API requires one of 'Chat.ReadBasic, Chat.Read,
//      Chat.ReadWrite'"), which is why `teams activity` logs "Chat scan
//      unavailable (403)".
//   2. The activity feed conversation `48:notifications` on the same service —
//      each entry is an activity record (`properties.activity`) carrying
//      mention/reply metadata plus a `messagePreview`; this is where channel
//      @mentions come from.
//   3. Fallback only: the Graph beta channel scan (same plumbing `activity`
//      uses) when the activity feed yields nothing.
//
// Because the protocol requires exit 0 + a valid array even on partial
// failure, this path uses only non-fatal wrappers (`apiGetSafe`, `skypeEval`),
// never `graphGet`/`die()`.

// In-page helper: mint a skypeToken (+ the region service map) from the
// captured refresh token and cache it on `window`. Appended after
// AUTH_PREAMBLE, which provides __getToken().
const SKYPE_PREAMBLE = `
  async function __getSkype() {
    const c = window.__sliccTeamsSkype;
    if (c && c.exp > Date.now() + 60000) return c;
    const t = await __getToken('api.spaces.skype.com');
    if (!t) return null;
    const r = await fetch('https://teams.microsoft.com/api/authsvc/v1.0/authz', {
      method: 'POST', headers: { Authorization: 'Bearer ' + t }
    });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    const st = j && j.tokens && j.tokens.skypeToken;
    if (!st) return null;
    window.__sliccTeamsSkype = {
      st: st,
      gtms: j.regionGtms || {},
      exp: Date.now() + ((j.tokens.expiresIn || 3600) * 1000)
    };
    return window.__sliccTeamsSkype;
  }
  async function __chatGet(url) {
    const s = await __getSkype();
    if (!s) return { error: 'NO_SKYPE_TOKEN' };
    const full = url.indexOf('http') === 0
      ? url
      : String(s.gtms.chatService || '').replace(/\\/$/, '') + url;
    let r;
    try {
      r = await fetch(full, { redirect: 'error', headers: { Authentication: 'skypetoken=' + s.st } });
    } catch (e) {
      throw Object.assign(new Error(new URL(full, location.href).origin + " can't be reached, or it answered with a redirect. Check the connection and retry. Redirects are not followed, so no other host got the Skype token."), { unreached: true });
    }
    const txt = await r.text();
    let data = null;
    try { data = JSON.parse(txt); } catch (e) { data = txt; }
    return { status: r.status, ok: r.ok, data: data };
  }
`;

// Run a small collector snippet inside the Teams tab with __chatGet available.
// The snippet must be an expression body of an async IIFE and should return
// already-trimmed data (chat-service payloads are megabytes raw).
async function skypeEval(bodyJs) {
  const tab = await ensureTab();
  const jsCode = `
    (async () => {
      try {
        ${AUTH_PREAMBLE}
        ${SKYPE_PREAMBLE}
        return await (async () => { ${bodyJs} })();
      } catch (e) {
        return { error: e && e.unreached ? 'TOKEN_UNREACHED' : 'FETCH_ERROR', message: String((e && e.message) || e) };
      }
    })()
  `.trim();
  let parsed;
  try {
    parsed = await browser.evalAsync(tab, jsCode);
  } catch (e) {
    return { error: 'EVAL_FAILED', message: e?.message || String(e) };
  }
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { return { error: 'PARSE_FAILED' }; }
  }
  if (parsed?.error === 'TOKEN_UNREACHED') die(parsed.message);
  return parsed || { error: 'EMPTY' };
}

// Accepts both `--limit 5` and `--limit=5` so the command behaves the same
// whether `monday` invokes it (space form) or a human does.
function parseMondayFlags(argv) {
  const f = { limit: 50, depth: 5, date: '7d' };
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    const eq = a.indexOf('=');
    const name = eq === -1 ? a : a.slice(0, eq);
    if (name !== '--limit' && name !== '--depth' && name !== '--date') continue;
    const val = eq === -1 ? argv[i + 1] : a.slice(eq + 1);
    if (val === undefined) continue;
    if (name === '--date') f.date = String(val);
    else f[name.slice(2)] = parseInt(val, 10);
  }
  if (!Number.isFinite(f.limit) || f.limit <= 0) f.limit = 50;
  if (!Number.isFinite(f.depth) || f.depth < 0) f.depth = 5;
  return f;
}

// `Nm`/`Nh`/`Nd`/`Nw` → cutoff epoch ms (defaults to 7 days).
function mondayCutoff(dateStr) {
  const ms = parseDuration(dateStr) || 7 * 86400000;
  return Date.now() - ms;
}

function mondayBody(m) {
  const raw = m && (m.content || m.body || '');
  return raw ? stripHtml(String(raw)) : '';
}

function mondayIso(v) {
  if (!v) return null;
  const d = new Date(typeof v === 'number' ? v : String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// Web deep link into a chat/channel thread, optionally to one message.
function mondayThreadUrl(threadId, messageId) {
  const t = encodeURIComponent(threadId);
  if (messageId) {
    return `https://teams.microsoft.com/l/message/${t}/${encodeURIComponent(messageId)}`;
  }
  return `https://teams.microsoft.com/l/chat/${t}/conversations`;
}

// 1:1 / group chat conversations with activity in the window, plus their most
// recent messages. Both steps run in-page and return trimmed records.
async function mondayFetchChats(cutoff, depth, maxChats, meName) {
  const listBody = `
    const cutoff = ${cutoff};
    // 'space' = team channels (handled via the activity feed); everything else
    // in the Chat list: 1:1 ('chat'), named group chats ('topic'), meeting chats.
    const wanted = { chat: 1, topic: 1, group: 1, sfbinteropchat: 1, meeting: 1, privatemeeting: 1 };
    const out = [];
    let url = '/v1/users/ME/conversations?view=msnp24Equivalent&pageSize=200&startTime=1';
    for (let page = 0; page < 3 && url; page++) {
      const r = await __chatGet(url);
      if (r.error) return { error: r.error };
      if (!r.ok) return { error: 'HTTP_' + r.status };
      const convs = (r.data && r.data.conversations) || [];
      let oldest = Infinity;
      for (const c of convs) {
        const tp = c.threadProperties || {};
        const props = c.properties || {};
        const last = c.lastMessage || {};
        const lastTime = Date.parse(props.lastimreceivedtime || last.originalarrivaltime || last.composetime || '') || 0;
        if (lastTime) oldest = Math.min(oldest, lastTime);
        const tt = String(tp.threadType || '').toLowerCase();
        if (!wanted[tt]) continue;
        if (props.isemptyconversation === 'True') continue;
        if (lastTime && lastTime < cutoff) continue;
        out.push({
          id: c.id,
          threadType: tt,
          topic: tp.topic || tp.spaceThreadTopic || '',
          lastTime: lastTime,
          consumptionHorizon: props.consumptionhorizon || '',
          messagesUrl: c.messages || '',
        });
      }
      if (oldest !== Infinity && oldest < cutoff) break;
      url = (r.data && r.data._metadata && r.data._metadata.syncState) || '';
      if (convs.length === 0) break;
    }
    return { chats: out };
  `;
  const listed = await skypeEval(listBody);
  if (listed.error) return { error: listed.error, chats: [] };
  const chats = (listed.chats || []).sort((a, b) => b.lastTime - a.lastTime).slice(0, maxChats);
  if (chats.length === 0) return { chats: [] };

  // Per-chat message fetch. A chat is only interesting if it contains a message
  // from SOMEONE ELSE, but the user may have sent an arbitrary number of messages
  // since then — so we cannot size this page off `depth`. Page until we find an
  // incoming message (or run out / cross the cutoff), bounded to keep it cheap.
  const pageSize = Math.min(50, Math.max(depth + 2, 8));
  const msgBody = `
    const chats = ${JSON.stringify(chats)};
    const cutoff = ${cutoff};
    const meName = ${JSON.stringify(meName || '')};
    const pageSize = ${pageSize};
    const MAX_PAGES = 4;
    const out = [];
    const mapMsg = (m) => ({
      id: m.id,
      from: m.imdisplayname || m.fromDisplayNameInToken || '',
      fromId: m.from || '',
      ts: m.originalarrivaltime || m.composetime || '',
      type: m.messagetype || '',
      content: typeof m.content === 'string' ? m.content.slice(0, 4000) : '',
      deleted: !!(m.properties && m.properties.deletetime),
    });
    const isIncoming = (m) =>
      !m.deleted && m.content && /^(RichText|Text)/i.test(m.type || 'Text') &&
      (m.from || '') !== meName && (Date.parse(m.ts) || 0) >= cutoff;
    for (const c of chats) {
      const base = c.messagesUrl || ('/v1/users/ME/conversations/' + encodeURIComponent(c.id) + '/messages');
      let url = base + '?view=msnp24Equivalent&pageSize=' + pageSize + '&startTime=1';
      let msgs = [];
      let err = null;
      for (let page = 0; page < MAX_PAGES && url; page++) {
        const r = await __chatGet(url);
        if (!r || r.error || !r.ok) { err = (r && (r.error || r.status)) || 'ERR'; break; }
        const batch = ((r.data && r.data.messages) || []).map(mapMsg);
        msgs = msgs.concat(batch);
        if (batch.length === 0) break;
        // Stop as soon as this chat has an incoming message we can report.
        if (msgs.some(isIncoming)) break;
        // Stop once we are reading messages older than the window — anything
        // further back cannot produce an in-window item.
        const oldest = batch.reduce((acc, m) => Math.min(acc, Date.parse(m.ts) || Infinity), Infinity);
        if (oldest !== Infinity && oldest < cutoff) break;
        url = (r.data && r.data._metadata && r.data._metadata.syncState) || '';
      }
      if (err && msgs.length === 0) { out.push({ chat: c, messages: [], error: err }); continue; }
      out.push({ chat: c, messages: msgs });
    }
    return { results: out };
  `;
  const fetched = await skypeEval(msgBody);
  if (fetched.error) return { error: fetched.error, chats: [] };
  return { chats, results: fetched.results || [] };
}

// The Teams activity feed (`48:notifications`): mentions, replies and reactions
// aimed at the current user, including channel mentions.
async function mondayFetchActivity(cutoff, limit) {
  const body = `
    const r = await __chatGet('/v1/users/ME/conversations/48:notifications/messages?view=msnp24Equivalent&pageSize=' + ${Math.min(100, Math.max(limit * 4, 50))} + '&startTime=1');
    if (!r || r.error) return { error: (r && r.error) || 'ERR' };
    if (!r.ok) return { error: 'HTTP_' + r.status };
    const out = [];
    for (const m of ((r.data && r.data.messages) || [])) {
      const a = (m.properties && m.properties.activity) || null;
      if (!a) continue;
      const t = Date.parse(a.activityTimestamp || m.originalarrivaltime || '') || 0;
      if (t && t < ${cutoff}) continue;
      out.push({
        activityId: a.activityId,
        activityType: a.activityType || '',
        activitySubtype: a.activitySubtype || '',
        ts: a.activityTimestamp || m.originalarrivaltime || '',
        sourceThreadId: a.sourceThreadId || '',
        sourceMessageId: a.sourceMessageId || '',
        sourceReplyChainId: a.sourceReplyChainId || '',
        from: a.sourceUserImDisplayName || '',
        preview: typeof a.messagePreview === 'string' ? a.messagePreview.slice(0, 4000) : '',
        threadTopic: a.sourceThreadTopic || a.threadTopic || '',
      });
    }
    return { activities: out };
  `;
  const res = await skypeEval(body);
  if (res.error) return { error: res.error, activities: [] };
  return { activities: res.activities || [] };
}

// Chat items: newest message from someone else per conversation, with `depth`
// older messages as context.
function mondayChatItems(results, meName, cutoff, depth) {
  const items = [];
  for (const { chat, messages } of results) {
    const usable = (messages || []).filter(
      (m) => !m.deleted && m.content && /^(RichText|Text)/i.test(m.type || 'Text')
    );
    // Newest-first; take the newest message that is not the user's own.
    const idx = usable.findIndex(
      (m) => (m.from || '') !== meName && (Date.parse(m.ts) || 0) >= cutoff
    );
    if (idx === -1) continue;
    const msg = usable[idx];
    const sender = msg.from || 'unknown';
    const context = usable.slice(idx + 1, idx + 1 + depth).map((m) => ({
      from: m.from || 'unknown',
      date: mondayIso(m.ts),
      body: mondayBody(m).slice(0, 500),
    }));
    const others = Array.from(
      new Set(usable.map((m) => m.from).filter((n) => n && n !== meName))
    );
    const label = chat.topic || (others.length ? others.slice(0, 4).join(', ') : 'Teams chat');
    const oneOnOne = chat.threadType === 'chat' && others.length <= 1;
    const lastRead = parseInt(String(chat.consumptionHorizon).split(';')[0], 10);
    const unread = Number.isFinite(lastRead)
      ? Number(msg.id) > lastRead
      : null;

    items.push({
      id: `teams-msg-${msg.id}`,
      ts: mondayIso(msg.ts),
      source: 'teams',
      type: oneOnOne ? 'chat' : 'group-chat',
      title: `Teams ${oneOnOne ? 'DM' : 'group chat'} — ${label} — ${sender}`,
      url: mondayThreadUrl(chat.id, msg.id),
      threadId: chat.id,
      participants: Array.from(new Set([sender, ...others])),
      body: mondayBody(msg).slice(0, 2000),
      from: sender,
      date: mondayIso(msg.ts),
      chat: label,
      chatType: chat.threadType,
      unread,
      context,
    });
  }
  return items;
}

// Activity-feed items: channel/chat mentions and replies aimed at the user.
function mondayActivityItems(activities, seenThreadIds) {
  const keep = { mention: 1, reply: 1 };
  const items = [];
  for (const a of activities) {
    const kind = String(a.activityType).toLowerCase();
    if (!keep[kind]) continue;
    // Skip activities for chats already represented by a chat item.
    if (a.sourceThreadId && seenThreadIds.has(a.sourceThreadId)) continue;
    const preview = stripHtml(a.preview || '');
    const sender = a.from || 'unknown';
    const where = a.threadTopic ? ` in ${a.threadTopic}` : '';
    const label = kind === 'mention' ? 'mention' : 'reply';
    items.push({
      id: `teams-activity-${a.activityId || `${a.sourceThreadId}-${a.sourceMessageId}`}`,
      ts: mondayIso(a.ts),
      source: 'teams',
      type: `${a.activitySubtype === 'chat' ? 'chat' : 'channel'}-${label}`,
      title: `Teams ${label}${where} — ${sender}`,
      url: mondayThreadUrl(a.sourceThreadId, a.sourceMessageId),
      participants: [sender],
      body: preview.slice(0, 2000),
      from: sender,
      date: mondayIso(a.ts),
      threadId: a.sourceThreadId,
      activityType: kind,
      activitySubtype: a.activitySubtype || '',
      context: [],
    });
  }
  return items;
}

// Fallback only: Graph beta channel scan (the same plumbing `teams activity`
// uses) for channel mentions, used when the activity feed is unavailable.
async function mondayChannelScan(me, cutoff, limit, maxTeams, concurrency) {
  const allTeams = await mondayGetAllSafe(`${GRAPH_BASE}/me/joinedTeams`, 2);
  const scan = allTeams.slice(0, maxTeams);
  if (scan.length === 0) return [];
  console.error(`[teams monday] Fallback: scanning channels in ${scan.length} of ${allTeams.length} teams...`);

  const teamChannels = await pooled(
    concurrency,
    scan.map((team) => async () => {
      const chans = await mondayGetAllSafe(`${GRAPH_BASE}/teams/${team.id}/channels`, 1);
      return { team, channels: chans.slice(0, 3) };
    })
  );

  const results = await pooled(
    concurrency,
    teamChannels.flatMap(({ team, channels }) =>
      channels.map((channel) => async () => {
        const r = await apiGetSafe(
          `${GRAPH_BETA}/teams/${team.id}/channels/${channel.id}/messages?$top=25`
        );
        return { team, channel, messages: r.ok ? r.data?.value || [] : [] };
      })
    )
  );

  const nameLower = (me.displayName || '').toLowerCase();
  const items = [];
  for (const { team, channel, messages } of results) {
    for (const m of messages) {
      if (m.messageType !== 'message' || m.deletedDateTime) continue;
      if ((Date.parse(m.createdDateTime) || 0) < cutoff) continue;
      if (m.from?.user?.id === me.id) continue;
      const bodyText = m.body?.content ? stripHtml(m.body.content) : '';
      const mentioned =
        (m.mentions || []).some((x) => x.mentioned?.user?.id === me.id) ||
        (nameLower && bodyText.toLowerCase().includes(nameLower));
      if (!mentioned) continue;
      const sender = m.from?.user?.displayName || m.from?.application?.displayName || 'unknown';
      items.push({
        id: `teams-msg-${m.id}`,
        ts: mondayIso(m.createdDateTime),
        source: 'teams',
        type: 'channel-mention',
        title: `Teams mention — ${team.displayName} / ${channel.displayName} — ${sender}`,
        url: m.webUrl || mondayThreadUrl(channel.id, m.id),
        participants: [sender],
        body: bodyText.slice(0, 2000),
        from: sender,
        date: mondayIso(m.createdDateTime),
        team: team.displayName,
        channel: channel.displayName,
        context: [],
      });
      if (items.length >= limit) break;
    }
    if (items.length >= limit) break;
  }
  return items;
}

// Safe (never-die) paginated Graph GET used by the monday path.
async function mondayGetAllSafe(url, maxPages) {
  const results = [];
  let next = url;
  let pages = 0;
  while (next && pages < (maxPages || 1)) {
    const r = await apiGetSafe(next);
    if (!r.ok) break;
    if (r.data?.value) results.push(...r.data.value);
    next = r.data?.['@odata.nextLink'] || null;
    pages++;
  }
  return results;
}

async function cmdMonday() {
  // The monday source protocol requires a single JSON array on stdout and exit 0,
  // ALWAYS — an empty inbox is []. Teams can fail hard underneath us (no signed-in
  // tab, refresh token unobtainable), and those paths call die() -> process.exit(1),
  // which would emit no array at all and break the aggregator. Contain that here.
  try {
    await mondayRun();
  } catch (e) {
    const msg = e?.message || String(e);
    console.error(`[teams monday] WARNING: Teams unavailable (${msg}) — emitting empty inbox.`);
    console.log("[]");
  }
}

async function mondayRun() {
  const f = parseMondayFlags(process.argv.slice(2));
  const cutoff = mondayCutoff(f.date);
  const maxTeams = parseInt(flags['max-teams'] || '10', 10);
  const concurrency = parseInt(flags.concurrency || '5', 10);
  console.error(
    `[teams monday] limit=${f.limit} depth=${f.depth} date=${f.date} (since ${new Date(cutoff).toISOString()})`
  );

  // Identify the user (also warms up the in-page refresh-token capture that the
  // chat-service calls rely on).
  const meResp = await apiGetSafe(`${GRAPH_BASE}/me`);
  const me = meResp.ok ? meResp.data || {} : {};
  if (!meResp.ok) {
    console.error(
      `[teams monday] WARNING: /me failed (status ${meResp.status}) — is the Teams tab open and signed in?`
    );
  }
  const meName = me.displayName || '';

  // 1. 1:1 + group chats via the Teams chat service.
  let chatItems = [];
  const chatThreadIds = new Set();
  try {
    const chats = await mondayFetchChats(cutoff, f.depth, Math.max(f.limit, 20), meName);
    if (chats.error) {
      console.error(`[teams monday] WARNING: chat service unavailable (${chats.error}).`);
    } else {
      console.error(`[teams monday] ${(chats.chats || []).length} chats active in window.`);
      chatItems = mondayChatItems(chats.results || [], meName, cutoff, f.depth);
      // Suppress activity-feed duplicates ONLY for chats that actually produced a
      // chat item. Adding every listed chat id would also discard mentions/replies
      // from chats whose fetch failed or yielded nothing, losing them entirely.
      for (const it of chatItems) if (it.threadId) chatThreadIds.add(it.threadId);
    }
  } catch (e) {
    console.error(`[teams monday] WARNING: chat scan failed: ${e?.message || e}`);
  }

  // 2. Channel/chat mentions + replies via the activity feed.
  let activityItems = [];
  try {
    const act = await mondayFetchActivity(cutoff, f.limit);
    if (act.error) {
      console.error(`[teams monday] WARNING: activity feed unavailable (${act.error}).`);
    } else {
      activityItems = mondayActivityItems(act.activities, chatThreadIds);
      console.error(
        `[teams monday] ${act.activities.length} activity records in window → ${activityItems.length} mention/reply items.`
      );
    }
  } catch (e) {
    console.error(`[teams monday] WARNING: activity feed failed: ${e?.message || e}`);
  }

  // 3. Fallback: Graph channel scan when the activity feed produced nothing.
  if (activityItems.length === 0 && me.id) {
    try {
      activityItems = await mondayChannelScan(me, cutoff, f.limit, maxTeams, concurrency);
      console.error(`[teams monday] Fallback channel scan → ${activityItems.length} items.`);
    } catch (e) {
      console.error(`[teams monday] WARNING: channel scan failed: ${e?.message || e}`);
    }
  }

  const seen = new Set();
  const items = [...chatItems, ...activityItems]
    .filter((it) => {
      if (!it.id || seen.has(it.id)) return false;
      seen.add(it.id);
      return true;
    })
    .sort((a, b) => (Date.parse(b.ts) || 0) - (Date.parse(a.ts) || 0))
    .slice(0, f.limit);

  console.error(
    `[teams monday] ${items.length} items (${chatItems.length} chat, ${activityItems.length} mention/reply).`
  );
  console.log(JSON.stringify(items));
}

function showHelp() {
  console.log(`teams  Microsoft Teams access via Graph API + Substrate Search

Usage: teams <command> [args] [--since=<duration>] [--top=<n>] [--max-teams=<n>]

Commands:
  teams                             List joined teams
  channels <team>                   List channels in a team
  channels <team> --search=term     Filter channels by name
  channels --search=term            Search channels across all teams
  history <team> <channel>          Fetch recent messages (default: --since=24h)
  activity                          Messages mentioning/involving me (default: --since=24h)
  post <team> <channel> <message>   Post a message to a channel
  post ... --reply-to=<msg-id>      Reply in a thread
  post --live <message>             Post into the CURRENTLY ACTIVE meeting chat (visible to all)
  thread <team> <channel> <msg-id>  Read replies to a message
  user <user-id-or-name>            Look up a user
  info <team> <channel>             Channel metadata
  search <query>                    Full-text search across Teams messages
  unanswered <team> <channel>       Messages with no replies (default: --since=48h)
  digest                            Activity summary across all teams (default: --since=24h, --max-teams=10)
  monday --limit N --depth N --date Nd
                                    monday-protocol inbox source: JSON array of unread/recent
                                    chat messages + channel mentions on stdout (logs on stderr)
  transcribe [start]                Turn on live captions in the active meeting and capture the transcript
  transcribe start --ntfy           Copilot mode: POST each finalized phrase to SLICC's ntfy hook
                                    teams (slicc ntfy setup + hook add, reused next time); prints
                                    the ntfy sub line that makes each phrase a lick for the cone
  transcribe start --ntfy=<url>     ...or to an https URL of your own (an ntfy.sliccy.ai hook)
  transcribe flush [--snapshot]     Append new phrases; --snapshot also grabs a deduped screen-share frame
  transcribe status                 Show whether captions render + buffered/live lines
  transcribe follow [--out=FILE]    Stream the transcript live and flush continuously (blocks)
  transcribe follow --command='<cmd>'  Run sh -c '<cmd>' per phrase, with $TEAMS_TEXT,
                                    $TEAMS_AUTHOR, $TEAMS_TS and $TEAMS_RAW (use them quoted)
  transcribe stop [--out=FILE]      Final flush, end copilot mode, stop the collector
    flags: --out=FILE  --ntfy[=URL]  --snapshot  --shots-dir=DIR  --interval=SEC (follow)

Teams uses a background tab of its own (opened on first use, kept in
~/.local/state/teams/tab.json) and never reloads yours on its own.
--tab=<targetId> uses that tab instead; the first API call may reload it to sign in.

Aliases: messages/msgs → history, mentions → activity

Duration format: <number><unit> where unit is m(inutes), h(ours), d(ays), w(eeks)
  Examples: 30m, 24h, 7d, 2w

--max-teams=N    Cap digest/activity/search scan to N teams (default: 10).
--concurrency=N  Parallel API requests for digest/activity/search (default: 5, max: 10).

Team and channel arguments accept display names (case-insensitive partial match) or IDs.

Search cascade: Substrate Search → Graph Search API → channel scan fallback.
Activity cascade: Substrate Search → Graph Search → channel scan + chat/DM scan.

Authentication: API calls run inside the Teams tab via the sliccy:browser bridge,
so the MSAL session token is consumed in-page and never written to disk.
Requires an authenticated Teams tab open at https://teams.microsoft.com.`);
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

switch (subcommand) {
  case 'teams':
    await cmdTeams();
    break;
  case 'channels':
    await cmdChannels();
    break;
  case 'history':
  case 'messages':
  case 'msgs':
    await cmdHistory();
    break;
  case 'activity':
  case 'mentions':
    await cmdActivity();
    break;
  case 'post':
    await cmdPost();
    break;
  case 'thread':
    await cmdThread();
    break;
  case 'user':
    await cmdUser();
    break;
  case 'info':
    await cmdInfo();
    break;
  case 'search':
    await cmdSearch();
    break;
  case 'unanswered':
    await cmdUnanswered();
    break;
  case 'digest':
    await cmdDigest();
    break;
  case 'monday':
    await cmdMonday();
    break;
  case 'transcribe':
  case 'transcript':
  case 'caption':
  case 'captions':
    await cmdTranscribe();
    break;
  case '--help':
  case '-h':
  case 'help':
  case '':
    showHelp();
    break;
  default:
    console.error(`Unknown command: ${subcommand}`);
    showHelp();
    process.exit(1);
}
