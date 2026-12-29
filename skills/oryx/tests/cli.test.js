import { fileURLToPath } from 'node:url';
import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

const HOME = '/home/tester';
const STATE = `${HOME}/.local/state/oryx/config.json`;
const LEGACY = fileURLToPath(new URL('../.config', import.meta.url));
const TITLE =
  'oryx — ZSA Oryx API client (GraphQL access to the oryx.zsa.io keyboard configurator)';

function reply(status, body, headers = {}) {
  return {
    ok: status < 400,
    status,
    statusText: status === 404 ? 'Not Found' : 'OK',
    headers,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    arrayBuffer: async () => new Uint8Array(body).buffer,
  };
}

function api(answer) {
  const calls = [];
  return {
    calls,
    fetch: async (url, init = {}) => {
      calls.push({ url, auth: init.headers?.Authorization, body: init.body });
      return answer(url, init);
    },
  };
}

const graphql = (data) => api(() => reply(200, { data }));

function zsaTab(token) {
  const asked = [];
  return {
    asked,
    findTab: async (query) => {
      asked.push(query);
      return token && query.domain === 'configure.zsa.io' ? { targetId: 'T1' } : null;
    },
    localStorage: async (_tab, key) => (key === 'jwtToken' ? token : null),
  };
}

async function oryx(words, { files = {}, env, browser = zsaTab(null), net } = {}) {
  const fs = nodeFs(files);
  const r = await run('scripts/oryx.jsh', words, {
    env,
    fetch: net?.fetch,
    modules: { fs, os: { homedir: () => HOME }, 'sliccy:browser': browser },
  });
  return { ...r, fs };
}

const saved = (token) => ({ [STATE]: JSON.stringify({ jwtToken: token }) });

for (const words of [['--help'], ['-h'], ['whoami', '--help'], ['grid', '-h'], []]) {
  test(`oryx ${words.join(' ')} prints usage and exits 0`, async () => {
    const r = await oryx(words);
    is(r.exitCode, 0);
    ok(r.stdout.startsWith(TITLE));
    is(r.stderr, '');
  });
}

test('the token comes from the state file, without looking for a tab', async () => {
  const browser = zsaTab('tab-token');
  const net = graphql({ currentUser: { hashId: 'u1' } });
  const r = await oryx(['whoami'], { files: saved('file-token'), browser, net });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), { hashId: 'u1' });
  is(net.calls[0].url, 'https://oryx.zsa.io/graphql');
  is(net.calls[0].auth, 'Bearer file-token');
  is(browser.asked, []);
});

test('$XDG_STATE_HOME moves the state file', async () => {
  const net = graphql({ currentUser: { hashId: 'u1' } });
  const r = await oryx(['whoami'], {
    files: { '/xdg/oryx/config.json': '{"jwtToken":"xdg-token"}' },
    env: { XDG_STATE_HOME: '/xdg' },
    net,
  });
  is(r.exitCode, 0, r.stderr);
  is(net.calls[0].auth, 'Bearer xdg-token');
});

test('without a state file the token comes from the zsa.io tab', async () => {
  const net = graphql({ currentUser: { hashId: 'u1' } });
  const r = await oryx(['whoami'], { browser: zsaTab('"tab-token"'), net });
  is(r.exitCode, 0, r.stderr);
  is(net.calls[0].auth, 'Bearer tab-token');
  is(Object.keys(r.fs.files), []);
});

test('no token anywhere exits 1 and names the state file', async () => {
  const r = await oryx(['whoami'], { net: graphql({}) });
  is(r.exitCode, 1);
  is(r.stdout, '');
  ok(r.stderr.includes(`Save a token in ${STATE}`), r.stderr);
});

test('an old .config in the skill folder moves to the private state file once', async () => {
  const net = graphql({ currentUser: { hashId: 'u1' } });
  const other = `${HOME}/.local/state/oryx/other`;
  const files = { [LEGACY]: '{"jwtToken":"old-token"}', [other]: '' };
  const r = await oryx(['whoami'], { files, net });
  is(r.exitCode, 0, r.stderr);
  is(net.calls[0].auth, 'Bearer old-token');
  is(JSON.parse(r.fs.text(STATE)), { jwtToken: 'old-token' });
  is(r.fs.modes[STATE], 0o600);
  is(r.fs.modes[`${HOME}/.local/state/oryx`], 0o700);
  is(Object.keys(r.fs.files).sort(), [STATE, other]);
  is(r.stderr, `oryx: moved ${LEGACY} to ${STATE}\n`);
});

test('the state file wins over an old .config', async () => {
  const net = graphql({ currentUser: { hashId: 'u1' } });
  const files = { ...saved('file-token'), [LEGACY]: '{"jwtToken":"old-token"}' };
  const r = await oryx(['whoami'], { files, net });
  is(net.calls[0].auth, 'Bearer file-token');
  is(r.fs.text(LEGACY), '{"jwtToken":"old-token"}');
});

