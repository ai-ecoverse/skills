import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripShebang } from './script.js';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

class Exited extends Error {
  constructor() {
    super('program ended');
    this.name = 'Exited';
  }
}

function parseFlags(argv) {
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

function trap(name) {
  const fail = () => {
    throw new Error(`unexpected use of ${name}`);
  };
  return new Proxy(fail, {
    get: (_t, key) => (key === 'then' ? undefined : trap(`${name}.${String(key)}`)),
    apply: fail,
    construct: fail,
  });
}

const identity = new Proxy((s) => String(s ?? ''), {
  get: (_t, key) => (key === 'then' ? undefined : identity),
});

export async function run(
  script,
  words,
  { modules = {}, env = {}, fetch: fetchImpl, timeoutMs = 5000 } = {}
) {
  const file = fileURLToPath(new URL(`../${script}`, import.meta.url));
  const source = stripShebang(fs.readFileSync(file, 'utf8'));
  const out = [];
  const err = [];
  let ended = false;
  let exitCode = 0;
  const write = (sink) => (s) => {
    if (!ended) sink.push(String(s));
  };
  const toOut = write(out);
  const toErr = write(err);
  const exit = (code = 0) => {
    if (!ended) {
      ended = true;
      exitCode = Number(code) || 0;
    }
    throw new Exited();
  };
  const argv = ['node', file, ...words];
  Object.defineProperty(argv, 'parseFlags', { value: () => parseFlags(argv), enumerable: false });
  const line = (args) =>
    `${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
  const proc = {
    argv,
    env: { ...env },
    cwd: () => path.dirname(file),
    exit,
    stdin: { isTTY: true },
    stdout: { isTTY: false, write: toOut },
    stderr: { isTTY: false, write: toErr },
  };
  const cons = {
    log: (...a) => toOut(line(a)),
    info: (...a) => toOut(line(a)),
    warn: (...a) => toErr(line(a)),
    error: (...a) => toErr(line(a)),
  };
  const cli = {
    help: (text) => {
      toOut(text.endsWith('\n') ? text : `${text}\n`);
      exit(0);
    },
    die: (msg, opts) => {
      toErr(`${msg instanceof Error ? msg.message : msg}\n`);
      exit(typeof opts === 'number' ? opts : (opts?.exitCode ?? 1));
    },
    out: (v) => toOut(typeof v === 'string' ? `${v}\n` : `${JSON.stringify(v, null, 2)}\n`),
    warn: (msg) => toErr(`${msg}\n`),
  };
  const local = createRequire(file);
  const table = { 'sliccy:cli': cli, 'sliccy:color': identity, ...modules };
  const req = (name) => {
    if (name in table) return table[name];
    if (name.startsWith('./') || name.startsWith('../')) return local(name);
    return trap(name);
  };
  const runner = new AsyncFunction(
    'require',
    'module',
    'exports',
    'process',
    'console',
    '__dirname',
    '__filename',
    'fetch',
    source
  );
  const realFetch = globalThis.fetch;
  const fakeFetch = fetchImpl ?? trap('fetch');
  globalThis.fetch = fakeFetch;
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  const done = runner(
    req,
    { exports: {} },
    {},
    proc,
    cons,
    path.dirname(file),
    file,
    fakeFetch
  ).then(
    () => 'done',
    (e) => {
      if (!ended) {
        ended = true;
        exitCode = 1;
        err.push(`${e?.message}\n`);
      }
      return 'done';
    }
  );
  if ((await Promise.race([done, timeout])) === 'timeout') exitCode = 'timeout';
  clearTimeout(timer);
  globalThis.fetch = realFetch;
  return { exitCode, stdout: out.join(''), stderr: err.join('') };
}
