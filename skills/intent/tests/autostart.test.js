import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import * as spoolMod from '../scripts/spool.js';
import { browserOf, engine, TAB, withHome } from './engine.js';
import { run } from './run.js';
import { MIXED } from './snapshots.js';

const spool = spoolMod.default || spoolMod;
const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  return check();
};

function putModel() {
  const dir = path.join(process.env.XDG_CACHE_HOME, 'intent', 'kev-4b-vision');
  const files = { tokenizer: 't', tokenizer_config: 'tc', head: 'h' };
  const manifest = { files, variants: { q8f32: { model: 'm' } } };
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['t', 'tc', 'h', 'm']) fs.writeFileSync(path.join(dir, name), 'x');
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
}

async function onMachine({ model = true, adapter = { info: { vendor: 'test' } } }, work) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const value = { gpu: { requestAdapter: async () => adapter } };
  Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
  try {
    await withHome(async (home) => {
      if (model) putModel();
      await work(home);
    });
  } finally {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved);
    else delete globalThis.navigator;
  }
}

function startable() {
  const server = engine({ snapshot: MIXED, probabilities: { 'click:e14': 0.9 } });
  const started = [];
  let stopped = false;
  const startServer = (minutes) => {
    started.push(minutes);
    server.running = server.serve({}, { stop: () => stopped });
  };
  const stop = async () => {
    stopped = true;
    await server.running;
  };
  return { server, started, startServer, stop };
}

const UNSURE = { intent: 'click Buy', tab: TAB };

test('the first call that needs System 1 starts one server, and all calls use it', async () => {
  await onMachine({}, async ({ state }) => {
    const { server, started, startServer, stop } = startable();
    const caller = engine({ startServer });
    try {
      const answers = await Promise.all([caller.call(UNSURE), caller.call(UNSURE)]);
      for (const { stdout } of answers) ok(stdout.startsWith('✓ clicked button "Buy"'), stdout);
      ok((await caller.call({ intent: 'what does the chair cost?', tab: TAB })).exitCode === 0);
      is([started, caller.spawned, caller.asked.length], [[15], [], 0]);
      is(server.asked.length, 3);
      is(fs.existsSync(path.join(state, 'starting')), false);
    } finally {
      await stop();
    }
  });
});

test('a call that needs no System 1, or its own setup, starts no server', async () => {
  for (const [req, flags] of [
    [{ intent: 'open https://x.example', tab: TAB }],
    [{ intent: 'press Enter', tab: TAB }],
    [{ intent: 'click Buy', ref: 'e14', tab: TAB }],
    [{ intent: 'list the buttons', tab: TAB }],
    [{ intent: 'show the page', full: true, tab: TAB }],
    [UNSURE, { local: true }],
    [UNSURE, { from: '/some/bundle' }],
    [UNSURE, { 'require-gpu': true }],
    [UNSURE, { 'retrieve-budget': '3000' }],
    [UNSURE, { 'log-dir': '/dev/null/logs' }],
  ])
    await onMachine({}, async () => {
      const { started, startServer, stop } = startable();
      const answer = await engine({ snapshot: MIXED, startServer }).call(req, flags);
      await stop();
      is([req, flags, answer.exitCode, started], [req, flags, 0, []]);
    });
});

test('no server without the model or without a real GPU', async () => {
  const software = { info: { architecture: 'swiftshader' } };
  for (const machine of [{ model: false }, { adapter: null }, { adapter: software }])
    await onMachine(machine, async () => {
      const { started, startServer, stop } = startable();
      const caller = engine({ snapshot: MIXED, startServer });
      await caller.call(UNSURE);
      await stop();
      is([machine, started, caller.asked.length], [machine, [], 1]);
    });
});

test('a start that was abandoned does not block the next one', async () => {
  await withHome(async ({ state }) => {
    const release = spool.claimStart(state, 20_000);
    is(spool.claimStart(state, 20_000), null);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(state, 'starting'), old, old);
    const next = spool.claimStart(state, 20_000);
    ok(next);
    next();
    release();
    is(fs.readdirSync(state), []);
  });
});

test('serve --idle-minutes ends by itself, not while calls come in', async () => {
  await withHome(async () => {
    const server = engine({ snapshot: MIXED });
    let ended = false;
    const running = server.serve({ 'idle-minutes': '0.01' }).then(() => {
      ended = true;
    });
    const caller = engine();
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 300));
      const { exitCode } = await caller.call({ intent: 'list the buttons', tab: TAB });
      is([i, exitCode, caller.spawned, ended], [i, 0, [], false]);
    }
    ok(await until(() => ended));
    await running;
    is(fs.readdirSync(process.env.TMPDIR), []);
    for (const minutes of ['0', 'soon']) {
      const why = await server.serve({ 'idle-minutes': minutes }).catch((err) => err.message);
      is(why, '--idle-minutes takes a number above 0');
    }
  });
});

