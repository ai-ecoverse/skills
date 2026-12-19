import test, { is, ok, throws } from 'tst';
import * as ntfyMod from '../scripts/pr-watch-ntfy.js';

const {
  FROM_CONFIG,
  HOOK_NAME,
  NTFY_JOB,
  Refusal,
  TOPIC,
  WATCH_NAME,
  gatewayFile,
  hasNtfyJob,
  watchEnvelope,
  watchName,
  watchTopics,
  withNtfyJob,
  withWatchTopic,
} = ntfyMod.default || ntfyMod;

const TOKEN = 'default-host: https://ntfy.sliccy.ai\ndefault-token: tk_x\n';
const OURS = (topics, ind = '  ') =>
  `${ind}- topic: https://ntfy.sliccy.ai/${topics}\n${ind}  command: gh pr watch-event\n`;

test('watch names are valid gateway hook names and topics, and deterministic', () => {
  is(watchName('ai-ecoverse/skills', 42), 'pr-ai-ecoverse-skills-42');
  is(watchName('AI-Ecoverse/Skills', 42), 'pr-ai-ecoverse-skills-42');
  const dotted = watchName('octo/my.repo', 7);
  const dashed = watchName('octo/my-repo', 7);
  ok(dotted !== dashed, 'a dot does not collide with a dash');
  is(watchName('octo/my.repo', 7), dotted);
  const long = watchName(`${'o'.repeat(39)}/${'r'.repeat(100)}`, 123456789);
  for (const name of [
    dotted,
    dashed,
    long,
    watchName('a/_.', 1),
    watchName('-/.', 9007199254740991),
  ]) {
    ok(HOOK_NAME.test(name) && TOPIC.test(name) && WATCH_NAME.test(name), name);
    ok(name.length <= 64, name);
  }
  throws(() => watchName('octo/repo', 0), new TypeError());
});

test('a gh topic goes into a new subscribe entry and the rest of client.yml stays byte for byte', () => {
  const out = withWatchTopic(TOKEN, 'pr-a-b-1', true);
  is(out, `${TOKEN}subscribe:\n${OURS('pr-a-b-1')}`);
  is(watchTopics(out), { topics: ['pr-a-b-1'], entries: 1 });
  is(withWatchTopic(out, 'pr-a-b-1', true), out);
  is(withWatchTopic(out, 'pr-a-b-2', true), `${TOKEN}subscribe:\n${OURS('pr-a-b-1,pr-a-b-2')}`);
  is(withWatchTopic('', 'pr-a-b-1', true), `subscribe:\n${OURS('pr-a-b-1')}`);
});

test('other subscriptions, comments and keys after the list are kept', () => {
  const yml = [
    '# ntfy',
    'default-token: tk_x # keep',
    'subscribe:',
    '# teams',
    '- topic: teams',
    '  command: agent send cone --lick=webhook --source teams "$NTFY_RAW"',
    '  if:',
    '    priority: high',
    '',
    'default-command: echo',
    '',
  ].join('\n');
  const out = withWatchTopic(yml, 'pr-a-b-1', true);
  is(out, yml.replace('\n\ndefault-command', `\n${OURS('pr-a-b-1', '')}\ndefault-command`));
  is(watchTopics(out), { topics: ['pr-a-b-1'], entries: 2 });
  is(withWatchTopic(out, 'pr-a-b-1', false), yml);
});

test('removing the last gh topic removes its entry, and an emptied subscribe: key', () => {
  const one = `${TOKEN}subscribe:\n${OURS('pr-a-b-1,pr-a-b-2')}`;
  is(withWatchTopic(one, 'pr-a-b-1', false), `${TOKEN}subscribe:\n${OURS('pr-a-b-2')}`);
  is(withWatchTopic(withWatchTopic(one, 'pr-a-b-1', false), 'pr-a-b-2', false), TOKEN);
  is(withWatchTopic(TOKEN, 'pr-a-b-1', false), TOKEN);
  const crlf = `default-token: tk_x\r\nsubscribe: []\r\n`;
  const added = withWatchTopic(crlf, 'pr-a-b-1', true);
  is(
    added,
    'default-token: tk_x\r\nsubscribe:\r\n  - topic: https://ntfy.sliccy.ai/pr-a-b-1\r\n    command: gh pr watch-event\r\n'
  );
  is(withWatchTopic(added, 'pr-a-b-1', false), 'default-token: tk_x\r\n');
});

