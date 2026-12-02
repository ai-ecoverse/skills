// x.js — talk to X (Twitter) the way its own web client does, for x.jsh.
//
// Everything X's web app does goes through GraphQL at /i/api/graphql/<queryId>/<Op>.
// The query ids and the feature switches each operation needs rotate with every
// web release, so nothing here hard-codes them: pageCall() runs inside a logged-in
// x.com tab and reads them from the webpack modules the tab has loaded. Shapes
// captured live 2026-12-02 (web client main.b886f4ed06b9dde1a.js).
//
// pageCall and parseOperation are serialized into the page by pageScript(), so
// they must not use anything from this module's scope. The rest are pure
// functions with no I/O, so tests feed them fixtures.

const TLDS = require('./tlds.js');

// The web app's own public client token: the same string ships in every
// browser's copy of main.js, and the session (cookies + ct0) is what
// authenticates. Not a secret.
const WEB_BEARER =
  'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';

// An x.com / twitter.com tab running the web app.
const TAB_URL = /^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\//;

// ── in the page ───────────────────────────────────────────────────────

// One operation's definition out of a webpack module's source:
// {queryId:"…",operationName:"Op",operationType:"query",metadata:{featureSwitches:[…],fieldToggles:[…]}}
function parseOperation(src, name) {
  const at = src.indexOf(`operationName:"${name}"`);
  if (at === -1) return null;
  const start = src.lastIndexOf('queryId:"', at);
  if (start === -1 || at - start > 200 || src.slice(start, at).indexOf('operationName:') !== -1) {
    return null;
  }
  const queryId = src.slice(start + 9, src.indexOf('"', start + 9));
  if (!/^[A-Za-z0-9_-]+$/.test(queryId)) return null;
  const next = src.indexOf('queryId:"', at);
  const body = src.slice(at, next === -1 ? at + 20000 : next);
  const type = /operationType:"(\w+)"/.exec(body);
  const list = (key) => {
    const m = new RegExp(`${key}:\\[([^\\]]*)\\]`).exec(body);
    if (!m) return [];
    return m[1]
      .split(',')
      .map((s) => s.trim().replace(/^"|"$/g, ''))
      .filter(Boolean);
  };
  return {
    queryId,
    type: type ? type[1] : 'query',
    features: list('featureSwitches'),
    fieldToggles: list('fieldToggles'),
  };
}

