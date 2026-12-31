import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fail } from 'tst';
import * as _assignFieldMod from '../scripts/assign-field.js';
import * as _prEditMod from '../scripts/pr-edit.js';
import * as _prWatchFilterMod from '../scripts/pr-watch-filter.js';
import * as _prWatchNtfyMod from '../scripts/pr-watch-ntfy.js';
import { nodeFs } from './node-fs.js';
import { away, network } from './redirects.js';
import { exitGate, readScript } from './seven.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const target = path.resolve(__dirname, '../scripts/gh.jsh');
const source = readScript(target);
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

export const HOME = '/home/tester';
export const STATE = `${HOME}/.state/gh`;
export const CLIENT_YML = `${HOME}/.config/ntfy/client.yml`;
export const TOKEN_LINES = 'default-host: https://ntfy.sliccy.ai\ndefault-token: tk_faketoken\n';
export const webhookFile = (name) => `${HOME}/.slicc/webhooks/${name}.json`;
export const stateFile = (name) => `${STATE}/watch/${name}.json`;

class Exit extends Error {
  constructor(message, exitCode) {
    super(message);
    this.name = 'Exit';
    this.exitCode = exitCode;
  }
}

const ok = (stdout = '') => ({ stdout, stderr: '', exitCode: 0 });
const bad = (stderr, exitCode = 1) => ({ stdout: '', stderr, exitCode });

export function pull(number, extra = {}) {
  return {
    number,
    state: 'open',
    head: { ref: `topic-${number}`, sha: `sha${number}`, repo: { id: 1234 } },
    ...extra,
  };
}

