import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readScript } from './script.js';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

class Exited extends Error {
  constructor(code) {
    super(`exited ${code}`);
    this.name = 'Exited';
    this.code = code;
  }
}

const plain = new Proxy((s) => String(s ?? ''), {
  get: (_t, key) => (key === 'then' ? undefined : plain),
});

export function tempDir() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-test-')));
}

export async function run(
  script,
  words,
  { modules = {}, env = {}, stdin = '', fetch, signals = {} } = {}
) {
  const file = fileURLToPath(new URL(`../${script}`, import.meta.url));
  const stdout = [];
  const stderr = [];
  const onExit = [];
  let exited = null;
  let settle;
  const ended = new Promise((resolve) => {
    settle = resolve;
  });
  const exit = (code) => {
    if (!exited) {
      exited = { code: Number(code ?? 0) };
      for (const fn of onExit) fn(exited.code);
      settle();
    }
    throw new Exited(exited.code);
  };
  const live = (fn) =>
    function (...args) {
      if (exited) throw new Exited(exited.code);
      return fn.apply(this, args);
    };
  const wrap = (mod) => {
    if (typeof mod !== 'function' && (!mod || typeof mod !== 'object')) return mod;
    return new Proxy(mod, {
      apply: (t, self, args) => live(t).apply(self, args),
      get: (t, k) => (typeof t[k] === 'function' ? live(t[k].bind(t)) : t[k]),
    });
  };
  const write = (sink) => (s) => {
    if (!exited) sink.push(String(s));
    return true;
  };
  const line = (args) =>
    `${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
  const labelled = (msg, opts, fallback) => {
    const prefix = opts && typeof opts === 'object' && 'prefix' in opts ? opts.prefix : fallback;
    return prefix ? `${prefix}: ${msg}\n` : `${msg}\n`;
  };
  const cli = {
    die: (msg, opts) => {
      write(stderr)(labelled(msg, opts, 'Error'));
      exit(typeof opts === 'number' ? opts : (opts?.exitCode ?? 1));
    },
    help: (text) => {
      write(stdout)(text.endsWith('\n') ? text : `${text}\n`);
      exit(0);
    },
    out: (v) => write(stdout)(typeof v === 'string' ? `${v}\n` : `${JSON.stringify(v, null, 2)}\n`),
    warn: (msg, opts) => write(stderr)(labelled(msg, opts, 'Warning')),
  };
  const proc = {
    argv: ['jsh', file, ...words],
    env,
    cwd: () => process.cwd(),
    exit,
    on: (name, fn) => {
      if (name === 'exit') onExit.push(fn);
      else signals[name] = fn;
    },
    once: (name, fn) => proc.on(name, fn),
    off: (name, fn) => {
      if (signals[name] === fn) delete signals[name];
    },
    stdin: { isTTY: false },
    stdout: { isTTY: false, write: write(stdout) },
    stderr: { isTTY: false, write: write(stderr) },
  };
  const out = (...a) => write(stdout)(line(a));
  const err = (...a) => write(stderr)(line(a));
  const real = createRequire(file);
  const input = {
    ...fs,
    readFileSync: (p, ...rest) => (p === 0 ? stdin : fs.readFileSync(p, ...rest)),
  };
  const table = { fs: input, 'sliccy:cli': cli, 'sliccy:color': plain, ...modules };
  const requireStub = (id) => {
    const name = id.replace(/^node:/, '');
    if (name in table) return name in modules ? wrap(table[name]) : table[name];
    if (id.startsWith('sliccy:')) throw new Error(`unexpected require(${id})`);
    return real(id);
  };
  const noFetch = async (url) => {
    throw new Error(`unexpected fetch ${url}`);
  };
  const body = new AsyncFunction(
    'require',
    'process',
    'console',
    '__dirname',
    'fetch',
    readScript(file)
  );
  const unawaited = (e) => {
    if (!(e instanceof Exited)) throw e;
  };
  process.on('unhandledRejection', unawaited);
  const finished = body(
    requireStub,
    proc,
    { log: out, info: out, warn: err, error: err },
    path.dirname(file),
    live(fetch || noFetch)
  ).catch((e) => {
    if (e instanceof Exited || exited) return;
    exited = { code: 1 };
    stderr.push(`${e?.stack}\n`);
  });
  await Promise.race([finished, ended]);
  await new Promise((r) => setImmediate(r));
  process.off('unhandledRejection', unawaited);
  return {
    exitCode: exited ? exited.code : 0,
    stdout: stdout.join(''),
    stderr: stderr.join(''),
  };
}