// Runs in the x.com tab. req: { op, variables, method?, chunks?, features?,
// fieldToggles?, bearer }. Returns { status, ok, body, viewer, rate } or
// { error: 'not-app' | 'signed-out' | 'unknown-operation' | 'network', message? }.
async function pageCall(req, parseOp) {
  const w = window;
  if (!w.__sliccX) w.__sliccX = { ops: {} };
  const st = w.__sliccX;
  if (!st.wr) {
    const q = w.webpackChunk_twitter_responsive_web;
    if (!q || typeof q.push !== 'function') return { error: 'not-app' };
    q.push([
      [Symbol('slicc-x')],
      {},
      (r) => {
        st.wr = r;
      },
    ]);
    if (!st.wr) return { error: 'not-app' };
  }
  const wr = st.wr;
  const scan = (name) => {
    const needle = `operationName:"${name}"`;
    for (const k of Object.keys(wr.m)) {
      const src = String(wr.m[k]);
      if (src.indexOf(needle) === -1) continue;
      const d = parseOp(src, name);
      if (d) return d;
    }
    return null;
  };
  let def = st.ops[req.op] || scan(req.op);
  // Operations of pages the tab has not opened yet live in lazy chunks: load
  // the chunks whose names match (as navigating there would), then look again.
  if (!def && req.chunks) {
    const re = new RegExp(req.chunks);
    const ids = [];
    for (const m of String(wr.u).matchAll(/(\d+(?:e\d+)?):"([^"]+)"/g)) {
      if (re.test(m[2])) ids.push(Number(m[1]));
    }
    await Promise.allSettled(ids.map((id) => wr.e(id)));
    def = scan(req.op);
  }
  if (!def) return { error: 'unknown-operation', op: req.op };
  st.ops[req.op] = def;

  if (!st.session) {
    const el = Array.from(document.scripts).find(
      (s) => !s.src && s.textContent.indexOf('window.__INITIAL_STATE__=') === 0
    );
    let state = null;
    if (el) {
      const t = el.textContent;
      const end = t.indexOf(';window.__META_DATA__');
      try {
        state = JSON.parse(t.slice(t.indexOf('=') + 1, end === -1 ? undefined : end));
      } catch (_) {
        state = null;
      }
    }
    const fsw = (state && state.featureSwitch) || {};
    const values = {};
    for (const src of [fsw.defaultConfig, fsw.user && fsw.user.config]) {
      for (const k of Object.keys(src || {})) {
        if (typeof src[k].value === 'boolean') values[k] = src[k].value;
      }
    }
    st.session = {
      viewer: (state && state.session && state.session.user_id) || null,
      language: (state && state.session && state.session.language) || 'en',
      features: values,
    };
  }
  const ct0 = /(?:^|;\s*)ct0=([^;]+)/.exec(document.cookie);
  if (!ct0 || !st.session.viewer) return { error: 'signed-out' };
  if (req.inspect) return { def, viewer: st.session.viewer };

  // X's own x-client-transaction-id generator: the export that knows jf.x.com,
  // in the module that sets the header. Some operations (SearchTimeline) 404
  // without it.
  if (st.txid === undefined) {
    st.txid = null;
    for (const k of Object.keys(wr.m)) {
      if (String(wr.m[k]).indexOf('"x-client-transaction-id"]=await') === -1) continue;
      try {
        const ex = wr(k);
        for (const key of Object.keys(ex)) {
          const f = ex[key];
          if (typeof f === 'function' && String(f).indexOf('jf.x.com') !== -1) st.txid = f;
        }
      } catch (_) {
        st.txid = null;
      }
      if (st.txid) break;
    }
  }

  const features = {};
  for (const f of def.features) features[f] = st.session.features[f] === true;
  Object.assign(features, req.features || {});
  const fieldToggles = {};
  for (const f of def.fieldToggles) fieldToggles[f] = false;
  Object.assign(fieldToggles, req.fieldToggles || {});

  const path = `/i/api/graphql/${def.queryId}/${req.op}`;
  const method = req.method || (def.type === 'mutation' ? 'POST' : 'GET');
  const headers = {
    authorization: `Bearer ${req.bearer}`,
    'content-type': 'application/json',
    'x-csrf-token': decodeURIComponent(ct0[1]),
    'x-twitter-active-user': 'yes',
    'x-twitter-auth-type': 'OAuth2Session',
    'x-twitter-client-language': st.session.language,
  };
  if (st.txid) {
    try {
      headers['x-client-transaction-id'] = await st.txid(location.origin, path, method);
    } catch (_) {
      // without it most operations still answer
    }
  }
  let url = path;
  const init = { method, headers, credentials: 'include' };
  const variables = req.variables || {};
  if (method === 'GET') {
    const q = { variables: JSON.stringify(variables) };
    if (def.features.length) q.features = JSON.stringify(features);
    if (def.fieldToggles.length) q.fieldToggles = JSON.stringify(fieldToggles);
    url += `?${new URLSearchParams(q)}`;
  } else {
    const b = { variables, queryId: def.queryId };
    if (def.features.length) b.features = features;
    if (def.fieldToggles.length) b.fieldToggles = fieldToggles;
    init.body = JSON.stringify(b);
  }
  let res;
  try {
    res = await fetch(url, init);
  } catch (e) {
    return {
      error: 'network',
      message: String((e && e.message) || e),
      write: def.type === 'mutation' || method !== 'GET',
    };
  }
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch (_) {
    body = null;
  }
  return {
    status: res.status,
    ok: res.ok,
    body,
    text: body === null ? text.slice(0, 300) : undefined,
    viewer: st.session.viewer,
    rate: {
      limit: res.headers.get('x-rate-limit-limit'),
      remaining: res.headers.get('x-rate-limit-remaining'),
      reset: res.headers.get('x-rate-limit-reset'),
    },
  };
}

