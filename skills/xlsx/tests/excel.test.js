import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { run, tempDir } from './run.js';

const TAB = 'AB12CD34';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const SELECT = '$select=id,name,size,file,folder,webUrl,lastModifiedDateTime,parentReference';
const BOOK = new Uint8Array([80, 75, 3, 4, 0, 255]);

function jwt(claims) {
  const part = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(claims)}.sig`;
}
const HOUR = Math.floor(Date.now() / 1000) + 3600;
const TOKEN = jwt({ exp: HOUR, upn: 'ada@example.com', scp: 'Files.ReadWrite.All User.Read' });
const STALE = jwt({ exp: 1000, upn: 'ada@example.com', scp: '' });

const entry = (method, url, value) => ({
  request: { method, url, headers: value ? [{ name: 'Authorization', value }] : [] },
});
const har = (...entries) => JSON.stringify({ log: { version: '1.2', entries } });
const SIGNED_IN = har(
  entry('OPTIONS', `${GRAPH}/me`, 'Bearer pre.flight.x'),
  entry('GET', 'https://evil.example/graph.microsoft.com/', 'Bearer other.origin.x'),
  entry('GET', `${GRAPH}/me/photo/$value`, `Bearer ${TOKEN}`)
);

function emitter() {
  const on = {};
  return {
    on: (name, fn) => {
      on[name] = fn;
    },
    emit: (name, value) => on[name]?.(value),
  };
}

function browser({ recording = SIGNED_IN, ready = true, hang = false, onReady } = {}) {
  const calls = [];
  const holder = { args: null, killed: null, dir: null, mode: null };
  const answer = (stdout = '') => ({ stdout, stderr: '', exitCode: 0 });
  return {
    calls,
    holder,
    exec: {
      spawn: async (argv) => {
        calls.push(argv);
        if (argv[0] === 'xlsx') {
          fs.writeFileSync(argv[2], BOOK);
          holder.built = argv[2];
          return answer();
        }
        if (argv.includes('eval')) return answer('true\n');
        return answer(`Opened in new tab [targetId: ${TAB}]\n`);
      },
    },
    child_process: {
      spawn: (bin, args) => {
        const file = args[args.length - 1];
        Object.assign(holder, { bin, args, dir: path.dirname(file) });
        holder.mode = fs.statSync(holder.dir).mode & 0o777;
        const events = emitter();
        const child = {
          stdout: emitter(),
          stderr: emitter(),
          on: events.on,
          kill: (signal) => {
            holder.killed = signal;
          },
          stdin: {
            end: () => {
              if (recording) fs.writeFileSync(file, recording);
              if (!hang) events.emit('close', 0);
            },
          },
        };
        queueMicrotask(() => {
          if (!ready) {
            child.stderr.emit('data', 'no debugger');
            events.emit('close', 1);
            return;
          }
          child.stdout.emit('data', `${JSON.stringify({ event: 'ready', tab: TAB })}\n`);
          onReady?.();
        });
        return child;
      },
    },
  };
}

function graph(answers) {
  const seen = [];
  return {
    seen,
    fetch: async (url, { method, headers, body }) => {
      seen.push({ call: `${method} ${url}`, headers, body });
      const answer = answers[`${method} ${url}`];
      if (!answer) return Response.json({ error: { code: 'itemNotFound' } }, { status: 404 });
      return answer instanceof Uint8Array ? new Response(answer) : Response.json(answer);
    },
  };
}

async function excel(
  words,
  { tab = browser(), answers = {}, env = {}, token = TOKEN, signals } = {}
) {
  const home = tempDir();
  const cwd = process.cwd();
  const api = graph(answers);
  const saved = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) =>
    saved(fn, { 1500: 0, 8000: 50, 15000: 0 }[ms] ?? ms, ...rest);
  process.chdir(home);
  try {
    const r = await run('scripts/excel.jsh', words, {
      modules: { 'sliccy:exec': tab.exec, child_process: tab.child_process },
      env: { HOME: home, ...(token ? { EXCEL_GRAPH_TOKEN: token } : {}), ...env },
      fetch: api.fetch,
      signals,
    });
    const files = {};
    for (const rel of fs.readdirSync(home, { recursive: true })) {
      const stat = fs.statSync(path.join(home, rel));
      files[rel] = {
        mode: stat.mode & 0o777,
        bytes: stat.isFile() ? Array.from(fs.readFileSync(path.join(home, rel))) : null,
      };
    }
    return { ...r, home, files, tab, api, left: tab.holder.dir && fs.existsSync(tab.holder.dir) };
  } finally {
    globalThis.setTimeout = saved;
    process.chdir(cwd);
    fs.rmSync(home, { recursive: true, force: true });
  }
}

const STATE = path.join('.local', 'state', 'xlsx');
const cached = (r) => {
  const text = Buffer.from(r.files[path.join(STATE, 'excel-token.json')].bytes).toString();
  return JSON.parse(text);
};
const ME = {
  [`GET ${GRAPH}/me?$select=displayName,userPrincipalName,mail,jobTitle,id`]: {
    displayName: 'Ada',
    mail: 'ada@example.com',
    id: 'U1',
  },
};

test('the token is captured from a credentialed HAR, which is gone afterwards', async () => {
  const r = await excel(['whoami', '--json'], { token: null, answers: ME });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout).tokenExpires, new Date(HOUR * 1000).toISOString());
  is(r.api.seen[0].headers.Authorization, `Bearer ${TOKEN}`);
  const { holder, calls } = r.tab;
  is(holder.bin, 'playwright-cli');
  is(holder.args.slice(0, -1), [
    '-s',
    'excel-token',
    'har-start',
    '--tab',
    TAB,
    '--url-filter',
    'https://graph.microsoft.com/**',
    '--include-credentials',
  ]);
  is(holder.mode, 0o700, 'only the user can read the recording');
  is(r.left, false);
  const lines = calls.map((argv) => argv.slice(3).join(' '));
  is(lines[0], 'open about:blank');
  is(lines[1], `eval location.href = "https://excel.cloud.microsoft/" --tab ${TAB}`);
  is(lines[lines.length - 1], `tab-close --tab ${TAB}`);
  is(
    calls.some((argv) => argv[1] === '--version'),
    false,
    'no SLICC 6 probe'
  );
  ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN));
});

test('the token is cached 0600 in a 0700 state folder, and used until it is about to expire', async () => {
  const r = await excel(['whoami'], { token: null, answers: ME });
  is(cached(r), { token: TOKEN, exp: HOUR });
  is(r.files[STATE].mode, 0o700);
  is(r.files[path.join(STATE, 'excel-token.json')].mode, 0o600);
  is(
    Object.keys(r.files).filter((f) => f.endsWith('.tmp')),
    []
  );
  const xdg = tempDir();
  try {
    const dir = path.join(xdg, 'xlsx');
    fs.mkdirSync(dir, { mode: 0o755 });
    const file = path.join(dir, 'excel-token.json');
    fs.writeFileSync(file, JSON.stringify({ token: TOKEN, exp: HOUR }), { mode: 0o644 });
    const env = { XDG_STATE_HOME: xdg };
    const hit = await excel(['whoami'], { token: null, answers: ME, env });
    is(hit.exitCode, 0, hit.stderr);
    is(hit.tab.calls, [], 'the cached token needs no browser');
    const fresh = await excel(['whoami', '--refresh'], { token: null, answers: ME, env });
    is(fresh.tab.calls.length > 0, true);
    is(fs.statSync(file).mode & 0o777, 0o600);
    is(fs.statSync(dir).mode & 0o777, 0o700);
    fs.writeFileSync(file, JSON.stringify({ token: STALE, exp: 1000 }));
    const old = await excel(['whoami'], { token: null, answers: ME, env });
    is(old.api.seen[0].headers.Authorization, `Bearer ${TOKEN}`);
  } finally {
    fs.rmSync(xdg, { recursive: true, force: true });
  }
});

test('a capture that fails closes the tab and deletes the recording before it dies', async () => {
  for (const [options, why] of [
    [{ recording: har(entry('GET', `${GRAPH}/me`)) }, 'could not capture a Graph token'],
    [{ recording: null }, 'could not capture a Graph token'],
    [{ recording: '{"log"' }, 'the token capture failed'],
    [{ hang: true }, 'the HAR recording did not finish writing'],
    [{ ready: false }, 'could not start a HAR recording:\nno debugger'],
  ]) {
    const r = await excel(['ls', '--json'], { token: null, tab: browser(options) });
    is(r.exitCode, 1, why);
    ok(r.stderr.includes(why), r.stderr);
    is(r.stdout, '');
    is(r.left, false, 'no recording is left');
    is(r.tab.holder.killed, 'SIGKILL');
    const last = r.tab.calls[r.tab.calls.length - 1];
    is(last.slice(3), ['tab-close', '--tab', TAB]);
    ok(!r.stderr.includes(TOKEN));
    is(r.api.seen, []);
  }
});

const closes = (tab) => tab.calls.filter((argv) => argv.includes('tab-close'));

test('a signal during the capture deletes the recording and closes the tab', async () => {
  const pending = () => new Promise(() => {});
  const broken = async () => ({ stdout: '', stderr: 'interrupted', exitCode: 130 });
  for (const [signal, code, step, rest, close] of [
    ['SIGINT', 130, 'eval', pending],
    ['SIGTERM', 143, 'eval', pending],
    ['SIGHUP', 129, 'eval', pending],
    ['SIGINT', 130, 'eval', broken],
    ['SIGINT', 130, 'eval', pending, pending],
    ['SIGINT', 130, 'open'],
  ]) {
    const signals = {};
    const tab = browser();
    const spawn = tab.exec.spawn;
    let sent = false;
    tab.exec.spawn = async (argv) => {
      if (argv.includes('tab-close')) {
        await new Promise((r) => setImmediate(r));
        const answer = await spawn(argv);
        return close ? close() : answer;
      }
      if (!argv.includes(step)) return spawn(argv);
      if (!sent) {
        sent = true;
        if (tab.holder.dir) fs.writeFileSync(path.join(tab.holder.dir, 'capture.har'), SIGNED_IN);
        await new Promise((r) => setImmediate(r));
        signals[signal]();
      }
      return rest ? rest() : spawn(argv);
    };
    const r = await excel(['ls'], { token: null, tab, signals });
    is([r.exitCode, r.stdout, r.stderr], [code, '', ''], `${signal} during ${step}`);
    is(closes(tab), [['playwright-cli', '-s', 'excel-token', 'tab-close', '--tab', TAB]]);
    is(tab.holder.killed ?? null, step === 'open' ? null : 'SIGKILL');
    ok(!r.left);
    is(r.api.seen, []);
  }
});

test('after a capture, a signal has its default effect again', async () => {
  const signals = {};
  const r = await excel(['whoami'], { token: null, answers: ME, signals });
  is(r.exitCode, 0, r.stderr);
  is(closes(r.tab).length, 1);
  is(Object.keys(signals), []);
});

const PLAYWRIGHT = `#!/bin/bash
echo "$*" >> "$LOG"
case " $* " in
  *' open '*) echo 'Opened in new tab [targetId: ${TAB}]' ;;
  *' har-start '*) echo '{"event":"ready"}'; read -r _ ;;
  *' eval '*) echo false ;;
