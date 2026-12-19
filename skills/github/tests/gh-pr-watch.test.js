import test, { is, ok } from 'tst';
import * as ntfyMod from '../scripts/pr-watch-ntfy.js';
import {
  CLIENT_YML,
  ntfyMessage,
  pull,
  runGh,
  STATE,
  stateFile,
  TOKEN_LINES,
  text,
  webhookFile,
  world,
} from './watch-world.js';

const { FROM_CONFIG, HOOK_NAME, TOPIC } = ntfyMod.default || ntfyMod;
const NAME = 'pr-octo-repo-42';
const OTHER = 'pr-octo-repo-43';
const REPO = ['-R', 'octo/repo'];
const EVENTS = [
  'pull_request',
  'pull_request_review',
  'pull_request_review_comment',
  'issue_comment',
  'check_run',
  'check_suite',
  'status',
];
const JOB = '# name: ntfy\n@reboot ntfy sub --from-config\n';
const entry = (topics) =>
  `subscribe:\n  - topic: https://ntfy.sliccy.ai/${topics}\n    command: gh pr watch-event\n`;

const calls = (w, ...prefix) =>
  w.spawned.filter(({ argv }) => prefix.every((word, i) => argv[i] === word));

async function watched(seed, ...nums) {
  const w = world(seed);
  for (const num of nums.length ? nums : [42]) {
    const r = await runGh(w, ['pr', 'watch', String(num), ...REPO]);
    is(r.exitCode, 0, r.stderr);
  }
  return w;
}

test('pr watch makes a signed gateway hook from a secret on stdin and gives GitHub the same URL and secret', async () => {
  const w = world();
  const r = await runGh(w, ['pr', 'watch', '42', ...REPO]);
  is(r.exitCode, 0, r.stderr);
  const [add] = calls(w, 'slicc', 'ntfy', 'hook', 'add');
  is(add.argv, ['slicc', 'ntfy', 'hook', 'add', NAME, '--secret-file', '-']);
  ok(/^[0-9a-f]{64}$/.test(add.stdin), 'a 32-byte random secret goes to slicc on stdin');
  is(calls(w, 'slicc', 'ntfy', 'setup').length, 1);
  const [post] = w.github.writes;
  is(post.method, 'post');
  is(post.path, '/repos/octo/repo/hooks');
  is(post.body, {
    name: 'web',
    active: true,
    events: EVENTS,
    config: {
      url: w.gateway.get(NAME).url,
      content_type: 'json',
      secret: add.stdin,
      insecure_ssl: '0',
    },
  });
  ok(!`${r.stdout}\n${r.stderr}`.includes(add.stdin), 'the secret is never printed');
  ok(
    !`${r.stdout}\n${r.stderr}`.includes(w.gateway.get(NAME).url),
    'the hook URL is never printed'
  );
  const state = JSON.parse(text(w, stateFile(NAME)));
  is(state.repo, 'octo/repo');
  is(state.number, 42);
  is(state.head, { ref: 'topic-42', repoId: 1234, sha: 'sha42' });
  is(state.githubHookId, 900);
  ok(!text(w, stateFile(NAME)).includes(add.stdin), 'the secret is not kept');
  is(w.vfs.modes[STATE], 0o700);
  is(w.vfs.modes[`${STATE}/watch`], 0o700);
  is(w.vfs.modes[stateFile(NAME)], 0o600);
});

test('pr watch makes an existing state folder private again', async () => {
  const w = world({ files: { [`${STATE}/ntfy.log`]: '' } });
  is(w.vfs.modes[STATE], 0o755);
  const r = await runGh(w, ['pr', 'watch', '42', ...REPO]);
  is(r.exitCode, 0, r.stderr);
  is(w.vfs.modes[STATE], 0o700);
});

test('pr watch writes the cone webhook, subscribes the topic and adds the shared @reboot job', async () => {
  const w = world({ crontab: '# name: backup\n@daily backup run\n' });
  const r = await runGh(w, ['pr', 'watch', '42', ...REPO]);
  is(r.exitCode, 0, r.stderr);
  const hook = JSON.parse(text(w, webhookFile(NAME)));
  is(Object.keys(hook), ['target', 'message']);
  is(hook.target, 'cone');
  ok(hook.message.includes('PR #42 in octo/repo'));
  is(text(w, CLIENT_YML), TOKEN_LINES + entry(NAME));
  is(w.vfs.modes[CLIENT_YML], 0o600);
  is(w.crontabInstalls, [`# name: backup\n@daily backup run\n${JOB}`]);
  is(w.started.length, 1);
  is(w.started[0].log, `${STATE}/ntfy.log`);
  is(w.killed, []);
  ok(r.stdout.includes('started (pid 700'), r.stdout);
});

