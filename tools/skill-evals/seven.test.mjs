import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInThisContext } from 'node:vm';
import test, { is, ok, rejects } from 'tst';
import { runPrompt } from './prompt.mjs';
import {
  boot,
  browserOptions,
  connectModel,
  conversations,
  installedSkills,
  installPackages,
  installSkill,
  openPage,
  prepare,
  screenshotTabs,
  setUpSkill,
  sliccVersion,
  spentSoFar,
  stopAgents,
  untilLinked,
  waitFor,
} from './seven.mjs';

const MODEL = 'amazon-bedrock/sonnet';

const SLICC = `#!/usr/bin/env node
const [verb] = process.argv.slice(2);
if (verb === 'attach') {
  console.error('hello');
  console.log(JSON.stringify({ t: 'linked' }));
  setInterval(() => {}, 1000);
} else {
  let text = '';
  process.stdin.on('data', (data) => (text += data));
  process.stdin.on('end', () => {
    console.error('note');
    const finish = () => {
      console.log(JSON.stringify({ t: 'end' }));
      console.log(JSON.stringify({ t: 'settled' }));
      process.exit(text === 'fail' ? 1 : 0);
    };
    if (text === 'hang') return setInterval(() => {}, 1000);
    setTimeout(finish, text === 'slow' ? 400 : 0);
  });
}
`;

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'skill-evals-test-'));
  const slicc = join(dir, 'slicc');
  writeFileSync(slicc, SLICC);
  chmodSync(slicc, 0o755);
  return { dir, slicc, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

function stubSlicc() {
  const calls = [];
  const packages = [
    { id: 'node', state: 'available' },
    { id: 'jsh-browser', state: 'installed' },
    { id: 'bind', state: 'available' },
  ];
  const account = { id: 'amazon-bedrock', status: 'new' };
  const cone = { id: 'cone', status: 'idle', model: 'other' };
  const older = { cone: 1 };
  const messages = { cone: [{ usage: { cost: 0.25 } }, {}], scoop: [{ usage: { cost: 0.5 } }] };
  const model = {
    updates: {
      ready: () => true,
      packages: () => packages,
      actPackage: async (id) => {
        calls.push(`install ${id}`);
        packages.find((row) => row.id === id).state = 'installed';
      },
    },
    vault: {
      availability: () => 'ready',
      put: async (name, _key, _none, use) =>
        calls.push(`put ${name} ${use.provider} asking=${globalThis.sliccValueEntry}`),
    },
    settings: {
      accounts: () => [account],
      connect: async () => {
        setTimeout(() => {
          account.status = 'connected';
        }, 50);
      },
    },
    agent: {
      list: () => [cone, { id: 'scoop', status: 'idle' }],
      setModel: async (_id, name) => {
        setTimeout(() => {
          if (name !== 'missing') cone.model = name;
        }, 50);
      },
      hasOlder: (id) => older[id] > 0,
      older: async (id) => {
        older[id] -= 1;
        messages[id].unshift({ old: true });
      },
      messages: (id) => messages[id],
      stop: async (id) => calls.push(`stop ${id}`),
    },
  };
  const ran = [];
  const before = { document: globalThis.document, client: globalThis.sliccKernelClient };
  globalThis.document = {
    querySelector: () => ({ model }),
    documentElement: { dataset: { tools: 'settled' } },
  };
  globalThis.sliccKernelClient = async () => ({
    run: async (argv, options) => {
      ran.push({ script: argv[2], ...options });
      return argv[2] === 'false' ? { status: 1, stderr: 'no' } : { status: 0, stdout: '3.1.0\n' };
    },
  });
  const restore = () => {
    globalThis.document = before.document;
    globalThis.sliccKernelClient = before.client;
  };
  return { calls, ran, restore, model, page: { evaluate: async (fn, ...args) => fn(...args) } };
}

const deps = (stub, log = []) => ({
  settle: 0,
  launch: async ({ userDataDir }) => {
    mkdirSync(userDataDir, { recursive: true });
    return { port: 9, close: async () => log.push('browser closed') };
  },
  dial: async () => ({ send: async (method) => log.push(method) }),
  open: async () => stub.page,
});

test('waiting returns the first good answer and names what never came', async () => {
  let tries = 0;
  const check = async () => {
    tries += 1;
    if (tries < 3) throw new Error('not yet');
    return true;
  };
  is(await waitFor(check, { ms: 1000, every: 1, what: 'it' }), true);
  await rejects(
    () => waitFor(async () => ({ done: false }), { ms: 10, every: 1, what: 'the kernel' }),
    /the kernel not ready/
  );
});

test('a page runs functions by value and surfaces their errors', async () => {
  const sent = [];
  const client = {
    attach: async () => 'session',
    send: async (method, params) => {
      sent.push(method);
      if (method === 'Target.createTarget') return { targetId: 'tab' };
      if (method !== 'Runtime.evaluate') return {};
      try {
        return { result: { value: await runInThisContext(params.expression) } };
      } catch (error) {
        return {
          exceptionDetails: { text: 'Uncaught', exception: { description: error.message } },
        };
      }
    },
  };
  const page = await openPage(client, 'https://example.com/', 'init');
  ok(sent.indexOf('Page.addScriptToEvaluateOnNewDocument') < sent.indexOf('Page.navigate'));
  is(await page.evaluate((a, b) => a + b, 1, 'x"'), '1x"');
  await rejects(() => page.evaluate("() => { throw new Error('in page'); }"), /in page/);
});

test('attach is over when slicc links, exits, fails or takes too long', async () => {
  const fake = () => {
    const link = new EventEmitter();
    link.stdout = new EventEmitter();
    link.stderr = new EventEmitter();
    return link;
  };
  const good = fake();
  const linked = untilLinked(good, 1000);
  good.stdout.emit('data', '{"t":"lin');
  good.stdout.emit('data', 'ked"}');
  is(await linked, undefined);
  const gone = fake();
  const exited = untilLinked(gone, 1000);
  gone.stderr.emit('data', 'bad flag');
  gone.emit('exit', 2);
  await rejects(() => exited, /exited 2: bad flag/);
  const missing = fake();
  const failed = untilLinked(missing, 1000);
  missing.emit('error', new Error('ENOENT'));
  await rejects(() => failed, /ENOENT/);
  await rejects(() => untilLinked(fake(), 5), /did not link in time/);
});

test('booting clones the template without its locks and cleans up on close', async () => {
  const { dir, slicc, remove } = scratch();
  const stub = stubSlicc();
  try {
    mkdirSync(join(dir, 'chrome'));
    writeFileSync(join(dir, 'chrome', 'Preferences'), '{}');
    writeFileSync(join(dir, 'chrome', 'SingletonLock'), '');
    const log = [];
    const seven = await boot({ slicc, template: dir, log: () => {} }, deps(stub, log));
    ok(existsSync(join(seven.home, 'chrome', 'Preferences')));
    ok(!existsSync(join(seven.home, 'chrome', 'SingletonLock')));
    await seven.shell('id', { user: 'cone', stdin: 'x' });
    is(stub.ran.at(-1), {
      script: 'id',
      cwd: '/home/cone',
      user: 'cone',
      tag: '{"kind":"agent","agentId":"cone:cone"}',
      stdin: 'x',
    });
    is(await seven.shell('false'), { status: 1, stdout: '', stderr: 'no' });
    is(stub.ran.at(-1), { script: 'false', cwd: '/root' });
    await seven.close();
    ok(!existsSync(seven.home));
    is(log, ['Browser.close', 'browser closed']);
  } finally {
    stub.restore();
    remove();
  }
});

test('a boot that cannot link leaves nothing behind', async () => {
  const stub = stubSlicc();
  let home;
  const failing = deps(stub);
  const launch = failing.launch;
  failing.launch = (options) => {
    home = join(options.userDataDir, '..');
    return launch(options);
  };
  try {
    await rejects(() => boot({ slicc: '/nonexistent/slicc', log: () => {} }, failing), /ENOENT/);
    ok(home && !existsSync(home));
  } finally {
    stub.restore();
  }
});

test('a browser that does not start leaves no profile behind', async () => {
  const stub = stubSlicc();
  let home;
  const failing = deps(stub);
  failing.launch = async ({ userDataDir }) => {
    home = join(userDataDir, '..');
    throw new Error('no Chrome');
  };
  try {
    await rejects(() => boot({ log: () => {} }, failing), /no Chrome/);
    ok(home && !existsSync(home));
  } finally {
    stub.restore();
  }
});

test('the template has the packages and stays until removed, or goes when they fail', async () => {
  const { slicc, remove } = scratch();
  const stub = stubSlicc();
  try {
    const ready = async ({ home }) => stub.calls.push(`ready ${existsSync(home)}`);
    const template = await prepare({ slicc, ready, log: () => {} }, deps(stub));
    is(stub.calls, ['install node', 'install bind', 'ready true']);
    ok(existsSync(template.dir));
    await template.remove();
    ok(!existsSync(template.dir));
    stub.model.updates.packages()[0].state = 'available';
    stub.model.updates.actPackage = async () => {
      throw new Error('registry down');
    };
    let home;
    const broken = deps(stub);
    const launch = broken.launch;
    broken.launch = (options) => {
      home = join(options.userDataDir, '..');
      return launch(options);
    };
    await rejects(() => prepare({ slicc, log: () => {} }, broken), /registry down/);
    ok(home && !existsSync(home));
  } finally {
    stub.restore();
    remove();
  }
});

test('a package that fails to install is tried once more, then named with its log', async () => {
  const stub = stubSlicc();
  const seven = { page: { evaluate: async (fn, ...args) => fn(...args) } };
  const [row] = stub.model.updates.packages();
  const install = stub.model.updates.actPackage;
  const failing = (times) => {
    let left = times;
    row.state = 'available';
    stub.calls.length = 0;
    stub.model.updates.actPackage = async (id) => {
      if (left === 0) return install(id);
      left -= 1;
      stub.calls.push(`failed ${id}`);
      row.log = 'ERR_PNPM_FETCH_503';
      throw new Error('pnpm stopped');
    };
  };
  try {
    failing(1);
    await installPackages(seven, [row.id]);
    is(stub.calls, [`failed ${row.id}`, `install ${row.id}`]);
    failing(9);
    await rejects(() => installPackages(seven, [row.id]), /pnpm stopped ERR_PNPM_FETCH_503/);
    is(stub.calls, [`failed ${row.id}`, `failed ${row.id}`]);
    failing(9);
    row.state = 'outdated';
    await installPackages(seven, [row.id]);
    is(stub.calls, []);
  } finally {
    stub.restore();
  }
});

test('a skill goes in as root, and a packaged one is added as a package', async () => {
  const seen = [];
  const seven = {
    shell: async (script, options) => {
      seen.push({ script, options });
      return { status: 0, stdout: 'demo\n', stderr: '' };
    },
  };
  const archive = Buffer.from('tar');
  await installSkill(seven, { skill: 'demo', archive, packaged: false });
  ok(!seen[0].script.includes('pnpm') && seen[0].options.stdin === 'dGFy');
  await installSkill(seven, { skill: 'demo', archive, packaged: true });
  ok(seen[1].script.includes('pnpm add file:/usr/share/skills/demo'));
  is(await installedSkills(seven), ['demo']);
  is(await sliccVersion(seven), 'demo');
  const broken = { shell: async () => ({ status: 2, stdout: 'disk full', stderr: '' }) };
  await rejects(() => installedSkills(broken), /listing skills exited 2: disk full/);
});

test('a skill is set up as the cone, and only where its GPU is', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const withGpu = (info) =>
    Object.defineProperty(globalThis, 'navigator', {
      value: info === undefined ? {} : { gpu: { requestAdapter: async () => info && { info } } },
      configurable: true,
    });
  const ran = [];
  const seven = {
    page: { evaluate: async (fn) => fn() },
    shell: async (script, options) => {
      ran.push([script, options.user]);
      return script === 'bad'
        ? { status: 3, stdout: '', stderr: 'no model' }
        : { status: 0, stdout: 'pulled' };
    },
  };
  const setUp = (gpu, setup = 'demo pull') => setUpSkill(seven, { skill: 'demo', setup, gpu });
  try {
    for (const info of [
      undefined,
      null,
      { vendor: 'google', architecture: 'swiftshader' },
      { vendor: 'x', architecture: 'y', isFallbackAdapter: true },
    ]) {
      withGpu(info);
      await rejects(() => setUp(true), /demo needs a GPU, and this browser has none/);
    }
    is(ran, []);
    await setUp(false);
    withGpu({ vendor: 'nvidia', architecture: 'ampere' });
    is(await setUp(true), 'pulled');
    is(await setUp(true, ''), '');
    is(ran, [
      ['demo pull', 'cone'],
      ['demo pull', 'cone'],
    ]);
    await rejects(() => setUp(false, 'bad'), /setting up demo exited 3: no model/);
  } finally {
    Object.defineProperty(globalThis, 'navigator', saved);
  }
});