test('a call that comes in as an idle server ends is still answered', async () => {
  await withHome(async () => {
    let id;
    let late;
    const pause = async (ms) => {
      const [dir] = fs.readdirSync(process.env.TMPDIR).map((n) => path.join(process.env.TMPDIR, n));
      const found = fs.existsSync(path.join(dir, 'serve.json'));
      if (!found && !id)
        id = spool.submit(dir, { request: { intent: 'click Buy', ref: 'e14', tab: TAB } });
      if (ms === 1000) late = [found, spool.readAnswer(dir, id).exitCode];
      await new Promise((r) => setTimeout(r, 1));
    };
    await engine({ snapshot: MIXED, pause }).serve({ 'idle-minutes': '0.001' });
    is(late, [false, 0]);
  });
});

test('the command starts itself as a detached server that outlives it', async () => {
  await onMachine({}, async () => {
    const { startServer, stop } = startable();
    const spawned = [];
    let unrefs = 0;
    const spawn = (...args) => {
      spawned.push(args);
      startServer();
      return { on: () => {}, unref: () => (unrefs += 1) };
    };
    const modules = {
      child_process: { spawn },
      'sliccy:browser': browserOf(),
      'sliccy:exec': { spawn: async () => ({ exitCode: 1, stdout: '', stderr: 'not here' }) },
    };
    try {
      const r = await run('scripts/intent.jsh', ['--intent', 'click Buy', `--tab=${TAB}`], {
        modules,
      });
      ok(r.stdout.startsWith('✓ clicked button "Buy"'), r.stdout + r.stderr);
      const [[command, args, options]] = spawned;
      is([spawned.length, command, unrefs], [1, 'jsh', 1]);
      ok(args[0].endsWith('/scripts/intent.jsh'), args[0]);
      is(args.slice(1), ['serve', '--idle-minutes', '15']);
      is(options, { detached: true, stdio: 'ignore' });
    } finally {
      await stop();
    }
  });
});

const LATER = {
  exitCode: 1,
  stderr:
    'slicc: refused: slicc could not finish checking this target, so it left it alone; the browser may not answer the check\n',
};
const OPENED = { stdout: `Opened https://x.example/ in new tab [targetId: ${TAB}]\n` };

function opener(replies) {
  const waits = [];
  const pause = async (ms) => waits.push(ms);
  const e = engine({ snapshot: MIXED, replies, pause });
  const tries = (command) => e.spawned.filter((argv) => argv[1] === command).length;
  return { ...e, tries, backoff: () => waits.filter((ms) => [500, 1500].includes(ms)) };
}

test('a page slicc could not check is opened again, twice at most', async () => {
  for (const [command, tab, done] of [
    ['open', undefined, OPENED],
    ['goto', TAB, {}],
  ]) {
    const e = opener({ [command]: [LATER, LATER, done] });
    const answer = await e.handle({ intent: 'open https://x.example/', tab });
    is([command, answer.exitCode, answer.state.tab], [command, 0, TAB]);
    is([e.tries(command), e.backoff()], [3, [500, 1500]]);

    const gone = opener({ [command]: LATER });
    const lost = await gone.handle({ intent: 'open https://x.example/', tab });
    is([lost.exitCode, gone.tries(command)], [1, 3]);
    ok(lost.stderr.endsWith('tried 3 times, so wait a few seconds and open it again'), lost.stderr);
  }
});

test('only opening is tried again, and only after that refusal', async () => {
  const other = { exitCode: 1, stderr: "slicc: refused: target is on seven's origin\n" };
  for (const [command, intent, reply] of [
    ['goto', 'open https://x.example/', other],
    ['go-back', 'go back', LATER],
    ['press', 'press Enter', LATER],
  ]) {
    const e = opener({ [command]: reply });
    const answer = await e.handle({ intent, tab: TAB });
    is([command, answer.exitCode, e.tries(command)], [command, 1, 1]);
  }
});

test('a raw command that opens a page is tried again too', async () => {
  await withHome(async () => {
    const e = opener({ open: [LATER, OPENED], click: LATER });
    is(await e.raw(['open', 'https://x.example/']), {
      stdout: OPENED.stdout.trimEnd(),
      stderr: '',
      exitCode: 0,
    });
    is((await e.raw(['click', 'e14'])).stderr, LATER.stderr.trimEnd());
    is([e.tries('open'), e.tries('click')], [2, 1]);
  });
});
