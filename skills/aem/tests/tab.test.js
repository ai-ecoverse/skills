import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';

// aem-ext tab mode: requests run inside a signed-in api.aem.live tab through
// require('sliccy:browser'), so no credential is read or sent by aem-ext itself.
// The module is mocked here; nothing shells out and no browser is touched.
const SRC = fs.readFileSync(path.join(process.cwd(), 'scripts/aem-ext'), 'utf8');
const TAB = 'A'.repeat(32);
const OTHER = 'B'.repeat(32);

function load(names, scope) {
  const body = names
    .map((name) => {
      const sig = new RegExp(`^(async )?function ${name}\\(`, 'm').exec(SRC);
      if (!sig) throw new Error(`not found: ${name}`);
      return SRC.slice(sig.index, SRC.indexOf('\n}\n', sig.index) + 2);
    })
    .join('\n');
  const consts = [
    "const TAB_DOMAIN = 'api.aem.live';",
    'const TAB_ID_RE = /^[A-Za-z0-9_.:-]{16,}$/;',
    "const SIGN_IN_URL = 'https://api.aem.live/auth/adobe?selectAccount=true';",
    "const SIGN_IN_HINT = `  Sign in: playwright-cli open '${SIGN_IN_URL}'`;",
  ].join('\n');
  const proxy = new Proxy(scope, {
    has: (t, k) => k in t || !(k in globalThis),
    get: (t, k) => (k in t ? t[k] : globalThis[k]),
    set: (t, k, v) => {
      t[k] = v;
      return true;
    },
  });
  return new Function('scope', `with (scope) { ${consts}\n${body}\nreturn { ${names.join(', ')} }; }`)(
    proxy
  );
}

class Died extends Error {}
const cli = {
  out: () => {},
  warn: () => {},
  die: (m) => {
    throw new Died(m);
  },
};

// A mock of sliccy:browser: records every call, answers from `routes`.
function mockBrowser({ tabs = [{ targetId: TAB, url: 'https://api.aem.live/profile' }], status = 200, body = '{}' } = {}) {
  const calls = [];
  return {
    calls,
    findTab: async (q) => {
      calls.push(['findTab', q]);
      return tabs.find((t) => new URL(t.url).hostname === q.domain) || null;
    },
    fetch: async (tab, url, opts) => {
      calls.push(['fetch', tab, url, opts]);
      return { status: typeof status === 'function' ? status(url, opts) : status, body, headers: {} };
    },
    ensureTab: async () => {
      throw new Error('must not open a tab');
    },
  };
}

function scopeFor(flags, env, browser, extra = {}) {
  return {
    flags,
    flag: (...n) => n.map((k) => flags[k]).find((v) => v !== undefined),
    process: { env },
    PREFIX: 'aem-ext',
    cli,
    require: (n) => {
      if (n !== 'sliccy:browser') throw new Error(`unexpected require ${n}`);
      return browser;
    },
    ...extra,
  };
}

const NAMES = ['credential', 'tabBrowser', 'tabFetch', 'authHeaders'];

test('bare --tab finds the api.aem.live tab, checks /profile, sends no auth header', async () => {
  const b = mockBrowser();
  const f = load(NAMES, scopeFor({ tab: true }, {}, b));
  const c = await f.credential();
  is(c.kind, 'tab');
  is(c.tab, TAB);
  is(f.authHeaders(c), {});
  is(b.calls[0], ['findTab', { domain: 'api.aem.live' }]);
  is(b.calls[1][0], 'fetch');
  is(b.calls[1][1], TAB);
  is(b.calls[1][2], 'https://api.aem.live/profile');
});

test('--tab <id> overrides the search; AEM_TAB works; --ims wins over both', async () => {
  const b = mockBrowser();
  is((await load(NAMES, scopeFor({ tab: OTHER }, {}, b)).credential()).tab, OTHER);
  is(b.calls.filter((c) => c[0] === 'findTab').length, 0);
  is((await load(NAMES, scopeFor({}, { AEM_TAB: TAB }, mockBrowser())).credential()).tab, TAB);
  const s = scopeFor({ ims: true, tab: OTHER }, {}, b, {
    readSecretValue: async () => null,
    skill: { token: async () => 'ims-token' },
  });
  is((await load(NAMES, s).credential()).kind, 'ims');
});

