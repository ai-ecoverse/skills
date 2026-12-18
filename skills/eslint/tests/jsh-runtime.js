import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { minimatch } from 'minimatch';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(__dirname, '../scripts/eslint.jsh');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

class Exited extends Error {
  constructor() {
    super('program ended');
    this.name = 'Exited';
  }
}

function stripShebang(source) {
  if (!source.startsWith('#!')) return source;
  const newline = source.indexOf('\n');
  return newline === -1 ? '' : `\n${source.slice(newline + 1)}`;
}

function scriptSource() {
  return stripShebang(fs.readFileSync(SCRIPT, 'utf8'));
}

const roots = [];
process.on('exit', () => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

function makeRoot(files, dirs) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eslint-test-')));
  roots.push(root);
  for (const dir of dirs || []) fs.mkdirSync(root + dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(root + file), { recursive: true });
    fs.writeFileSync(root + file, text);
  }
  return root;
}

function fakeLinter(opts, lints, constructed) {
  const verify = opts.verify || (() => []);
  return class FakeLinter {
    static version = opts.version || '10.17.0';
    constructor(options) {
      constructed.push(options);
    }
    verify(source, config, filename) {
      lints.push({ op: 'verify', source, config, filename });
      return verify(source, filename, config);
    }
    verifyAndFix(source, config, filename) {
      lints.push({ op: 'verifyAndFix', source, config, filename });
      const messages = verify(source, filename, config);
      const output = opts.fix ? opts.fix(source, filename) : null;
      if (output === null || output === undefined || output === source) {
        return { output: source, fixed: false, messages };
      }
      return { output, fixed: true, messages: opts.fixedMessages || [] };
    }
  };
}

async function runEslint(opts = {}) {
  const root = makeRoot(opts.files || {}, opts.dirs);
  const unroot = (text) => text.split(root).join('');
  const cwd = root + (opts.cwd || '/workspace/proj');
  fs.mkdirSync(cwd, { recursive: true });
  const fsModule = opts.breakReadDir
    ? {
        ...fs,
        promises: {
          ...fs.promises,
          readdir: async () => {
            throw new Error(opts.breakReadDir);
          },
        },
      }
    : fs;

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
  const line = (args) =>
    `${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
  const proc = {
    argv: ['node', SCRIPT, ...(opts.argv || [])],
    env: { ...(opts.env || {}) },
    cwd: () => cwd,
    exit,
    stdout: { isTTY: false, write: toOut },
    stderr: { isTTY: false, write: toErr },
    stdin: {
      on(event, handler) {
        if (event === 'data' && opts.stdin) handler(opts.stdin);
        if (event === 'end') handler();
        return proc.stdin;
      },
    },
  };
  const cons = {
    log: (...a) => toOut(line(a)),
    info: (...a) => toOut(line(a)),
    warn: (...a) => toErr(line(a)),
    error: (...a) => toErr(line(a)),
  };
  const color = new Proxy({}, { get: () => (s) => String(s) });
  const cli = {
    die(msg, options = {}) {
      const prefix = options.prefix === undefined ? 'Error' : options.prefix;
      toErr(prefix === '' ? `${msg}\n` : `${prefix}: ${msg}\n`);
      exit(options.exitCode === undefined ? 1 : options.exitCode);
    },
    out(value) {
      toOut(typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
    },
    warn(msg) {
      toErr(`${msg}\n`);
    },
    help(text) {
      toOut(`${text}\n`);
      exit(0);
    },
  };

  const lints = [];
  const constructed = [];
  const required = [];
  const missing = new Set(opts.missing || []);
  const table = {
    'sliccy:cli': cli,
    'sliccy:color': color,
    fs: fsModule,
    url: { pathToFileURL },
    'eslint/universal': { Linter: fakeLinter(opts, lints, constructed) },
    minimatch: { minimatch },
  };
  const req = (name) => {
    required.push(name);
    if (missing.has(name) || !(name in table)) {
      throw Object.assign(new Error(`Cannot find module '${name}'`), {
        code: 'MODULE_NOT_FOUND',
      });
    }
    return table[name];
  };

  const body = new AsyncFunction('require', 'process', 'console', '__dirname', scriptSource());
  try {
    await body(req, proc, cons, path.dirname(SCRIPT));
  } catch (e) {
    if (!(e instanceof Exited) && !ended) {
      ended = true;
      exitCode = 1;
      err.push(String(e?.stack ?? e));
    }
  }

  const read = (p) => {
    try {
      return fs.readFileSync(root + p, 'utf8');
    } catch {
      return undefined;
    }
  };
  const result = {
    exitCode,
    stdout: unroot(out.join('')),
    stderr: unroot(err.join('')),
    lints: lints.map((l) => ({ ...l, filename: unroot(l.filename) })),
    linted: () => [...new Set(lints.map((l) => unroot(l.filename)))],
    constructed: constructed.map((o) => ({ ...o, cwd: unroot(o.cwd) })),
    required,
    read,
  };
  return result;
}

export { runEslint, SCRIPT, stripShebang };
export default { runEslint, SCRIPT, stripShebang };
