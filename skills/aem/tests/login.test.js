import test, { is, ok } from 'tst';
import { answer, network } from './redirects.js';
import { run } from './run.js';

const TAB = 'AB12CD34';
const BASE = 'https://api.aem.live';
const OPEN = `playwright-cli tab-new ${BASE}/auth/adobe --foreground`;
const CLOSE = `playwright-cli tab-close --tab=${TAB}`;

const jwt = (claims) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.made-up-signature`;
const GOOD = jwt({ exp: 4102444800, email: 'ada@example.com' });
const cookie = (value) => ({ stdout: `auth_token=${value}\tDomain=api.aem.live\tPath=/\n` });

async function login(words, { cookieGet, close = {}, stored = 0 } = {}) {
  const calls = [];
  const done = (r = {}) => ({ stdout: '', stderr: '', exitCode: 0, ...r });
  const secret = async (argv) => {
    calls.push(argv.slice(0, 3).join(' '));
    return done({ exitCode: stored });
  };
  const exec = async () => done({ exitCode: 1 });
  exec.start = (argv) => ({ stdin: { end() {} }, done: secret(argv), kill() {} });
  exec.spawn = async (argv) => {
    if (argv[0] !== 'playwright-cli') return secret(argv);
    calls.push(argv.filter((a) => !a.startsWith('(()')).join(' '));
    if (argv[1] === 'tab-new') return done({ stdout: `Opened [targetId: ${TAB}]\n` });
    if (argv[1] === 'eval') return done({ stdout: `${BASE}/profile\n` });
    if (argv[1] === 'tab-close') return done(close);
    return done(await cookieGet());
  };
  const web = network(() => answer({ links: { login_adobe: `${BASE}/auth/adobe` } }));
  const r = await run('scripts/aem-ext', ['auth', 'login', '--json', ...words], {
    fetch: web.fetch,
    modules: {
      fs: {},
      'sliccy:exec': exec,
      'sliccy:skill': {
        config: async () => {
          throw new Error('the config cannot be written');
        },
      },
    },
  });
  return { ...r, calls };
}

test('auth login closes its tab when the cookie cannot be read or used, then exits 1', async () => {
  for (const [cookieGet, says] of [
    [async () => ({ exitCode: 1, stderr: 'no such cookie' }), 'no auth_token cookie on'],
    [async () => cookie(''), 'empty auth_token cookie'],
    [async () => cookie('not-a-jwt'), 'did not decode as a JWT'],
    [async () => cookie(jwt({ exp: 1000 })), 'already EXPIRED'],
    [() => Promise.reject(new Error('playwright-cli went away')), 'playwright-cli went away'],
  ]) {
    const r = await login([], { cookieGet });
    is(r.exitCode, 1);
    ok(r.stderr.includes(says), r.stderr);
    is(r.calls, [
      OPEN,
      `playwright-cli eval --tab=${TAB}`,
      `playwright-cli cookie-get --tab=${TAB} auth_token`,
      CLOSE,
    ]);
  }
});

test('a tab that cannot be closed is a warning beside the real error', async () => {
  const r = await login([], { cookieGet: async () => cookie(''), close: { exitCode: 1 } });
  is(r.exitCode, 1);
  ok(r.stderr.includes(`could not close the login tab (targetId ${TAB})`), r.stderr);
  ok(r.stderr.includes('empty auth_token cookie'), r.stderr);
});

test('a login that works closes the tab once, also when the cookie cannot be stored', async () => {
  const cookieGet = async () => cookie(GOOD);
  const good = await login([], { cookieGet });
  is(good.exitCode, 0, good.stderr);
  is(good.calls.filter((c) => c === CLOSE).length, 1);
  ok(good.calls.includes('secret set aem.authcookie'), good.calls.join());
  ok(!`${good.stdout}${good.stderr}`.includes(GOOD));
  const unsaved = await login([], { cookieGet, stored: 1 });
  is(unsaved.exitCode, 1);
  is(unsaved.calls.filter((c) => c === CLOSE).length, 1);
});

test('a login that times out leaves its tab open, and says so', async () => {
  const r = await login(['--timeout=-1'], { cookieGet: async () => cookie(GOOD) });
  is(r.exitCode, 1);
  ok(r.stderr.includes('is still open'), r.stderr);
  is(r.calls, [OPEN]);
});
