import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';

// aem-ext --tab: requests run through `curlwright --tab <id>` in a signed-in
// api.aem.live tab, so no credential is read or sent by aem-ext itself.
const SRC = fs.readFileSync(path.join(process.cwd(), 'scripts/aem-ext'), 'utf8');

function load(names, scope) {
  const body = names
    .map((name) => {
      const sig = new RegExp(`^(async )?function ${name}\\(`, 'm').exec(SRC);
      if (!sig) throw new Error(`not found: ${name}`);
      return SRC.slice(sig.index, SRC.indexOf('\n}\n', sig.index) + 2);
    })
    .join('\n');
  const proxy = new Proxy(scope, {
    has: (t, k) => k in t || !(k in globalThis),
    get: (t, k) => (k in t ? t[k] : globalThis[k]),
    set: (t, k, v) => {
      t[k] = v;
      return true;
    },
  });
  return new Function('scope', `with (scope) { ${body}\nreturn { ${names.join(', ')} }; }`)(proxy);
}

const cli = {
  out: () => {},
  die: (m) => {
    throw new Error(m);
  },
  warn: () => {},
};

function scopeFor(flags, env, extra = {}) {
  return {
    flags,
    flag: (...n) => n.map((k) => flags[k]).find((v) => v !== undefined),
    process: { env },
    PREFIX: 'aem-ext',
    cli,
    _cred: null,
    ...extra,
  };
}

test('--tab selects the tab credential and sends no auth header', async () => {
  const { credential, authHeaders } = load(['credential', 'authHeaders'], scopeFor({ tab: 'T1' }, {}));
  const c = await credential();
  is(c.kind, 'tab');
  is(c.tab, 'T1');
  is(authHeaders(c), {});
});

test('AEM_TAB works, --ims overrides it, a bad id is refused', async () => {
  is((await load(['credential'], scopeFor({}, { AEM_TAB: 'T2' })).credential()).tab, 'T2');
  const s = scopeFor({ ims: true }, { AEM_TAB: 'T2' }, {
    readSecretValue: async () => null,
    skill: { token: async () => 'ims-token' },
  });
  is((await load(['credential'], s).credential()).kind, 'ims');
  let err = '';
  try {
    await load(['credential'], scopeFor({ tab: 'a b;rm' }, {})).credential();
  } catch (e) {
    err = e.message;
  }
  ok(err.includes('--tab needs a tab target id'));
});

test('apiFetch runs a tab request as curlwright argv, with the status parsed', async () => {
  const calls = [];
  const scope = scopeFor({ tab: 'T1' }, {}, {
    exec: {
      spawn: async (argv) => {
        calls.push(argv);
        return { exitCode: 0, stdout: '{"ok":true}\n200', stderr: '' };
      },
    },
  });
  const f = load(
    ['credential', 'authHeaders', 'tabCurlHead', 'curlAuthFetch', 'apiFetch'],
    scope,
  );
  const res = await f.apiFetch('POST', 'https://api.aem.live/o/sites/s/preview/p');
  is(calls[0].slice(0, 6), ['curlwright', '-s', '--tab', 'T1', '-X', 'POST']);
  ok(!calls[0].includes('Cookie') && !calls[0].some((a) => /^(Cookie|Authorization|X-Auth)/.test(a)));
  is(calls[0].at(-1), 'https://api.aem.live/o/sites/s/preview/p');
  is(res.status, 200);
  is(res.json, { ok: true });
});

test('put through a tab uploads the file with curlwright --data-binary', async () => {
  const vfs = nodeFs({ '/shared/p.html': '<p>—</p>' });
  const runs = [];
  const scope = {
    fs: vfs,
    words: ['put', '/p', '/shared/p.html'],
    flags: { json: true },
    PREFIX: 'aem-ext',
    resolveTarget: () => ({ org: 'o', site: 's', path: '/p' }),
    documentPath: () => 'p.html',
    credential: async () => ({ kind: 'tab', tab: 'T1' }),
    tabCurlHead: (c, m) => ['curlwright', '-s', '--tab', c.tab, '-X', m],
    sourceUrl: () => 'https://api.aem.live/o/sites/s/source/p.html',
    authCurlArgs: () => ['SHOULD-NOT-BE-USED'],
    isHelix5: () => false,
    shellQuote: (s) => s,
    exec: async (cmd) => {
      runs.push(cmd);
      return { exitCode: 0, stdout: '\n201' };
    },
    cli,
  };
  const outs = [];
  scope.cli = { ...cli, out: (v) => outs.push(v) };
  await load(['cmdPut'], scope).cmdPut();
  ok(runs[0].startsWith('curlwright -s --tab T1 -X PUT'));
  ok(runs[0].includes('--data-binary @/shared/p.html'));
  ok(!runs[0].includes('SHOULD-NOT-BE-USED'));
  is(outs, [{ path: 'p.html', status: 201, bytes: 10 }]);
});