test('Chrome needs flags for a GPU on Linux only', () => {
  is(browserOptions(false, 'linux'), {});
  is(browserOptions(true, 'darwin'), {});
  const { args, sandbox } = browserOptions(true, 'linux');
  is([args.includes('--use-vulkan=native'), sandbox], [true, false]);
});

test('the model account is sealed without a prompt and must be the asked model', async () => {
  const stub = stubSlicc();
  try {
    globalThis.sliccValueEntry = 'ask';
    await connectModel(stub, { model: MODEL, key: 'secret' });
    is(stub.calls, ['put AWS_BEARER_TOKEN_BEDROCK amazon-bedrock asking=false']);
    is(globalThis.sliccValueEntry, 'ask');
    await rejects(async () => {
      const wrong = { page: { evaluate: async () => ({ account: 'connected', model: 'haiku' }) } };
      await connectModel(wrong, { model: MODEL, key: 'secret' });
    }, /model account not ready.*haiku/);
  } finally {
    delete globalThis.sliccValueEntry;
    stub.restore();
  }
});

test('conversations load older messages, and spend covers every agent', async () => {
  const stub = stubSlicc();
  try {
    is(await spentSoFar(stub), 0.75);
    const agents = await conversations(stub);
    is(
      agents.map(({ id, messages }) => [id, messages.length]),
      [
        ['cone', 3],
        ['scoop', 1],
      ]
    );
    await stopAgents(stub);
    is(stub.calls, ['stop cone', 'stop scoop']);
    await installPackages(stub, ['jsh-browser']);
    is(stub.calls.length, 2);
  } finally {
    stub.restore();
  }
});