test('pr watch again changes nothing on GitHub, the gateway, the crontab or the subscriber', async () => {
  const w = await watched({});
  const before = { ...Object.fromEntries(w.gateway), writes: w.github.writes.length };
  const r = await runGh(w, ['pr', 'watch', '42', ...REPO]);
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('Already watching PR #42 in octo/repo'), r.stdout);
  is(calls(w, 'slicc', 'ntfy', 'hook', 'add').length, 1);
  is(calls(w, 'slicc', 'ntfy', 'hook', 'rm').length, 0);
  is(w.github.writes.length, before.writes);
  is(w.gateway.get(NAME).url, before[NAME].url);
  is(w.crontabInstalls.length, 1);
  is(w.started.length, 1);
  is(w.killed, []);
  is(text(w, CLIENT_YML), TOKEN_LINES + entry(NAME));
});

test('a second PR joins the same subscribe entry and restarts only the --from-config subscriber', async () => {
  const w = await watched({ fromConfig: ['55'] }, 42);
  is(w.killed, [['55']]);
  const r = await runGh(w, ['pr', 'watch', '43', ...REPO]);
  is(r.exitCode, 0, r.stderr);
  is(text(w, CLIENT_YML), TOKEN_LINES + entry(`${NAME},${OTHER}`));
  is(w.crontabInstalls, [JOB]);
  is(
    w.started.map((s) => s.pid),
    ['700', '701']
  );
  is(w.killed, [['55'], ['700']]);
  const order = w.spawned
    .map(({ argv }) => argv[2])
    .filter((s) => /^(ntfy sub|kill)/.test(s || ''));
  is(order.slice(-2), ['ntfy sub --from-config </dev/null >>"$1" 2>&1 & echo $!', 'kill "$@"']);
  const pattern = new RegExp(w.pgrepPattern);
  is(w.pgrepPattern, FROM_CONFIG);
  ok(pattern.test('ntfy sub --from-config'));
  ok(pattern.test('/usr/bin/ntfy sub --from-config --since 1m'));
  ok(!pattern.test('ntfy sub teams agent send cone --lick=webhook --source teams "$NTFY_RAW"'));
  ok(!pattern.test('sh -c ntfy sub --from-config'));
  ok(!pattern.test('ntfy sub --from-configs'));
});

test('an @reboot ntfy sub --from-config job under any name is kept and never doubled', async () => {
  const crontab = '# name: subs\n@reboot ntfy sub --from-config\n';
  const w = await watched({ crontab }, 42, 43);
  is(w.crontabInstalls, []);
  is(w.crontab, crontab);
});

test('pr watch and pr checks refuse --scoop before changing anything', async () => {
  for (const args of [
    ['pr', 'watch', '42', '--scoop', 'helper', ...REPO],
    ['pr', 'checks', '42', '--watch', '--scoop', 'helper', ...REPO],
  ]) {
    const w = world();
    const r = await runGh(w, args);
    is(r.exitCode, 1);
    ok(r.stderr.includes('--scoop is gone'), r.stderr);
    ok(r.stderr.includes('webhooks always go to the cone'), r.stderr);
    is(w.spawned, []);
    is(w.github.writes, []);
    is(Object.keys(w.vfs.files), []);
  }
});

test('pr watch stops before any hook when ntfy or slicc is missing', async () => {
  const w = world({ noNtfy: true });
  const r = await runGh(w, ['pr', 'watch', '42', ...REPO]);
  is(r.exitCode, 1);
  ok(r.stderr.includes("ntfy isn't installed"), r.stderr);
  is(calls(w, 'slicc').length, 0);
  is(w.github.writes, []);
  const v = world({ noSlicc: true });
  const s = await runGh(v, ['pr', 'watch', '42', ...REPO]);
  is(s.exitCode, 1);
  ok(s.stderr.includes("watches need SLICC 7's slicc"), s.stderr);
  is(v.github.writes, []);
  is(Object.keys(v.vfs.files), []);
});