// The expression browser.evalAsync runs: both functions travel as source, the
// request as JSON (never concatenated into code).
function pageScript(req) {
  return `(${pageCall.toString()})(${JSON.stringify({ bearer: WEB_BEARER, ...req })}, ${parseOperation.toString()})`;
}

// ── arguments ─────────────────────────────────────────────────────────

// argv words → { positional, flags }. Flags named in `booleans` never take the
// next word as their value, so `x search --latest rust` searches for "rust".
// Other flags take `--name=value` or `--name value`; `--` ends the flags.
function parseArgs(words, booleans) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < words.length; i++) {
    const a = String(words[i]);
    if (a === '--') {
      positional.push(...words.slice(i + 1).map(String));
      break;
    }
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      const name = eq === -1 ? a.slice(2) : a.slice(2, eq);
      if (eq !== -1) flags[name] = a.slice(eq + 1);
      else if (booleans.has(name)) flags[name] = true;
      else if (i + 1 < words.length && !String(words[i + 1]).startsWith('--')) {
        flags[name] = String(words[++i]);
      } else flags[name] = true;
      continue;
    }
    if (/^-[a-zA-Z]+$/.test(a)) {
      for (const ch of a.slice(1)) flags[ch] = true;
      continue;
    }
    positional.push(a);
  }
  return { positional, flags };
}

// A post id from an id or a post URL (x.com, twitter.com, mobile., /i/web/status/).
function tweetId(input) {
  const s = String(input ?? '').trim();
  if (/^\d{1,20}$/.test(s)) return s;
  let u;
  try {
    u = new URL(s);
  } catch (_) {
    return null;
  }
  if (!/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(u.hostname)) return null;
  const m = /\/status(?:es)?\/(\d{1,20})(?:\/|$)/.exec(u.pathname);
  return m ? m[1] : null;
}

// @handle, handle, a profile URL, or id:<digits> → { handle } | { id } | null.
function userRef(input) {
  const s = String(input ?? '').trim();
  const id = /^id:(\d{1,20})$/.exec(s);
  if (id) return { id: id[1] };
  let h = s.replace(/^@/, '');
  try {
    const u = new URL(s);
    if (/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(u.hostname)) {
      h = u.pathname.split('/')[1] || '';
    }
  } catch (_) {
    // not a URL
  }
  return /^[A-Za-z0-9_]{1,15}$/.test(h) ? { handle: h } : null;
}

// ── responses ─────────────────────────────────────────────────────────

const decodeHtml = (s) =>
  String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

