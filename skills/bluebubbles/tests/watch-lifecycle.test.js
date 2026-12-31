import fs from 'node:fs';
import test, { is, ok } from 'tst';
import {
  bluebubbles,
  DIR,
  event,
  GATEWAY,
  HOME,
  httpError,
  JOB,
  json,
  lickFile,
  PASSWORD,
  stateFile,
  world,
} from './watch-world.js';

const STATE = stateFile('all-chats');
const CHAT = 'any;-;+4915112345';
const CHAT_ID = 'chat-any_-_+4915112345';
const SIX = {
  watchId: 'all-imsg-inbox',
  scoop: 'imsg-inbox',
  chatGuid: null,
  events: ['new-message'],
  sliccWebhookId: 'slicc-OLD',
  sliccWebhookUrl: 'https://slicc.example/hook/OLD',
  bbWebhookId: 41,
  createdAt: '2026-01-01T00:00:00.000Z',
};
const HOOK = /^bluebubbles-[0-9a-f]{12}$/;

const calls = (w, prefix) => w.log.filter((line) => line.startsWith(prefix));
const said = (r) => `${r.stdout}\n${r.stderr}\n${JSON.stringify(r.json)}`;

async function watching(seed, ...argvs) {
  const w = world(seed);
  for (const args of argvs.length ? argvs : [[]]) {
    const r = await bluebubbles(w, ['watch', ...args]);
    is(r.exitCode, 0, r.stderr);
  }
  return w;
}

test('watch registers a gateway hook with BlueBubbles and stores the pair privately', async () => {
  const w = world();
  const r = await bluebubbles(w, ['watch', '--events=new-message,updated-message']);
  is(r.exitCode, 0, r.stderr);
  const [[hook, { url, topic, signed }]] = w.hooks;
  ok(HOOK.test(hook), hook);
  is([topic, signed], ['bluebubbles', false]);
  ok(
    w.log.indexOf('slicc ntfy setup') <
      w.log.indexOf(`slicc ntfy hook add ${hook} --topic bluebubbles`)
  );
  is([...w.bb.values()], [{ id: 77, url, events: ['new-message', 'updated-message'] }]);
  const { createdAt, ...state } = json(w, STATE);
  ok(createdAt);
  is(state, {
    watchId: 'all-chats',
    name: 'bluebubbles',
    target: 'cone',
    chatGuid: null,
    events: ['new-message', 'updated-message'],
    sliccWebhookId: hook,
    bbWebhookId: 77,
  });
  is([w.vfs.modes[DIR], w.vfs.modes[STATE]], [0o700, 0o600]);
  ok(r.stdout.includes(hook) && r.stdout.includes('77'), r.stdout);
  ok(!`${said(r)}${w.vfs.text(STATE)}`.includes(url), 'the hook URL is a secret');
  ok(r.stderr.includes('slicc: ntfy already uses'), 'setup may print a policy root has to add');
});

test('watch makes an existing watch folder private again', async () => {
  const w = world({ files: { [`${DIR}/subscriber.log`]: '' } });
  is(w.vfs.modes[DIR], 0o755);
  is((await bluebubbles(w, ['watch'])).exitCode, 0);
  is(w.vfs.modes[DIR], 0o700);
});

test('watch wires the cone webhook, one subscriber without the password, and its @reboot job', async () => {
  const w = world({ crontab: '# name: backup\n@daily backup run\n' });
  const r = await bluebubbles(w, ['watch', '--json']);
  is(r.exitCode, 0, r.stderr);
  const lick = json(w, lickFile('bluebubbles'));
  is(Object.keys(lick), ['target', 'message']);
  is(lick.target, 'cone');
  is(w.crontab, `# name: backup\n@daily backup run\n${JOB}`);
  is(w.started, [
    {
      script:
        'unset BLUEBUBBLES_PASSWORD BLUEBUBBLES_FNOX_TRIED; ntfy sub bluebubbles \'bluebubbles watch-event\' </dev/null >>"$1" 2>&1 & echo $!',
      log: `${DIR}/subscriber.log`,
    },
  ]);
  is(r.json.subscriber, { state: 'started', pid: '700' });
  const pattern = new RegExp(w.pgrepPattern);
  ok(pattern.test('ntfy sub bluebubbles bluebubbles watch-event'));
  ok(pattern.test('/usr/bin/ntfy sub bluebubbles bluebubbles watch-event'));
  ok(!pattern.test("bash -c ntfy sub bluebubbles 'bluebubbles watch-event'"));
  ok(!pattern.test('ntfy sub --from-config'));

  const again = await bluebubbles(w, ['watch', `--chat=${CHAT}`, '--json']);
  is(again.json.subscriber, { state: 'running', pid: '700' });
  is(w.started.length, 1);
  is(calls(w, 'crontab -').filter((line) => line === 'crontab -').length, 1);
});