test('pr watch rebuilds a gateway hook whose GitHub hook is gone, with a fresh secret', async () => {
  const w = world({
    gatewayHooks: [
      {
        name: NAME,
        topic: NAME,
        url: 'https://ntfy.sliccy.ai/hook/old',
        signed: true,
        created: 1,
      },
    ],
  });
  const r = await runGh(w, ['pr', 'watch', '42', ...REPO]);
  is(r.exitCode, 0, r.stderr);
  is(calls(w, 'slicc', 'ntfy', 'hook', 'rm')[0].argv, ['slicc', 'ntfy', 'hook', 'rm', NAME]);
  const url = w.gateway.get(NAME).url;
  ok(url !== 'https://ntfy.sliccy.ai/hook/old');
  is(w.github.hooks.length, 1);
  is(w.github.hooks[0].config.url, url);
  is(w.github.secrets[900], w.gatewaySecrets.get(NAME));
});

test('pr watch repoints the GitHub hook it made before when the gateway hook was lost', async () => {
  const w = await watched({});
  w.gateway.clear();
  const r = await runGh(w, ['pr', 'watch', '42', ...REPO]);
  is(r.exitCode, 0, r.stderr);
  const last = w.github.writes.at(-1);
  is(last.method, 'patch');
  is(last.path, '/repos/octo/repo/hooks/900');
  is(last.body.config.url, w.gateway.get(NAME).url);
  is(w.github.hooks.length, 1);
  is(w.github.secrets[900], w.gatewaySecrets.get(NAME));
});

test('a failed GitHub registration deletes the new gateway hook and writes nothing', async () => {
  const w = world({ failGithubPost: 'Validation Failed' });
  const r = await runGh(w, ['pr', 'watch', '42', ...REPO]);
  is(r.exitCode, 1);
  ok(r.stderr.includes('Validation Failed'), r.stderr);
  is(w.gateway.size, 0);
  is(w.vfs.text(stateFile(NAME)), undefined);
  is(w.vfs.text(webhookFile(NAME)), undefined);
  is(w.crontabInstalls, []);
  is(w.started, []);
});

test('pr watch refuses a --filter that is not a function before any change', async () => {
  const w = world();
  const r = await runGh(w, ['pr', 'watch', '42', '--filter', '42', ...REPO]);
  is(r.exitCode, 1);
  ok(r.stderr.includes('--filter must be a JavaScript function'), r.stderr);
  is(w.spawned, []);
  is(w.github.writes, []);
});

test('pr watch names a dotted repo with a valid hook name and topic', async () => {
  const w = world();
  const r = await runGh(w, ['pr', 'watch', '42', '-R', 'Octo/My.Repo']);
  is(r.exitCode, 0, r.stderr);
  const [name] = [...w.gateway.keys()];
  ok(HOOK_NAME.test(name) && TOPIC.test(name), name);
  ok(name.startsWith('pr-octo-my-repo-42-'), name);
  ok(text(w, CLIENT_YML).includes(`- topic: https://ntfy.sliccy.ai/${name}\n`));
});

test('pr unwatch removes the GitHub hook, the gateway hook, the webhook file and the topic', async () => {
  const w = await watched({}, 42, 43);
  const r = await runGh(w, ['pr', 'unwatch', '42', ...REPO]);
  is(r.exitCode, 0, r.stderr);
  is(
    w.github.hooks.map((h) => h.config.url),
    [w.gateway.get(OTHER).url]
  );
  ok(!w.gateway.has(NAME));
  is(w.vfs.text(webhookFile(NAME)), undefined);
  is(w.vfs.text(stateFile(NAME)), undefined);
  ok(w.vfs.text(webhookFile(OTHER)) !== undefined);
  is(text(w, CLIENT_YML), TOKEN_LINES + entry(OTHER));
  is(w.crontab, JOB);
  is(w.started.length, 3);
  is(w.killed.at(-1), ['701']);
});

test('pr unwatch of the last watch drops the entry, stops the subscriber and keeps @reboot', async () => {
  const w = await watched({});
  const r = await runGh(w, ['pr', 'unwatch', '42', ...REPO]);
  is(r.exitCode, 0, r.stderr);
  is(text(w, CLIENT_YML), TOKEN_LINES);
  is(w.github.hooks, []);
  is(w.gateway.size, 0);
  is(w.started.length, 1);
  is(w.killed, [['700']]);
  is(w.fromConfig, []);
  is(w.crontab, JOB);
  ok(r.stdout.includes('Stopped watching PR #42 in octo/repo'), r.stdout);
});

test('pr unwatch of an unwatched PR tears nothing down', async () => {
  const w = world({ files: { [CLIENT_YML]: TOKEN_LINES } });
  const r = await runGh(w, ['pr', 'unwatch', '42', ...REPO]);
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('Not watching PR #42 in octo/repo'), r.stdout);
  is(w.github.writes, []);
  is(calls(w, 'slicc', 'ntfy', 'hook', 'rm'), []);
  is(text(w, CLIENT_YML), TOKEN_LINES);
});