function iso(date) {
  if (!date) return null;
  const t = typeof date === 'number' ? date : Date.parse(date);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const num = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// A user result (new schema: core/profile_bio/relationship_counts; old: legacy).
function userOf(r) {
  if (!r || typeof r !== 'object') return null;
  if (r.__typename === 'UserUnavailable') {
    return { id: r.rest_id || null, unavailable: r.reason || r.message || 'unavailable' };
  }
  const core = r.core || {};
  const l = r.legacy || {};
  const counts = r.relationship_counts || {};
  const rel = r.relationship_perspectives || {};
  const handle = core.screen_name || l.screen_name || null;
  const urls = (l.entities && l.entities.url && l.entities.url.urls) || [];
  return {
    id: r.rest_id || l.id_str || null,
    handle,
    name: core.name || l.name || null,
    bio: decodeHtml((r.profile_bio && r.profile_bio.description) ?? l.description ?? ''),
    location: (r.location && r.location.location) || l.location || '',
    website: (urls[0] && urls[0].expanded_url) || (r.website && r.website.url) || null,
    created_at: iso(core.created_at || l.created_at),
    verified: !!(r.is_blue_verified || (r.verification && r.verification.verified) || l.verified),
    protected: !!((r.privacy && r.privacy.protected) || l.protected),
    followers: num(counts.followers ?? l.followers_count),
    following: num(counts.following ?? l.friends_count),
    posts: num((r.tweet_counts && r.tweet_counts.tweets) ?? l.statuses_count),
    you_follow: rel.following ?? l.following ?? null,
    follows_you: rel.followed_by ?? l.followed_by ?? null,
    avatar: (r.avatar && r.avatar.image_url) || l.profile_image_url_https || null,
    url: handle ? `https://x.com/${handle}` : null,
  };
}

function mediaOf(legacy) {
  const list =
    (legacy.extended_entities && legacy.extended_entities.media) ||
    (legacy.entities && legacy.entities.media) ||
    [];
  return list.map((m) => {
    const out = { type: m.type, url: m.media_url_https || m.media_url || null };
    if (m.ext_alt_text) out.alt = m.ext_alt_text;
    const variants = (m.video_info && m.video_info.variants) || [];
    const mp4 = variants
      .filter((v) => v.content_type === 'video/mp4')
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
    if (mp4) out.video = mp4.url;
    return out;
  });
}

// The text as X shows it: the long-form text of a long post, t.co links
// expanded, the media link and leading reply @mentions dropped (display_text_range).
function textOf(r) {
  const l = r.legacy || {};
  const note =
    r.note_tweet && r.note_tweet.note_tweet_results && r.note_tweet.note_tweet_results.result;
  let text;
  let urls;
  if (note && typeof note.text === 'string') {
    text = note.text;
    urls = (note.entity_set && note.entity_set.urls) || [];
  } else {
    text = l.full_text || '';
    const range = l.display_text_range;
    if (Array.isArray(range) && range.length === 2) {
      text = Array.from(text).slice(range[0], range[1]).join('');
    }
    urls = (l.entities && l.entities.urls) || [];
  }
  for (const u of urls) if (u.url && u.expanded_url) text = text.split(u.url).join(u.expanded_url);
  const media = (l.entities && l.entities.media) || [];
  for (const m of media) if (m.url) text = text.split(m.url).join('');
  // A quote's permalink ends the text; X shows the quote card instead.
  const permalink = r.quoted_status_result && l.quoted_status_permalink;
  if (permalink) {
    for (const s of [permalink.url, permalink.expanded]) if (s) text = text.split(s).join('');
  }
  return decodeHtml(text).trim();
}

// A post result → a flat object. Reposts carry the original in repost_of.
function tweetOf(input) {
  let r = input;
  if (!r || typeof r !== 'object') return null;
  if (r.__typename === 'TweetWithVisibilityResults' && r.tweet) r = r.tweet;
  if (r.__typename === 'TweetTombstone' || r.__typename === 'TweetUnavailable') {
    const t = r.tombstone && r.tombstone.text && r.tombstone.text.text;
    return { id: null, unavailable: t || r.reason || 'unavailable' };
  }
  const l = r.legacy || {};
  const id = r.rest_id || l.id_str || null;
  if (!id) return null;
  const author = userOf(r.core && r.core.user_results && r.core.user_results.result);
  const rt = l.retweeted_status_result && l.retweeted_status_result.result;
  const quoted = r.quoted_status_result && r.quoted_status_result.result;
  const mentions = (l.entities && l.entities.user_mentions) || [];
  const replyHandle =
    l.in_reply_to_screen_name ||
    (mentions.find((m) => m.id_str === l.in_reply_to_user_id_str) || {}).screen_name ||
    null;
  const handle = author && author.handle;
  return {
    id,
    url: `https://x.com/${handle || 'i/web'}/status/${id}`,
    created_at: iso(l.created_at),
    author: author && {
      id: author.id,
      handle: author.handle,
      name: author.name,
      verified: author.verified,
    },
    text: rt ? '' : textOf(r),
    lang: l.lang || null,
    conversation_id: l.conversation_id_str || null,
    reply_to: l.in_reply_to_status_id_str
      ? { id: l.in_reply_to_status_id_str, handle: replyHandle }
      : null,
    repost_of: rt ? tweetOf(rt) : null,
    quote: quoted ? tweetOf(quoted) : null,
    media: mediaOf(l),
    counts: {
      replies: num(l.reply_count),
      reposts: num(l.retweet_count),
      likes: num(l.favorite_count),
      quotes: num(l.quote_count),
      bookmarks: num(l.bookmark_count),
      views: num(r.views && r.views.count),
    },
    liked: l.favorited ?? null,
    reposted: l.retweeted ?? null,
    bookmarked: l.bookmarked ?? null,
  };
}

function notificationOf(ic) {
  const t = ic.template || {};
  return {
    id: ic.id || null,
    icon: (ic.notification_icon || '').replace(/_icon$/, '') || null,
    message: (ic.rich_message && ic.rich_message.text) || '',
    url: (ic.notification_url && ic.notification_url.url) || null,
    at: iso(ic.timestamp_ms),
    users: (t.from_users || [])
      .map((u) => userOf(u.user_results && u.user_results.result))
      .filter(Boolean)
      .map((u) => ({ id: u.id, handle: u.handle, name: u.name })),
    posts: (t.target_objects || [])
      .map((o) => tweetOf(o.tweet_results && o.tweet_results.result))
      .filter(Boolean),
  };
}

// The `instructions` array anywhere under a GraphQL `data` object.
function instructionsOf(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node.instructions)) return node.instructions;
  for (const v of Object.values(node)) {
    const hit = instructionsOf(v);
    if (hit) return hit;
  }
  return null;
}