test('a custom watch folder reaches the subscriber, after a reload too', async () => {
  const w = world();
  const env = { BLUEBUBBLES_WATCH_DIR: "/srv/it's" };
  is((await bluebubbles(w, ['watch'], env)).exitCode, 0);
  const line =
    "BLUEBUBBLES_WATCH_DIR='/srv/it'\\''s' ntfy sub bluebubbles 'bluebubbles watch-event'";
  ok(w.started[0].script.includes(line), w.started[0].script);
  is(w.crontab, `# name: bluebubbles-watch\n@reboot ${line}\n`);
});

test('--scoop is refused before anything changes', async () => {
  const w = world();
  const r = await bluebubbles(w, ['watch', '--scoop=imsg-inbox']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('always go to the cone'), r.stderr);
  is(w.log, []);
});

test('--name names the lick source, and a name SLICC would refuse is refused first', async () => {
  const w = await watching({}, ['--name=imsg']);
  is(json(w, STATE).name, 'imsg');
  ok(json(w, lickFile('imsg')));
  is(json(w, lickFile('bluebubbles')), undefined);
  const refused = world();
  const r = await bluebubbles(refused, ['watch', '--name=My Inbox']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('invalid --name'), r.stderr);
  is(refused.log, []);
});

test('without ntfy or slicc, watch stops before it registers anything', async () => {
  const w = world({ fails: { ntfy: true } });
  const r = await bluebubbles(w, ['watch']);
  is(r.exitCode, 1);
  ok(r.stderr.includes("ntfy isn't installed"), r.stderr);
  is([w.hooks.size, w.bb.size], [0, 0]);

  const none = world({ fails: { slicc: { stdout: '', stderr: 'not found', exitCode: 127 } } });
  const s = await bluebubbles(none, ['watch']);
  is(s.exitCode, 1);
  ok(s.stderr.includes('there is no slicc command here'), s.stderr);
  is(none.bb.size, 0);
});

test('a second watch on the same chats is refused, and changes nothing', async () => {
  const w = await watching({});
  const before = w.log.length;
  const r = await bluebubbles(w, ['watch']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('already watching all-chats. Use --force to replace.'), r.stderr);
  is(w.log.length, before);
});

for (const [why, fail, message] of [
  ['is unreachable', () => new Error('fetch failed'), 'Could not reach BlueBubbles'],
  [
    'answers with a redirect',
    () => Object.assign(new TypeError('fetch failed'), { cause: new Error('unexpected redirect') }),
    'no other host got the password',
  ],
  ['refuses the password', () => httpError(401, 'Unauthorized'), 'Auth failed (401)'],
  [
    'answers 500',
    (_method, _path, body) => httpError(500, `cannot reach ${body.url}`),
    'cannot reach ***',
  ],
]) {
  test(`when the server ${why}, the new gateway hook is deleted again`, async () => {
    const w = world({ bbFails: fail });
    const r = await bluebubbles(w, ['watch']);
    is(r.exitCode, 1);
    ok(r.stderr.includes('BlueBubbles webhook register failed'), r.stderr);
    ok(r.stderr.includes(message), r.stderr);
    is(calls(w, 'slicc ntfy hook add').length, 1);
    is([...w.hooks.keys()], []);
    is([json(w, STATE), w.started, w.crontab], [undefined, [], null]);
    ok(!said(r).includes(`${GATEWAY}/hook/`), 'the hook URL is a secret');
  });
}

