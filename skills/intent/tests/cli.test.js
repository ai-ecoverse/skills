import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { browserOf, TAB, withHome } from './engine.js';
import { run } from './run.js';
import { MIXED } from './snapshots.js';

function playwright(replies = {}) {
  const spawned = [];
  return {
    spawned,
    modules: {
      'sliccy:browser': browserOf(),
      'sliccy:exec': {
        spawn: async (argv) => {
          spawned.push(argv.slice(1));
          return { exitCode: 0, stdout: '', stderr: '', ...replies[argv[1]] };
        },
      },
    },
  };
}

const intent = (words, app = playwright()) =>
  withHome(async () => ({
    ...(await run('scripts/intent.jsh', words, app)),
    spawned: app.spawned,
  }));

test('a list intent prints what it found and exits 0, with --json too', async () => {
  const page = { snapshot: { stdout: MIXED } };
  const r = await intent(['--intent', 'list the buttons', `--tab=${TAB}`], playwright(page));
  is([r.exitCode, r.stderr], [0, '']);
  ok(r.stdout.startsWith('6 of 6 buttons matching, in page order:\n'), r.stdout);
  ok(r.stdout.includes('\n  e16 button "Buy" for "Chair" (2nd of 2)'), r.stdout);
  const json = await intent(
    ['--intent', 'list the buttons', `--tab=${TAB}`, '--json'],
    playwright(page)
  );
  is([JSON.parse(json.stdout).ok, JSON.parse(json.stdout).items.length], [true, 6]);
});

test('a key, a scroll and a given ref need no model', async () => {
  const page = { snapshot: { stdout: MIXED } };
  for (const [words, command] of [
    [
      ['--intent', 'press Escape'],
      ['press', 'Escape', `--tab=${TAB}`],
    ],
    [
      ['--intent', 'click Buy', '--ref', 'e14'],
      ['click', `--tab=${TAB}`, 'e14'],
    ],
  ]) {
    const r = await intent([...words, `--tab=${TAB}`], playwright(page));
    is([r.exitCode, r.stderr], [0, '']);
    is(
      r.spawned.filter(([name]) => name === command[0]),
      [command]
    );
  }
});

test('a playwright-cli command keeps its output and exit code, and must state its intent', async () => {
  const replies = { eval: { stdout: 'Shop\n', stderr: 'warned\n', exitCode: 4 } };
  const words = ['eval', 'document.title', `--tab=${TAB}`];
  const r = await intent([...words, '--intent', 'read the title'], playwright(replies));
  is([r.exitCode, r.stdout, r.stderr], [4, 'Shop\n', 'warned\n']);
  is(r.spawned, [['eval', 'document.title', `--tab=${TAB}`]]);
  const refused = await intent(words, playwright(replies));
  is([refused.exitCode, refused.stdout, refused.spawned], [2, '', []]);
  ok(refused.stderr.startsWith('intent: playwright-cli eval needs --intent'), refused.stderr);
});

test('bad input and a missing model fail with what to do, before the browser is touched', async () => {
  for (const [words, message] of [
    [[], '--intent is required'],
    [['--intent'], '--intent needs text'],
    [['frobnicate'], 'unknown command: frobnicate'],
    [['--intent', 'x', '--ref', '../e1'], '--ref takes a ref'],
    [['--intent', 'x', '--model', '9b'], '--model is one of 4b-vision'],
    [['--intent', 'x', '--retrieve', 'answer'], '--retrieve "answer" is gone'],
    [['pull', '--model', '9b'], '--model is 4b-vision'],
    [['pull', '--from', '/mnt/kev'], 'takes the URL of a kev bundle directory'],
    [['--intent', 'click Buy', `--tab=${TAB}`], 'Download them: intent pull.'],
    [
      ['--intent', 'click Buy', `--tab=${TAB}`, '--from', '/no/such/bundle'],
      'lacks manifest.json: point it at a complete kev bundle directory',
    ],
  ]) {
    const r = await intent(words);
    is([r.exitCode, r.stdout, r.spawned], [1, '', []], words.join(' '));
    ok(r.stderr.startsWith('intent: ') && r.stderr.includes(message), r.stderr);
  }
});