test('screenshots cover web tabs only and survive a tab that is gone', async () => {
  const page = (targetId, url, type = 'page') => ({ targetId, url, type });
  const client = {
    attach: async (id) => {
      if (id === 'gone') throw new Error('no such tab');
      return id;
    },
    send: async (method, _params, session) => {
      if (method === 'Target.getTargets')
        return {
          targetInfos: [
            page('a', 'https://example.com/'),
            page('gone', 'https://example.org/'),
            page('slow', 'https://example.net/'),
            page('own', 'https://seven.sliccy.ai/'),
            page('blank', 'about:blank'),
            page('w', 'https://example.com/w.js', 'worker'),
          ],
        };
      if (session === 'slow' || method === 'Target.detachFromTarget') throw new Error('busy');
      return { data: 'jpeg' };
    },
  };
  is(await screenshotTabs({ client }), [
    { url: 'https://example.com/', base64: 'jpeg', format: 'jpeg' },
  ]);
});

function promptable(stub, { slicc, dir }) {
  let frame = 0;
  return {
    slicc,
    port: 1,
    home: dir,
    page: stub.page,
    client: {
      attach: async () => 's',
      send: async (method) => {
        if (method === 'Target.getTargets')
          return { targetInfos: [{ targetId: 't', type: 'page', url: 'https://example.com/' }] };
        frame += 1;
        return { data: `frame ${frame}` };
      },
    },
  };
}

