import test, { is, ok } from 'tst';
import { slicc } from './slicc.js';

const HOOK = '/home/tester/.slicc/webhooks/speck-lick.json';
const TAB = '/home/tester/.local/state/speck/T1.json';
const JOB = '# name: speck-poll\n* * * * * speck watch-poll\n';
const OTHER = '# name: standup\n@daily agent send cone --lick=cron\n';

test('inject turns the overlay on and sets up the webhook, the job and the private state', async () => {
  const world = slicc();
  const r = await world.speck('inject', 'T1', '--file', '/home/a.html');
  is(r.exitCode, 0, r.stderr);
  is(
    r.stdout,
    'speck injected\nLick-enabled: each annotation reaches the cone as a speck-lick webhook lick\nFile: /home/a.html\n'
  );
  ok(world.tabs.T1.document.getElementById('speck-highlight'));
  is(JSON.parse(world.fs.text(HOOK)), { target: 'cone', message: 'Speck instruction' });
  is(world.crontab, JOB);
  is(JSON.parse(world.fs.text(TAB)), { file: '/home/a.html' });
  is(world.fs.modes[TAB], 0o600);
  is(world.fs.modes['/home/tester/.local/state/speck'], 0o700);
  is(world.spawned[0][1], ['watch-poll']);
  is(world.spawned[0][2], { detached: true, stdio: 'ignore' });
});

test('a second inject keeps other jobs, adds no second one, and changes the file', async () => {
  const world = slicc({ crontab: OTHER });
  await world.speck('inject', 'T1', '--file', '/home/a.html');
  const r = await world.speck('inject', 'T1', '--file=/home/b.html', '--json');
  is(JSON.parse(r.stdout), {
    tabId: 'T1',
    status: 'already injected',
    file: '/home/b.html',
    licks: true,
  });
  is(world.crontab, OTHER + JOB);
  world.tabs.T1.annotate('bigger');
  await world.speck('watch-poll', '--once');
  is(world.licks[0].event.data.file, '/home/b.html');
});

test('an annotation becomes one webhook lick with the element and the file', async () => {
  const world = slicc();
  await world.speck('inject', 'T1', '--file', '/home/a.html');
  world.tabs.T1.annotate('make it green');
  const r = await world.speck('watch-poll', '--once', '--json');
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), { delivered: 1, problems: [], tabs: ['T1'] });
  const [{ to, event }] = world.licks;
  is(to, ['cone', '--lick=webhook', '--source', 'speck-lick']);
  is(event.name, 'element-instruction');
  ok(event.eventId.startsWith('speck-T1-'), event.eventId);
  is(event.data.instruction, 'make it green');
  is(event.data.element.outerSnippet, '<h1>Build faster</h1>');
  is([event.data.file, event.data.tabId], ['/home/a.html', 'T1']);
  is((await world.speck('watch-poll', '--once')).stdout, '');
  is(world.licks.length, 1);
  const kept = JSON.parse((await world.speck('collect', 'T1')).stdout);
  is(
    kept.map((a) => [a.instruction, a.sent]),
    [['make it green', true]]
  );
});

test('a lick that fails is reported with exit 1 and retried under the same event id', async () => {
  const world = slicc();
  await world.speck('inject', 'T1');
  world.tabs.T1.annotate('retry me');
  world.fail.agent = 'agent: the cone is gone';
  const failed = await world.speck('watch-poll', '--once', '--json');
  is(failed.exitCode, 1);
  is(JSON.parse(failed.stdout).problems, ['T1: agent send: agent: the cone is gone']);
  const id = JSON.parse((await world.speck('collect', 'T1')).stdout)[0].id;
  world.fail = {};
  is((await world.speck('watch-poll', '--once')).exitCode, 0);
  is(
    world.licks.map((l) => l.event.eventId),
    [`speck-T1-${id}`]
  );
});

test('an instruction typed right before a reload still arrives, once', async () => {
  const world = slicc();
  await world.speck('inject', 'T1', '--file', '/home/a.html');
  world.tabs.T1.annotate('first');
  world.tabs.T1.reload();
  await world.speck('watch-poll', '--once');
  await world.speck('inject', 'T1', '--file', '/home/a.html');
  await world.speck('watch-poll', '--once');
  is(
    world.licks.map((l) => l.event.data.instruction),
    ['first']
  );
  const again = slicc();
  await again.speck('inject', 'T1');
  again.tabs.T1.annotate('second');
  again.tabs.T1.reload();
  await again.speck('inject', 'T1');
  is(JSON.parse((await again.speck('collect', 'T1')).stdout)[0].instruction, 'second');
});

