import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

const TOKEN = 'jwt-in-the-page';
const KEY = '@@auth0spajs@@::client::control-plane-web::openid profile email';
const CP = 'https://control-plane-internal.clickhouse.cloud';
const ORGS = { o1: { id: 'o1', name: 'Acme', tier: 'SCALE' } };
const SERVICES = { instances: [{ id: 's1', name: 'main', state: 'running' }] };

function consoleTab(routes, { token = TOKEN } = {}) {
  const requests = [];
  const storage = token ? { [KEY]: JSON.stringify({ body: { access_token: token } }) } : {};
  const page = {
    localStorage: Object.assign(Object.create({ getItem: (k) => storage[k] ?? null }), storage),
    fetch: async (url, init) => {
      requests.push({ url, ...init });
      const answer = routes[url] ?? { status: 404, body: 'not found' };
      const body = answer.body ?? answer;
      return {
        status: answer.status ?? 200,
        text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
      };
    },
  };
  return {
    requests,
    browser: {
      findTab: async ({ urlMatch }) =>
        urlMatch.test('https://console.clickhouse.cloud/services') ? { targetId: 'T1' } : null,
      evalAsync: async (_tab, code) =>
        JSON.parse(
          await new Function(...Object.keys(page), `return ${code}`)(...Object.values(page))
        ),
    },
  };
}

const LISTS = {
  [`${CP}/api/organization?list`]: ORGS,
  [`${CP}/api/instance?list`]: SERVICES,
};
const RUN =
  'https://queries.clickhouse.cloud/service/s1/run?enable_http_compression=1&format=JSONEachRowWithProgress&request_timeout=3600000';

const clickhouse = (words, tab = consoleTab(LISTS), files = {}) =>
  run('scripts/clickhouse-cloud.jsh', words, {
    modules: { 'sliccy:browser': tab.browser, fs: nodeFs(files) },
  });

for (const words of [
  ['cost', '--help'],
  ['services', '-h'],
]) {
  test(`${words.join(' ')} prints usage and exits 0`, async () => {
    const r = await clickhouse(words);
    is(r.exitCode, 0);
    ok(r.stdout.startsWith('clickhouse-cloud — ClickHouse Cloud cost & utilization reporting'));
    is(r.stderr, '');
  });
}

test('every request runs in the console tab with the token of the page', async () => {
  const tab = consoleTab(LISTS);
  const r = await clickhouse(['services', '--json'], tab);
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), SERVICES.instances);
  is(
    tab.requests.map((q) => [q.method, q.url, q.credentials]),
    [
      ['POST', `${CP}/api/organization?list`, 'include'],
      ['POST', `${CP}/api/instance?list`, 'include'],
    ]
  );
  is(tab.requests[1].headers.authorization, `Bearer ${TOKEN}`);
  is(JSON.parse(tab.requests[1].body), { rpcAction: 'list', organizationId: 'o1' });
  ok(!`${r.stdout}${r.stderr}`.includes(TOKEN), 'the token is never printed');
});

test('--json before the word it precedes does not swallow it', async () => {
  const r = await clickhouse(['service', '--json', 's1']);
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout).name, 'main');
});

test('without a console tab the command exits 1 with what to open', async () => {
  const r = await clickhouse(['orgs', '--json'], { browser: { findTab: async () => null } });
  is(r.exitCode, 1);
  is(r.stdout, '');
  is(
    r.stderr,
    'No logged-in ClickHouse Cloud console tab found.\nOpen https://console.clickhouse.cloud and sign in, then retry.\n'
  );
});

test('a signed-out tab exits 1 and sends nothing', async () => {
  const tab = consoleTab(LISTS, { token: null });
  const r = await clickhouse(['orgs'], tab);
  is(r.exitCode, 1);
  is(
    r.stderr,
    'Console session token not found. Sign in at https://console.clickhouse.cloud and retry.\n'
  );
  is(tab.requests, []);
});

test('a 401 and a 500 exit 1, with --json too', async () => {
  for (const [status, said] of [
    [401, 'Unauthorized (401). Console session may have expired'],
    [500, 'Error: HTTP 500: boom'],
  ]) {
    const tab = consoleTab({ [`${CP}/api/organization?list`]: { status, body: 'boom' } });
    const r = await clickhouse(['orgs', '--json'], tab);
    is(r.exitCode, 1);
    is(r.stdout, '');
    ok(r.stderr.startsWith(said), r.stderr);
  }
});

test('api refuses to take the token to another host', async () => {
  const tab = consoleTab({});
  const r = await clickhouse(['api', 'GET', 'https://evil.test/x'], tab);
  is(r.exitCode, 1);
  ok(r.stderr.startsWith('Refusing to send the bearer token to a non-ClickHouse host'));
  is(tab.requests, []);
});

const stream = (...lines) => ({ body: lines.map((l) => JSON.stringify(l)).join('\n') });

test('query --file runs the SQL of the file against the only service', async () => {
  const tab = consoleTab({
    ...LISTS,
    [RUN]: stream({ meta: [{ name: 'n' }] }, { progress: {} }, { row: { n: 7 } }),
  });
  const r = await clickhouse(['query', '--tsv', '--file=/q.sql'], tab, { '/q.sql': 'SELECT 7\n' });
  is(r.exitCode, 0, r.stderr);
  is(r.stdout, 'n\n7\n');
  const sent = JSON.parse(tab.requests[2].body);
  is([sent.sql, sent.database], ['SELECT 7', 'default']);
});

test('a SQL error exits 1, with --json too', async () => {
  const tab = consoleTab({ [RUN]: stream({ exception: 'Code: 62. Syntax error' }) });
  const r = await clickhouse(['query', '--json', 'SELEC', '--service=s1'], tab);
  is(r.exitCode, 1);
  is(r.stdout, '');
  is(r.stderr, 'ClickHouse: Code: 62. Syntax error\n');
});
