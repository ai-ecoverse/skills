import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { is, ok, rejects } from 'tst';
import { load } from './extract.js';
import { nodeFs } from './node-fs.js';
import { answer, away, network, REASONS } from './redirects.js';
import { run } from './run.js';
import { readScript } from './script.js';

const SECRET = 'made-up p@ssword';
const SERVER = 'https://bb.example.test';
const GUID = 'iMessage;-;a@b.test';
const COMMANDS = [
  ['status'],
  ['chats'],
  ['messages', GUID],
  ['attachment', 'at_0_1', '--out', '/out/a.png'],
  ['send', GUID, 'hello', '--force'],
  ['send', GUID, 'hello'],
  ['search', 'dinner'],
  ['contacts'],
  ['handles'],
];

async function bluebubbles(words, web, config = {}) {
  const fs = nodeFs({
    '/home/tester/.bluebubbles.json': JSON.stringify({
      url: SERVER,
      passwordFile: '/home/tester/.pw',
      ...config,
    }),
    '/home/tester/.pw': `${SECRET}\n`,
  });
  fs.promises.chmod = async () => {};
  const r = await run('scripts/bluebubbles', words, {
    fetch: web.fetch,
    modules: {
      crypto,
      fs,
      os: { ...os, homedir: () => '/home/tester' },
      path,
      'sliccy:exec': async () => ({ exitCode: 1, stdout: '', stderr: '' }),
    },
  });
  return { ...r, fs };
}
const served = () => answer({ data: [] });
const withPassword = (web) =>
  web.calls.filter((c) => new URL(c.url).searchParams.get('password') === SECRET);
const leaks = (r) =>
  [SECRET, encodeURIComponent(SECRET)].some((s) => (r.stdout + r.stderr).includes(s));

test('every request with the password asks fetch to fail at a redirect', async () => {
  for (const words of COMMANDS) {
    const web = network(served);
    const r = await bluebubbles([...words, '--json'], web);
    is(r.exitCode, 0, `${words}: ${r.stderr}`);
    ok(web.calls.length > 0);
    is(withPassword(web).length, web.calls.length);
    is(
      web.calls.filter((c) => c.redirect !== 'error').map((c) => c.url),
      []
    );
  }
});

test('the check on the local address after a send refuses a redirect too', async () => {
  const web = network(served);
  const r = await bluebubbles(['send', GUID, 'hello', '--force', '--json'], web, {
    urlLocal: 'http://bb.lan:1234',
  });
  is(r.exitCode, 0, r.stderr);
  const local = withPassword(web).filter((c) => c.url.startsWith('http://bb.lan:1234/'));
  is(
    local.map((c) => [c.method, new URL(c.url).pathname, c.redirect]),
    [['POST', '/api/v1/message/query', 'error']]
  );
});

test('a redirect ends every command with exit 1, and no other host is asked', async () => {
  for (const kind of Object.keys(REASONS)) {
    for (const words of COMMANDS) {
      for (const extra of [[], ['--json']]) {
        const web = network(away, kind);
        const r = await bluebubbles([...words, ...extra], web);
        is([r.exitCode, r.stdout], [1, ''], `${kind} ${words}`);
        is(web.calls.length, 1, `${kind} ${words}`);
        is(new URL(web.calls[0].url).origin, SERVER);
        ok(r.stderr.includes(REASONS[kind](SERVER)), r.stderr);
        ok(r.stderr.includes('no other host got the password'), r.stderr);
        ok(!leaks(r), r.stderr);
        is(r.fs.existsSync('/out/a.png'), false);
      }
    }
  }
});

test('a SLICC that cannot refuse redirects sends nothing and says to update it', async () => {
  for (const words of COMMANDS) {
    const web = network(served, 'outdated');
    const r = await bluebubbles([...words, '--json'], web);
    is([r.exitCode, r.stdout, web.calls], [1, '', []], words.join(' '));
    ok(r.stderr.includes('nothing was sent. Reload it'), r.stderr);
  }
});

test('the client sends JSON and reads JSON, text and errors as before', async () => {
  const json = { 'content-type': 'application/json; charset=utf-8' };
  const reply = (body, status = 200, headers = json) =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  const chat = { guid: GUID, participants: [{ address: 'a@b.test' }] };
  const ok200 = network(() => reply({ data: [chat] }));
  const chats = await bluebubbles(['chats', '--json'], ok200);
  is([chats.exitCode, JSON.parse(chats.stdout).length], [0, 1], chats.stderr);
  is(ok200.calls[0].method, 'POST');
  is(ok200.calls[0].headers, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  });
  ok(JSON.parse(ok200.calls[0].body).limit > 0);

  const denied = await bluebubbles(
    ['chats', '--json'],
    network(() => reply({}, 401))
  );
  is([denied.exitCode, denied.stdout], [1, '']);
  ok(denied.stderr.includes('Auth failed (401)'), denied.stderr);

  const broken = network(() => reply({ error: { message: `boom ${SECRET}` } }, 500));
  const failed = await bluebubbles(['chats', '--json'], broken);
  is([failed.exitCode, broken.calls.length], [1, 1]);
  ok(failed.stderr.includes('BlueBubbles 500 on /api/v1/chat/query: boom ***'), failed.stderr);

  const plain = await bluebubbles(
    ['chats'],
    network(() => reply('Bad Gateway', 502, {}))
  );
  ok(plain.stderr.includes('BlueBubbles 502 on /api/v1/chat/query: Bad Gateway'), plain.stderr);
});

test('429 and 503 are tried three times, after the wait the server asks for', async () => {
  for (const status of [429, 503]) {
    const busy = () => new Response('', { status, headers: { 'retry-after': '0.01' } });
    const up = network(() => (up.calls.length < 3 ? busy() : answer({ data: [] })));
    is((await bluebubbles(['chats', '--json'], up)).exitCode, 0);
    is(up.calls.length, 3);
    const down = network(busy);
    is((await bluebubbles(['chats', '--json'], down)).exitCode, 1);
    is(down.calls.length, 3);
  }
});

test('a request without an answer ends after its time limit', async () => {
  const source = readScript(fileURLToPath(new URL('../scripts/bluebubbles', import.meta.url)));
  const { request } = load(source, ['unanswered', 'send', 'readBody', 'request'], {
    fetch: (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      }),
  });
  await rejects(() => request('GET', SERVER, { timeoutMs: 5, attempts: 3 }), /^Error: timeout$/);
});
