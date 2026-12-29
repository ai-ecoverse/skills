import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

const HOME = '/home/tester';
const STATE = `${HOME}/.local/state/servicenow/config.json`;
const DOMAIN = 'adobe.service-now.com';
const USER = { sys_id: 'u1', user_name: 'ada', name: 'Ada', email: 'ada@example.com' };
const ME = {
  domain: DOMAIN,
  user_sys_id: 'u1',
  user_name: 'ada',
  user_display_name: 'Ada',
  user_email: 'ada@example.com',
  logged_in_at: '2026-01-01T00:00:00.000Z',
};
const LOGGED_IN = { [STATE]: JSON.stringify(ME) };
const table = (name) => (q) => q.url.startsWith(`/api/now/table/${name}?`);

function portal(answers = []) {
  const requests = [];
  const $http = (q) => {
    requests.push(q);
    const found = answers.find(([matches]) => matches(q));
    if (!found) return Promise.reject({ status: 404, data: 'no route' });
    const data = typeof found[1] === 'function' ? found[1](q) : found[1];
    return data.__reject ? Promise.reject(data.__reject) : Promise.resolve({ data });
  };
  $http.get = (url) => $http({ method: 'GET', url });
  $http.post = (url, data) => $http({ method: 'POST', url, data });
  const angular = {
    identity: (x) => x,
    element: () => ({ injector: () => ({ get: () => $http }) }),
  };
  const tabs = [];
  const evaluate = (code) =>
    new Function('angular', 'document', `return ${code}`)(angular, { body: {} });
  return {
    requests,
    tabs,
    browser: {
      findTab: async ({ domain }) => {
        tabs.push(domain);
        return { targetId: 'T1' };
      },
      ensureTab: async () => ({ targetId: 'T1' }),
      eval: async (_tab, code) => evaluate(code),
      evalAsync: async (_tab, code) => {
        const value = await evaluate(code);
        return typeof value === 'string' ? JSON.parse(value) : value;
      },
    },
  };
}

async function servicenow(words, { files = LOGGED_IN, env, page = portal(), fetch } = {}) {
  const fs = nodeFs(files);
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => real(fn, ms >= 5000 ? ms : 0, ...rest);
  try {
    const r = await run('scripts/servicenow.jsh', words, {
      env,
      fetch,
      modules: { fs, os: { homedir: () => HOME }, 'sliccy:browser': page.browser },
    });
    return { ...r, fs, page };
  } finally {
    globalThis.setTimeout = real;
  }
}

for (const words of [['-h'], ['login', '--help'], ['help']]) {
  test(`servicenow ${words.join(' ')} prints usage and exits 0`, async () => {
    const r = await servicenow(words);
    is(r.exitCode, 0);
    ok(r.stdout.startsWith('ServiceNow — API client'));
    is(r.stderr, '');
  });
}

const signedIn = [table('sys_user'), { result: [USER] }];

test('login stores the user in a private state file', async () => {
  const coveo = { organizationId: 'org1', searchHub: 'hub1', accessToken: 'jwt' };
  const page = portal([
    signedIn,
    [
      (q) => q.url.startsWith('/api/now/sp/page?id=adb_esc_my_requests'),
      {
        result: {
          containers: [{ rows: [{ columns: [{ widgets: [{ widget: { data: { coveo } } }] }] }] }],
        },
      },
    ],
  ]);
  const r = await servicenow(['login', '--json'], { files: {}, page });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout).sys_id, 'u1');
  const saved = JSON.parse(r.fs.text(STATE));
  is([saved.user_sys_id, saved.domain, saved.coveo_org], ['u1', DOMAIN, 'org1']);
  ok(!r.fs.text(STATE).includes('jwt'), 'no token is stored');
  is(r.fs.modes[STATE], 0o600);
  is(r.fs.modes[`${HOME}/.local/state/servicenow`], 0o700);
  is(Object.keys(r.fs.files), [STATE]);
});

test('login still succeeds when the optional search setup answers 401', async () => {
  const denied = [(q) => q.url.startsWith('/api/now/sp/page'), { __reject: { status: 401 } }];
  const folder = `${HOME}/.local/state/servicenow`;
  const files = { [`${folder}/other`]: '' };
  const r = await servicenow(['login'], { files, page: portal([signedIn, denied]) });
  is(r.exitCode, 0, r.stderr);
  is(r.fs.modes[folder], 0o700, 'an open folder is tightened');
  is(JSON.parse(r.fs.text(STATE)).user_sys_id, 'u1');
});

test('login to another domain never keeps the old user', async () => {
  const page = portal([[table('sys_user'), { result: [] }]]);
  const r = await servicenow(['login', '--domain=other.service-now.com'], { page });
  is(r.exitCode, 1);
  is(page.tabs, ['other.service-now.com']);
  is(JSON.parse(r.fs.text(STATE)), ME);
});

test('$XDG_STATE_HOME moves the state file', async () => {
  const r = await servicenow(['whoami'], {
    files: { '/xdg/servicenow/config.json': JSON.stringify({ ...ME, user_sys_id: 'x9' }) },
    env: { XDG_STATE_HOME: '/xdg' },
  });
  is(JSON.parse(r.stdout).sys_id, 'x9');
});

test('without a login every command exits 1 and calls nothing', async () => {
  for (const words of [['whoami'], ['tickets', '--json'], ['monday']]) {
    const r = await servicenow(words, { files: {} });
    is(r.exitCode, 1, words[0]);
    is(r.stdout, '');
    is(r.stderr, 'Not logged in. Run `servicenow login` first to authenticate.\n');
    is(r.page.requests, []);
  }
});

