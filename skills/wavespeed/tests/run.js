import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripShebang } from './script.js';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

class Exited extends Error {
  constructor(code) {
    super(`exited ${code}`);
    this.name = 'Exited';
    this.code = code;
  }
}

export function parseFlags(argv) {
  const positional = [];
  const flags = {};
  const passthrough = [];
  const set = (key, value) => {
    if (!(key in flags)) flags[key] = value;
    else if (Array.isArray(flags[key])) flags[key].push(String(value));
    else flags[key] = [String(flags[key]), String(value)];
  };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      passthrough.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const eq = body.indexOf('=');
      const next = argv[i + 1];
      if (eq !== -1) set(body.slice(0, eq), body.slice(eq + 1));
      else if (next !== undefined && !next.startsWith('-')) {
        set(body, next);
        i++;
      } else set(body, true);
    } else if (arg.startsWith('-') && arg.length > 1) {
      for (const ch of arg.slice(1)) set(ch, true);
    } else positional.push(arg);
  }
  const subcommand =
    positional.length > 0 && /^[a-z][\w-]*$/i.test(positional[0]) ? positional[0] : null;
  return { positional, flags, subcommand, passthrough };
}

const identity = new Proxy((s) => String(s ?? ''), {
  get: (_t, key) => (key === 'then' ? undefined : identity),
});

const fmt = {
  trunc: (s, n) => {
    const text = String(s ?? '');
    return text.length <= n ? text : `${text.slice(0, n - 1)}…`;
  },
  col: (s, w) => String(s ?? '').padEnd(w),
  table: (rows) => rows.map((cells) => cells.join('  ')).join('\n'),
  date: (v) => new Date(v).toISOString().slice(0, 10),
};

const missing = (name) => {
  throw new Error(`unexpected require(${JSON.stringify(name)})`);
};

export async function run(script, words, { modules = {}, env = {}, fetch, timeoutMs = 5000 } = {}) {
  const file = fileURLToPath(new URL(`../${script}`, import.meta.url));
  const source = stripShebang(fs.readFileSync(file, 'utf8'));
  const state = { exited: false, code: 0 };
  const out = [];
  const err = [];
  let settle;
  const ended = new Promise((resolve) => {
    settle = resolve;
  });
  const live = (fn) =>
    function (...args) {
      if (state.exited) throw new Exited(state.code);
      return fn.apply(this, args);
    };
  const wrap = (mod) => {
    if (typeof mod === 'function') return live(mod);
    if (!mod || typeof mod !== 'object') return mod;
    return new Proxy(mod, {
      get: (t, k) => (typeof t[k] === 'function' ? live(t[k].bind(t)) : t[k]),
    });
  };
  const exit = (code = 0) => {
    if (!state.exited) {
      state.exited = true;
      state.code = Number(code) || 0;
      settle();
    }
    throw new Exited(state.code);
  };
  const write = (sink) => (s) => {
    if (!state.exited) sink.push(String(s));
  };
  const line = (args) =>
    `${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
  const label = (opts, fallback) =>
    opts && typeof opts === 'object' && 'prefix' in opts ? opts.prefix : fallback;
  const prefixed = (text, prefix) => (prefix === '' ? `${text}\n` : `${prefix}: ${text}\n`);
  const cli = {
    die: (msg, opts) => {
      write(err)(prefixed(msg instanceof Error ? msg.message : msg, label(opts, 'Error')));
      exit(typeof opts === 'number' ? opts : (opts?.exitCode ?? 1));
    },
    help: (text) => {
      write(out)(text.endsWith('\n') ? text : `${text}\n`);
      exit(0);
    },
    out: (v) => write(out)(typeof v === 'string' ? `${v}\n` : `${JSON.stringify(v, null, 2)}\n`),
    warn: (msg, opts) => write(err)(prefixed(msg, label(opts, 'Warning'))),
  };
  const argv = ['node', file, ...words];
  Object.defineProperty(argv, 'parseFlags', { value: () => parseFlags(argv), enumerable: false });
  const proc = {
    argv,
    env: { HOME: '/home/tester', ...env },
    cwd: () => '/home/tester',
    exit,
    stdin: { isTTY: true },
    stdout: { isTTY: false, write: write(out) },
    stderr: { isTTY: false, write: write(err) },
  };
  const cons = {
    log: (...a) => write(out)(line(a)),
    info: (...a) => write(out)(line(a)),
    warn: (...a) => write(err)(line(a)),
    error: (...a) => write(err)(line(a)),
  };
  const table = {
    'sliccy:cli': cli,
    'sliccy:color': identity,
    'sliccy:fmt': fmt,
    crypto,
    os: { homedir: () => '/home/tester', tmpdir: () => '/tmp' },
    path,
    ...Object.fromEntries(Object.entries(modules).map(([k, v]) => [k, wrap(v)])),
  };
  const noFetch = async (url) => {
    throw new Error(`unexpected fetch ${url}`);
  };
  const fetchStub = wrap(fetch || noFetch);
  const local = (name) => {
    const target = path.join(path.dirname(file), name);
    const mod = { exports: {} };
    new Function(
      'require',
      'module',
      'exports',
      'process',
      'fetch',
      fs.readFileSync(target, 'utf8')
    )(
      (id) => (id.startsWith('sliccy:') ? missing(id) : req(id)),
      mod,
      mod.exports,
      proc,
      fetchStub
    );
    return mod.exports;
  };
  const req = (name) => {
    if (name in table) return table[name];
    return name.startsWith('./') ? local(name) : missing(name);
  };
  const body = new AsyncFunction(
    'require',
    'process',
    'console',
    '__dirname',
    '__filename',
    'fetch',
    source
  );
  const finished = body(req, proc, cons, path.dirname(file), file, fetchStub).then(
    () => 'done',
    (e) => {
      if (e instanceof Exited || state.exited) return 'done';
      state.exited = true;
      state.code = 1;
      err.push(`${e?.message}\n`);
      return 'done';
    }
  );
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  const how = await Promise.race([finished, ended.then(() => 'done'), timeout]);
  clearTimeout(timer);
  return {
    exitCode: how === 'timeout' ? 'timeout' : state.code,
    stdout: out.join(''),
    stderr: err.join(''),
  };
}
