import test, { is, ok } from 'tst';
import { CHATS, shell, signal, signalApp } from './fixtures.js';
import { nodeFs } from './node-fs.js';

const STATE = '/home/tester/.state/signal';
const HOOK = '/home/tester/.slicc/webhooks/signal-watch.json';
const JOB = '# name: signal-watch-poll\n*/2 * * * * signal watch-poll\n';
const ENV = { XDG_STATE_HOME: '/home/tester/.state' };

const watchFiles = (vfs, dir = STATE) =>
  Object.keys(vfs.files)
    .filter((p) => p.startsWith(`${dir}/`))
    .sort();

const stateOf = (vfs, slug) =>
  JSON.parse(vfs.text(watchFiles(vfs).find((p) => p.includes(`/watch-${slug}-`))));

async function watched(name = 'Book Club', extra = []) {
  const vfs = nodeFs();
  const sh = shell();
  const r = await signal(['watch', name, ...extra], { vfs, sh, env: ENV });
  return { r, vfs, sh };
}

test('watch keeps its state in $XDG_STATE_HOME/signal, private to the user', async () => {
  const { r, vfs } = await watched();
  is(r.exitCode, 0, r.stderr);
  const files = watchFiles(vfs);
  is(files.length, 1);
  ok(/^\/home\/tester\/\.state\/signal\/watch-book-club-[a-z0-9]+\.json$/.test(files[0]));
  is(vfs.modes[STATE], 0o700);
  is(vfs.modes[files[0]], 0o600);
  const state = JSON.parse(vfs.text(files[0]));
  is(state.chat, 'Book Club');
  is(state.convId, 'conv-book');
  is(state.everyMinutes, 2);
  is(state.fires, 0);
  is(state.lastFingerprint, '0\u00a6see you thursday');
  is(
    Object.keys(state).filter((k) => /scoop|webhook/i.test(k)),
    []
  );
});

test('watch falls back to ~/.local/state/signal without XDG_STATE_HOME', async () => {
  const vfs = nodeFs();
  const r = await signal(['watch', 'Book Club'], { vfs });
  is(r.exitCode, 0, r.stderr);
  is(watchFiles(vfs, '/home/tester/.local/state/signal').length, 1);
  is(vfs.modes['/home/tester/.local/state/signal'], 0o700);
});

test('watch writes the cone webhook and installs one named crontab job', async () => {
  const { r, vfs, sh } = await watched();
  is(r.exitCode, 0, r.stderr);
  const hook = JSON.parse(vfs.text(HOOK));
  is(Object.keys(hook), ['target', 'message']);
  is(hook.target, 'cone');
  ok(hook.message.length > 0);
  is(sh.installs, [JOB]);
  is(
    sh.calls.filter((c) => c[0] === 'sh'),
    []
  );
  ok(r.stdout.includes('-> cone (webhook "signal-watch")'));
  ok(r.stdout.includes(`Webhook:  ${HOOK}`));
});

test('watch keeps the rest of the crontab and leaves an existing webhook alone', async () => {
  const vfs = nodeFs({ [HOOK]: '{"target":"cone","message":"mine"}\n' });
  const sh = shell({ crontab: 'MAILTO=""\n# name: backup\n@daily backup run\n' });
  const r = await signal(['watch', 'Book Club'], { vfs, sh, env: ENV });
  is(r.exitCode, 0, r.stderr);
  is(sh.installs, [`MAILTO=""\n# name: backup\n@daily backup run\n${JOB}`]);
  is(vfs.text(HOOK), '{"target":"cone","message":"mine"}\n');
});

test('a faster second watch reschedules the one job instead of adding another', async () => {
  const { vfs, sh } = await watched();
  const r = await signal(['watch', 'Weekend Hikers', '--every=1'], { vfs, sh, env: ENV });
  is(r.exitCode, 0, r.stderr);
  is(sh.box.table, '# name: signal-watch-poll\n*/1 * * * * signal watch-poll\n');
  is(watchFiles(vfs).length, 2);
});

test('watch refuses --scoop, which seven has no use for, before writing anything', async () => {
  const { r, vfs, sh } = await watched('Book Club', ['--scoop=inbox']);
  is(r.exitCode, 1);
  ok(r.stderr.startsWith('signal: --scoop is gone'));
  is(Object.keys(vfs.files), []);
  is(sh.calls, []);
});