test('quoted values are read, and layouts it cannot edit safely are refused', () => {
  const quoted = `${TOKEN}subscribe:\n  - topic: "pr-a-b-1"\n    command: 'gh pr watch-event'\n`;
  is(watchTopics(quoted).topics, ['pr-a-b-1']);
  is(
    withWatchTopic(quoted, 'pr-a-b-2', true),
    `${TOKEN}subscribe:\n  - topic: https://ntfy.sliccy.ai/pr-a-b-1,pr-a-b-2\n    command: 'gh pr watch-event'\n`
  );
  const refused = [
    [`${TOKEN}subscribe: [{topic: x}]\n`, 'written on one line'],
    [`${TOKEN}subscribe:\n\t- topic: x\n`, 'tabs'],
    [`  default-token: tk_x\n  subscribe:\n`, 'indented'],
    [`${TOKEN}subscribe:\n  topic: x\n`, "isn't a list"],
    [`subscribe:\nsubscribe:\n`, 'two subscribe: keys'],
    [`"subscribe":\n  - topic: x\n`, 'quoted'],
    [`subscribe:\n${OURS('pr-a-b-1')}${OURS('pr-a-b-2')}`, 'more than one'],
    [`subscribe:\n  - command: gh pr watch-event\n`, 'no plain topic'],
    [
      `subscribe:\n  - topic: https://ntfy.sh/pr-a-b-1\n    command: gh pr watch-event\n`,
      'another server',
    ],
  ];
  for (const [yml, why] of refused) {
    let error;
    try {
      withWatchTopic(yml, 'pr-a-b-3', true);
    } catch (e) {
      error = e;
    }
    ok(error instanceof Refusal, `${why}: ${error}`);
    ok(String(error.message).includes(why), `${why}: ${error.message}`);
  }
  throws(() => withWatchTopic(TOKEN, 'teams', true), new TypeError());
});

test('the @reboot job is added once, named ntfy, and found under any name', () => {
  is(withNtfyJob(''), ['# name: ntfy', NTFY_JOB]);
  is(withNtfyJob('# name: backup\n@daily backup\n\n'), [
    '# name: backup',
    '@daily backup',
    '# name: ntfy',
    NTFY_JOB,
  ]);
  is(withNtfyJob('# name: ntfy\n@hourly ntfy pub x\n'), [
    '# name: ntfy',
    '@hourly ntfy pub x',
    NTFY_JOB,
  ]);
  for (const table of [
    '@reboot ntfy sub --from-config\n',
    '# name: subs\n@reboot  /usr/bin/ntfy sub --from-config >> ~/ntfy.log 2>&1\n',
    '@reboot ntfy sub --since 1m --from-config\n',
  ]) {
    ok(hasNtfyJob(table), table);
    is(withNtfyJob(table), null);
  }
  for (const table of [
    '# @reboot ntfy sub --from-config\n',
    '@reboot ntfy sub teams cmd\n',
    '@daily ntfy sub --from-config\n',
  ]) {
    ok(!hasNtfyJob(table), table);
  }
});

test('the subscriber pattern matches only ntfy sub --from-config', () => {
  const re = new RegExp(FROM_CONFIG);
  ok(re.test('ntfy sub --from-config'));
  ok(re.test('/usr/bin/ntfy sub --from-config --since 10s'));
  ok(!re.test('ntfy sub teams agent send cone'));
  ok(!re.test('ntfy sub --poll https://ntfy.sliccy.ai/x --from-config'));
  ok(!re.test('sh -c ntfy sub --from-config'));
});

test('a watch message must be a signed delivery of the watch’s own hook', () => {
  const base = {
    event: 'message',
    topic: 'pr-a-b-1',
    hook: 'pr-a-b-1',
    verified: true,
    message: '{}',
  };
  const raw = (extra) => JSON.stringify({ ...base, ...extra });
  is(watchEnvelope(raw({ headers: { 'X-GitHub-Event': 'status', bad: 1 } })), {
    topic: 'pr-a-b-1',
    headers: { 'x-github-event': 'status' },
    text: '{}',
  });
  is(watchEnvelope(raw({ verified: false })).why, 'came without a checked GitHub signature');
  is(watchEnvelope(raw({ verified: 'true' })).why, 'came without a checked GitHub signature');
  is(watchEnvelope(raw({ hook: 'pr-a-b-2' })).why, "didn't come through the hook pr-a-b-1");
  is(watchEnvelope(raw({ topic: '../x', hook: '../x' })).why, "isn't on a gh pr watch topic");
  is(watchEnvelope(raw({ event: 'keepalive' })).why, "isn't an ntfy message");
  is(watchEnvelope(raw({ message: 5 })).why, 'has no message');
  is(watchEnvelope('[]').why, "isn't an ntfy message");
  is(watchEnvelope('nope').why, "isn't JSON");
  is(
    watchEnvelope(raw({ attachment: { url: 'https://ntfy.sliccy.ai/file/abc.json' } })).attachment,
    'https://ntfy.sliccy.ai/file/abc.json'
  );
  ok(
    watchEnvelope(raw({ attachment: { url: 'https://ntfy.sliccy.ai.evil/file/a' } })).why.includes(
      "isn't on"
    )
  );
});

test('only gateway file URLs count as attachments', () => {
  ok(gatewayFile('https://ntfy.sliccy.ai/file/abc.json'));
  for (const url of [
    'http://ntfy.sliccy.ai/file/abc',
    'https://ntfy.sliccy.ai/hook/abc',
    'https://user:pw@ntfy.sliccy.ai/file/abc',
    'https://ntfy.sliccy.ai:8443/file/abc',
    'file:///etc/passwd',
    42,
  ]) {
    ok(!gatewayFile(url), String(url));
  }
});
