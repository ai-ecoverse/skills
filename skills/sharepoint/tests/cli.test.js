import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const HOST = 'https://contoso.sharepoint.com';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const HOUR = Math.floor(Date.now() / 1000) + 3600;

function jwt(claims) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const defaults = { aud: 'https://graph.microsoft.com', scp: 'Sites.Read.All', exp: HOUR };
  return `${part({ alg: 'none' })}.${part({ ...defaults, ...claims })}.sig`;
}

const entry = (secret, more = {}) =>
  JSON.stringify({ secret, target: 'Sites.Read.All', expiresOn: String(HOUR), ...more });

function m365Tab(cache = {}, url = `${HOST}/sites/Marketing`) {
  const localStorage = Object.assign(Object.create({ getItem: (k) => cache[k] ?? null }), cache);
  const page = { localStorage, location: { href: url } };
  const unwrap = (value) => {
    if (typeof value !== 'string' || !/^[[{"]/.test(value)) return value;
    return JSON.parse(value);
  };
  return {
    findTab: async ({ urlMatch, domain }) => {
      const wanted = urlMatch
        ? new RegExp(urlMatch.source).test(url)
        : new URL(url).hostname === domain;
      return wanted ? { targetId: 'USER' } : null;
    },
    eval: async (_tab, source) => {
      const text = typeof source === 'function' ? `(${source})()` : source;
      return unwrap(new Function(...Object.keys(page), `return ${text}`)(...Object.values(page)));
    },
  };
}

function recorder(tokens, onReady) {
  const runs = [];
  const signals = {};
  return {
    runs,
    signals,
    spawn: (command, args, { env }) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.kill = () => setImmediate(() => child.emit('close', null));
      const har = path.join(env.XDG_STATE_HOME, 'slicc/recordings/rec-1/recording.har');
      const entries = tokens.map((token) => ({
        request: { headers: [{ name: 'authorization', value: `Bearer ${token}` }] },
      }));
      runs.push({ command, args, har });
      child.stdin = {
        end: () => {
          fs.writeFileSync(har, JSON.stringify({ log: { entries } }));
          child.emit('close', 0);
        },
      };
      setImmediate(() => {
        if (args[0] !== 'record') return setTimeout(() => child.emit('close', 0), 30);
        fs.mkdirSync(path.dirname(har), { recursive: true });
        child.stdout.emit('data', `${JSON.stringify({ event: 'ready', tab: 'OWN', path: har })}\n`);
        onReady?.(signals);
      });
      return child;
    },
  };
}

function graph(answers, good) {
  const calls = [];
  return {
    calls,
    fetch: async (url, init) => {
      const token = init.headers.Authorization.slice('Bearer '.length);
      calls.push({ url: url.replace(GRAPH, ''), token });
      const refused = good && token !== good;
      const body = refused ? { error: { message: 'no' } } : answers[url.replace(GRAPH, '')];
      const bytes = body instanceof Uint8Array ? body : Buffer.from(JSON.stringify(body ?? {}));
      const status = refused ? 401 : body ? 200 : 404;
      return {
        ok: status === 200,
        status,
        statusText: 'Not Found',
        json: async () => JSON.parse(Buffer.from(bytes)),
        text: async () => Buffer.from(bytes).toString(),
        arrayBuffer: async () => new Uint8Array(bytes).buffer,
      };
    },
  };
}

const SITES = { '/sites?search=Marketing': { value: [{ id: 'c,a,b', displayName: 'Marketing' }] } };
const search = ['sites', '--search', 'Marketing', '--json'];

async function sharepoint(
  words,
  { browser = m365Tab(), saved, net = graph(SITES), rec = recorder([]) } = {}
) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sharepoint-test-'));
  const token = path.join(home, 'sharepoint/token');
  if (saved) {
    fs.mkdirSync(path.dirname(token), { mode: 0o755 });
    fs.writeFileSync(token, saved, { mode: 0o644 });
  }
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => real(fn, ms === 8000 ? 0 : ms, ...rest);
  try {
    const r = await run('scripts/sharepoint.jsh', words, {
      env: { XDG_STATE_HOME: home },
      fetch: net.fetch,
      signals: rec.signals,
      modules: { fs, os, child_process: { spawn: rec.spawn }, 'sliccy:browser': browser },
    });
    const kept = fs.existsSync(token) ? fs.readFileSync(token, 'utf8') : null;
    const mode = (file) => (fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : null);
    return { ...r, kept, modes: [mode(path.dirname(token)), mode(token)], net, rec };
  } finally {
    globalThis.setTimeout = real;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

for (const words of [['--help'], ['-h'], ['help'], [], ['sites', '--help']]) {
  test(`sharepoint ${words.join(' ')} prints usage and exits 0`, async () => {
    const r = await sharepoint(words, { browser: {} });
    is(r.exitCode, 0);
    ok(r.stdout.includes('sharepoint — read-only Microsoft SharePoint CLI'));
    is(r.stderr, '');
  });
}

test('the token comes from the MSAL cache of the tab and is kept private', async () => {
  const token = jwt({});
  const browser = m365Tab({
    'x-accesstoken-graph.microsoft.com-1': entry(token, {
      target: 'Sites.Read.All Files.Read.All',
    }),
    'x-accesstoken-graph.microsoft.com-2': entry('narrow'),
    'x-accesstoken-graph.microsoft.com-3': entry('expired', { target: 'a b c', expiresOn: '1' }),
    'x-accesstoken-outlook.office.com': entry('mail', { target: 'a b c d' }),
  });
  const r = await sharepoint(search, { browser, saved: 'old' });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout)[0].id, 'c,a,b');
  is(r.net.calls, [{ url: '/sites?search=Marketing', token }]);
  is(r.kept, token);
  is(r.modes, [0o700, 0o600]);
  is(r.rec.runs, []);
});

test('an encrypted cache falls back to a recording of its own tab, which leaves nothing', async () => {
  const good = jwt({});
  const rec = recorder([jwt({ aud: 'other' }), good, jwt({ scp: 'Mail.Read' })]);
  const browser = m365Tab({ 'x-accesstoken-graph.microsoft.com': '{"id":"k","data":"sealed"}' });
  const r = await sharepoint(search, { browser, rec });
  is(r.exitCode, 0, r.stderr);
  is(r.net.calls[0].token, good);
  is(r.kept, good);
  is(rec.runs[0].args, [
    'record',
    `${HOST}/_layouts/15/sharepoint.aspx/build`,
    '--filter',
    'https://graph.microsoft.com/**',
    '--include-credentials',
  ]);
  is(rec.runs[1].args, ['tab-close', '--tab', 'OWN']);
  is(fs.existsSync(path.resolve(rec.runs[0].har, '../../../..')), false, 'the recording is gone');
  ok(!`${r.stdout}${r.stderr}`.includes(good), 'the token is never printed');
});

test('a signal during the recording, sent twice, still wipes it and closes the tab', async () => {
  const rec = recorder([jwt({})], (signals) => {
    signals.SIGTERM();
    signals.SIGTERM();
  });
  const r = await sharepoint(search, { rec });
  is([r.exitCode, r.stdout, r.stderr], [143, '', '']);
  is(
    rec.runs.map((x) => x.args[0]),
    ['record', 'tab-close']
  );
  is(fs.existsSync(path.resolve(rec.runs[0].har, '../../../..')), false);
  is(r.kept, null);
});

test('a saved token that is still valid spares the recording', async () => {
  const saved = jwt({});
  const r = await sharepoint(search, { saved });
  is(r.exitCode, 0, r.stderr);
  is(r.net.calls[0].token, saved);
  is(r.rec.runs, []);
});

test('without any browser the saved token still works', async () => {
  const saved = jwt({});
  const browser = {
    findTab: async () => {
      throw new Error('no browser to drive');
    },
  };
  const r = await sharepoint(search, { saved, browser });
  is(r.exitCode, 0, r.stderr);
  const none = await sharepoint(search, { saved: jwt({ exp: 1 }), browser });
  is(none.exitCode, 1);
  is(none.stdout, '');
  ok(none.stderr.startsWith('Could not extract a SharePoint/Graph token.'));
  ok(none.stderr.endsWith('(browser: no browser to drive)\n'), none.stderr);
});

test('a token Graph refuses is dropped, and the recorded one is retried once', async () => {
  const good = jwt({ sub: 'fresh' });
  const stale = jwt({ sub: 'stale' });
  const browser = m365Tab({ 'x-accesstoken-graph.microsoft.com': entry(stale) });
  const r = await sharepoint(search, { browser, net: graph(SITES, good), rec: recorder([good]) });
  is(r.exitCode, 0, r.stderr);
  is(
    r.net.calls.map((c) => c.token),
    [stale, good]
  );
  is(r.kept, good);
});

test('an Outlook tab with no usable token never records a dead SharePoint URL', async () => {
  const r = await sharepoint(search, { browser: m365Tab({}, 'https://outlook.office.com/mail/') });
  is(r.exitCode, 1);
  is(r.rec.runs, []);
});

test('a missing argument exits 1 before any token is looked for', async () => {
  for (const [words, said] of [
    [['sites'], 'sharepoint sites requires --search "<query>"\n'],
    [['drives'], 'sharepoint drives requires a site id (see: sharepoint site <url>)\n'],
    [['site', 'nope'], 'sharepoint: Could not parse SharePoint URL: nope\n'],
    [
      ['download', 's', '--drive', 'd', '--item', 'i'],
      'sharepoint download requires --out <file>\n',
    ],
  ]) {
    const r = await sharepoint(words, { browser: {} });
    is([r.exitCode, r.stderr], [1, said]);
  }
});

const saved = jwt({});

test('download writes the bytes and reports them with --json', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sharepoint-test-'));
  const to = path.join(dir, 'a.bin');
  const net = graph({ '/sites/s/drives/d/items/i/content': new Uint8Array([1, 0, 255]) });
  const words = ['download', 's', '--drive', 'd', '--item', 'i', '--out', to, '--json'];
  const r = await sharepoint(words, { saved, net });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), { path: to, bytes: 3 });
  is([...fs.readFileSync(to)], [1, 0, 255]);
  fs.rmSync(dir, { recursive: true });
});

test('read refuses a binary with a download command that is safe to paste', async () => {
  const net = graph({ '/sites/s/drives/d/items/i': { name: "it's; rm -rf ~.zip" } });
  const r = await sharepoint(['read', 's', '--drive', 'd', '--item', 'i', '--json'], {
    saved,
    net,
  });
  is(r.exitCode, 1);
  is(r.stdout, '');
  ok(
    r.stderr.includes(
      `sharepoint download 's' --drive 'd' --item 'i' --out './it'\\''s; rm -rf ~.zip'`
    ),
    r.stderr
  );
});
