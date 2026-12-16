'use strict';

const path = require('path');

const ACTIONS = [
  'load-items',
  'ensure-item',
  'update-status',
  'open-file',
  'add-comment',
  'add-findings',
  'clear-findings',
  'add-pin',
  'set-pin-done',
  'set-comment-done',
  'request-pins',
  'remove-pin',
  'revisions-result',
  'set-review-mode',
  'set-speck',
  'clear-pins',
];
const JOBS = ['tab', 'snapshot', 'overlay', 'render', 'file', 'ack', 'annotations'];
const ACK = 'inbox.ack';
const INBOX = 'inbox.jsonl';
const MAX_MESSAGE = 48 * 1024;
const COMPACT_AT = 256 * 1024;
const MAX_TABS = 20;
const EVAL_MS = 25000;
const TAB_ID = /^[A-Za-z0-9]{8,64}$/;
const IMAGE_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  woff: 'font/woff',
  woff2: 'font/woff2',
};

class Refused extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function parseInbox(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && Number.isInteger(e.seq) && e.msg && typeof e.msg === 'object') out.push(e);
    } catch (_) {}
  }
  return out;
}

function readAck(fs, dir) {
  try {
    const n = parseInt(fs.readFileSync(path.join(dir, ACK), 'utf8'), 10);
    return Number.isInteger(n) && n > 0 ? n : 0;
  } catch (_) {
    return 0;
  }
}

function readInbox(fs, dir) {
  try {
    return parseInbox(fs.readFileSync(path.join(dir, INBOX), 'utf8'));
  } catch (_) {
    return [];
  }
}

function send(fs, dir, raw, now = Date.now()) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch (_) {
    throw new Refused('review send: the argument is not JSON');
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg))
    throw new Refused('review send: expected a JSON object');
  if (!ACTIONS.includes(msg.action)) {
    throw new Refused(
      `review send: unknown action ${JSON.stringify(msg.action)} (one of ${ACTIONS.join(', ')})`
    );
  }
  if (!fs.existsSync(dir))
    throw new Refused(`review send: ${dir} does not exist. Run: review install`);
  const file = path.join(dir, INBOX);
  const all = readInbox(fs, dir);
  const seq = (all.length ? all[all.length - 1].seq : 0) + 1;
  const line = JSON.stringify({ seq, ts: now, msg }) + '\n';
  if (Buffer.byteLength(line) > MAX_MESSAGE) {
    throw new Refused(
      `review send: message is ${Buffer.byteLength(line)} bytes, the limit is ${MAX_MESSAGE}. Send items in smaller load-items or ensure-item batches.`
    );
  }
  fs.appendFileSync(file, line, { mode: 0o644 });
  try {
    if (fs.statSync(file).size > COMPACT_AT) {
      const acked = readAck(fs, dir);
      const all2 = readInbox(fs, dir);
      const keep = all2.filter((e, i2) => e.seq > acked || i2 === all2.length - 1);
      if (keep.length < all2.length) {
        fs.writeFileSync(file + '.tmp', keep.map((e) => JSON.stringify(e)).join('\n') + '\n', {
          mode: 0o644,
        });
        fs.renameSync(file + '.tmp', file);
      }
    }
  } catch (_) {}
  return { seq };
}

function cgiWrapper(name, reviewPath) {
  return `#!/bin/sh\nexec '${reviewPath}' cgi ${name}\n`;
}
const INBOX_SCRIPT = `#!/bin/sh
if [ "$HTTP_SEC_FETCH_SITE" = "cross-site" ]; then
  printf 'Status: 403 Forbidden\\r\\nContent-Type: application/json\\r\\n\\r\\n{"error":"cross-site request refused"}'
  exit 0
fi
printf 'Content-Type: text/plain; charset=utf-8\\r\\nCache-Control: no-store\\r\\n\\r\\n'
[ -f inbox.jsonl ] && cat inbox.jsonl
exit 0
`;