test('a vault password is fetched before the hook is made, so a re-run makes only one', async () => {
  const w = world({ files: { '/etc/bluebubbles/config.json': '{"url":"https://bb.example"}' } });
  const r = await bluebubbles(w, ['watch'], {
    BLUEBUBBLES_PASSWORD: `fnox_proxy_${'a'.repeat(24)}`,
  });
  is(r.stdout, 'from the child\n');
  is(calls(w, 'env -u BLUEBUBBLES_PASSWORD').length, 1);
  is(calls(w, 'slicc'), []);
});

test('--force retires the old pair only after the replacement is persisted', async () => {
  const w = await watching({});
  const old = json(w, STATE);
  w.log.length = 0;
  const r = await bluebubbles(w, ['watch', '--force', '--events=updated-message', '--json']);
  is(r.exitCode, 0, r.stderr);
  const state = json(w, STATE);
  ok(state.sliccWebhookId !== old.sliccWebhookId, 'a known URL would keep the old events');
  is(
    w.log.filter((line) => /^persist|hook rm|^DELETE/.test(line)),
    [
      'persist all-chats.json',
      `slicc ntfy hook rm ${old.sliccWebhookId}`,
      'DELETE /api/v1/webhook/77',
    ]
  );
  is([...w.hooks.keys()], [state.sliccWebhookId]);
  is(
    [...w.bb.values()].map(({ id, events }) => [id, events]),
    [[78, ['updated-message']]]
  );
  is(r.json.replaced, { sliccWebhookId: old.sliccWebhookId, bbWebhookId: 77 });
  is(w.started.length, 1);
});

test('--force keeps the old watch when the replacement cannot be registered', async () => {
  const w = await watching({});
  const old = json(w, STATE);
  w.bbFails = (method) => method === 'POST' && httpError(500, 'helper disconnected');
  is((await bluebubbles(w, ['watch', '--force'])).exitCode, 1);
  is(json(w, STATE), old);
  is([...w.hooks.keys()], [old.sliccWebhookId]);
  is([...w.bb.keys()], [77]);
  delete w.bbFails;
  w.fails.slicc = { stdout: '', stderr: "the local tray isn't connected", exitCode: 1 };
  const r = await bluebubbles(w, ['watch', '--force']);
  is(r.exitCode, 1);
  ok(
    r.stderr.includes("SLICC webhook create failed: slicc ntfy setup failed: the local tray isn't")
  );
  is(json(w, STATE), old);
  is([...w.bb.keys()], [77]);
});

test('--force with another --name removes the old webhook file once nothing uses it', async () => {
  const w = await watching({}, [], [`--chat=${CHAT}`], ['--force', '--name=imsg']);
  ok(json(w, lickFile('imsg')) && json(w, lickFile('bluebubbles')));
  is((await bluebubbles(w, ['watch', `--chat=${CHAT}`, '--force', '--name=imsg'])).exitCode, 0);
  is(json(w, lickFile('bluebubbles')), undefined);
});

test('a failed state write deletes both new webhooks and the new webhook file', async () => {
  const w = world({
    fails: { rename: `EACCES after POST https://bb.example/api/v1/webhook?password=${PASSWORD}` },
  });
  const r = await bluebubbles(w, ['watch']);
  is(r.exitCode, 1);
  ok(/could not write watch state/.test(r.stderr) && /Rolled back/.test(r.stderr), r.stderr);
  ok(r.stderr.includes('77') && /bluebubbles-[0-9a-f]{12}/.test(r.stderr), r.stderr);
  ok(!r.stderr.includes(PASSWORD) && r.stderr.includes('password=***'), r.stderr);
  is([w.hooks.size, w.bb.size, w.started], [0, 0, []]);
  is([json(w, STATE), json(w, lickFile('bluebubbles'))], [undefined, undefined]);
  is(
    Object.keys(w.vfs.files).filter((file) => file.startsWith(DIR)),
    []
  );
});