test('a prompt waits for slicc, keeps screenshots and reports a failed exit', async () => {
  const paths = scratch();
  const stub = stubSlicc();
  try {
    const seven = promptable(stub, paths);
    const limits = { runCap: 9, timeoutMs: 60_000, every: 50 };
    const good = await runPrompt(seven, 'slow', limits);
    is([good.status, good.settled, good.stopped], [0, true, null]);
    ok(good.seconds > 0.3 && good.screenshots.length > 0);
    ok(/^\d+ s https:\/\/example\.com\/$/.test(good.screenshots[0].label));
    const bad = await runPrompt(seven, 'fail', limits);
    is([bad.status, bad.stderr.trim()], [1, 'note']);
  } finally {
    stub.restore();
    paths.remove();
  }
});

test('a prompt over its cost cap stops the agents, and a hung one is ended', async () => {
  const paths = scratch();
  const stub = stubSlicc();
  try {
    const seven = promptable(stub, paths);
    const limits = { runCap: 0.5, timeoutMs: 200, graceMs: 100, every: 50 };
    const run = await runPrompt(seven, 'hang', limits);
    is([run.stopped, run.settled], ['cost', false]);
    ok(run.status !== 0 && stub.calls.includes('stop cone'));
  } finally {
    stub.restore();
    paths.remove();
  }
});