function agent({ exitCode = 0, stdout = '', stderr = '', hangs = false, transcript }) {
  const started = [];
  const spawned = [];
  let killed;
  const until = new Promise((resolve) => {
    killed = resolve;
  });
  const start = (argv) => {
    started.push(argv);
    const scoop = argv[argv.indexOf('--name') + 1];
    if (transcript) {
      const dir = path.join(process.env.TMPDIR, 'agent-sessions');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${scoop}.md`), transcript);
    }
    const done = hangs ? until : Promise.resolve({ exitCode, stdout, stderr });
    return { done, kill: () => killed({ exitCode: 130, stdout: '', stderr: '' }) };
  };
  const spawn = async (argv) => {
    spawned.push(argv);
    return { exitCode: 0, stdout: argv[1] === 'snapshot' ? MIXED : '', stderr: '' };
  };
  const modules = { 'sliccy:browser': browserOf(), 'sliccy:exec': { start, spawn } };
  return { started, spawned, modules };
}

const ARM = ['--tool', 'playwright-cli', '--url', 'https://shop.example/', '--goal', 'Buy a lamp'];
const armed = (words, app, options = {}) =>
  withHome(async ({ state }) => {
    const r = await run('scripts/intent-arm.jsh', words, { modules: app.modules, ...options });
    const [name] = fs.existsSync(state) ? fs.readdirSync(path.join(state, 'arm')) : [];
    const file = name && path.join(state, 'arm', name, 'result.json');
    return { ...r, saved: file && JSON.parse(fs.readFileSync(file, 'utf8')) };
  });

test('intent-arm runs a scoop with its tool and counts what it did', async () => {
  const tab = '0123456789ABCDEF0123456789ABCDEF';
  const command = `playwright-cli snapshot --tab=${tab}`;
  const app = agent({
    stdout: 'FINAL ANSWER: bought\n',
    transcript: `# arm\n\n## Answer\n\n\`bash\` ${JSON.stringify({ command }, null, 2)}\n\n### Result\n\n\`\`\`\n- text\n\`\`\`\n\n## Answer\n\nFINAL ANSWER: bought\n`,
  });
  const r = await armed([...ARM, '--model', 'local/chat', '--thinking', 'low', '--json'], app);
  is([r.exitCode, r.stderr], [0, '']);
  const [argv] = app.started;
  is(argv.slice(0, 2), ['agent', '--name']);
  ok(/^arm-[0-9a-f]{8}$/.test(argv[2]), argv[2]);
  is(argv.slice(3, 7), ['--model', 'local/chat', '--thinking', 'low']);
  ok(argv[7].endsWith('/scoop') && argv[8].startsWith('playwright-cli,grep,'), argv.join(' '));
  ok(argv[9].startsWith('Open https://shop.example/ in a new browser tab'), argv[9]);
  const { steps, turns, resultChars, finalUrl, answer, model } = JSON.parse(r.stdout);
  is(
    [steps, turns, resultChars.max, finalUrl, answer, model],
    [1, 2, 6, 'http://127.0.0.1:8941/', 'FINAL ANSWER: bought', 'local/chat']
  );
});

test('intent-arm fails when the scoop did, and keeps the reason off stdout with --private', async () => {
  const app = agent({ exitCode: 1, stderr: "agent: SLICC can't tell who started this program\n" });
  const r = await armed([...ARM, '--json', '--private'], app);
  is([r.exitCode, JSON.parse(r.stdout).ok], [1, false]);
  ok(!`${r.stdout}${r.stderr}`.includes('who started'), r.stdout);
  is(r.saved.error, "agent: SLICC can't tell who started this program");
});

test('intent-arm stops the scoop itself at the time limit', async () => {
  const app = agent({ hangs: true });
  const late = { setTimeout: (work, ms) => setTimeout(work, ms / 1000) };
  const r = await armed([...ARM, '--time-limit', '30', '--json'], app, { globals: late });
  is([r.exitCode, JSON.parse(r.stdout).timedOut], [0, true]);
  is(app.spawned[0], ['agent', 'stop', app.started[0][2]]);
});