function webhookUrl(value, flag) {
  if (value === undefined || value === '') return '';
  let u;
  try {
    u = new URL(String(value));
  } catch (_) {
    throw new Refused(`${flag}: not a URL`);
  }
  if (!/^https?:$/.test(u.protocol) || /['"\\\s<>]/.test(String(value)))
    throw new Refused(`${flag}: expected a plain http(s) URL`);
  return String(value);
}

function put(fs, file, content, mode, changed) {
  let same = false;
  try {
    same = fs.readFileSync(file, 'utf8') === content;
  } catch (_) {}
  if (!same) {
    fs.writeFileSync(file, content, { mode });
    changed.push(file);
  }
  fs.chmodSync(file, mode);
}

function reviewCommandPath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /['\\\s\0]/.test(value)) {
    throw new Refused('install: could not find the absolute path of the review command');
  }
  return value;
}

function install({ fs, pkgRoot, dir, webhook, speckWebhook, reviewPath }) {
  const reviewBin = reviewCommandPath(reviewPath);
  const read = (p) => fs.readFileSync(path.join(pkgRoot, p), 'utf8');
  const changed = [];
  const mk = (d) => {
    fs.mkdirSync(d, { recursive: true, mode: 0o755 });
    fs.chmodSync(d, 0o755);
  };
  mk(dir);
  mk(path.join(dir, 'overlay'));
  mk(path.join(dir, 'cgi-bin'));

  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  } catch (_) {
    cfg = {};
  }
  if (webhook !== undefined) cfg.webhookUrl = webhookUrl(webhook, '--webhook-url');
  if (speckWebhook !== undefined)
    cfg.speckWebhookUrl = webhookUrl(speckWebhook, '--speck-webhook-url');
  cfg.webhookUrl = cfg.webhookUrl || '';
  cfg.speckWebhookUrl = cfg.speckWebhookUrl || '';
  put(fs, path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2) + '\n', 0o644, changed);

  put(fs, path.join(dir, 'review.shtml'), read('templates/review.shtml'), 0o644, changed);
  for (const f of fs.readdirSync(path.join(pkgRoot, 'overlay')).filter((n) => n.endsWith('.js'))) {
    put(fs, path.join(dir, 'overlay', f), read(`overlay/${f}`), 0o644, changed);
  }
  const resolved = read('overlay/enter.js')
    .split('__WEBHOOK_URL__')
    .join(cfg.webhookUrl)
    .split('__SPECK_WEBHOOK_URL__')
    .join(cfg.speckWebhookUrl);
  put(fs, path.join(dir, 'enter.resolved.js'), resolved, 0o644, changed);
  for (const j of JOBS)
    put(fs, path.join(dir, 'cgi-bin', j), cgiWrapper(j, reviewBin), 0o755, changed);
  put(fs, path.join(dir, 'cgi-bin', 'inbox'), INBOX_SCRIPT, 0o755, changed);
  return { dir, changed, webhookUrl: cfg.webhookUrl, speckWebhookUrl: cfg.speckWebhookUrl };
}

function httpUrl(value, what = 'url') {
  if (typeof value !== 'string' || value.length > 2048)
    throw new Refused(`${what}: expected a string of at most 2048 characters`);
  let u;
  try {
    u = new URL(value);
  } catch (_) {
    throw new Refused(`${what}: not a URL`);
  }
  if (!/^https?:$/.test(u.protocol)) throw new Refused(`${what}: only http(s) is allowed`);
  return u.href;
}

function homePath(value) {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.length > 1024 ||
    /[\0\n]/.test(value)
  ) {
    throw new Refused('path: expected an absolute path');
  }
  if (value.split('/').some((s) => s === '..' || s === '.'))
    throw new Refused('path: . and .. segments are refused');
  if (value.startsWith('/shared/'))
    throw new Refused('path: /shared does not exist on SLICC 7, use the /home/... path');
  if (!value.startsWith('/home/'))
    throw new Refused('path: only files under /home are readable', 403);
  return value;
}

function readTabs(fs, dir) {
  try {
    const t = JSON.parse(fs.readFileSync(path.join(dir, 'tabs.json'), 'utf8'));
    return t && typeof t === 'object' && !Array.isArray(t) ? t : {};
  } catch (_) {
    return {};
  }
}
function writeTabs(fs, dir, tabs) {
  const keep = Object.entries(tabs)
    .sort((a, b) => a[1].ts - b[1].ts)
    .slice(-MAX_TABS);
  fs.writeFileSync(path.join(dir, 'tabs.json'), JSON.stringify(Object.fromEntries(keep)) + '\n', {
    mode: 0o644,
  });
}

