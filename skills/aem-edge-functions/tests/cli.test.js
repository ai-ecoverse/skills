import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const IMS = 'https://ims-na1.adobelogin.com/ims/token/v3';
const CDN = '/adobe/experimental/compute-expires-20251231/cdn/edgeFunctions';
const ADC = ['--client-id', 'cid', '--client-secret', 'sec'];
const ITEMS = [
  { edgeFunctionName: 'zeta', activePackageId: 7 },
  { edgeFunctionName: 'alpha', createdAt: 'soon' },
];

function api(answer = {}) {
  const calls = [];
  const fetch = async (url, opts) => {
    calls.push({ url, ...opts });
    const given = url === IMS ? { body: { access_token: 'minted' }, ...answer.ims } : answer;
    const status = given.status ?? 200;
    const text = typeof given.body === 'string' ? given.body : JSON.stringify(given.body ?? {});
    return {
      ok: status < 400,
      status,
      text: async () => text,
      json: async () => JSON.parse(text),
    };
  };
  return { calls, fetch };
}

const cli = (words, { fetch, browser = {}, env } = {}) =>
  run('scripts/aem-edge-functions.jsh', words, {
    env,
    fetch,
    modules: { 'sliccy:browser': browser },
  });

test('list mints a token with the default scopes and prints the functions sorted', async () => {
  const s = api({ body: { items: ITEMS } });
  const fmt = { table: (rows) => rows.map((row) => row.join(' ')).join('\n') };
  const r = await run('scripts/aem-edge-functions.jsh', ['list', '--site', 'my.site.com', ...ADC], {
    fetch: s.fetch,
    modules: { 'sliccy:browser': {}, 'sliccy:fmt': fmt },
  });
  is(r.exitCode, 0, r.stderr);
  is(
    s.calls.map((c) => c.url),
    [IMS, `https://my.site.com${CDN}`]
  );
  const form = new URLSearchParams(s.calls[0].body);
  is(
    ['client_id', 'client_secret', 'scope'].map((k) => form.get(k)),
    ['cid', 'sec', 'openid,AdobeID,aem.cdn,additional_info.projectedProductContext']
  );
  is(s.calls[1].headers.Authorization, 'Bearer minted');
  ok(r.stdout.indexOf('alpha soon - -') < r.stdout.indexOf('zeta - - 7'), r.stdout);
  ok(!r.stdout.includes('minted'));
});

test('list --json prints the raw answer, wherever --json stands', async () => {
  for (const words of [
    ['--json', 'list', '--site', 'my.site.com', '--token', 't'],
    ['list', '--program', '1', '--env', '2', '--stage', '--token', 't', '--json'],
  ]) {
    const s = api({ body: { items: ITEMS } });
    const r = await cli(words, { fetch: s.fetch });
    is(r.exitCode, 0, r.stderr);
    is(JSON.parse(r.stdout), { items: ITEMS });
    is(s.calls.length, 1);
  }
});

test('the target is checked before a credential is used', async () => {
  for (const [words, message] of [
    [['list'], 'specify a target'],
    [['list', '--site', 'evil.example/#'], '--site takes a bare domain'],
    [['list', '--site'], '--site takes a bare domain'],
    [['list', '--program', '1', '--env', '2.evil.example/'], 'numeric ids'],
  ]) {
    const r = await cli([...words, ...ADC]);
    is([r.exitCode, r.stdout], [1, ''], words.join(' '));
    ok(r.stderr.includes(message), r.stderr);
  }
});

test('purge sends one mode, and --json leaves only JSON on stdout', async () => {
  const s = api({ body: { purged: true } });
  const words = ['purge', '--site', 'my.site.com', '--service', 'a b', '--token', 't'];
  const json = await cli(
    [...words, '--surrogate-key', 'k1', '--surrogate-key', 'k2', '--soft', '--json'],
    {
      fetch: s.fetch,
    }
  );
  is(json.exitCode, 0, json.stderr);
  is(JSON.parse(json.stdout), { purged: true });
  is(s.calls[0].url, `https://my.site.com${CDN}/a%20b/purge`);
  is(JSON.parse(s.calls[0].body), { soft: true, surrogateKeys: ['k1', 'k2'] });
  const text = await cli([...words, '--all'], { fetch: s.fetch });
  is(text.stdout, 'OK purged all cached content for a b\n');
  const empty = await cli([...words, '--all', '--json'], { fetch: api({ body: '' }).fetch });
  is(JSON.parse(empty.stdout), { status: 200, body: '' });
  const both = await cli([...words, '--all', '--surrogate-key', 'k1']);
  is([both.exitCode, both.stdout], [1, '']);
});

