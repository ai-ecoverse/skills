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

class NodeExitError extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.name = 'NodeExitError';
    this.code = code;
  }
}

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
      err.push(`${o.prefix ? `${o.prefix}: ` : ''}${msg}`);
      throw new NodeExitError(o.exitCode ?? 1);
    },
    help(t) {
      out.push(t);
      throw new NodeExitError(0);
    },
    out: (v) => out.push(typeof v === 'string' ? v : JSON.stringify(v, null, 2)),
    warn: (m) => err.push(String(m)),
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
    exit: (code = 0) => {
      throw new NodeExitError(code);
    },
  };
  let code = 0;
  try {
    await new AsyncFunction('require', 'process', 'console', '__dirname', '__filename', SOURCE)(
      (name) => {
        if (!(name in modules)) throw new Error(`unexpected require(${name})`);
        return modules[name];
      },
      proc,
      {
        log: (...a) => out.push(a.join(' ')),
        error: (...a) => err.push(a.join(' ')),
        warn: (...a) => err.push(a.join(' ')),
      },
      path.dirname(SCRIPT),
      SCRIPT
    );
  } catch (e) {
    if (e?.name !== 'NodeExitError') throw e;
    code = e.code;
  }
  return {
    code,
    stdout: out.join('\n'),
    stderr: err.join('\n'),
    calls: page.calls,
    loaded: page.loaded,
    evals,
  };
}