export function world(seed = {}) {
  const vfs = nodeFs(seed.files || {});
  const w = {
    vfs,
    spawned: [],
    started: [],
    gateway: new Map((seed.gatewayHooks || []).map((h) => [h.name, { ...h }])),
    gatewaySecrets: new Map(),
    nextHook: 1,
    github: { hooks: (seed.githubHooks || []).map((h) => ({ ...h })), nextId: 900, writes: [] },
    pulls: seed.pulls || { 42: pull(42), 43: pull(43) },
    crontab: seed.crontab === undefined ? null : seed.crontab,
    crontabInstalls: [],
    fromConfig: [...(seed.fromConfig || [])],
    nextPid: 700,
    killed: [],
    sent: [],
    fetched: [],
    tokenCalls: [],
    noNtfy: !!seed.noNtfy,
    noSlicc: !!seed.noSlicc,
    failGithubPost: seed.failGithubPost || null,
    agentExit: seed.agentExit || 0,
    attachments: seed.attachments || {},
  };

  const slicc = (args, stdin) => {
    if (w.noSlicc) return bad('sh: slicc: not found', 127);
    const [sub, op, name] = args;
    if (sub === 'setup') {
      if (!vfs.files[CLIENT_YML]) {
        vfs.files[CLIENT_YML] = new TextEncoder().encode(TOKEN_LINES);
        vfs.modes[CLIENT_YML] = 0o600;
      }
      return { stdout: '', stderr: 'slicc: ntfy now uses https://ntfy.sliccy.ai\n', exitCode: 0 };
    }
    if (sub === 'hook' && op === 'list') {
      const hooks = [...w.gateway.values()].map(({ name, topic, url, signed, created }) => ({
        name,
        topic,
        url,
        signed,
        created,
      }));
      return ok(`${JSON.stringify({ hooks })}\n`);
    }
    if (sub === 'hook' && op === 'add') {
      if (w.gateway.has(name)) return bad(`slicc ntfy: a hook named ${name} already exists\n`);
      const secret = args[3] === '--secret-file' && args[4] === '-' ? String(stdin) : null;
      const hook = {
        name,
        topic: name,
        url: `https://ntfy.sliccy.ai/hook/h${w.nextHook++}`,
        signed: !!secret,
        created: 1,
      };
      w.gateway.set(name, hook);
      w.gatewaySecrets.set(name, secret);
      return ok(`${hook.url}\n`);
    }
    if (sub === 'hook' && op === 'rm') {
      if (!w.gateway.delete(name)) return bad(`slicc ntfy: there's no hook named ${name}\n`);
      return { stdout: '', stderr: `slicc: deleted the hook ${name}\n`, exitCode: 0 };
    }
    return bad('slicc ntfy: unexpected call', 2);
  };

  const shell = (argv) => {
    const script = argv[2];
    if (script === 'command -v ntfy') return w.noNtfy ? bad('', 1) : ok('/usr/bin/ntfy\n');
    if (script.startsWith('pgrep ')) {
      w.pgrepPattern = argv[4];
      return w.fromConfig.length ? ok(`${w.fromConfig.join('\n')}\n`) : bad('', 1);
    }
    if (script.startsWith('ntfy sub --from-config')) {
      const pid = String(w.nextPid++);
      w.started.push({ pid, log: argv[4], script });
      w.fromConfig.push(pid);
      return ok(`${pid}\n`);
    }
    if (script === 'kill "$@"') {
      const pids = argv.slice(4);
      w.killed.push(pids);
      w.fromConfig = w.fromConfig.filter((pid) => !pids.includes(pid));
      return ok();
    }
    return bad(`unexpected sh -c ${script}`, 2);
  };

  w.spawn = (argv, stdin) => {
    w.spawned.push(stdin === undefined ? { argv } : { argv, stdin });
    if (argv[0] === 'slicc' && argv[1] === 'ntfy') return slicc(argv.slice(2), stdin);
    if (argv[0] === 'sh' && argv[1] === '-c') return shell(argv);
    if (argv[0] === 'crontab' && argv[1] === '-l') {
      return w.crontab === null ? bad('no crontab for tester\n') : ok(w.crontab);
    }
    if (argv[0] === 'crontab' && argv[1] === '-') {
      w.crontab = String(stdin);
      w.crontabInstalls.push(w.crontab);
      return ok();
    }
    if (argv[0] === 'agent' && argv[1] === 'send') {
      w.sent.push({ argv, stdin });
      return w.agentExit ? bad('agent: no such webhook\n', w.agentExit) : ok();
    }
    return bad(`unexpected ${argv.join(' ')}`, 127);
  };

  const hooksPath = /^\/repos\/([^/]+\/[^/]+)\/hooks(?:\/(\d+))?$/;
  w.api = {
    get: async (p) => {
      const pulled = /\/pulls\/(\d+)$/.exec(p);
      if (pulled) {
        const pr = w.pulls[pulled[1]];
        if (!pr) throw { status: 404, body: { message: 'Not Found' } };
        return pr;
      }
      if (hooksPath.test(p)) return w.github.hooks.map((h) => ({ ...h, config: { ...h.config } }));
      throw { status: 404, body: { message: 'Not Found' } };
    },
    post: async (p, options) => {
      w.github.writes.push({ method: 'post', path: p, body: options.body });
      if (!hooksPath.test(p)) return fail(`unexpected POST ${p}`);
      if (w.failGithubPost) throw { status: 422, body: { message: w.failGithubPost } };
      const hook = {
        id: w.github.nextId++,
        ...options.body,
        config: { ...options.body.config, secret: '********' },
      };
      w.github.secrets = { ...(w.github.secrets || {}), [hook.id]: options.body.config.secret };
      w.github.hooks.push(hook);
      return hook;
    },
    patch: async (p, options) => {
      w.github.writes.push({ method: 'patch', path: p, body: options.body });
      const id = Number(hooksPath.exec(p)?.[2]);
      const hook = w.github.hooks.find((h) => h.id === id);
      if (!hook) throw { status: 404, body: { message: 'Not Found' } };
      Object.assign(hook, options.body, {
        config: { ...hook.config, ...(options.body.config || {}) },
      });
      if (options.body.config)
        w.github.secrets = { ...w.github.secrets, [id]: options.body.config.secret };
      return { ...hook };
    },
    delete: async (p) => {
      w.github.writes.push({ method: 'delete', path: p });
      const id = Number(hooksPath.exec(p)?.[2]);
      const before = w.github.hooks.length;
      w.github.hooks = w.github.hooks.filter((h) => h.id !== id);
      if (w.github.hooks.length === before) throw { status: 404, body: { message: 'Not Found' } };
      return {};
    },
    put: async (p) => fail(`unexpected PUT ${p}`),
  };

  const github = network(async (url, { method, body }) => {
    if (seed.redirect) return away();
    if (seed.githubBusy > 0) {
      seed.githubBusy--;
      return new Response('{}', { status: 503, headers: { 'retry-after': '0.01' } });
    }
    try {
      const made = await w.api[method.toLowerCase()](new URL(url).pathname, {
        body: JSON.parse(body),
      });
      return Response.json(made);
    } catch (e) {
      if (!e.status) throw e;
      return Response.json(e.body, { status: e.status });
    }
  }, seed.redirect);
  w.githubCalls = github.calls;

  w.fetch = async (url, init) => {
    if (String(url).startsWith('https://api.github.com/')) return github.fetch(url, init);
    w.fetched.push(String(url));
    const body = w.attachments[url];
    if (body === undefined) return new Response('no such file', { status: 404 });
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return w;
}

export async function runGh(w, args, env = {}) {
  const stdout = [];
  const stderr = [];
  const gate = exitGate(
    (message, exitCode) => new Exit(message, exitCode),
    () => [stdout, stderr]
  );
  const cli = {
    die: (message, options) => {
      stderr.push(`${options?.prefix ?? 'Error'}: ${String(message)}`);
      gate.exit(String(message), options?.exitCode ?? 1);
    },
    help: (message) => {
      stdout.push(String(message));
      gate.exit('help', 0);
    },
    out: (value) => stdout.push(JSON.stringify(value)),
    warn: (message) => stderr.push(String(message)),
  };
  const color = new Proxy({}, { get: () => (value) => String(value) });
  const fmt = new Proxy(
    { date: (value) => String(value), table: (rows) => rows.map((r) => r.join(' ')).join('\n') },
    { get: (object, key) => object[key] || ((value) => String(value)) }
  );
  const exec = async () => ({ stdout: '', stderr: '', exitCode: 1 });
  exec.spawn = async (argv) => w.spawn(argv.map(String));
  exec.start = (argv) => {
    const chunks = [];
    let resolve;
    const done = new Promise((r) => {
      resolve = r;
    });
    return {
      stdin: {
        write: (chunk) => chunks.push(String(chunk)),
        end: () => resolve(w.spawn(argv.map(String), chunks.join(''))),
      },
      done,
      kill: async () => true,
    };
  };
  const mocks = {
    'sliccy:skill': {
      token: async (provider) => {
        w.tokenCalls.push(provider);
        return 'fake';
      },
    },
    'sliccy:cli': cli,
    'sliccy:fmt': fmt,
    'sliccy:color': color,
    'sliccy:http': { client: () => w.api },
    'sliccy:exec': exec,
    'sliccy:time': {},
    fs: w.vfs,
    crypto,
    os,
  };
  const relativeModules = {
    './pr-watch-filter.js': () => _prWatchFilterMod.default || _prWatchFilterMod,
    './pr-watch-ntfy.js': () => _prWatchNtfyMod.default || _prWatchNtfyMod,
    './assign-field.js': () => _assignFieldMod.default || _assignFieldMod,
    './pr-edit.js': () => _prEditMod.default || _prEditMod,
  };
  const realRequire = createRequire(target);
  const mockRequire = (id) => {
    if (Object.hasOwn(mocks, id)) return mocks[id];
    if (Object.hasOwn(relativeModules, id)) return relativeModules[id]();
    return realRequire(id);
  };
  const mockProcess = {
    argv: ['node', target, ...args],
    env: { HOME, XDG_STATE_HOME: `${HOME}/.state`, ...env },
    stdin: { isTTY: true },
    exit: (code) => {
      gate.exit('exit', code);
    },
  };
  const mockConsole = {
    log: (message) => stdout.push(String(message)),
    info: (message) => stdout.push(String(message)),
    warn: (message) => stderr.push(String(message)),
    error: (message) => stderr.push(String(message)),
  };
  let error;
  try {
    await new AsyncFunction('require', 'process', 'console', 'fetch', source)(
      mockRequire,
      mockProcess,
      mockConsole,
      w.fetch
    );
    error = gate.settle();
  } catch (thrown) {
    error = gate.settle(thrown);
  }
  if (error && !(error instanceof Exit)) throw error;
  return {
    exitCode: error ? error.exitCode : 0,
    stdout: stdout.join('\n'),
    stderr: stderr.join('\n'),
  };
}

export const text = (w, file) => w.vfs.text(file);

export function ntfyMessage(name, payload, extra = {}) {
  return JSON.stringify({
    id: extra.id || 'msg123456789',
    time: 1,
    event: 'message',
    topic: name,
    title: extra.event || 'pull_request',
    tags: ['github'],
    message: JSON.stringify(payload),
    headers: {
      'content-type': 'application/json',
      'x-github-event': extra.event || 'pull_request',
    },
    verified: true,
    hook: name,
    ...(extra.raw || {}),
  });
}
