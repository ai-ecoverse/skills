import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeFs } from './node-fs.js';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/bluebubbles');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

export const HOME = '/home/tester';
export const DIR = `${HOME}/.bluebubbles-watches`;
export const PASSWORD = 'sup3r-s3cret-pw';
export const GATEWAY = 'https://ntfy.sliccy.ai';
const SERVER = 'https://bb.example';
const REQUEST_LIMIT_MS = 30000;
export const JOB =
  "# name: bluebubbles-watch\n@reboot ntfy sub bluebubbles 'bluebubbles watch-event'\n";
export const stateFile = (id) => `${DIR}/${id}.json`;
export const lickFile = (name) => `${HOME}/.slicc/webhooks/${name}.json`;

const ok = (stdout = '', stderr = '') => ({ stdout, stderr, exitCode: 0 });
const bad = (stderr, exitCode = 1) => ({ stdout: '', stderr, exitCode });
const httpError = (status, message) =>
  Object.assign(new Error(`HTTP ${status}`), { status, body: { message } });

export function world(seed = {}) {
  const vfs = nodeFs({
    [`${HOME}/.bluebubbles.json`]: JSON.stringify({
      url: 'https://bb.example',
      passwordFile: `${HOME}/.bb-password`,
    }),
    [`${HOME}/.bb-password`]: `${PASSWORD}\n`,
    ...(seed.files || {}),
  });
  const w = {
    vfs,
    log: [],
    hooks: new Map(),
    bb: new Map((seed.bbHooks || []).map((h) => [h.id, h])),
    nextBbId: 77,
    bbFails: seed.bbFails || null,
    crontab: seed.crontab ?? null,
    subscribers: [...(seed.subscribers || [])],
    started: [],
    sent: [],
    fetched: [],
    dying: [],
    slept: 0,
    fails: { ...(seed.fails || {}) },
    attachments: seed.attachments || {},
  };
  const rename = vfs.promises.rename;
  vfs.promises.rename = async (a, b) => {
    if (w.fails.rename) throw new Error(w.fails.rename);
    w.log.push(`persist ${path.basename(b)}`);
    return rename(a, b);
  };

  const slicc = ([sub, op, name, ...rest]) => {
    if (w.fails.slicc) return w.fails.slicc;
    if (sub === 'setup') return ok('', 'slicc: ntfy already uses https://ntfy.sliccy.ai\n');
    if (op === 'list') {
      if (w.fails.hookList) return bad(w.fails.hookList);
      return ok(`${JSON.stringify({ hooks: [...w.hooks.values()] })}\n`);
    }
    if (op === 'add') {
      const topic = rest[0] === '--topic' ? rest[1] : name;
      const signed = rest.some((arg) => arg.startsWith('--secret'));
      const url = `${GATEWAY}/hook/url-of-${name}`;
      w.hooks.set(name, { name, topic, url, signed });
      return ok(`${url}\n`);
    }
    if (op === 'rm') {
      if (w.fails.hookRm) return bad(w.fails.hookRm);
      if (!w.hooks.delete(name)) return bad(`slicc ntfy: there's no hook named ${name}\n`);
      return ok();
    }
    return bad('slicc ntfy: unexpected call', 2);
  };

  const shell = ([, , script, , ...args]) => {
    if (script === 'command -v ntfy') return w.fails.ntfy ? bad('') : ok('/usr/bin/ntfy\n');
    if (script.startsWith('pgrep ')) {
      if (w.fails.pgrep) return w.fails.pgrep;
      w.pgrepPattern = args[0];
      return w.subscribers.length ? ok(`${w.subscribers.join('\n')}\n`) : bad('');
    }
    if (script.startsWith('kill ')) {
      w.dying = args;
      return ok();
    }
    if (script.endsWith('& echo $!')) {
      w.started.push({ script, log: args[0] });
      w.subscribers.push('700');
      return ok('700\n');
    }
    return bad(`unexpected sh -c ${script}`, 2);
  };

  w.run = (argv, stdin) => {
    w.log.push(argv.join(' '));
    if (argv[0] === 'slicc') return slicc(argv.slice(2));
    if (argv[0] === 'sh') return shell(argv);
    if (argv[0] === 'crontab' && argv[1] === '-l') {
      return w.crontab === null ? bad('no crontab for tester\n') : ok(w.crontab);
    }
    if (argv[0] === 'crontab') {
      if (w.fails.crontab) return bad(w.fails.crontab);
      w.crontab = stdin;
      return ok();
    }
    if (argv[0] === 'agent') {
      w.sent.push({ argv, stdin });
      return w.fails.agent || ok();
    }
    if (argv[0] === 'env') return ok('from the child\n');
    return bad(`${argv[0]}: command not found`, 127);
  };

  const request = (method, { pathname: apiPath, searchParams }, body) => {
    w.log.push(`${method} ${apiPath}`);
    if (w.bbFails) {
      const err = w.bbFails(method, apiPath, body);
      if (err) throw err;
    }
    if (searchParams.get('password') !== PASSWORD) throw httpError(401, 'Unauthorized');
    if (method === 'POST' && apiPath === '/api/v1/webhook') {
      const known = [...w.bb.values()].find((h) => h.url === body.url);
      const hook = known || { id: w.nextBbId++, ...body };
      w.bb.set(hook.id, hook);
      return { status: 200, data: hook };
    }
    const id = Number(/^\/api\/v1\/webhook\/(\d+)$/.exec(apiPath)?.[1]);
    if (method === 'DELETE' && id) {
      if (!w.bb.delete(id)) throw httpError(404, 'Webhook does not exist!');
      return { status: 200 };
    }
    throw httpError(404, 'no such route');
  };
  const reply = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  w.fetch = async (at, { method = 'GET', body, redirect } = {}) => {
    if (redirect !== 'error') throw new Error(`${at} could be redirected`);
    const url = new URL(at);
    if (url.origin === SERVER) {
      try {
        return reply(request(method, url, body && JSON.parse(body)));
      } catch (err) {
        if (!err.status) throw err;
        return reply(err.body, err.status);
      }
    }
    w.fetched.push(at);
    const file = w.attachments[at];
    return file === undefined ? new Response('gone', { status: 404 }) : new Response(file);
  };
  return w;
}

