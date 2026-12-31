import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const team = {
  ':type': 'sheet',
  total: 1,
  limit: 1,
  offset: 0,
  data: [{ name: 'Ada', role: 'dev' }],
};

function da({ files = {}, status, pages, etag = '"v1"' } = {}) {
  const calls = [];
  const respond = (body, code = 200, headers = {}) => new Response(body, { status: code, headers });
  const fetch = async (url, { method, headers, body }) => {
    const data = body?.get('data');
    const sent = data && { type: data.type, name: data.name, text: await data.text() };
    calls.push({ method, url, headers, sent });
    if (status) return respond('nope', status);
    const { pathname } = new URL(url);
    if (pathname.startsWith('/list/')) {
      const [items, more] = pages[headers['da-continuation-token'] ?? ''];
      return respond(JSON.stringify(items), 200, more ? { 'da-continuation-token': more } : {});
    }
    const key = decodeURIComponent(pathname.slice('/source/'.length));
    if (method === 'GET')
      return key in files ? respond(files[key], 200, { etag }) : respond('', 404);
    if (method === 'DELETE') return respond(null, 204);
    if (headers['if-match'] && headers['if-match'] !== '"v1"') return respond('', 412);
    files[key] = sent.text;
    return respond(JSON.stringify({ source: { editUrl: `https://da.live/edit#/${key}` } }), 201);
  };
  return { calls, files, fetch };
}

async function withTab(server, words, { signedIn = true, tab = { id: 1 } } = {}) {
  const asked = [];
  const browser = {
    findTab: async (query) => {
      asked.push(query);
      return tab;
    },
    evalAsync: (_, code) =>
      new Function('globalThis', 'fetch', `return ${code}`)(
        signedIn ? { adobeIMS: { getAccessToken: () => ({ token: 'secret' }) } } : {},
        server.fetch
      ),
  };
  const result = await run('scripts/da-live.jsh', words, {
    modules: { 'sliccy:browser': browser },
  });
  return { ...result, asked };
}

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'da-live-test-'));

test('get reads through the signed-in tab and never prints the token', async () => {
  const server = da({ files: { 'acme/site/about.html': '<body>é</body>' } });
  const r = await withTab(server, ['get', 'acme/site/gone.html']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('does not exist'), r.stderr);
  const page = await withTab(server, ['get', 'https://da.live/edit#/acme/site/about']);
  is(page.exitCode, 0, page.stderr);
  is(server.calls.at(-1).url, 'https://admin.da.live/source/acme/site/about.html');
  is(server.calls.at(-1).headers.authorization, 'Bearer secret');
  ok(page.asked[0].urlMatch.test('https://da.live/#/acme'));
  is(page.asked[0].urlMatch.test('https://da.live.evil.example/'), false);
  is(/secret/.test(page.stdout + page.stderr), false);
});

test('put sends the file as form data with its type', async () => {
  const dir = scratch();
  const file = path.join(dir, 'about.html');
  fs.writeFileSync(file, '<body>new é</body>');
  const server = da();
  const r = await withTab(server, ['put', file, 'acme/site/about.html']);
  is(r.exitCode, 0, r.stderr);
  is(server.calls[0].method, 'PUT');
  is(server.calls[0].sent, { type: 'text/html', name: 'about.html', text: '<body>new é</body>' });
  const wrong = await withTab(server, ['put', file, 'acme/site/about.json']);
  is(wrong.exitCode, 1);
  is(server.calls.length, 1);
  fs.rmSync(dir, { recursive: true });
});

test('write checks the rows, keeps the version it read and refuses a changed sheet', async () => {
  const key = 'acme/site/data/team.json';
  const server = da({ files: { [key]: JSON.stringify(team) } });
  const bad = await withTab(server, ['write', key, '[{"name":"Bob"}]']);
  is(bad.exitCode, 1);
  ok(bad.stderr.includes('missing: role'), bad.stderr);
  is(
    server.calls.map(({ method }) => method),
    ['GET']
  );
  const rows = '[{"name":"Ada","role":"dev"},{"name":"Bob","role":"ops"}]';
  const good = await withTab(server, ['write', key, rows, '--json']);
  is(good.exitCode, 0, good.stderr);
  is(server.calls.at(-1).headers['if-match'], '"v1"');
  is(JSON.parse(server.files[key]).total, 2);
  const stale = da({ files: { [key]: JSON.stringify(team) }, etag: '"v0"' });
  const r = await withTab(stale, ['write', key, rows]);
  is(r.exitCode, 1);
  ok(r.stderr.includes('Nothing was written'), r.stderr);
  is(JSON.parse(stale.files[key]).total, 1);
});

test('the sheet commands work on a local file without a tab', async () => {
  const dir = scratch();
  const file = path.join(dir, 'team.json');
  fs.writeFileSync(file, JSON.stringify({ ...team, total: 40 }));
  const server = da();
  is((await withTab(server, ['recalc', file])).exitCode, 0);
  is(JSON.parse(fs.readFileSync(file, 'utf8')).total, 1);
  is(JSON.parse((await withTab(server, ['schema', file, '--json'])).stdout)[0].keys, [
    'name',
    'role',
  ]);
  is(server.calls, []);
  fs.rmSync(dir, { recursive: true });
});

test('list follows every page', async () => {
  const pages = {
    '': [[{ name: 'data', path: '/acme/site/data' }], 'next'],
    next: [[{ name: 'index', ext: 'html', path: '/acme/site/index.html' }], null],
  };
  const r = await withTab(da({ pages }), ['list', 'acme/site']);
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('data/') && r.stdout.includes('index.html'), r.stdout);
});

test('delete needs --confirm', async () => {
  const server = da();
  const r = await withTab(server, ['delete', 'acme/site/old.html']);
  is(r.exitCode, 1);
  is(server.calls, []);
  is((await withTab(server, ['delete', 'acme/site/old.html', '--confirm'])).exitCode, 0);
  is(
    server.calls.map(({ method }) => method),
    ['DELETE']
  );
});

test('a missing tab, a signed-out tab and a refused session say to sign in', async () => {
  const words = ['get', 'acme/site/index.html'];
  for (const [server, options] of [
    [da(), { tab: null }],
    [da(), { signedIn: false }],
    [da({ status: 401 }), {}],
  ]) {
    const r = await withTab(server, words, options);
    is(r.exitCode, 1);
    ok(r.stderr.includes('sign in to https://da.live'), r.stderr);
  }
});

test('DA_TOKEN works without a browser', async () => {
  const server = da({ files: { 'acme/site/a.html': 'hi' } });
  const r = await run('scripts/da-live.jsh', ['get', 'acme/site/a.html', '/dev/null'], {
    env: { DA_TOKEN: 'direct' },
    fetch: server.fetch,
  });
  is(r.exitCode, 0, r.stderr);
  is(server.calls[0].headers.authorization, 'Bearer direct');
});

test('paths that leave the site or carry a query are refused before any request', async () => {
  const server = da();
  for (const target of [
    'acme/../x/a.html',
    'acme/site/a.html?x=1',
    'acme/site',
    'acme/site/a b.html',
  ]) {
    const r = await withTab(server, ['get', target]);
    is(r.exitCode, 1, target);
  }
  is(server.calls, []);
});

test('--help prints the usage', async () => {
  for (const words of [['--help'], [], ['get', '-h']]) {
    const r = await run('scripts/da-live.jsh', words);
    is(r.exitCode, 0, r.stderr);
    ok(r.stdout.startsWith('da-live — read and write Adobe Document Authoring'));
  }
});