// Entries X mixes into timelines that are not the timeline: suggestions,
// "Discover more" under a thread, ads.
const NOT_CONTENT =
  /^(?:who-to-follow|tweetdetailrelatedtweets|promoted|superhero|pivot|rux|messageprompt|toptabsrpusermodule)/;

function itemOf(ic) {
  if (!ic || ic.promotedMetadata) return null;
  if (ic.__typename === 'TimelineTweet') {
    const t = tweetOf(ic.tweet_results && ic.tweet_results.result);
    return t && { kind: 'tweet', ...t };
  }
  if (ic.__typename === 'TimelineUser') {
    const u = userOf(ic.user_results && ic.user_results.result);
    return u && { kind: 'user', ...u };
  }
  if (ic.__typename === 'TimelineNotification')
    return { kind: 'notification', ...notificationOf(ic) };
  return null;
}

// A timeline response → { items, cursors: { Bottom, Top, … } }. Items keep
// timeline order; posts in a conversation module carry `depth` (their place in
// the reply chain) and the pinned post `pinned: true`.
function parseTimeline(data) {
  const items = [];
  const cursors = {};
  for (const ins of instructionsOf(data) || []) {
    const entries = ins.entries || (ins.entry ? [ins.entry] : []);
    for (const e of entries) {
      const c = (e && e.content) || {};
      const entryId = e.entryId || '';
      if (c.cursorType) {
        cursors[c.cursorType] = c.value;
        continue;
      }
      if (NOT_CONTENT.test(entryId)) continue;
      if (c.itemContent) {
        const it = itemOf(c.itemContent);
        if (it) items.push(ins.type === 'TimelinePinEntry' ? { ...it, pinned: true } : it);
      } else if (Array.isArray(c.items)) {
        c.items.forEach((m, depth) => {
          const ic = m.item && m.item.itemContent;
          if (ic && ic.cursorType) return;
          const it = itemOf(ic);
          if (it) items.push(it.kind === 'tweet' ? { ...it, depth } : it);
        });
      }
    }
    if (ins.type === 'TimelineAddToModule') {
      for (const m of ins.moduleItems || []) {
        const it = itemOf(m.item && m.item.itemContent);
        if (it) items.push(it);
      }
    }
  }
  return { items, cursors };
}

// GraphQL errors as "message (code N)" strings.
function errorsOf(body) {
  const list = (body && Array.isArray(body.errors) && body.errors) || [];
  return list.map((e) => `${e.message || 'error'}${e.code ? ` (code ${e.code})` : ''}`);
}

// What a failed call means for the user. res is pageCall's answer.
function failure(res, op) {
  if (res.def) return null;
  if (res.error === 'not-app') return { kind: 'not-app' };
  if (res.error === 'signed-out') return { kind: 'signed-out' };
  if (res.error === 'unknown-operation') return { kind: 'unknown-operation', op };
  if (res.error === 'network')
    return { kind: 'network', message: res.message, write: res.write === true };
  if (res.status === 429) return { kind: 'rate-limited', reset: num(res.rate && res.rate.reset) };
  if (res.status === 401) return { kind: 'signed-out' };
  if (res.body === null && /^\s*</.test(res.text || '')) return { kind: 'signed-out' };
  const errors = errorsOf(res.body);
  if (res.status === 404 && !errors.length) return { kind: 'stale', op };
  if (!res.ok) return { kind: 'http', status: res.status, errors };
  if (errors.length && !(res.body && res.body.data && Object.keys(res.body.data).length)) {
    return { kind: 'graphql', errors };
  }
  return null;
}

