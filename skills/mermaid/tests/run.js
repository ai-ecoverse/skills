import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pageMod from '../scripts/render-page.js';
import { readScript } from './script.js';

export const page = pageMod.default || pageMod;
export const SCRIPT = fileURLToPath(new URL('../scripts/mermaid.jsh', import.meta.url));
export const BUNDLE_PATH = '/opt/user/node_modules/mermaid/dist/mermaid.min.js';
export const BUNDLE = 'globalThis.mermaid = {};';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const source = readScript(SCRIPT);

class Exit extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.name = 'Exit';
    this.code = code;
  }
}

export function leader({
  render = (src) => ({ status: 'ok', text: `<svg><text>${src}</text></svg>` }),
  openFails,
  writeFails,
} = {}) {
  const events = [];
  let html = null;
  const browser = {
    ensureTab: async (url, opts = {}) => {
      events.push(['ensureTab', url, opts.matchUrl]);
      if (openFails) throw new Error(openFails);
      return { targetId: 'T1', url };
    },
    eval: async (tab, src) => {
      if (typeof src === 'function') {
        let closed = false;
        const saved = globalThis.window;
        globalThis.window = {
          close: () => {
            closed = true;
          },
        };
        try {
          src();
        } finally {
          globalThis.window = saved;
        }
        events.push([closed ? 'close' : 'eval', tab.targetId]);
        return true;
      }
      events.push(['write', tab.targetId]);
      if (writeFails) throw new Error(writeFails);
      let written = '';
      const doc = {
        open: () => {},
        write: (h) => {
          written += h;
        },
        close: () => {},
      };
      new Function('document', `return ${src}`)(doc);
      html = written;
      return true;
    },
    evalAsync: async (tab, fn) => {
      events.push(['evalAsync', tab.targetId]);
      const m = /<script type="application\/json" id="src">([\s\S]*?)<\/script>/.exec(html);
      const rendered = render(JSON.parse(m[1]));
      const saved = globalThis.document;
      const realNow = Date.now;
      if (!rendered) {
        let reads = 0;
        Date.now = () => realNow() + (reads++ ? page.RENDER_TIMEOUT_MS + 1000 : 0);
      }
      globalThis.document = {
        body: { dataset: rendered ? { ready: rendered.status } : {} },
        getElementById: () => ({ textContent: rendered ? rendered.text : '' }),
      };
      try {
        return await fn();
      } finally {
        globalThis.document = saved;
        Date.now = realNow;
      }
    },
  };
  return {
    events,
    browser,
    get html() {
      return html;
    },
  };
}

export async function mermaid(
  argv,
  { files = {}, stdin = '', tty = false, bundle = BUNDLE, browser = leader() } = {}
) {
  const vfs = { ...files };
  if (bundle !== null) vfs[BUNDLE_PATH] = bundle;
  const stdout = [];
  const stderr = [];
  const afterExit = [];
  let exit = null;
  const live = (what) => {
    if (exit) afterExit.push(what);
  };
  const end = (code) => {
    if (!exit) exit = { code };
    throw new Exit(code);
  };
  const enoent = (f) => Object.assign(new Error(`ENOENT: ${f}`), { code: 'ENOENT' });
  const fs = {
    existsSync: (f) => Object.hasOwn(vfs, f),
    readFileSync: (f, enc) => {
      if (f !== 0 || enc !== 'utf8') throw new Error(`unexpected readFileSync(${f}, ${enc})`);
      if (tty) throw new Error('read a TTY stdin');
      return stdin;
    },
    promises: {
      readFile: async (f, enc) => {
        if (!Object.hasOwn(vfs, f)) throw enoent(f);
        if (enc !== 'utf8') throw new Error(`readFile(${f}) without utf8`);
        return vfs[f];
      },
      writeFile: async (f, data) => {
        live(['writeFile', f]);
        vfs[f] = String(data);
      },
    },
  };
  const cli = {
    die(msg, opts = {}) {
      if (!exit) {
        const prefix = opts.prefix === undefined ? 'Error' : opts.prefix;
        stderr.push(prefix === '' ? String(msg) : `${prefix}: ${msg}`);
      }
      end(opts.exitCode === undefined ? 1 : opts.exitCode);
    },
    help(text) {
      if (!exit) stdout.push(text);
      end(0);
    },
  };
  const wrap = (obj) =>
    Object.fromEntries(
      Object.entries(obj).map(([k, fn]) => [
        k,
        (...a) => {
          live(['browser', k]);
          return fn(...a);
        },
      ])
    );
  const modules = {
    fs,
    'sliccy:browser': wrap(browser.browser),
    'sliccy:cli': cli,
    './render-page.js': page,
  };
  const req = (name) => {
    if (Object.hasOwn(modules, name)) return modules[name];
    throw new Error(`unsupported require(${name})`);
  };
  req.resolve = (name) => {
    if (name === 'mermaid/dist/mermaid.min.js' && bundle !== null) return BUNDLE_PATH;
    throw Object.assign(new Error(`Cannot find module '${name}'`), { code: 'MODULE_NOT_FOUND' });
  };
  const proc = {
    argv: ['node', SCRIPT, ...argv],
    env: {},
    cwd: () => '/workspace',
    exit: (code = 0) => end(code),
    stdin: { isTTY: tty },
  };
  const cons = {
    log: (...a) => {
      live(['console.log']);
      if (!exit) stdout.push(a.join(' '));
    },
    error: (...a) => {
      live(['console.error']);
      if (!exit) stderr.push(a.join(' '));
    },
  };
  try {
    await new AsyncFunction('require', 'process', 'console', '__dirname', source)(
      req,
      proc,
      cons,
      path.dirname(SCRIPT)
    );
  } catch (err) {
    if (err?.name !== 'Exit') throw err;
  }
  return {
    exitCode: exit ? exit.code : 0,
    stdout: stdout.join('\n'),
    stderr: stderr.join('\n'),
    vfs,
    afterExit,
  };
}
