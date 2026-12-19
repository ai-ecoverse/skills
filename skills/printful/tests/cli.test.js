import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

const TOKEN = 'pf_live_abcdefghijklmnopqrstuvwxyz0123456789';
const STORED = { token: TOKEN, token_source: 'private-token', token_expires_at: null };
const API = 'https://api.printful.com';

function answer(status, json) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    text: async () => (typeof json === 'string' ? json : JSON.stringify(json)),
  };
}

function printfulApi(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const key = `${init.method || 'GET'} ${url.replace(API, '')}`;
    calls.push({ key, auth: init.headers?.Authorization });
    const route = routes[key];
    if (typeof route === 'function') return route(url, init);
    if (!route) return answer(404, { error: { message: 'no route' } });
    return answer(route[0], route[1]);
  };
  return { calls, fetch };
}

async function printful(words, { config = STORED, routes = {}, fetch, fs = nodeFs(), env } = {}) {
  const site = printfulApi(routes);
  const saved = [];
  const home = env?.HOME || '/home/tester';
  if (config) fs.writeFileSync(`${home}/.local/state/printful/auth.json`, JSON.stringify(config));
  const r = await run('scripts/printful.jsh', words, {
    env,
    fetch: fetch || site.fetch,
    modules: {
      'sliccy:skill': {
        config: async (updates) => {
          if (updates) saved.push(updates);
          return null;
        },
      },
      'sliccy:browser': {},
      'sliccy:exec': {},
      fs,
    },
  });
  return { ...r, calls: site.calls, saved };
}

const STORES = { code: 200, result: [{ id: 101, name: 'Personal orders', type: 'native' }] };

test('auth status reports a valid token by its last four characters', async () => {
  const r = await printful(['auth', 'status'], { routes: { 'GET /stores': [200, STORES] } });
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('authenticated'));
  ok(r.stdout.includes('token     …6789'));
  ok(r.stdout.includes('Personal orders'));
  ok(!r.stdout.includes(TOKEN));
  is(r.calls[0].auth, `Bearer ${TOKEN}`);
});

test('auth status reports a rejected token and exits 1 instead of dying in api()', async () => {
  const r = await printful(['auth', 'status'], {
    routes: { 'GET /stores': [401, { error: { message: 'bad token' } }] },
  });
  is(r.exitCode, 1);
  ok(r.stdout.includes('token rejected  (HTTP 401)'), r.stdout);
  ok(r.stdout.includes('Re-authenticate: printful auth login --token <tok>'));
  is(r.stderr, '');
  ok(!`${r.stdout}${r.stderr}`.includes(TOKEN));
});

test('auth status --json says unauthenticated and still exits 1', async () => {
  const r = await printful(['auth', 'status', '--json'], {
    routes: { 'GET /stores': [401, {}] },
  });
  is(r.exitCode, 1);
  const body = JSON.parse(r.stdout);
  is(body.authenticated, false);
  is(body.http_status, 401);
  is(body.token, '…6789');
});

test('auth status treats a network failure as an invalid token', async () => {
  const r = await printful(['auth', 'status', '--json'], {
    fetch: async () => {
      throw new Error('getaddrinfo ENOTFOUND api.printful.com');
    },
  });
  is(r.exitCode, 1);
  const body = JSON.parse(r.stdout);
  is(body.authenticated, false);
  is(body.http_status, null);
});

test('auth status without a stored token says so and exits 0', async () => {
  const r = await printful(['auth', 'status'], { config: null });
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('not authenticated'));
  is(r.calls, []);
});

test('a command without a token dies at once with how to get one', async () => {
  const r = await printful(['whoami'], { config: null });
  is(r.exitCode, 1);
  ok(r.stderr.startsWith('printful: Not authenticated.\n'));
  is(r.stdout, '');
  is(r.calls, []);
});

test('a 401 from the API ends the command with the auth hint, once', async () => {
  const r = await printful(['whoami'], {
    routes: { 'GET /stores': [401, { error: { message: 'expired' } }] },
  });
  is(r.exitCode, 1);
  is(
    r.stderr,
    'printful: Printful rejected the token (401): expired\n' +
      '  Run: printful auth status   (then: printful auth login --token <tok>)\n'
  );
  is(r.stdout, '');
});

test('an error a command throws is reported once with the printful prefix', async () => {
  const r = await printful(['stores'], {
    fetch: async () => {
      throw new Error('socket hang up');
    },
  });
  is(r.exitCode, 1);
  is(r.stderr, 'printful: socket hang up\n');
});

test('mockup saves the previews under $HOME/printful-mockups by default', async () => {
  const fs = nodeFs();
  const png = new Uint8Array([137, 80, 78, 71]);
  const product = {
    result: {
      sync_variants: [
        {
          id: 5,
          name: 'Tee / Black / M',
          files: [{ id: 77, type: 'preview', preview_url: 'https://files.cdn.printful.com/m.png' }],
        },
      ],
    },
  };
  const fetch = async (url, init = {}) => {
    if (url === 'https://files.cdn.printful.com/m.png') {
      return { ok: true, status: 200, statusText: 'OK', arrayBuffer: async () => png.buffer };
    }
    return printfulApi({ 'GET /store/products/9': [200, product] }).fetch(url, init);
  };
  const r = await printful(['mockup', '9', '--json'], { fetch, fs, env: { HOME: '/home/ada' } });
  is(r.exitCode, 0, r.stderr);
  const [saved] = JSON.parse(r.stdout);
  is(saved.path, '/home/ada/printful-mockups/tee-black-m-77.png');
  is(saved.link, 'https://files.cdn.printful.com/m.png');
  is(Array.from(fs.files['/home/ada/printful-mockups/tee-black-m-77.png']), Array.from(png));
});

test('an unknown command dies with exit 1', async () => {
  const r = await printful(['bogus']);
  is(r.exitCode, 1);
  is(r.stderr, "printful: unknown command: bogus\nRun 'printful --help' for usage.\n");
});