export { httpError };

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (const arg of args) {
    const flag = /^--?([^=]+)(?:=([\s\S]*))?$/.exec(arg);
    if (flag) flags[flag[1]] = flag[2] ?? true;
    else positional.push(arg);
  }
  return { positional, flags, subcommand: positional[0] };
}

export async function bluebubbles(w, args, env = {}) {
  const stdout = [];
  const stderr = [];
  const out = [];
  let ended = null;
  let end;
  const exited = new Promise((resolve) => {
    end = resolve;
  });
  const exit = (exitCode) => {
    ended ??= { exitCode };
    end();
    throw new Error('ran on after process.exit');
  };
  const never = () => new Promise(() => {});
  const live =
    (fn) =>
    async (...a) =>
      ended ? never() : fn(...a);
  const print = (sink) => (text) => {
    if (!ended) sink.push(String(text));
  };

  const exec = live((command) =>
    command === 'command -v fnox' ? ok('/usr/bin/fnox\n') : bad(`${command}: not found`, 127)
  );
  exec.spawn = live((argv) => w.run(argv));
  exec.start = (argv) => {
    let stdin = '';
    let finish;
    const closed = new Promise((resolve) => {
      finish = resolve;
    });
    return {
      stdin: {
        write: (chunk) => {
          stdin += chunk;
        },
        end: () => finish(),
      },
      done: closed.then(live(() => w.run(argv, stdin))),
    };
  };
  const promises = Object.fromEntries(
    Object.entries(w.vfs.promises).map(([name, fn]) => [name, live(fn)])
  );
  const stubs = {
    crypto,
    fs: { ...w.vfs, promises },
    os: { homedir: () => HOME },
    path,
    'sliccy:cli': {
      die: (message, { prefix = 'Error', exitCode = 1 } = {}) => {
        print(stderr)(`${prefix}: ${message}`);
        exit(exitCode);
      },
      help: (text) => {
        print(stdout)(text);
        exit(0);
      },
      out: (value) => {
        if (!ended) out.push(value);
      },
    },
    'sliccy:color': new Proxy({}, { get: () => String }),
    'sliccy:fmt': { trunc: (text, n) => String(text).slice(0, n), date: String },
    'sliccy:exec': { exec },
  };
  const argv = ['jsh', SCRIPT, ...args];
  argv.parseFlags = () => parseFlags(args);
  const proc = {
    argv,
    env: { HOME, ...env },
    exit,
    stdout: { write: print(stdout) },
    stderr: { write: print(stderr) },
  };
  const source = fs.readFileSync(SCRIPT, 'utf8').replace(/^#![^\n]*/, '');
  const sleep = (fn, ms) => {
    if (ms === REQUEST_LIMIT_MS) return;
    w.slept += ms;
    if (w.slept >= 5000 && !w.fails.kill) {
      w.subscribers = w.subscribers.filter((pid) => !w.dying.includes(pid));
    }
    queueMicrotask(fn);
  };
  const main = new AsyncFunction('require', 'process', 'console', 'fetch', 'setTimeout', source)(
    (id) => {
      if (id in stubs) return stubs[id];
      throw new Error(`unexpected require(${id})`);
    },
    proc,
    { log: print(stdout), error: print(stderr) },
    live(w.fetch),
    sleep
  );
  await Promise.race([
    exited,
    main.catch((err) => {
      if (!ended) throw err;
    }),
  ]);
  return {
    exitCode: ended ? ended.exitCode : 0,
    stdout: stdout.join('\n'),
    stderr: stderr.join('\n'),
    json: out[0],
  };
}

export const json = (w, file) => {
  const text = w.vfs.text(file);
  return text === undefined ? undefined : JSON.parse(text);
};

export function event(hook, payload, extra = {}) {
  return JSON.stringify({
    id: 'msg123456789',
    time: 1,
    event: 'message',
    topic: 'bluebubbles',
    message: JSON.stringify(payload),
    headers: { 'content-type': 'application/json' },
    verified: false,
    hook,
    ...extra,
  });
}