test('a failed state write leaves the previous watch and its webhook file', async () => {
  const w = await watching({});
  const old = json(w, STATE);
  w.fails.rename = 'ENOSPC: no space left on device';
  const r = await bluebubbles(w, ['watch', '--force']);
  ok(r.stderr.includes(`previous watch is untouched (slicc ${old.sliccWebhookId}, bb 77)`));
  is([json(w, STATE), [...w.hooks.keys()], [...w.bb.keys()]], [old, [old.sliccWebhookId], [77]]);
  ok(json(w, lickFile('bluebubbles')));
});

test('when the rollback fails too, the message has both cleanup commands', async () => {
  const w = world({
    fails: { rename: 'ENOSPC', hookRm: 'the ntfy gateway failed' },
    bbFails: (method) => method === 'DELETE' && httpError(503, 'unavailable'),
  });
  const r = await bluebubbles(w, ['watch']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('Rollback incomplete'), r.stderr);
  ok(r.stderr.includes(`slicc ntfy hook rm ${[...w.hooks.keys()][0]}`), r.stderr);
  ok(r.stderr.includes('DELETE /api/v1/webhook/77'), r.stderr);
});

test('a watch whose subscriber cannot run is stored, says so and exits 1', async () => {
  const w = world({
    fails: { pgrep: { stdout: '', stderr: 'pgrep: not found', exitCode: 127 }, crontab: 'refused' },
  });
  const r = await bluebubbles(w, ['watch', '--json']);
  is(r.exitCode, 1);
  is(r.json.subscriber, null);
  ok(json(w, STATE));
  ok(r.stderr.includes("Keep this running: ntfy sub bluebubbles 'bluebubbles watch-event'"));
  ok(r.stderr.includes("won't come back after a reload: crontab -: refused"), r.stderr);
});

test('a SLICC 6 watch is shown as dead, and --force or unwatch deletes its BlueBubbles webhook', async () => {
  const chat = { ...SIX, watchId: CHAT_ID, chatGuid: CHAT, bbWebhookId: 42 };
  const w = world({
    files: {
      [stateFile(SIX.watchId)]: JSON.stringify(SIX),
      [stateFile(CHAT_ID)]: JSON.stringify(chat),
    },
    bbHooks: [{ id: 41 }, { id: 42 }],
  });
  const list = await bluebubbles(w, ['watches']);
  ok(list.stdout.includes('dead: made on SLICC 6'), list.stdout);
  ok(!said(await bluebubbles(w, ['watches', '--json'])).includes(SIX.sliccWebhookUrl));

  is((await bluebubbles(w, ['watch', `--chat=${CHAT}`, '--force'])).exitCode, 0);
  is([...w.bb.keys()], [41, 77]);
  w.fails.slicc = { stdout: '', stderr: 'not found', exitCode: 127 };
  const r = await bluebubbles(w, ['unwatch', SIX.watchId, '--json']);
  is([r.exitCode, r.json], [0, { removed: [SIX.watchId] }]);
  is([...w.bb.keys()], [77]);
  is(
    w.log.filter((line) => line.includes('slicc-OLD')),
    []
  );
  is(w.subscribers, ['700'], 'the chat watch still needs the subscriber');
});

test('unwatch keeps what other watches use, and the last one removes everything', async () => {
  const w = await watching({ crontab: '@daily backup run\n' }, [], [`--chat=${CHAT}`]);
  const kept = json(w, stateFile(CHAT_ID)).sliccWebhookId;
  const one = await bluebubbles(w, ['unwatch', 'all-chats', '--json']);
  is([one.exitCode, one.json], [0, { removed: ['all-chats'] }]);
  is([[...w.hooks.keys()], [...w.bb.keys()]], [[kept], [78]]);
  ok(json(w, lickFile('bluebubbles')));
  is([w.subscribers, w.crontab], [['700'], `@daily backup run\n${JOB}`]);

  const last = await bluebubbles(w, ['unwatch', CHAT]);
  is(last.exitCode, 1, 'an id is needed, not a bare guid');
  is((await bluebubbles(w, ['unwatch', `chat-${CHAT}`])).exitCode, 0);
  is([w.hooks.size, w.bb.size, w.subscribers], [0, 0, []]);
  is(w.crontab, '@daily backup run\n');
  is([json(w, stateFile(CHAT_ID)), json(w, lickFile('bluebubbles'))], [undefined, undefined]);
});