test('token mints from ADC credentials and never echoes --token', async () => {
  const s = api();
  const r = await cli(['token', ...ADC], {
    fetch: s.fetch,
    env: { AEM_EDGE_FUNCTIONS_TOKEN: 'old' },
  });
  is([r.exitCode, r.stdout], [0, 'minted\n'], r.stderr);
  const echoed = await cli(['token', '--token', 'jwt-value']);
  is([echoed.exitCode, echoed.stdout], [1, '']);
  is(echoed.stderr, 'aem-ef: token mints from an ADC credential and does not echo --token\n');
});

test('API, IMS and network failures exit 1 with one line, in --json mode too', async () => {
  const words = ['list', '--site', 'my.site.com', '--json'];
  const scope = await cli([...words, '--token', 't'], {
    fetch: api({ status: 401, body: { error: 'Insufficient scopes' } }).fetch,
  });
  is(
    [scope.exitCode, scope.stdout, scope.stderr],
    [1, '', 'aem-ef: list failed (HTTP 401): Insufficient scopes\n']
  );
  const ims = await cli([...words, ...ADC], {
    fetch: api({ ims: { status: 400, body: { error: 'invalid_client' } } }).fetch,
  });
  is(ims.stderr, 'aem-ef: IMS token exchange failed (400): invalid_client\n');
  const offline = await cli([...words, '--token', 't'], {
    fetch: async () => {
      throw new TypeError('fetch failed');
    },
  });
  is([offline.exitCode, offline.stderr], [1, 'aem-ef: fetch failed\n']);
});

test('--adc-config reads a Developer Console project or credentials file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aem-ef-'));
  const file = path.join(dir, 'adc.json');
  const oauth = { client_id: 'pid', client_secrets: ['psec'], scopes: ['s1', 's2'] };
  const credentials = [
    { integration_type: 'oauth_server_to_server', oauth_server_to_server: oauth },
  ];
  try {
    for (const [config, expected] of [
      [{ project: { workspace: { details: { credentials } } } }, ['pid', 'psec', 's1,s2']],
      [{ CLIENT_ID: 'c', CLIENT_SECRETS: ['d'], SCOPES: 's3' }, ['c', 'd', 's3']],
    ]) {
      fs.writeFileSync(file, JSON.stringify(config));
      const s = api();
      const r = await cli(['token', '--adc-config', file], { fetch: s.fetch });
      is(r.exitCode, 0, r.stderr);
      const form = new URLSearchParams(s.calls[0].body);
      is(
        ['client_id', 'client_secret', 'scope'].map((k) => form.get(k)),
        expected
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
  const gone = await cli(['token', '--adc-config', file]);
  is([gone.exitCode, gone.stderr], [1, `aem-ef: adc-config not found: ${file}\n`]);
});

test('--tab reads the credential from the Developer Console page', async () => {
  const id = '0123456789abcdef0123456789abcdef';
  const page = {
    body: { innerText: `Client ID ${id}\nScopes openid, aem.cdn\n` },
    querySelectorAll: () => [{ textContent: id }, { value: 'p8e-secret_value1234567890' }],
  };
  const queries = [];
  const browser = {
    findTab: async (query) => {
      queries.push(query);
      return { targetId: 'T1' };
    },
    evalAsync: async (_tab, fn) => new Function('document', `return (${fn})()`)(page),
  };
  const s = api();
  const r = await cli(['token', '--tab'], { fetch: s.fetch, browser });
  is(r.exitCode, 0, r.stderr);
  const form = new URLSearchParams(s.calls[0].body);
  is([form.get('client_id'), form.get('scope')], [id, 'openid,aem.cdn']);
  is(form.get('client_secret'), 'p8e-secret_value1234567890');
  ok(queries[0].urlMatch.test('https://developer.adobe.com/console/projects'));
  ok(!queries[0].urlMatch.test('https://example.com/?next=https://developer.adobe.com/'));
  const none = await cli(['token', '--tab'], { browser: { findTab: async () => null } });
  is(none.exitCode, 1);
  ok(none.stderr.startsWith('aem-ef: no developer.adobe.com tab open'));
});

test('an unknown command exits 1', async () => {
  const r = await cli(['toString', '--json']);
  is([r.exitCode, r.stdout], [1, '']);
  is(r.stderr, 'aem-ef: unknown command: toString (try: list, purge, token)\n');
});