const INCIDENT = {
  number: 'INC1',
  short_description: 'VPN',
  state: '1',
  sys_id: 'i1',
  sys_created_on: '2026-01-02 03:04:05',
};

test('tickets asks for the stored user and lists both kinds', async () => {
  const page = portal([
    [table('incident'), { result: [INCIDENT] }],
    [table('sc_req_item'), { result: [] }],
  ]);
  const r = await servicenow(['tickets'], { page });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout)[0].number, 'INC1');
  is(page.requests.length, 2);
  ok(decodeURIComponent(page.requests[0].url).includes('caller_id=u1^stateIN1,2,3^'));
});

test('no tickets is a sentence, or [] with --json', async () => {
  const none = () => portal([[() => true, { result: [] }]]);
  is(
    (await servicenow(['tickets'], { page: none() })).stdout,
    'No tickets found matching the criteria.\n'
  );
  const r = await servicenow(['tickets', '--json', '--requests'], { page: none() });
  is(JSON.parse(r.stdout), []);
  is(r.page.requests.length, 1);
});

test('an unknown --table, --state or --date is refused, not ignored', async () => {
  for (const words of [
    ['tickets', '--table=sc_request'],
    ['tickets', '--state=opne'],
    ['monday', '--date', 'soon'],
  ]) {
    const r = await servicenow(words);
    is(r.exitCode, 1, words[1]);
    is(r.page.requests, []);
  }
});

test('monday takes weeks as well as days', async () => {
  const since = async (date) => {
    const page = portal([[() => true, { result: [] }]]);
    await servicenow(['monday', '--date', date, '--limit', '5'], { page });
    const query = decodeURIComponent(page.requests[0].url);
    return Date.parse(`${/sys_updated_on>=(.{19})/.exec(query)[1].replace(' ', 'T')}Z`);
  };
  const age = (Date.now() - (await since('2w'))) / 86400000;
  ok(age > 13.9 && age < 14.1, String(age));
  const days = (Date.now() - (await since('3d'))) / 86400000;
  ok(days > 2.9 && days < 3.1, String(days));
});

test('an expired session exits 1 once and names the domain', async () => {
  const page = portal([[() => true, { __reject: { status: 401 } }]]);
  const r = await servicenow(['tickets', '--json'], { page });
  is(r.exitCode, 1);
  is(r.stdout, '');
  is(r.stderr, `servicenow: Session expired. Log into ${DOMAIN} and try again.\n`);
});

const resolves = [table('incident'), { result: [{ sys_id: 'i1' }] }];
const widget = [(q) => q.url.startsWith('/api/now/sp/widget/'), { result: {} }];

test('comment posts quotes and backslashes unchanged, and leaves --json out of the text', async () => {
  const text = 'say "hi"\\n </script> it\'s';
  const page = portal([resolves, widget]);
  const r = await servicenow(['comment', 'INC1', text, '--json'], { page });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), { ok: true, number: 'INC1', sys_id: 'i1', field: 'comments' });
  is(page.requests[1].data.journalEntry, text);
  is(page.requests[1].data.journalEntryField, 'comments');
});

const upload = (seen, refuse) => [
  (q) => q.url.startsWith('/api/now/attachment/file?'),
  (q) => {
    seen.push(q);
    return refuse?.test(q.url) ? { __reject: { status: 413 } } : { result: { sys_id: 'a1' } };
  },
];

test('attach uploads the bytes of the local file', async () => {
  const seen = [];
  const files = { ...LOGGED_IN, '/tmp/x y.png': new Uint8Array([0, 200, 255]) };
  const r = await servicenow(['attach', 'INC1', '/tmp/x y.png', '--json'], {
    files,
    page: portal([resolves, upload(seen)]),
  });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout).attached, [{ file: 'x y.png', sys_id: 'a1' }]);
  is([...new Uint8Array(await seen[0].data.arrayBuffer())], [0, 200, 255]);
  is(seen[0].headers['Content-Type'], 'image/png');
  ok(seen[0].url.endsWith('table_name=incident&table_sys_id=i1&file_name=x%20y.png'));
});

test('one refused attachment exits 1, and the others still go up', async () => {
  const seen = [];
  const files = { ...LOGGED_IN, '/a.txt': 'a', '/b.txt': 'b' };
  const r = await servicenow(['attach', 'INC1', '/a.txt', '/b.txt', '--json'], {
    files,
    page: portal([resolves, upload(seen, /a\.txt/)]),
  });
  is(r.exitCode, 1);
  is(JSON.parse(r.stdout).failed, ['a.txt']);
  is(JSON.parse(r.stdout).attached, [{ file: 'b.txt', sys_id: 'a1' }]);
});

test('create with a missing file creates no incident', async () => {
  const r = await servicenow(['create', '--title', 'x', '--attach', '/gone.png']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('ENOENT'), r.stderr);
  is(r.page.requests, []);
});

test('create sends the title as typed for the stored user', async () => {
  const seen = [];
  const title = 'Can\'t open "Finance" \\ portal';
  const page = portal([
    [
      (q) => q.method === 'POST' && q.url === '/api/now/table/incident',
      { result: { number: 'INC7', sys_id: 'i7' } },
    ],
    upload(seen),
  ]);
  const r = await servicenow(['create', '--title', title, '--attach', '/a.txt', '--json'], {
    files: { ...LOGGED_IN, '/a.txt': 'a' },
    page,
  });
  is(r.exitCode, 0, r.stderr);
  is(page.requests[0].data, { caller_id: 'u1', short_description: title });
  is(JSON.parse(r.stdout), {
    number: 'INC7',
    sys_id: 'i7',
    attached: [{ file: 'a.txt', sys_id: 'a1' }],
    failed: [],
  });
});
