import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';

const { createInterviewServer } = createRequire(import.meta.url)('../scripts/server.js');

async function setup() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'interview-me-test-')));
  const dataDir = path.join(home, 'interviews');
  fs.mkdirSync(path.join(dataDir, 'kb'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'kb', 'notes.md'), 'about SLICC');
  const configFile = path.join(home, 'config.json');
  fs.writeFileSync(configFile, '{}');
  const asked = [];
  const server = createInterviewServer({
    dataDir,
    configFile,
    stateFile: path.join(home, 'page.json'),
    readConfig: async () => ({ brief: 'hello' }),
    xai: async (request) => {
      asked.push(request);
      return Buffer.from('{"value":"short-lived"}');
    },
    home,
  });
  const base = `http://127.0.0.1:${await server.listen()}/${server.token}/`;
  const api = async (op, args = {}) => {
    const response = await fetch(`${base}api/${op}`, {
      method: 'POST',
      body: JSON.stringify(args),
    });
    return response.ok ? response.json() : response.status;
  };
  const file = (name) => `${base}file?path=${encodeURIComponent(name)}`;
  return {
    home,
    dataDir,
    configFile,
    asked,
    server,
    base,
    api,
    file,
    async end(result = { saved: false }) {
      server.stop(result);
      const parts = await server.close();
      return parts;
    },
    clean: () => fs.rmSync(home, { recursive: true, force: true }),
  };
}