test('watching a chat twice needs --force', async () => {
  const { vfs, sh } = await watched();
  const again = await signal(['watch', 'Book Club'], { vfs, sh, env: ENV });
  is(again.exitCode, 1);
  ok(again.stderr.startsWith('Already watching "Book Club".'));
  const forced = await signal(['watch', 'Book Club', '--force'], { vfs, sh, env: ENV });
  is(forced.exitCode, 0, forced.stderr);
});

async function seeded(state) {
  const vfs = nodeFs({
    [`${STATE}/watch-book-club-x1.json`]: JSON.stringify({
      watchId: 'book-club-x1',
      chat: 'Book Club',
      chatTitle: 'Book Club',
      convId: 'conv-book',
      everyMinutes: 2,
      lastFingerprint: '0\u00a6see you thursday',
      lastPollAt: '2020-01-01T00:00:00.000Z',
      fires: 0,
      generation: 'gen-1',
      ...state,
    }),
  });
  return vfs;
}

const changed = () =>
  signalApp({
    chats: [{ ...CHATS[0], unread: 2, preview: 'chapter 3 is wild' }, CHATS[1]],
  });

test('watch-poll hands a change to the cone as a webhook lick with metadata only', async () => {
  const vfs = await seeded();
  const sh = shell();
  const r = await signal(['watch-poll', '--json'], { vfs, sh, app: changed(), env: ENV });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), { ok: true, watches: 1, fired: ['book-club-x1'], skipped: [] });
  const sends = sh.calls.filter((c) => c[0] === 'agent');
  is(sends.length, 1);
  is(sends[0].slice(0, 6), ['agent', 'send', 'cone', '--lick=webhook', '--source', 'signal-watch']);
  is(sends[0].length, 7);
  const event = JSON.parse(sends[0][6]);
  is(Object.keys(event), ['eventId', 'name', 'data']);
  ok(/^signal-book-club-x1-gen-1-1-[a-z0-9]+$/.test(event.eventId));
  is(event.name, 'signal.activity');
  is(event.data.watchId, 'book-club-x1');
  is(event.data.chat, 'Book Club');
  is(event.data.convId, 'conv-book');
  is(event.data.unread, 2);
  is(event.data.hint, 'New activity in Signal chat "Book Club". Run: signal read "conv-book"');
  ok(!sends[0][6].includes('chapter 3'));
  const state = JSON.parse(vfs.text(`${STATE}/watch-book-club-x1.json`));
  is(state.fires, 1);
  is(state.lastFingerprint, '2\u00a6chapter 3 is wild');
  is(vfs.modes[`${STATE}/watch-book-club-x1.json`], 0o600);
  is(
    sh.calls.filter((c) => c[0] === 'sh'),
    []
  );
});

test('a failed agent send is kept for the next poll, which repeats the same event id', async () => {
  const vfs = await seeded();
  const failing = shell({ agentExit: 1 });
  const first = await signal(['watch-poll', '--json'], {
    vfs,
    sh: failing,
    app: changed(),
    env: ENV,
  });
  is(first.exitCode, 0, first.stderr);
  is(JSON.parse(first.stdout).fired, []);
  const state = JSON.parse(vfs.text(`${STATE}/watch-book-club-x1.json`));
  is(state.fires, 0);
  is(state.lastFingerprint, '0\u00a6see you thursday');
  ok(state.lastError.startsWith('agent send exit 1: there is no webhook signal-watch'));

  vfs.files[`${STATE}/watch-book-club-x1.json`] = new TextEncoder().encode(
    JSON.stringify({ ...state, lastPollAt: '2020-01-01T00:00:00.000Z' })
  );
  const working = shell();
  const second = await signal(['watch-poll', '--json'], {
    vfs,
    sh: working,
    app: changed(),
    env: ENV,
  });
  is(JSON.parse(second.stdout).fired, ['book-club-x1']);
  const idOf = (sh) => JSON.parse(sh.calls.find((c) => c[0] === 'agent')[6]).eventId;
  is(idOf(working), idOf(failing));
});

