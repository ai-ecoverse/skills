import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import * as spoolMod from '../scripts/spool.js';
import { engine, TAB, withHome } from './engine.js';
import { MIXED } from './snapshots.js';

const spool = spoolMod.default || spoolMod;
const spoolsIn = () => fs.readdirSync(process.env.TMPDIR);

async function served(work) {
  await withHome(async (home) => {
    const callLog = path.join(home.dir, 'calls.jsonl');
    const server = engine({ snapshot: MIXED, callLog });
    let stopped = false;
    const running = server.serve({}, { stop: () => stopped });
    try {
      await work({ ...home, callLog, server, dir: spool.findServer() });
    } finally {
      stopped = true;
      await running;
    }
    is(spoolsIn(), [], 'the spool goes with the server');
    is(spool.findServer(), null);
  });
}

test('a call goes to the running server, and its tab and refs stay with the caller', async () => {
  await served(async ({ server, state, callLog }) => {
    const caller = engine();
    const seen = await caller.call({ intent: 'list the buttons', tab: TAB });
    ok(seen.stdout.includes('e16 button "Buy"'), seen.stdout);
    is(caller.spawned, [], 'the caller itself drove nothing');
    is(JSON.parse(fs.readFileSync(path.join(state, 'state.json'), 'utf8')).tab, TAB);
    const next = await caller.call({ intent: 'click Buy', ref: 'e16' });
    ok(next.stdout.startsWith('✓ clicked button "Buy" [e16]'), next.stdout);
    is(server.acted(), [['playwright-cli', 'click', `--tab=${TAB}`, 'e16']]);
    const other = await caller.handle({ intent: 'click Buy', ref: 'e16' });
    is([other.exitCode, other.stderr.includes('no tab yet')], [1, true]);
    const log = fs.readFileSync(callLog, 'utf8').trim().split('\n').map(JSON.parse);
    is(
      log.map(({ kind, outcome, tab }) => [kind, outcome, tab]),
      [
        ['RETRIEVE', 'listed', TAB],
        ['ACT', 'acted', TAB],
      ]
    );
  });
});

test('--local works without the server', async () => {
  await served(async ({ server }) => {
    const caller = engine({ snapshot: MIXED });
    const seen = await caller.call({ intent: 'list the buttons', tab: TAB }, { local: true });
    is([seen.exitCode, server.spawned.length], [0, 0]);
    ok(caller.spawned.length > 0);
  });
});

test('the server takes intent fields only, and never follows a link out of its queue', async () => {
  await served(async ({ dir, server }) => {
    const answer = async (payload) => {
      const id = spool.submit(dir, payload);
      for (let i = 0; i < 50; i++) {
        const got = spool.readAnswer(dir, id);
        if (got) return got;
        await new Promise((r) => setTimeout(r, 50));
      }
      return null;
    };
    const bad = await answer({ request: { intent: 'see', argv: ['screenshot'] } });
    is([bad.exitCode, bad.stderr], [1, 'intent: unknown field "argv"']);
    is((await answer({})).stderr, 'intent: a request is a JSON object');
    const secret = path.join(process.env.XDG_CACHE_HOME, 'secret.json');
    fs.writeFileSync(secret, JSON.stringify({ request: { intent: 'open https://x.example' } }));
    fs.symlinkSync(secret, path.join(dir, 'q', 'link.json'));
    fs.mkdirSync(path.join(dir, 'q', 'folder.json'));
    await new Promise((r) => setTimeout(r, 400));
    is(fs.readdirSync(path.join(dir, 'q')), []);
    ok(fs.existsSync(secret));
    is(server.spawned, []);
  });
});

test("the spool lets the owner's group hand in requests and read answers, nobody else", async () => {
  await served(async ({ dir }) => {
    const mode = (name) => (fs.statSync(path.join(dir, name)).mode & 0o7777).toString(8);
    is([mode(''), mode('q'), mode('a'), mode('w')], ['2750', '2730', '2750', '700']);
    is(mode('serve.json'), '640');
    const id = spool.submit(dir, { request: { intent: 'list the buttons', tab: TAB } });
    is((fs.statSync(path.join(dir, 'q', `${id}.json`)).mode & 0o777).toString(8), '640');
  });
});

test('a caller trusts its own server and that of the user whose group it was put in', () => {
  const dir = (uid, gid, mode = 0o2750) => ({ uid, gid, mode, isDirectory: () => true });
  const scoop = { uid: 1005, gid: 1005, groups: [1005, 1000, 100] };
  const groupOf = (uid) => (uid === 1009 ? 100 : uid);
  const trusts = (stat, me = scoop) => spool.trusted(stat, me, groupOf);
  ok(trusts(dir(1005, 1005)), 'its own');
  ok(trusts(dir(1000, 1000)), "its cone's");
  ok(!trusts(dir(1001, 1001)), "another cone's");
  ok(!trusts(dir(1001, 100)), "another cone's, given to a group both are in");
  ok(!trusts(dir(1000, 1000, 0o2757)), 'one that everyone can write');
  ok(!trusts({ ...dir(1005, 1005), isDirectory: () => false }), 'a link');
  ok(!trusts(dir(1009, 100), { uid: 1010, gid: 100, groups: [100] }), 'a shared primary group');
});

test('a server that died is not asked, and the next one clears its spool', async () => {
  await withHome(async () => {
    const dead = spool.openSpool();
    dead.beat({ at: Date.now() - 60_000 });
    is(spool.findServer(), null);
    const next = spool.openSpool();
    next.beat({});
    is(spoolsIn(), [path.basename(next.dir)]);
    is(spool.findServer(), next.dir);
    next.close();
  });
});

test('a server is trusted for longer until System 1 is loaded, which can hold up its heartbeat', async () => {
  await withHome(async () => {
    const loading = spool.openSpool();
    loading.beat({ at: Date.now() - 30_000, trustMs: 60_000 });
    is(spool.findServer(), loading.dir);
    loading.beat({ at: Date.now() - 61_000, trustMs: 60_000 });
    is(spool.findServer(), null);
    loading.close();
  });
  await served(async ({ dir }) => {
    const trust = () => JSON.parse(fs.readFileSync(path.join(dir, 'serve.json'), 'utf8')).trustMs;
    const caller = engine();
    await caller.call({ intent: 'list the buttons', tab: TAB });
    is(trust(), 60_000);
    await caller.call({ intent: 'click Buy', tab: TAB });
    await new Promise((r) => setTimeout(r, 50));
    is(trust(), undefined);
  });
});

test('answers nobody fetched are deleted after a while', async () => {
  await withHome(async () => {
    const queue = spool.openSpool();
    queue.answer('r1.json', { stdout: 'x' });
    queue.prune();
    is(spool.readAnswer(queue.dir, 'r1'), { stdout: 'x' });
    queue.prune(Date.now() + 10 * 60_000);
    is(spool.readAnswer(queue.dir, 'r1'), null);
    queue.close();
  });
});