test('pr unwatch keeps its state and exits 1 when GitHub refuses the delete', async () => {
  const w = await watched({});
  w.api.delete = async () => {
    throw { status: 403, body: { message: 'Must have admin rights' } };
  };
  const r = await runGh(w, ['pr', 'unwatch', '42', ...REPO]);
  is(r.exitCode, 1);
  ok(r.stderr.includes('Must have admin rights'), r.stderr);
  ok(w.vfs.text(stateFile(NAME)) !== undefined, 'kept for the retry');
  is(w.github.hooks.length, 1);
});

test('pr checks --watch prints the checks and installs the same watch', async () => {
  const w = world();
  const r = await runGh(w, ['pr', 'checks', '42', '--watch', ...REPO]);
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('No checks reported for sha42'), r.stdout);
  ok(r.stdout.includes('Watching PR #42 in octo/repo'), r.stdout);
  ok(w.gateway.has(NAME));
  is(w.github.hooks.length, 1);
  is(text(w, CLIENT_YML), TOKEN_LINES + entry(NAME));
});

const event = (w, raw) => runGh(w, ['pr', 'watch-event'], { NTFY_RAW: raw });

test('pr watch-event sends a matching event to the cone on stdin, without a GitHub token', async () => {
  const w = await watched({});
  w.tokenCalls.length = 0;
  const raw = ntfyMessage(NAME, { action: 'opened', pull_request: { number: 42 } });
  const r = await event(w, raw);
  is(r.exitCode, 0, r.stderr);
  is(w.sent.length, 1);
  is(w.sent[0].argv, ['agent', 'send', 'cone', '--lick=webhook', '--source', NAME, '-']);
  is(w.sent[0].stdin, raw);
  is(w.tokenCalls, []);
});

test('pr watch-event drops events of other PRs without a word', async () => {
  const w = await watched({});
  for (const payload of [
    { action: 'opened', pull_request: { number: 41 } },
    { zen: 'Keep it logically awesome.', hook_id: 1 },
    { check_suite: { pull_requests: [], head_branch: 'topic-42', head_repository: { id: 9 } } },
  ]) {
    const r = await event(w, ntfyMessage(NAME, payload));
    is(r.exitCode, 0, r.stderr);
    is(r.stderr, '');
  }
  is(w.sent, []);
});

test('pr watch-event refuses messages that are unsigned, from another hook or for no watch', async () => {
  const w = await watched({});
  const payload = { action: 'opened', pull_request: { number: 42 } };
  const cases = [
    [
      ntfyMessage(NAME, payload, { raw: { verified: false } }),
      'without a checked GitHub signature',
    ],
    [
      ntfyMessage(NAME, payload, { raw: { hook: 'teams' } }),
      `didn't come through the hook ${NAME}`,
    ],
    [
      ntfyMessage(NAME, payload, { raw: { hook: undefined } }),
      `didn't come through the hook ${NAME}`,
    ],
    [ntfyMessage('teams', payload, { raw: { hook: 'teams' } }), "isn't on a gh pr watch topic"],
    [ntfyMessage(OTHER, payload), `is for ${OTHER}, which gh pr watch is not watching`],
    [ntfyMessage(NAME, payload, { raw: { event: 'open' } }), "isn't an ntfy message"],
    ['$(touch /tmp/pwned)', "isn't JSON"],
  ];
  for (const [raw, why] of cases) {
    const r = await event(w, raw);
    is(r.exitCode, 0, r.stderr);
    ok(r.stderr.includes(why), `${why}: ${r.stderr}`);
  }
  is(w.sent, []);
});

test('pr watch-event applies the --filter of the watch after the PR filter', async () => {
  const w = world();
  const r = await runGh(w, [
    'pr',
    'watch',
    '42',
    '--filter',
    "e => e.body.action !== 'synchronize' && e.headers['x-github-event'] === 'pull_request'",
    ...REPO,
  ]);
  is(r.exitCode, 0, r.stderr);
  await event(w, ntfyMessage(NAME, { action: 'synchronize', pull_request: { number: 42 } }));
  await event(
    w,
    ntfyMessage(
      NAME,
      { action: 'opened', pull_request: { number: 42 } },
      { event: 'issue_comment' }
    )
  );
  await event(w, ntfyMessage(NAME, { action: 'opened', pull_request: { number: 41 } }));
  is(w.sent, []);
  await event(w, ntfyMessage(NAME, { action: 'opened', pull_request: { number: 42 } }));
  is(w.sent.length, 1);
  const again = await runGh(w, ['pr', 'watch', '42', ...REPO]);
  is(again.exitCode, 0, again.stderr);
  await event(w, ntfyMessage(NAME, { action: 'synchronize', pull_request: { number: 42 } }));
  is(w.sent.length, 2, 'running pr watch without --filter drops the old one');
});