function ownedTab(ctx, id) {
  if (typeof id !== 'string' || !TAB_ID.test(id)) throw new Refused('tab: expected a tab id');
  if (!readTabs(ctx.fs, ctx.dir)[id])
    throw new Refused('tab: not a tab the review panel opened', 403);
  return id;
}

async function openTab(ctx, url) {
  const r = await ctx.exec.spawn(['playwright-cli', 'open', url, '--foreground']);
  const m = /\[targetId:\s*([A-Za-z0-9]+)\s*\]/.exec(String(r.stdout || ''));
  if (!m || !TAB_ID.test(m[1]))
    throw new Refused('could not open a tab (is playwright-cli available?)', 502);
  const tabs = readTabs(ctx.fs, ctx.dir);
  tabs[m[1]] = { url, ts: ctx.now() };
  writeTabs(ctx.fs, ctx.dir, tabs);
  return m[1];
}
async function closeTab(ctx, id) {
  const tabs = readTabs(ctx.fs, ctx.dir);
  delete tabs[id];
  writeTabs(ctx.fs, ctx.dir, tabs);
  try {
    await ctx.exec.spawn(['playwright-cli', 'tab-close', '--tab', id]);
  } catch (_) {}
}

function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, rej) => {
      timer = setTimeout(() => rej(new Refused(`${what} timed out`, 504)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function evalIn(ctx, tab, source) {
  return withTimeout(ctx.browser().evalAsync({ targetId: tab }, source), EVAL_MS, 'page script');
}

function overlayFile(ctx, name) {
  return ctx.fs.readFileSync(path.join(ctx.dir, name), 'utf8');
}

function jsonAnswer(value, status = 200) {
  return {
    status,
    headers: { 'Content-Type': 'application/json' },
    body: Buffer.from(JSON.stringify(value)),
  };
}

const jobs = {
  async tab(ctx, req) {
    if (req.method !== 'POST') throw new Refused('POST only', 405);
    const p = req.json;
    if (p.op === 'open') return jsonAnswer({ tab: await openTab(ctx, httpUrl(p.url)) });
    if (p.op === 'close') {
      await closeTab(ctx, ownedTab(ctx, p.tab));
      return jsonAnswer({ closed: true });
    }
    throw new Refused('op: open or close');
  },

  async snapshot(ctx, req) {
    if (req.method !== 'POST') throw new Refused('POST only', 405);
    const url = httpUrl(req.json.url);
    const builder = overlayFile(ctx, 'overlay/snap-builder.js');
    const tab = await openTab(ctx, url);
    try {
      const out = await evalIn(ctx, tab, builder);
      return jsonAnswer({ result: typeof out === 'string' ? out : JSON.stringify(out) });
    } finally {
      await closeTab(ctx, tab);
    }
  },

  async overlay(ctx, req) {
    if (req.method !== 'POST') throw new Refused('POST only', 405);
    const p = req.json;
    const tab = ownedTab(ctx, p.tab);
    let source;
    if (p.op === 'inject') {
      if (
        !Array.isArray(p.pins) ||
        p.pins.length > 500 ||
        p.pins.some((x) => !x || typeof x !== 'object' || Array.isArray(x))
      ) {
        throw new Refused('pins: expected an array of at most 500 objects');
      }
      source =
        `(function(){window.__sliccWantAdd=${p.wantAdd === true};window.__sliccReviewAll=${JSON.stringify(p.pins)};})();\n` +
        overlayFile(ctx, 'enter.resolved.js');
    } else if (p.op === 'exit') {
      source = overlayFile(ctx, 'overlay/exit.js');
    } else if (p.op === 'marker') {
      if (!Number.isInteger(p.num) || typeof p.done !== 'boolean')
        throw new Refused('num and done: expected an integer and a boolean');
      source =
        `window.__rvRemoveNum=${p.num};window.__rvRemoveDone=${p.done};\n` +
        overlayFile(ctx, 'overlay/remove-marker.js');
    } else {
      throw new Refused('op: inject, exit or marker');
    }
    const out = await evalIn(ctx, tab, source);
    return jsonAnswer({ result: out === undefined ? null : out });
  },

  async render(ctx, req) {
    if (req.method !== 'POST') throw new Refused('POST only', 405);
    const p = req.json;
    let argv;
    if (p.op === 'fountain') argv = ['fountain', 'render', homePath(p.path), '--json'];
    else if (p.op === 'fetch') argv = ['curl', '-fL', '--max-time', '20', httpUrl(p.url)];
    else throw new Refused('op: fountain or fetch');
    const r = await ctx.exec.spawn(argv);
    return jsonAnswer({
      exitCode: r.exitCode,
      stdout: String(r.stdout || ''),
      stderr: String(r.stderr || ''),
    });
  },

  async ack(ctx, req) {
    if (req.method !== 'POST') throw new Refused('POST only', 405);
    const n = req.json.seq;
    if (!Number.isInteger(n) || n < 0) throw new Refused('seq: expected a non-negative integer');
    if (n > readAck(ctx.fs, ctx.dir))
      ctx.fs.writeFileSync(path.join(ctx.dir, ACK), String(n) + '\n', { mode: 0o644 });
    return jsonAnswer({ ack: n });
  },

  async annotations(ctx, req) {
    if (req.method !== 'GET') throw new Refused('GET only', 405);
    let body;
    try {
      body = ctx.fs.readFileSync(path.join(ctx.dir, 'overlay', 'annotations.js'));
    } catch (_) {
      throw new Refused('the annotation editor is not installed. Run: review install', 404);
    }
    return {
      status: 200,
      headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' },
      body,
    };
  },

  async file(ctx, req) {
    if (req.method !== 'GET') throw new Refused('GET only', 405);
    const p = homePath(req.query.path);
    const type = IMAGE_TYPES[p.split('.').pop().toLowerCase()];
    if (!type) throw new Refused('path: only image and font files are served', 403);
    return { status: 200, headers: { 'Content-Type': type }, body: ctx.fs.readFileSync(p) };
  },
};

function refuseCrossSite(env) {
  if (String(env.HTTP_SEC_FETCH_SITE || '').toLowerCase() === 'cross-site')
    throw new Refused('cross-site request refused', 403);
  if (env.HTTP_ORIGIN) {
    let host = '';
    try {
      host = new URL(env.HTTP_ORIGIN).host;
    } catch (_) {
      host = '';
    }
    if (!host || host !== env.HTTP_HOST) throw new Refused('cross-origin request refused', 403);
  }
}

function parseQuery(qs) {
  const out = {};
  for (const [k, v] of new URLSearchParams(qs || '')) out[k] = v;
  return out;
}

async function cgi(name, ctx) {
  const env = ctx.env || {};
  const respond = (a) => {
    const head = Object.entries({ Status: String(a.status), ...a.headers })
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n');
    return Buffer.concat([Buffer.from(head + '\r\n\r\n'), Buffer.from(a.body)]);
  };
  try {
    if (!JOBS.includes(name)) throw new Refused(`unknown job ${JSON.stringify(name)}`, 404);
    const req = {
      method: env.REQUEST_METHOD || 'GET',
      query: parseQuery(env.QUERY_STRING),
      json: {},
    };
    refuseCrossSite(env);
    if (req.method === 'POST') {
      if (!/^application\/json\s*(;|$)/i.test(env.CONTENT_TYPE || ''))
        throw new Refused('Content-Type: application/json is required', 415);
      try {
        req.json = JSON.parse(String(ctx.stdin || '') || '{}');
      } catch (_) {
        throw new Refused('body: not JSON');
      }
      if (!req.json || typeof req.json !== 'object' || Array.isArray(req.json))
        throw new Refused('body: expected a JSON object');
    }
    return respond(await jobs[name](ctx, req));
  } catch (e) {
    const status = e instanceof Refused ? e.status : 500;
    if (!(e instanceof Refused) && ctx.log) ctx.log(`${name}: ${e && e.message ? e.message : e}`);
    return respond(jsonAnswer({ error: e && e.message ? e.message : String(e) }, status));
  }
}

module.exports = {
  ACTIONS,
  JOBS,
  INBOX,
  Refused,
  send,
  readInbox,
  parseInbox,
  install,
  cgi,
  homePath,
  httpUrl,
};
