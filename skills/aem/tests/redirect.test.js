import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { answer, away, network, REASONS } from './redirects.js';
import { run } from './run.js';

const KEY = 'made-up-aem-key';
const SITE = 'https://api.aem.live/o/sites/s';
const CREDENTIALS = [
  [{ AEM_API_KEY: KEY }, [], { 'X-Auth-Token': KEY }],
  [{}, ['--ims'], { Authorization: `Bearer ${KEY}` }],
];
const COMMANDS = [
  [['list', '/'], 'GET', `${SITE}/source/`],
  [['get', '/page'], 'GET', `${SITE}/source/page.html`],
  [['status', '/page'], 'GET', `${SITE}/status/page`],
  [['publish', '/page'], 'POST', `${SITE}/live/page`],
];
const aem = (words, web, env) =>
  run('scripts/aem-ext', [...words, '--org', 'o', '--site', 's'], {
    env,
    fetch: web.fetch,
    modules: {
      fs: nodeFs(),
      'sliccy:exec': { spawn: async () => ({ stdout: '', stderr: '', exitCode: 1 }) },
      'sliccy:skill': { token: async () => KEY },
    },
  });
const asked = (web) => web.calls.map((c) => [c.method, c.url]);

test('every request with a credential asks fetch to fail at a redirect', async () => {
  for (const [env, flags, headers] of CREDENTIALS) {
    for (const [words, method, url] of COMMANDS) {
      const web = network(() => answer([]));
      const r = await aem([...words, ...flags, '--json'], web, env);
      is(r.exitCode, 0, r.stderr);
      is(asked(web), [[method, url]]);
      is(
        web.calls.map((c) => [c.headers, c.redirect]),
        [[headers, 'error']]
      );
    }
  }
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
