import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { answer, away, network, REASONS } from './redirects.js';
import { run } from './run.js';

const KEY = 'made-up-aem-key';
const SITE = 'https://api.aem.live/o/sites/s';
const FILE = '/home/tester/p.html';
const HTML = '<p>— ü</p>';
const CREDENTIALS = [
  [{ AEM_API_KEY: KEY }, [], { 'X-Auth-Token': KEY }],
  [{}, ['--ims'], { Authorization: `Bearer ${KEY}` }],
];
const COMMANDS = [
  [['list', '/'], 'GET', `${SITE}/source/`],
  [['get', '/page'], 'GET', `${SITE}/source/page.html`],
  [['status', '/page'], 'GET', `${SITE}/status/page`],
  [['publish', '/page'], 'POST', `${SITE}/live/page`],
  [['put', '/page', FILE], 'PUT', `${SITE}/source/page.html`],
];
async function aem(words, web, env, config = null) {
  const shell = [];
  const exec = async (line) => {
    shell.push(line);
    return { stdout: '{}\n201', stderr: '', exitCode: 0 };
  };
  exec.spawn = async () => ({ stdout: '', stderr: '', exitCode: 1 });
  const r = await run('scripts/aem-ext', [...words, '--org', 'o', '--site', 's'], {
    env,
    fetch: web.fetch,
    modules: {
      fs: nodeFs({ [FILE]: HTML }),
      'sliccy:exec': exec,
      'sliccy:skill': { token: async () => KEY, config: async () => config },
    },
  });
  return { ...r, shell };
}
const asked = (web) => web.calls.map((c) => [c.method, c.url]);

test('every request with a credential asks fetch to fail at a redirect', async () => {
  for (const [env, flags, headers] of CREDENTIALS) {
    for (const [words, method, url] of COMMANDS) {
      const web = network(() => answer([]));
      const r = await aem([...words, ...flags, '--json'], web, env);
      is(r.exitCode, 0, r.stderr);
      is(asked(web), [[method, url]]);
      const type = method === 'PUT' ? { 'Content-Type': 'text/html' } : {};
      is(
        web.calls.map((c) => [c.headers, c.redirect]),
        [[{ ...headers, ...type }, 'error']]
      );
      is(r.shell, []);
    }
  }
});

test('put sends the bytes of the file, as a form on Helix 5', async () => {
  for (const [flags, url] of [
    [[], `${SITE}/source/page.html`],
    [['--hlx5'], 'https://admin.da.live/source/o/s/page.html'],
  ]) {
    const bodies = [];
    const web = network((_url, { body }) => {
      bodies.push(body);
      return answer({}, 201);
    });
    const r = await aem(['put', '/page', FILE, '--json', ...flags], web, { AEM_API_KEY: KEY });
    is(r.exitCode, 0, r.stderr);
    is(asked(web), [['PUT', url]]);
    is(JSON.parse(r.stdout), { path: 'page.html', status: 201, bytes: Buffer.byteLength(HTML) });
    const [body] = bodies;
    const sent = flags.length ? body.get('data') : new Blob([body]);
    is(Buffer.from(await sent.arrayBuffer()).toString('utf8'), HTML);
    if (flags.length) is([sent.name, sent.type], ['p.html', 'text/html']);
    is('Content-Type' in web.calls[0].headers, !flags.length);
  }
});

test('put with a login cookie still goes through curl, which fetch cannot replace', async () => {
  const web = network(() => answer({}));
  const r = await aem(['put', '/page', FILE, '--json'], web, {}, { authToken: 'made-up-cookie' });
  is(r.exitCode, 0, r.stderr);
  is(web.calls, []);
  is(r.shell.length, 1);
  ok(r.shell[0].includes("'Cookie: auth_token=made-up-cookie'"), r.shell[0]);
});

test('a redirect ends every command with exit 1, and no other host is asked', async () => {
  for (const kind of Object.keys(REASONS)) {
    for (const [env, flags] of CREDENTIALS) {
      for (const [words, method, url] of COMMANDS) {
        for (const extra of [[], ['--json']]) {
          const web = network(away, kind);
          const r = await aem([...words, ...flags, ...extra], web, env);
          is([r.exitCode, r.stdout], [1, ''], `${kind} ${words}`);
          is(asked(web), [[method, url]]);
          ok(r.stderr.includes(REASONS[kind]('https://api.aem.live')), r.stderr);
          ok(r.stderr.includes('no other host got the credential'), r.stderr);
          ok(!r.stderr.includes(KEY));
        }
      }
    }
  }
});

test('a SLICC that cannot refuse redirects sends nothing and says to update it', async () => {
  const web = network(() => answer([]), 'outdated');
  const r = await aem(['list', '/', '--json'], web, { AEM_API_KEY: KEY });
  is([r.exitCode, r.stdout, web.calls], [1, '', []]);
  ok(r.stderr.includes('nothing was sent. Reload it'), r.stderr);
});