test('a malformed id is refused before any browser call', async () => {
  const b = mockBrowser();
  let err = '';
  try {
    await load(NAMES, scopeFor({ tab: 'a b;rm' }, {}, b)).credential();
  } catch (e) {
    err = e.message;
  }
  ok(err.includes('--tab needs a tab target id'));
  is(b.calls, []);
});

test('no api.aem.live tab: says so, prints the sign-in command, opens nothing', async () => {
  const b = mockBrowser({ tabs: [{ targetId: OTHER, url: 'https://example.com/' }] });
  let err = '';
  try {
    await load(NAMES, scopeFor({ tab: true }, {}, b)).credential();
  } catch (e) {
    err = e.message;
  }
  ok(err.includes('no api.aem.live tab is open'));
  ok(err.includes("playwright-cli open 'https://api.aem.live/auth/adobe?selectAccount=true'"));
  is(b.calls.map((c) => c[0]), ['findTab']);
});

test('/profile 401 prints the same sign-in hint and the credential is not kept', async () => {
  const b = mockBrowser({ status: 401, body: '' });
  const scope = scopeFor({ tab: true }, {}, b);
  let err = '';
  try {
    await load(NAMES, scope).credential();
  } catch (e) {
    err = e.message;
  }
  ok(err.includes('is not signed in'));
  ok(err.includes('/profile answered 401'));
  ok(err.includes("playwright-cli open 'https://api.aem.live/auth/adobe?selectAccount=true'"));
  is(scope._cred ?? null, null);
});

test('apiFetch POSTs through the module and parses status and JSON', async () => {
  const b = mockBrowser({ body: '{"preview":{"status":200}}' });
  const scope = scopeFor({ tab: TAB }, {}, b);
  const f = load([...NAMES, 'apiFetch'], scope);
  const res = await f.apiFetch('POST', 'https://api.aem.live/o/sites/s/preview/p');
  const call = b.calls.find((c) => c[2] === 'https://api.aem.live/o/sites/s/preview/p');
  is(call[1], TAB);
  is(call[3].method, 'POST');
  is(res.status, 200);
  is(res.json, { preview: { status: 200 } });
});

test('put through a tab sends the file bytes unchanged with Content-Type text/html', async () => {
  const file = '<p>— ü</p>';
  const vfs = nodeFs({ '/shared/p.html': file });
  const b = mockBrowser({ status: (url) => (url.endsWith('/profile') ? 200 : 201) });
  const outs = [];
  const scope = scopeFor({ tab: TAB, json: true }, {}, b, {
    fs: vfs,
    words: ['put', '/p', '/shared/p.html'],
    resolveTarget: () => ({ org: 'o', site: 's', path: '/p' }),
    documentPath: () => 'p.html',
    sourceUrl: () => 'https://api.aem.live/o/sites/s/source/p.html',
    isHelix5: () => false,
    exec: () => {
      throw new Error('must not shell out');
    },
    authCurlArgs: () => {
      throw new Error('must not build curl args');
    },
  });
  scope.cli = { ...cli, out: (v) => outs.push(v) };
  await load([...NAMES, 'cmdPut'], scope).cmdPut();
  const put = b.calls.find((c) => c[0] === 'fetch' && c[3].method === 'PUT');
  is(put[3].headers['Content-Type'], 'text/html');
  ok(put[3].body instanceof Uint8Array);
  is(Buffer.from(put[3].body).toString('utf8'), file);
  is(outs, [{ path: 'p.html', status: 201, bytes: Buffer.byteLength(file) }]);
});

test('bare --tab does not swallow the command word or a path; --tab <id> takes its id', () => {
  const src = SRC.slice(SRC.indexOf('const BOOL_FLAGS'), SRC.indexOf('\n}\n', SRC.indexOf('function parseArgv')) + 2);
  const { parseArgv } = new Function(`${src}\nreturn { parseArgv };`)();
  const a = parseArgv(['--tab', 'get', '/page', '--org', 'o']);
  is(a.flags.tab, true);
  is(a.positional, ['get', '/page']);
  const b = parseArgv(['get', '/page', '--tab', TAB]);
  is(b.flags.tab, TAB);
  is(b.positional, ['get', '/page']);
});
