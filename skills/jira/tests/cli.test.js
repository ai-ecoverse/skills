import test, { is, ok } from 'tst';
import { run } from './run.js';

const BASE = 'https://jira.example.com';
const TAB = { targetId: 'T1', url: `${BASE}/browse/PROJ-1` };

function site(routes) {
  const calls = [];
  const finds = [];
  const browser = {
    findTab: async (query) => {
      finds.push(query);
      return TAB;
    },
    fetch: async (tab, url, opts = {}) => {
      const u = new URL(url);
      const path = u.pathname + u.search;
      calls.push({ tab, origin: u.origin, path, method: opts.method || 'GET', body: opts.body });
      const answer = routes[`${opts.method || 'GET'} ${path}`];
      if (!answer) return { ok: false, status: 404, body: {} };
      const status = answer.status ?? 200;
      return { ok: status < 400, status, body: answer.body };
    },
  };
  return { calls, finds, browser };
}

const jira = (words, browser) => run('jira.jsh', words, { modules: { 'sliccy:browser': browser } });

for (const words of [[], ['help'], ['--help']]) {
  test(`jira ${words.join(' ')} prints the usage without a tab`, async () => {
    const r = await jira(words, {
      findTab: async () => {
        throw new Error('help must not look for a tab');
      },
    });
    is(r.exitCode, 0);
    ok(r.stdout.includes('create                         Create a new issue'));
    is(r.stderr, '');
  });
}

test('without a Jira tab the command dies with what to open', async () => {
  const r = await jira(['whoami'], { findTab: async () => null });
  is(r.exitCode, 1);
  is(r.stderr, 'Error: No Jira tab found. Open Jira in your browser and try again.\n');
  is(r.stdout, '');
});

test('whoami fetches inside the Jira tab, against its origin', async () => {
  const s = site({
    'GET /rest/api/2/myself': { body: { displayName: 'Ada', emailAddress: 'ada@example.com' } },
  });
  const r = await jira(['whoami'], s.browser);
  is(r.exitCode, 0, r.stderr);
  is(s.finds, [{ urlMatch: /jira/ }]);
  is(s.calls, [
    { tab: TAB, origin: BASE, path: '/rest/api/2/myself', method: 'GET', body: undefined },
  ]);
  is(r.stdout, 'Authenticated as: Ada (ada@example.com)\n');
});

test('an expired session ends the command with the refresh hint', async () => {
  const s = site({ 'GET /rest/api/2/myself': { status: 401, body: {} } });
  const r = await jira(['whoami'], s.browser);
  is(r.exitCode, 1);
  is(
    r.stderr,
    'Error: API error 401. Is your Jira session active? (Refresh the Jira tab if needed.)\n'
  );
  is(r.stdout, '');
});

const META = {
  'GET /rest/api/2/issue/createmeta/PROJ/issuetypes': {
    body: { values: [{ id: '3', name: 'Task' }] },
  },
  'GET /rest/api/2/issue/createmeta/PROJ/issuetypes/3': {
    body: {
      values: [
        { fieldId: 'summary', name: 'Summary', required: true, schema: { type: 'string' } },
        {
          fieldId: 'security',
          name: 'Security Level',
          required: true,
          schema: { type: 'securitylevel' },
          allowedValues: [{ id: '11900', name: 'Not a Security Issue' }],
        },
      ],
    },
  },
};

test('create stops at the first missing required field and posts nothing', async () => {
  const s = site(META);
  const r = await jira(
    ['create', '--project', 'PROJ', '--type', 'Task', '--summary', 'S'],
    s.browser
  );
  is(r.exitCode, 1);
  ok(r.stderr.includes('Required: Security Level'));
  ok(r.stderr.includes('Re-run with: --field-security "<value>"'));
  is(
    s.calls.filter((c) => c.method !== 'GET'),
    []
  );
});

test('create --dry-run resolves the allowed value and exits 0 without posting', async () => {
  const s = site(META);
  const r = await jira(
    [
      'create',
      '--project',
      'PROJ',
      '--type',
      'Task',
      '--summary',
      'S',
      '--field-security',
      'not a security issue',
      '--dry-run',
    ],
    s.browser
  );
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('"security": {\n      "id": "11900"\n    }'));
  is(
    s.calls.filter((c) => c.method !== 'GET'),
    []
  );
});

test('create posts the issue once the fields are complete', async () => {
  const s = site({
    ...META,
    'POST /rest/api/2/issue': { status: 201, body: { key: 'PROJ-9' } },
  });
  const r = await jira(
    [
      'create',
      '--project',
      'PROJ',
      '--type',
      'Task',
      '--summary',
      'S',
      '--field-security',
      'Not a Security Issue',
      '--no-labels',
    ],
    s.browser
  );
  is(r.exitCode, 0, r.stderr);
  const posts = s.calls.filter((c) => c.method === 'POST');
  is(posts.length, 1);
  is(posts[0].body.fields.security, { id: '11900' });
  is(posts[0].body.fields.summary, 'S');
  is(r.stdout, `✓ Created PROJ-9: ${BASE}/browse/PROJ-9\n`);
});

test('an unknown command dies with the help hint', async () => {
  const r = await jira(['nope'], site({}).browser);
  is(r.exitCode, 1);
  is(r.stderr, 'Error: Unknown command: nope\nRun "jira help" for usage.\n');
});