// ── posting ───────────────────────────────────────────────────────────

const TWEET = {
  scale: 100,
  defaultWeight: 200,
  urlLength: 23,
  ranges: [
    [0, 4351, 100],
    [8192, 8205, 100],
    [8208, 8223, 100],
    [8242, 8247, 100],
  ],
};

const URL_PATTERNS = (() => {
  const latin =
    '\\xC0-\\xD6\\xD8-\\xF6\\xF8-\\xFF\\u0100-\\u024F\\u0253\\u0254\\u0256\\u0257\\u0259\\u025B\\u0263\\u0268\\u026F\\u0272\\u0289\\u028B\\u02BB\\u0300-\\u036F\\u1E00-\\u1EFF';
  const cyrillic = '\\u0400-\\u04FF';
  const punct = "\\!'#%&'\\(\\)*\\+,\\\\\\-\\.\\/:;<=>\\?@\\[\\]\\^_{|}~\\$";
  const spaces =
    '\\x09-\\x0D\\x20\\x85\\xA0\\u1680\\u180E\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';
  const invalid = '\\uFFFE\\uFEFF\\uFFFF';
  const directional = '\\u202A-\\u202E\\u061C\\u200E\\u200F\\u2066\\u2067\\u2068\\u2069';
  const byLength = (a) => [...a].sort((p, q) => q.length - p.length || (p < q ? 1 : -1));
  const tlds = (a) => `(?:(?:${byLength(a).join('|')})(?=[^0-9a-zA-Z@+-]|$))`;
  const tld = `(?:${tlds(TLDS.gtld)}|${tlds(TLDS.cctld)}|(?:xn--[\\-0-9a-z]+))`;
  const dc = `[^${punct}${spaces}${invalid}${directional}]`;
  const domain = `(?:(?:(?:${dc}(?:[_-]|${dc})*)?${dc}\\.)*(?:(?:${dc}(?:-|${dc})*)?${dc}\\.)${tld})`;
  const pathChar = `[a-z${cyrillic}0-9!\\*';:=\\+,\\.\\$\\/%#\\[\\]\\-\\u2013_~@\\|&${latin}]`;
  const parens = `\\((?:${pathChar}+|(?:${pathChar}*\\(${pathChar}+\\)${pathChar}*))\\)`;
  const pathEnd = `[\\+\\-a-z${cyrillic}0-9=_#\\/${latin}]|(?:${parens})`;
  const path = `(?:(?:${pathChar}*(?:${parens}${pathChar}*)*${pathEnd})|(?:@${pathChar}+\\/))`;
  const queryChar = "[a-z0-9!?\\*'@\\(\\);:&=\\+\\$\\/%#\\[\\]\\-_\\.,~|]";
  const queryEnd = '[a-z0-9\\-_&=#\\/]';
  const before = `(?:[^A-Za-z0-9@＠$#＃${invalid}]|[${directional}]|^)`;
  return {
    url: new RegExp(
      `(${before})((https?:\\/\\/)?(${domain})(?::[0-9]+)?(\\/${path}*)?(?:\\?${queryChar}*${queryEnd})?)`,
      'gi'
    ),
    ascii: new RegExp(`(?:(?:[\\-a-z0-9${latin}]+)\\.)+${tld}`, 'gi'),
    tco: new RegExp(`^https?:\\/\\/t\\.co\\/([a-z0-9]+)(?:\\?${queryChar}*${queryEnd})?`, 'i'),
  };
})();

