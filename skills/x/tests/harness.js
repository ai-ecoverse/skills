// harness.js — run the shipped x.jsh against a fake x.com tab. The browser
// stub's evalAsync really runs the pageScript() expression, against fake-x.js,
// so the whole path (argv → page code → GraphQL request → output) is exercised.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakePage } from './fake-x.js';

const require = createRequire(import.meta.url);
const lib = require('../scripts/lib/x.js');
const SCRIPT = fileURLToPath(new URL('../scripts/x.jsh', import.meta.url));
const SOURCE = fs.readFileSync(SCRIPT, 'utf8').replace(/^#!.*\n/, '\n');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

class Exited extends Error {}

const identity = new Proxy((s) => String(s ?? ''), {
  get: (_t, key) => (key === 'then' ? undefined : identity),
});

export async function run(
  args,
  {
    routes = {},
    page: pageOpts = {},
    tab = { targetId: 'T1', url: 'https://x.com/home' },
    stdin = '',
    env = {},
  } = {}
) {
  const page = fakePage({ routes, ...pageOpts });
  const out = [];
  const err = [];
  const evals = [];
  let code = null;
  const exit = (n = 0) => {
    code ??= n;
    throw new Exited();
  };
  const print = (sink) => (text) => {
    if (code === null) sink.push(text);
  };
  const toOut = print(out);
  const toErr = print(err);
  const browser = {
    findTab: async (query) => {
      evals.push({ findTab: String(query && query.urlMatch) });
      return tab && query.urlMatch.test(tab.url) ? tab : null;
    },
    evalAsync: async (_tab, script) => {
      if (typeof script !== 'string') throw new Error('expected a script string');
      evals.push({ script });
      return page.evaluate(script);
    },
  };
  const cli = {
    die(msg, o = {}) {
      toErr(`${o.prefix ? `${o.prefix}: ` : ''}${msg}`);
      exit(o.exitCode ?? 1);
    },
    help(t) {
      toOut(t);
      exit(0);
    },
    out: (v) => toOut(typeof v === 'string' ? v : JSON.stringify(v, null, 2)),
    warn: (m) => toErr(String(m)),
  };
  const modules = {
    'sliccy:browser': browser,
    'sliccy:cli': cli,
    'sliccy:color': identity,
    './lib/x.js': lib,
    fs: { ...fs, readFileSync: (f, ...r) => (f === 0 ? stdin : fs.readFileSync(f, ...r)) },
  };
  const proc = {
    argv: ['node', SCRIPT, ...args],
    env,
    exit,
  };
  try {
    await new AsyncFunction('require', 'process', 'console', '__dirname', '__filename', SOURCE)(
      (name) => {
        if (!(name in modules)) throw new Error(`unexpected require(${name})`);
        return modules[name];
      },
      proc,
      {
        log: (...a) => toOut(a.join(' ')),
        error: (...a) => toErr(a.join(' ')),
        warn: (...a) => toErr(a.join(' ')),
      },
      path.dirname(SCRIPT),
      SCRIPT
    );
  } catch (e) {
    if (code === null) throw e;
  }
  return {
    code: code ?? 0,
    stdout: out.join('\n'),
    stderr: err.join('\n'),
    calls: page.calls,
    loaded: page.loaded,
    evals,
  };
}