test('the page and its modules are served behind the secret path only', async () => {
  const s = await setup();
  const page = await (await fetch(s.base)).text();
  ok(page.includes('bridge.js'));
  for (const name of [...page.matchAll(/(?:from|src|href)="?=?"?(?:\.\/)?([\w/-]+\.(?:js|css))"/g)])
    is((await fetch(s.base + name[1])).status, 200, name[1]);
  ok((await (await fetch(`${s.base}boot.js`)).text()).includes(JSON.stringify(s.dataDir)));
  is((await fetch(new URL('/', s.base))).status, 404);
  is((await fetch(s.base.replace(s.server.token, 'guess'))).status, 404);
  is((await fetch(`${s.base}lib/%2e%2e/%2e%2e/%2e%2e/package.json`)).status, 404);
  await s.end();
  s.clean();
});

test('parts are joined in order and removed', async () => {
  const s = await setup();
  const parts = path.join(s.dataDir, 'parts', 'x', 'human');
  await s.api('mkdir', { path: parts });
  for (const [name, body] of [
    ['000001.part', 'two'],
    ['000000.part', 'one'],
  ])
    is((await fetch(s.file(`${parts}/${name}`), { method: 'PUT', body })).status, 204);
  const session = path.join(s.dataDir, 'sessions', 'a');
  await s.api('mkdir', { path: session });
  is(await s.api('assemble', { from: parts, to: `${session}/human.webm` }), { size: 6 });
  is(fs.readFileSync(`${session}/human.webm`, 'utf8'), 'onetwo');
  is(fs.statSync(`${session}/human.webm`).mode & 0o077, 0);
  is((await fetch(s.file(`${session}/transcript.md`), { method: 'PUT', body: '' })).status, 204);
  is(fs.readFileSync(`${session}/transcript.md`, 'utf8'), '');
  await s.api('removeParts', { path: parts });
  is(fs.existsSync(parts), false);
  await s.end({ saved: true });
  is(fs.existsSync(path.join(s.dataDir, 'parts')), false);
  s.clean();
});

test('parts of an interview that was not saved are kept', async () => {
  const s = await setup();
  const part = path.join(s.dataDir, 'parts', 'x', 'human', '000000.part');
  await fetch(s.file(part), { method: 'PUT', body: 'only copy' });
  is(await s.end(), path.join(s.dataDir, 'parts', 'x'));
  is(fs.readFileSync(part, 'utf8'), 'only copy');
  s.clean();
});

test('a later interview keeps the parts of an interrupted one', async () => {
  const s = await setup();
  const old = path.join(s.dataDir, 'parts', 'interrupted', 'human', '000000.part');
  fs.mkdirSync(path.dirname(old), { recursive: true });
  fs.writeFileSync(old, 'only copy');
  const mine = path.join(s.dataDir, 'parts', 'mine', 'human');
  await s.api('mkdir', { path: mine });
  await fetch(s.file(`${mine}/000000.part`), { method: 'PUT', body: 'x' });
  await s.api('removeParts', { path: mine });
  is(await s.end({ saved: true }), null);
  is(fs.readFileSync(old, 'utf8'), 'only copy');
  is(fs.readdirSync(path.join(s.dataDir, 'parts')), ['interrupted']);
  s.clean();
});

test('the page writes only recordings and reads only notes', async () => {
  const s = await setup();
  fs.writeFileSync(path.join(s.home, 'secret.txt'), 'x');
  fs.mkdirSync(path.join(s.home, '.ssh'));
  fs.writeFileSync(path.join(s.home, '.ssh', 'key.txt'), 'x');
  fs.symlinkSync('/etc', path.join(s.dataDir, 'kb', 'etc'));
  fs.writeFileSync(path.join(s.home, 'page.js'), 'x');
  const put = async (name) => (await fetch(s.file(name), { method: 'PUT', body: 'x' })).status;
  is(await put(path.join(s.home, 'a.txt')), 403);
  is(await put(`${s.dataDir}/sessions/../../a.txt`), 403);
  is(await put(`${s.dataDir}/sessions`), 403);
  is(await put('relative.txt'), 400);
  is(await s.api('removeParts', { path: `${s.dataDir}/kb` }), 403);
  const get = async (name) => (await fetch(s.file(name))).status;
  is(await get(`${s.dataDir}/kb/notes.md`), 200);
  for (const name of ['/etc/hosts', '.ssh/key.txt', 'page.js', 'interviews/kb/etc/hosts'])
    is(await get(path.resolve(s.home, name)), 403, name);
  is(await s.api('readDir', { path: `${s.dataDir}/kb` }), [
    { name: 'etc', type: 'other' },
    { name: 'notes.md', type: 'file' },
  ]);
  is(await s.api('readDir', { path: '/etc' }), 403);
  await s.end();
  s.clean();
});

test('the page reaches only the xAI calls it needs, and uploads only notes', async () => {
  const s = await setup();
  const xai = async (request) =>
    (await fetch(`${s.base}xai`, { method: 'POST', body: JSON.stringify(request) })).status;
  is(await xai({ method: 'POST', path: '/realtime/client_secrets', body: {} }), 200);
  is(await xai({ method: 'DELETE', path: '/collections/c1' }), 403);
  is(await xai({ method: 'GET', path: '/api-key' }), 403);
  is(await xai({ method: 'GET', path: '/collections/../api-key' }), 403);
  is(await xai({ method: 'POST', path: '/files', file: '/etc/hosts' }), 403);
  is(await xai({ method: 'POST', path: '/files', file: `${s.dataDir}/kb/notes.md` }), 200);
  is(s.asked.length, 2);
  is([s.asked[1].upload.name, s.asked[1].upload.bytes.toString()], ['notes.md', 'about SLICC']);
  await s.end();
  s.clean();
});

test('a saved interview ends the wait with its facts', async () => {
  const s = await setup();
  await s.api('finished', {
    action: 'recording-complete',
    data: { sessionDir: '/x', userTurns: 3 },
  });
  is(await s.server.outcome, { saved: true, sessionDir: '/x', userTurns: 3 });
  await s.server.close();
  s.clean();
});

test('changed settings reach an open page', async () => {
  const s = await setup();
  const stream = await fetch(`${s.base}events`);
  ok(s.server.reached());
  const reader = stream.body.getReader();
  let text = '';
  const heard = (async () => {
    while (!text.includes('reloadconfig'))
      text += new TextDecoder().decode((await reader.read()).value);
  })();
  await new Promise((resolve) => setTimeout(resolve, 1200));
  fs.writeFileSync(s.configFile, '{"brief":"new"}');
  await heard;
  ok(text.includes('data: {"type":"reloadconfig"}'));
  await reader.cancel();
  await s.end();
  s.clean();
});