test('remove sends what waits, takes the overlay off, and drops the job and the webhook', async () => {
  const world = slicc({ crontab: OTHER });
  await world.speck('inject', 'T1');
  world.tabs.T1.annotate('last one');
  const r = await world.speck('remove', 'T1', '--json');
  is(JSON.parse(r.stdout), { tabId: 'T1', status: 'speck removed', delivered: 1 });
  is(world.licks[0].event.data.instruction, 'last one');
  is(world.tabs.T1.document.getElementById('speck-highlight'), null);
  is(world.tabs.T1.stored.size, 0);
  is(world.crontab, OTHER);
  is([world.fs.text(HOOK), world.fs.text(TAB)], [undefined, undefined]);
  is((await world.speck('remove', 'T1')).stdout, 'speck not found on this page\n');
});

test("removing one tab keeps the other's job, and a webhook the user changed stays", async () => {
  const mine = '{"target":"cone","triage":"only headings"}';
  const world = slicc({ files: { [HOOK]: mine } });
  world.tabs.T2 = slicc().tabs.T1;
  await world.speck('inject', 'T1');
  await world.speck('inject', 'T2');
  await world.speck('remove', 'T1');
  is(world.crontab, JOB);
  await world.speck('remove', 'T2');
  is(world.crontab, '');
  is(world.fs.text(HOOK), mine);
});

test('a closed tab ends its own watch; an unreachable browser does not', async () => {
  const world = slicc();
  await world.speck('inject', 'T1');
  const { T1 } = world.tabs;
  T1.eval = () => {
    throw new Error('connection refused');
  };
  const down = await world.speck('watch-poll', '--once');
  is([down.exitCode, down.stderr], [1, 'speck: T1: connection refused\n']);
  is(world.crontab, JOB);
  delete world.tabs.T1;
  is((await world.speck('watch-poll', '--once')).exitCode, 0);
  is([world.crontab, world.fs.text(TAB), world.fs.text(HOOK)], ['', undefined, undefined]);
});

test('when the job cannot be installed, inject fails and takes the overlay off again', async () => {
  const world = slicc();
  world.fail.crontab = 'crontab: refused';
  const r = await world.speck('inject', 'T1', '--json');
  is([r.exitCode, r.stdout], [1, '']);
  is(r.stderr, 'speck: crontab -l: crontab: refused\n');
  is(world.tabs.T1.document.getElementById('speck-highlight'), null);
  is(world.fs.text(TAB), undefined);
  is(world.spawned, []);
});

test('outside SLICC inject touches no crontab and says to collect', async () => {
  for (const agent of ['none', 'other']) {
    const world = slicc({ agent });
    const r = await world.speck('inject', 'T1');
    is(r.exitCode, 0, r.stderr);
    ok(r.stdout.includes('read the annotations with speck collect'), agent);
    is([world.crontab, world.fs.text(TAB), world.spawned], [null, undefined, []], agent);
  }
});

test('usage errors and an unknown tab exit 1 without touching anything', async () => {
  const world = slicc();
  for (const [words, message] of [
    [[], 'speck — element annotation layer'],
    [['inject'], 'speck: usage: speck inject <tabId>\n'],
    [['bogus', 'T1'], 'speck: unknown command: bogus'],
    [['inject', '../x', '--json'], 'speck: not a tab id: ../x\n'],
    [['inject', 'T1', '--file'], 'speck: --file needs a path\n'],
    [['inject', 'T9', '--json'], 'speck: slicc: refused:'],
    [['collect', 'T1', '--nope'], 'speck: unknown option: --nope\n'],
  ]) {
    const r = await world.speck(...words);
    is([r.exitCode, r.stdout], [1, ''], words.join(' '));
    ok(r.stderr.startsWith(message), r.stderr);
  }
  is([world.crontab, world.fs.text(HOOK)], [null, undefined]);
});