test('unwatch waits the seconds ntfy takes to exit, so the next watch starts a new one', async () => {
  const w = await watching({});
  is((await bluebubbles(w, ['unwatch', 'all'])).exitCode, 0);
  is(w.slept, 5000);
  const r = await bluebubbles(w, ['watch', '--json']);
  is(r.json.subscriber.state, 'started');
  is(w.started.length, 2);

  w.fails.kill = true;
  const stuck = await bluebubbles(w, ['unwatch', 'all']);
  is(stuck.exitCode, 1);
  ok(stuck.stderr.includes('ntfy sub (pid 700) still runs'), stuck.stderr);
});

test('unwatch keeps a webhook file the user edited', async () => {
  const w = await watching({});
  const edited = { target: 'cone', message: 'mine', triage: 'only from Ada' };
  w.vfs.files[lickFile('bluebubbles')] = new TextEncoder().encode(JSON.stringify(edited));
  is((await bluebubbles(w, ['unwatch', 'all'])).exitCode, 0);
  is(json(w, lickFile('bluebubbles')), edited);
});

test('unwatch deletes the gateway hook first, keeps the state on a failure and can run again', async () => {
  const w = await watching({});
  w.bbFails = () => new Error('fetch failed');
  const r = await bluebubbles(w, ['unwatch', 'all', '--json']);
  is([r.exitCode, r.json], [1, { removed: [] }]);
  ok(r.stderr.includes('DELETE /api/v1/webhook/77') && r.stderr.includes(STATE), r.stderr);
  is(w.hooks.size, 0);
  ok(json(w, STATE));
  w.bbFails = null;
  w.bb.clear();
  is((await bluebubbles(w, ['unwatch', 'all'])).exitCode, 0, 'a webhook that is gone is fine');
  is([json(w, STATE), w.subscribers, w.crontab], [undefined, [], '']);
});

test('unwatch without a password still cuts off the gateway hook', async () => {
  const w = await watching({});
  delete w.vfs.files[`${HOME}/.bb-password`];
  const r = await bluebubbles(w, ['unwatch', 'all']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('No BlueBubbles password found'), r.stderr);
  is(w.hooks.size, 0);
  ok(json(w, STATE));
});

test('unwatch keeps the state of a gateway hook that could not be deleted', async () => {
  const w = await watching({});
  w.fails.hookList = 'the ntfy gateway is busy';
  const r = await bluebubbles(w, ['unwatch', 'all']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('slicc ntfy hook rm bluebubbles-'), r.stderr);
  is([w.hooks.size, w.subscribers], [1, ['700']]);
  ok(json(w, STATE));
});

test('watches shows the pair and whether its subscriber runs', async () => {
  const w = await watching({});
  const { sliccWebhookId } = json(w, STATE);
  const up = await bluebubbles(w, ['watches']);
  ok(up.stdout.includes('all-chats  →  cone (webhook bluebubbles)'), up.stdout);
  ok(up.stdout.includes(`bb: 77  slicc: ${sliccWebhookId}`), up.stdout);
  ok(up.stdout.includes('running (pid 700)'), up.stdout);
  w.subscribers = [];
  const down = await bluebubbles(w, ['watches']);
  ok(down.stdout.includes("ntfy sub isn't running"), down.stdout);
  is((await bluebubbles(w, ['watches', '--json'])).json, [json(w, STATE)]);
});

async function chatWatch(seed) {
  const w = await watching(seed, [`--chat=${CHAT}`, '--name=ada']);
  return { w, hook: json(w, stateFile(CHAT_ID)).sliccWebhookId };
}
const message = (guid) => ({ type: 'new-message', data: { text: 'hi', chats: [{ guid }] } });