test('a watch recreated with --force sends a new event id for the same change', async () => {
  const vfs = nodeFs();
  const eventIds = [];
  for (let round = 0; round < 2; round++) {
    const sh = shell();
    const setup = await signal(['watch', 'Book Club', '--force'], { vfs, sh, env: ENV });
    is(setup.exitCode, 0, setup.stderr);
    const file = watchFiles(vfs)[0];
    const state = JSON.parse(vfs.text(file));
    ok(typeof state.generation === 'string' && state.generation.length > 0);
    vfs.files[file] = new TextEncoder().encode(
      JSON.stringify({ ...state, lastPollAt: '2020-01-01T00:00:00.000Z' })
    );
    const poll = await signal(['watch-poll', '--json'], { vfs, sh, app: changed(), env: ENV });
    is(JSON.parse(poll.stdout).fired.length, 1);
    eventIds.push(JSON.parse(sh.calls.find((c) => c[0] === 'agent')[6]).eventId);
  }
  ok(eventIds[0] !== eventIds[1], 'the recreated watch reused an event id');
});

test('watch-poll sends nothing when the row is unchanged or not yet due', async () => {
  const vfs = await seeded();
  const sh = shell();
  const same = await signal(['watch-poll', '--json'], { vfs, sh, env: ENV });
  is(JSON.parse(same.stdout), { ok: true, watches: 1, fired: [], skipped: [] });
  const early = await signal(['watch-poll', '--json'], { vfs, sh, app: changed(), env: ENV });
  is(JSON.parse(early.stdout), { ok: true, watches: 1, fired: [], skipped: ['book-club-x1'] });
  is(
    sh.calls.filter((c) => c[0] === 'agent'),
    []
  );
});

test('unwatch all removes the state, the crontab job and the webhook this skill wrote', async () => {
  const { vfs, sh } = await watched();
  sh.box.table = `# name: backup\n@daily backup run\n${sh.box.table}`;
  const r = await signal(['unwatch', 'all'], { vfs, sh, env: ENV });
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.startsWith('Stopped watching "Book Club"'));
  is(watchFiles(vfs), []);
  is(sh.box.table, '# name: backup\n@daily backup run\n');
  is(vfs.text(HOOK), undefined);
});

test('unwatch keeps a webhook file the user changed', async () => {
  const { vfs, sh } = await watched();
  vfs.files[HOOK] = new TextEncoder().encode('{"target":"cone","message":"mine"}\n');
  await signal(['unwatch', 'all'], { vfs, sh, env: ENV });
  is(vfs.text(HOOK), '{"target":"cone","message":"mine"}\n');
});

test('unwatch of one watch relaxes the job to the remaining cadence', async () => {
  const { vfs, sh } = await watched();
  await signal(['watch', 'Weekend Hikers', '--every=1'], { vfs, sh, env: ENV });
  const hikers = stateOf(vfs, 'weekend-hikers').watchId;
  const r = await signal(['unwatch', hikers], { vfs, sh, env: ENV });
  is(r.exitCode, 0, r.stderr);
  is(sh.box.table, JOB);
  ok(vfs.text(HOOK) !== undefined);
});

test('unwatch takes only a watch id, never a path', async () => {
  const sneaky = `${STATE}/watch-../x.json`;
  const vfs = nodeFs({ [sneaky]: '{"chat":"not a watch"}' });
  const r = await signal(['unwatch', '../x'], { vfs, env: ENV });
  is(r.exitCode, 0, r.stderr);
  is(r.stdout, 'No matching watch (see: signal watches)\n');
  ok(vfs.text(sneaky) !== undefined);
});

test('watch makes an existing state directory private again', async () => {
  const vfs = nodeFs({ [`${STATE}/notes.txt`]: 'x' });
  vfs.modes[STATE] = 0o755;
  const r = await signal(['watch', 'Book Club'], { vfs, env: ENV });
  is(r.exitCode, 0, r.stderr);
  is(vfs.modes[STATE], 0o700);
});

test('watches lists the stored watches without a scoop column', async () => {
  const vfs = await seeded();
  const r = await signal(['watches'], { vfs, env: ENV });
  is(r.exitCode, 0, r.stderr);
  const [header, row] = r.stdout.split('\n');
  is(header.trim().split(/\s{2,}/), ['ID', 'CHAT', 'EVERY', 'FIRES', 'LAST POLL']);
  ok(row.startsWith('book-club-x1'));
});

test('reinject re-installs the job and the webhook for stored watches', async () => {
  const vfs = await seeded();
  const sh = shell();
  const r = await signal(['reinject'], { vfs, sh, env: ENV });
  is(r.exitCode, 0, r.stderr);
  is(sh.installs, [JOB]);
  is(JSON.parse(vfs.text(HOOK)).target, 'cone');
  ok(r.stdout.startsWith('crontab job installed to every 2 min for 1 watch(es)'));
});