test('pr watch-event reads a large body from its gateway attachment and nowhere else', async () => {
  const url = 'https://ntfy.sliccy.ai/file/abcdefgh1234.json';
  const w = await watched({
    attachments: { [url]: JSON.stringify({ pull_request: { number: 42 } }) },
  });
  const attached = (where) =>
    ntfyMessage(
      NAME,
      {},
      {
        raw: {
          message: 'You received a file: body.json',
          attachment: { name: 'body.json', url: where },
        },
      }
    );
  const r = await event(w, attached(url));
  is(r.exitCode, 0, r.stderr);
  is(w.fetched, [url]);
  is(w.sent.length, 1);
  const elsewhere = await event(w, attached('https://evil.example/file/abc.json'));
  ok(
    elsewhere.stderr.includes("has an attachment that isn't on https://ntfy.sliccy.ai/file/"),
    elsewhere.stderr
  );
  const gone = await event(w, attached('https://ntfy.sliccy.ai/file/missing.json'));
  ok(gone.stderr.includes('the gateway answered 404'), gone.stderr);
  is(w.fetched, [url, 'https://ntfy.sliccy.ai/file/missing.json']);
  is(w.sent.length, 1);
});

test('pr watch-event exits with agent send’s status when the lick is refused', async () => {
  const w = await watched({ agentExit: 3 });
  const r = await event(w, ntfyMessage(NAME, { pull_request: { number: 42 } }));
  is(r.exitCode, 3);
  ok(r.stderr.includes('agent send: agent: no such webhook'), r.stderr);
});

test('pr watch-event outside ntfy sub says what runs it', async () => {
  const w = world();
  const r = await runGh(w, ['pr', 'watch-event']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('reads the message from $NTFY_RAW'), r.stderr);
  is(w.tokenCalls, []);
});

test('pr watch keeps a user edit of the client.yml and its other subscriptions', async () => {
  const yml = [
    '# mine',
    'default-host: https://ntfy.sliccy.ai',
    'default-token: tk_faketoken',
    'subscribe:',
    '  - topic: teams',
    '    command: agent send cone --lick=webhook --source teams "$NTFY_RAW"',
    'default-priority: 3',
    '',
  ].join('\n');
  const w = await watched({ files: { [CLIENT_YML]: yml } });
  is(
    text(w, CLIENT_YML),
    yml.replace(
      'default-priority',
      `  - topic: https://ntfy.sliccy.ai/${NAME}\n    command: gh pr watch-event\ndefault-priority`
    )
  );
  const r = await runGh(w, ['pr', 'unwatch', '42', ...REPO]);
  is(r.exitCode, 0, r.stderr);
  is(text(w, CLIENT_YML), yml);
  is(w.started.length, 2, 'the teams subscription keeps a subscriber');
});

test('pr watch refuses a client.yml it cannot edit safely and says what to add', async () => {
  const w = world({ files: { [CLIENT_YML]: `${TOKEN_LINES}subscribe: [{topic: teams}]\n` } });
  const r = await runGh(w, ['pr', 'watch', '42', ...REPO]);
  is(r.exitCode, 1);
  ok(r.stderr.includes('its subscribe: list is written on one line'), r.stderr);
  ok(r.stderr.includes(`Add \`${NAME}\``), r.stderr);
  is(text(w, CLIENT_YML), `${TOKEN_LINES}subscribe: [{topic: teams}]\n`);
  is(w.started, []);
});

test('pr watch state that belongs to another repo is never reused or removed', async () => {
  const w = await watched({});
  const state = JSON.parse(text(w, stateFile(NAME)));
  w.vfs.files[stateFile(NAME)] = new TextEncoder().encode(
    JSON.stringify({ ...state, repo: 'octo-repo/x' })
  );
  w.pulls[42] = pull(42);
  for (const sub of ['watch', 'unwatch']) {
    const r = await runGh(w, ['pr', sub, '42', ...REPO]);
    is(r.exitCode, 1);
    ok(r.stderr.includes(`${NAME} `) && r.stderr.includes('octo-repo/x#42'), r.stderr);
  }
  is(w.github.hooks.length, 1);
  ok(w.gateway.has(NAME));
});