esac
`;

async function interrupted(signal) {
  const root = tempDir();
  const log = path.join(root, 'log');
  const tmp = path.join(root, 'tmp');
  fs.mkdirSync(tmp);
  fs.writeFileSync(path.join(root, 'playwright-cli'), PLAYWRIGHT, { mode: 0o755 });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  const child = spawn('jsh', [path.resolve('scripts/excel.jsh'), 'ls'], {
    stdio: 'ignore',
    env: {
      ...process.env,
      EXCEL_GRAPH_TOKEN: '',
      HOME: root,
      XDG_STATE_HOME: path.join(root, 'state'),
      TMPDIR: tmp,
      LOG: log,
      PATH: `${root}:${process.env.PATH}`,
    },
  });
  const ended = new Promise((resolve) => child.on('close', (code, by) => resolve(by ?? code)));
  for (let i = 0; i < 300 && !calls().some((line) => line.includes(' eval ')); i++)
    await new Promise((r) => setTimeout(r, 50));
  child.kill(signal);
  const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
  const code = await ended;
  clearTimeout(timer);
  const result = { code, last: calls().pop(), left: fs.readdirSync(tmp) };
  fs.rmSync(root, { recursive: true, force: true });
  return result;
}

test('excel in a real jsh closes its tab when it gets SIGINT or SIGTERM', {
  timeout: 90000,
}, async () => {
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ]) {
    const r = await interrupted(signal);
    is(r, { code, last: `-s excel-token tab-close --tab ${TAB}`, left: [] });
  }
});

test('upload PUTs the bytes, and download writes them', async () => {
  const item = { id: 'I1', name: 'Q3.xlsx', size: 6, webUrl: 'https://x.test/Q3' };
  const put = `PUT ${GRAPH}/me/drive/root:/R%26D/Q3.xlsx:/content?${SELECT}`;
  const up = await excel(
    ['new', '/R&D/Q3.xlsx', '--data', "[['it's']]", '--sheet', 'S 1', '--json'],
    {
      answers: { [put]: item },
    }
  );
  is(up.exitCode, 0, up.stderr);
  is(JSON.parse(up.stdout), item);
  is(
    up.api.seen.map((s) => s.call),
    [`GET ${GRAPH}/me/drive/root:/R%26D/Q3.xlsx?${SELECT}`, put],
    'a new file needs no --confirm'
  );
  is(Array.from(up.api.seen[1].body), Array.from(BOOK));
  is(up.api.seen[1].headers['Content-Type'], 'application/octet-stream');
  const [create] = up.tab.calls;
  is(create.slice(0, 2), ['xlsx', 'create']);
  is(create.slice(3), ['--data', "[['it's']]", '--sheet', 'S 1']);
  is(fs.existsSync(path.dirname(create[2])), false, 'the temporary workbook is gone');

  const down = await excel(['download', 'Q3.xlsx', '--out', 'local copy.xlsx', '--json'], {
    answers: {
      [`GET ${GRAPH}/me/drive/root:/Q3.xlsx?$select=id,name,size,folder`]: item,
      [`GET ${GRAPH}/me/drive/root:/Q3.xlsx:/content`]: BOOK,
    },
  });
  is(down.exitCode, 0, down.stderr);
  is(down.files['local copy.xlsx'].bytes, Array.from(BOOK));
  is(JSON.parse(down.stdout), {
    file: path.join(down.home, 'local copy.xlsx'),
    id: 'I1',
    name: 'Q3.xlsx',
    size: 6,
  });
});

test('a boolean flag before the target does not swallow it', async () => {
  const r = await excel(['info', '--json', '--id', '01ABC'], {
    answers: { [`GET ${GRAPH}/me/drive/items/01ABC?${SELECT}`]: { id: '01ABC', name: 'a' } },
  });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), { id: '01ABC', name: 'a' });
});

test('open passes the URL as one argument, and reports with --json', async () => {
  const webUrl = "https://x.test/it's?a=1&b=$(id)";
  const open = await excel(['open', 'Q3.xlsx', '--json'], {
    answers: {
      [`GET ${GRAPH}/me/drive/root:/Q3.xlsx?$select=name,webUrl`]: { name: 'Q3.xlsx', webUrl },
    },
  });
  is(open.exitCode, 0, open.stderr);
  is(open.tab.calls, [['playwright-cli', 'open', webUrl]]);
  is(JSON.parse(open.stdout), { name: 'Q3.xlsx', webUrl });
});

const FOLDER = {
  id: '01FOLDER!7',
  name: 'Reports',
  size: 2048,
  folder: { childCount: 3 },
  webUrl: 'https://x.test/Reports',
  lastModifiedDateTime: '2026-01-02T03:04:05Z',
};
const meta = (rel, fields = SELECT) => `GET ${GRAPH}/me/drive/root:/${rel}?${fields}`;
const calls = (r) => r.api.seen.map((s) => s.call);
const REMOVE = {
  [meta('Reports', `${SELECT},root`)]: FOLDER,
  [`DELETE ${GRAPH}/me/drive/items/01FOLDER!7`]: {},
  [`DELETE ${GRAPH}/me/drive/root:/Reports`]: {},
};

test('rm without --confirm shows the item, sends no DELETE and exits 1', async () => {
  for (const name of ['rm', 'del', 'delete']) {
    const r = await excel([name, '/Reports'], { answers: REMOVE });
    is(calls(r), [meta('Reports', `${SELECT},root`)]);
    is(r.exitCode, 1);
    for (const fact of ['would delete', 'dir', 'Reports', '3 item(s)', '2.0KB', '01FOLDER!7'])
      ok(r.stdout.includes(fact), fact);
    ok(r.stderr.includes("excel rm --id '01FOLDER!7' --confirm"), r.stderr);
  }
  const json = await excel(['rm', '/Reports', '--json'], { answers: REMOVE });
  is(calls(json), [meta('Reports', `${SELECT},root`)]);
  is(json.exitCode, 1);
  is(JSON.parse(json.stdout), { dryRun: true, action: 'delete', item: FOLDER });
});

test('rm --confirm deletes the item it looked up, by id', async () => {
  const r = await excel(['rm', '/Reports', '--confirm', '--json'], { answers: REMOVE });
  is(r.exitCode, 0, r.stderr);
  is(calls(r), [meta('Reports', `${SELECT},root`), `DELETE ${GRAPH}/me/drive/items/01FOLDER!7`]);
  is(JSON.parse(r.stdout), { deleted: '/Reports', id: '01FOLDER!7', name: 'Reports' });
});

test('rm --confirm refuses the root of the drive, a second target and a missing item', async () => {
  const root = { ...FOLDER, name: 'root', root: {} };
  const answers = {
    [`GET ${GRAPH}/me/drive/root?${SELECT},root`]: root,
    [`DELETE ${GRAPH}/me/drive/root`]: {},
    [`DELETE ${GRAPH}/me/drive/items/01FOLDER!7`]: {},
    [`DELETE ${GRAPH}/me/drive/root:/My`]: {},
    [`DELETE ${GRAPH}/me/drive/root:/gone.xlsx`]: {},
  };
  for (const [words, why] of [
    [['/'], 'the root of the drive'],
    [['My', 'File.xlsx'], 'takes one target'],
    [['gone.xlsx'], 'graph 404'],
  ]) {
    const r = await excel(['rm', ...words, '--confirm', '--json'], { answers });
    is(r.exitCode, 1, why);
    ok(r.stderr.includes(why), r.stderr);
    is(r.stdout, '');
    is(
      calls(r).filter((call) => !call.startsWith('GET ')),
      []
    );
  }
});

test('upload and new replace an existing file only with --confirm', async () => {
  const old = { ...FOLDER, id: 'I1', name: 'Q3.xlsx', folder: undefined, file: {} };
  const put = `PUT ${GRAPH}/me/drive/root:/Q3.xlsx:/content?${SELECT}`;
  const answers = { [meta('Q3.xlsx')]: old, [put]: { id: 'I1', name: 'Q3.xlsx', size: 6 } };
  const dir = tempDir();
  try {
    const local = path.join(dir, 'Q3.xlsx');
    fs.writeFileSync(local, BOOK);
    for (const words of [
      ['upload', local],
      ['new', 'Q3.xlsx', '--data', '[]'],
    ]) {
      const held = await excel(words, { answers });
      is(calls(held), [meta('Q3.xlsx')]);
      is(held.exitCode, 1);
      for (const fact of ['would replace', 'Q3.xlsx', '2.0KB', '(6B)'])
        ok(held.stdout.includes(fact), fact);
      ok(held.stderr.includes('--confirm'), held.stderr);
      const json = await excel([...words, '--json'], { answers });
      is(json.exitCode, 1);
      is(JSON.parse(json.stdout), {
        dryRun: true,
        action: 'replace',
        item: JSON.parse(JSON.stringify(old)),
      });
      const sent = await excel([...words, '--confirm', '--json'], { answers });
      is(sent.exitCode, 0, sent.stderr);
      is(calls(sent), [put]);
      is(JSON.parse(sent.stdout).id, 'I1');
    }
    const folder = await excel(['upload', local, '/Reports'], {
      answers: { [meta('Reports')]: FOLDER },
    });
    is(folder.exitCode, 1);
    ok(folder.stderr.includes('/Reports is a folder'), folder.stderr);
    is(calls(folder), [meta('Reports')]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('upload stops when it cannot tell whether the file exists', async () => {
  const tab = browser();
  const seen = [];
  const dir = tempDir();
  try {
    const local = path.join(dir, 'Q3.xlsx');
    fs.writeFileSync(local, BOOK);
    const r = await run('scripts/excel.jsh', ['upload', local], {
      modules: { 'sliccy:exec': tab.exec, child_process: tab.child_process },
      env: { HOME: dir, EXCEL_GRAPH_TOKEN: TOKEN },
      fetch: async (_url, { method }) => {
        seen.push(method);
        return Response.json({ error: { code: 'busy' } }, { status: method === 'GET' ? 503 : 200 });
      },
    });
    is(r.exitCode, 1);
    ok(r.stderr.includes('graph 503'), r.stderr);
    is(seen, ['GET']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('token shows the account, and only --reveal prints the token', async () => {
  const plain = await excel(['token']);
  is(plain.exitCode, 0, plain.stderr);
  ok(plain.stdout.includes('ada@example.com'));
  const json = await excel(['token', '--json']);
  is(JSON.parse(json.stdout), {
    account: 'ada@example.com',
    expires: new Date(HOUR * 1000).toISOString(),
    scopes: ['Files.ReadWrite.All', 'User.Read'],
  });
  for (const r of [plain, json]) ok(!`${r.stdout}${r.stderr}`.includes(TOKEN));
  const captured = await excel(['token', '--reveal'], { token: null });
  is(captured.stdout, `${TOKEN}\n`);
  const stale = browser({ recording: har(entry('GET', `${GRAPH}/me`, `Bearer ${STALE}`)) });
  for (const [words, options] of [
    [['token', '--reveal', '--token', TOKEN], { token: null }],
    [['token', '--reveal'], { token: null, tab: stale }],
    [['token'], { token: STALE }],
    [['token', '--quiet']],
  ]) {
    const r = await excel(words, options);
    is(r.exitCode, 1, words.join(' '));
    is(r.stdout, '');
    ok(!r.stderr.includes(TOKEN) && !r.stderr.includes(STALE));
  }
});

test('token --reveal never repeats the token in EXCEL_GRAPH_TOKEN', async () => {
  for (const extra of [[], ['--json'], ['--refresh']]) {
    const r = await excel(['token', '--reveal', ...extra]);
    is(r.exitCode, 1);
    is(r.stdout, '');
    ok(r.stderr.includes('Unset that variable'), r.stderr);
    ok(!r.stderr.includes(TOKEN));
    is(r.tab.calls, [], 'no capture is started');
  }
});

test('failures exit 1 with nothing on stdout, also with --json', async () => {
  for (const [words, why] of [
    [['info', 'gone.xlsx', '--json'], 'graph 404'],
    [['upload', 'none.xlsx', '--json'], 'no such local file: none.xlsx'],
    [['download', '--json'], 'a path or id is required'],
    [['new', 'a.xlsx', '--json'], '--data is required'],
    [['bogus'], 'unknown command "bogus"'],
  ]) {
    const r = await excel(words);
    is(r.exitCode, 1, words.join(' '));
    ok(r.stderr.startsWith(`Error: ${why}`), r.stderr);
    is(r.stdout, '');
  }
});