const EMOJI = /\p{RGI_Emoji}|[#*0-9]\uFE0F?\u20E3/vy;

function urlSpans(text) {
  const spans = new Map();
  if (!text.includes('.')) return spans;
  const re = URL_PATTERNS.url;
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const [, before, url, protocol, domain, path] = m;
    const start = m.index + before.length;
    const end = start + url.length;
    if (protocol) {
      const tco = URL_PATTERNS.tco.exec(url);
      if (tco && tco[1].length > 40) continue;
      spans.set(start, tco ? start + tco[0].length : end);
      continue;
    }
    if (/[-_./]$/.test(before)) continue;
    const ascii = [...domain.matchAll(URL_PATTERNS.ascii)];
    if (!ascii.length) continue;
    ascii.forEach((a, i) => {
      const from = start + a.index;
      spans.set(from, i === ascii.length - 1 && path ? end : from + a[0].length);
    });
  }
  return spans;
}

function charWeight(cp) {
  for (const [lo, hi, w] of TWEET.ranges) if (cp >= lo && cp <= hi) return w;
  return TWEET.defaultWeight;
}

function weightedLength(value) {
  const text = String(value ?? '').normalize('NFC');
  const urls = urlSpans(text);
  let n = 0;
  for (let i = 0; i < text.length; ) {
    if (urls.has(i)) {
      n += TWEET.urlLength * TWEET.scale;
      i = urls.get(i);
      continue;
    }
    EMOJI.lastIndex = i;
    const emoji = EMOJI.exec(text);
    if (emoji) {
      n += TWEET.defaultWeight;
      i += emoji[0].length;
      continue;
    }
    const cp = text.codePointAt(i);
    n += charWeight(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  return n / TWEET.scale;
}

// Variables for CreateTweet / CreateNoteTweet.
function createVariables(text, { replyTo, quoteUrl } = {}) {
  const v = {
    tweet_text: text,
    dark_request: false,
    media: { media_entities: [], possibly_sensitive: false },
    semantic_annotation_ids: [],
    disallowed_reply_options: null,
  };
  if (replyTo) v.reply = { in_reply_to_tweet_id: replyTo, exclude_reply_user_ids: [] };
  if (quoteUrl) v.attachment_url = quoteUrl;
  return v;
}

// The new post out of a CreateTweet / CreateNoteTweet answer.
function createdTweet(body) {
  const d = (body && body.data) || {};
  const r =
    (d.create_tweet && d.create_tweet.tweet_results && d.create_tweet.tweet_results.result) ||
    (d.notetweet_create &&
      d.notetweet_create.tweet_results &&
      d.notetweet_create.tweet_results.result) ||
    null;
  return r ? tweetOf(r) : null;
}

// ── formatting ────────────────────────────────────────────────────────

function compact(n) {
  if (n === null || n === undefined) return '';
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0).replace(/\.0$/, '')}K`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0).replace(/\.0$/, '')}M`;
}

// 2026-12-02T10:00:00Z, now → "45s", "12m", "3h", "6d", or "2026-11-02".
function ago(when, now) {
  const t = Date.parse(when);
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return new Date(t).toISOString().slice(0, 10);
}

const clamp = (value, lo, hi, fallback) => {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : fallback;
};

// The --cursor this CLI prints: X's own cursor, or, when a listing stopped
// in the middle of a page, "<the page's cursor>#<items of it already shown>".
// X's cursors are base64 and never contain '#'.
function splitCursor(value) {
  if (typeof value !== 'string' || !value) return { cursor: null, skip: 0 };
  const m = /^(.*)#(\d+)$/.exec(value);
  if (!m) return { cursor: value, skip: 0 };
  return { cursor: m[1] || null, skip: Number(m[2]) };
}

const joinCursor = (cursor, skip) => (skip ? `${cursor || ''}#${skip}` : cursor || null);

module.exports = {
  WEB_BEARER,
  TAB_URL,
  parseOperation,
  pageCall,
  pageScript,
  parseArgs,
  tweetId,
  userRef,
  userOf,
  tweetOf,
  textOf,
  notificationOf,
  instructionsOf,
  parseTimeline,
  errorsOf,
  failure,
  weightedLength,
  createVariables,
  createdTweet,
  compact,
  ago,
  clamp,
  splitCursor,
  joinCursor,
  iso,
};