test('a broken state file is reported, not ignored', async () => {
  const r = await oryx(['whoami'], { files: { [STATE]: '{nope' }, net: graphql({}) });
  is(r.exitCode, 1);
  ok(r.stderr.startsWith(`oryx: ${STATE} is not valid JSON`), r.stderr);
});

test('a 401 says to log in and exits 1', async () => {
  const net = api(() => reply(401, ''));
  const r = await oryx(['layouts'], { files: saved('t'), net });
  is(r.exitCode, 1);
  is(r.stderr, 'Auth failed (401). Log into https://oryx.zsa.io in your browser, then retry.\n');
});

const FIRMWARE = {
  layout: {
    title: 'Mine',
    geometry: 'voyager',
    revision: {
      hashId: 'r1',
      hexUrl: 'https://files.test/fw.bin',
      zipUrl: 'https://files.test/s.zip',
    },
  },
};
const files = (status = 200) =>
  api((url) =>
    url.startsWith('https://files.test/')
      ? reply(status, [1, 2, 0, 255])
      : reply(200, { data: FIRMWARE })
  );

test('download writes the bytes of the signed URL and never sends it the token', async () => {
  const net = files();
  const r = await oryx(['download', 'l1', '-o', '/out/fw.bin'], { files: saved('t'), net });
  is(r.exitCode, 0, r.stderr);
  is(r.stdout, 'Downloaded 4 bytes -> /out/fw.bin\n');
  is([...r.fs.files['/out/fw.bin']], [1, 2, 0, 255]);
  is(net.calls[1], { url: 'https://files.test/fw.bin', auth: undefined, body: undefined });
});

test('download --json --type=zip prints the default path as JSON', async () => {
  const net = files();
  const r = await oryx(['download', '--json', 'l1', '--type=zip'], { files: saved('t'), net });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), { path: './zsa_voyager_l1_r1.zip', bytes: 4, type: 'zip' });
  is(net.calls[1].url, 'https://files.test/s.zip');
});

test('a failed download exits 1 and writes nothing', async () => {
  const r = await oryx(['download', 'l1', '-o', '/out/fw.bin', '--json'], {
    files: saved('t'),
    net: files(404),
  });
  is(r.exitCode, 1);
  is(r.stdout, '');
  is(r.stderr, 'Download failed: HTTP 404 Not Found\n');
  is(r.fs.text('/out/fw.bin'), undefined);
});

test('grid prints the map, and --json the positions', async () => {
  const text = await oryx(['grid']);
  is(text.exitCode, 0);
  ok(text.stdout.startsWith('# VOYAGER — physical positions and coords\n'));
  const r = await oryx(['grid', '--json']);
  const grid = JSON.parse(r.stdout);
  is(grid.keys.length, 52);
  is(grid.keys[16], { pos: 16, coord: 'L.home.idx' });
  is(grid.keys[51], { pos: 51, coord: 'R.thumb.out' });
});

test('where translates both ways, and a bad coord exits 1 in one line', async () => {
  is(JSON.parse((await oryx(['where', 'R.lower.pky-out'])).stdout).pos, 49);
  is(JSON.parse((await oryx(['where', '25'])).stdout).coord, 'L.thumb.in');
  const bad = await oryx(['where', 'X.home.idx']);
  is(bad.exitCode, 1);
  is(bad.stderr, "oryx: Bad side in 'X.home.idx': X\n");
});

test('--raw and --json do not swallow the word after them', async () => {
  const layers = [{ position: 0, title: 'Base', keys: [{ tap: { code: 'KC_A' } }] }];
  const net = graphql({ layout: { geometry: 'voyager', revision: { layers } } });
  const r = await oryx(['keys', '--raw', 'l1', '--layer=0'], { files: saved('t'), net });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), layers[0].keys);
  is(JSON.parse(net.calls[0].body).variables.hashId, 'l1');
});

test('key-update keeps --json as the key data and takes --at', async () => {
  const net = graphql({ updateKey: { status: 'ok' } });
  const r = await oryx(['key-update', 'y1', '--at=L.home.idx', '--json', '{"tap":null}'], {
    files: saved('t'),
    net,
  });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(net.calls[0].body).variables, {
    hashId: 'y1',
    keyData: { tap: null },
    position: 16,
  });
});

test('schema --json prints the introspected type', async () => {
  const type = { name: 'Tag', kind: 'OBJECT', fields: [{ name: 'name', args: [], type: null }] };
  const net = graphql({ __type: type });
  const r = await oryx(['schema', '--json', '--type=Tag'], { files: saved('t'), net });
  is(JSON.parse(r.stdout), type);
});

test('an unknown command exits 1, inherited names included', async () => {
  for (const word of ['bogus', 'toString']) {
    const r = await oryx([word]);
    is(r.exitCode, 1);
    ok(r.stderr.startsWith(`Unknown command: ${word}\n`));
  }
});