test('watch-event sends an event of the watched chat to the cone, as data and unchanged', async () => {
  const { w, hook } = await chatWatch({});
  delete w.vfs.files[`${HOME}/.bb-password`];
  const raw = event(hook, message(CHAT));
  const r = await bluebubbles(w, ['watch-event'], { NTFY_RAW: raw });
  is([r.exitCode, r.stderr], [0, '']);
  is(w.sent, [
    { argv: ['agent', 'send', 'cone', '--lick=webhook', '--source', 'ada', '-'], stdin: raw },
  ]);
  const other = { NTFY_RAW: event(hook, message('any;-;+15551234')) };
  is((await bluebubbles(w, ['watch-event'], other)).exitCode, 0);
  is(w.sent.length, 1);
});

test('watch-event passes on every chat for a watch without --chat', async () => {
  const w = await watching({});
  const raw = event(json(w, STATE).sliccWebhookId, message('any;+;group'));
  is((await bluebubbles(w, ['watch-event'], { NTFY_RAW: raw })).exitCode, 0);
  is(
    w.sent.map(({ stdin }) => stdin),
    [raw]
  );
});

test('watch-event drops what did not come through the hook of a stored watch', async () => {
  const { w, hook } = await chatWatch({ files: { [`${DIR}/broken.json`]: '{}' } });
  for (const raw of [
    event(undefined, message(CHAT)),
    event('bluebubbles-000000000000', message(CHAT)),
    event(hook, message(CHAT), { topic: 'github' }),
    event(hook, message(CHAT), { event: 'open' }),
    'not json',
    'null',
  ]) {
    const r = await bluebubbles(w, ['watch-event'], { NTFY_RAW: raw });
    is(r.exitCode, 0, raw);
    ok(r.stderr.includes('dropped a message'), raw);
    ok(!r.stderr.includes('hi'), 'the log holds no message text');
  }
  is(w.sent, []);
});

test('watch-event reads a large body from the gateway only', async () => {
  const url = `${GATEWAY}/file/abc.json`;
  const elsewhere = 'https://evil.example/file/abc.json';
  const { w, hook } = await chatWatch({
    attachments: {
      [url]: JSON.stringify(message(CHAT)),
      [elsewhere]: JSON.stringify(message(CHAT)),
    },
  });
  const attached = (at) => ({
    NTFY_RAW: event(hook, null, { message: 'You received a file', attachment: { url: at } }),
  });
  is((await bluebubbles(w, ['watch-event'], attached(url))).exitCode, 0);
  is(w.sent.length, 1);
  for (const at of [elsewhere, `${GATEWAY}/bluebubbles/json`, `${GATEWAY}/file/gone`]) {
    const r = await bluebubbles(w, ['watch-event'], attached(at));
    ok(r.stderr.includes('could not be read from the gateway'), at);
  }
  is(w.sent.length, 1);
  is(w.fetched, [url, `${GATEWAY}/file/gone`]);
});

test('watch-event fails when agent send fails, or when it is run by hand', async () => {
  const { w, hook } = await chatWatch({});
  w.fails.agent = { stdout: '', stderr: 'agent: no such webhook', exitCode: 4 };
  const r = await bluebubbles(w, ['watch-event'], { NTFY_RAW: event(hook, message(CHAT)) });
  is(r.exitCode, 4);
  ok(r.stderr.includes('agent: no such webhook'), r.stderr);
  const bare = await bluebubbles(w, ['watch-event']);
  is(bare.exitCode, 1);
  ok(bare.stderr.includes('$NTFY_RAW'), bare.stderr);
});

test('the docs teach the flags watch has, and no SLICC 6 command', async () => {
  const { stdout } = await bluebubbles(world(), ['--help']);
  for (const doc of ['SKILL.md', 'references/commands.md', 'references/endpoints.md']) {
    const text = fs.readFileSync(new URL(`../${doc}`, import.meta.url), 'utf8');
    is(text.match(/webhook (create|delete) |watch --scoop|crontask/g), null, doc);
  }
  for (const flag of ['--chat', '--events', '--name', '--force']) ok(stdout.includes(flag), flag);
});
