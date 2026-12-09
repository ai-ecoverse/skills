// Shared loader for the bluebubbles .jsh script under `tst`.
//
// Same technique as tests/redaction.test.js (and skills/github/tests): compile
// the script as an AsyncFunction with stub `sliccy:*` modules, drop the trailing
// `await main()`, and hand back the command functions plus a setter for `api()`
// so HTTP can be faked. Function declarations are assignable bindings inside the
// wrapper scope, which is what makes `setApi()` work without touching the script.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(__dirname, '../scripts/bluebubbles');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

/**
 * @param {object} opts
 * @param {(method: string, apiPath: string, opts?: object) => Promise<any>} opts.api
 * @param {(cmd: string) => Promise<{exitCode:number,stdout:string,stderr:string}>} [opts.exec]
 * @param {object} [opts.files] in-memory file map for the fs stub
 * @param {(file: string, data: string) => void} [opts.onWriteFile] throw to simulate a failure
 */
async function load(opts = {}) {
  const log = [];
  const out = [];
  const stdout = [];
  const files = new Map(Object.entries(opts.files || {}));

  // jsh strips the `#!/usr/bin/env jsh` line; an AsyncFunction body cannot hold it.
  let source = fs.readFileSync(SCRIPT, 'utf8').replace(/^#![^\n]*/, '');
  source = source.replace(/\nawait main\(\);\s*$/, '\n');
  source += `
return {
  cmdMessages,
  cmdSend,
  cmdAttachment,
  registerSecret,
  cmdWatch,
  cmdWatches,
  cmdUnwatch,
  safeErrorText,
  findRecentOutbound,
  setApi: (fn) => {
    api = fn;
    // Send goes through curl in prod; in tests route it via the stubbed api
    // so we still exercise cmdSend's soft/verify/dupe logic without a network.
    _sendTransport = async (body) => api('POST', '/api/v1/message/text', { body });
  },
  setCfg: (cfg) => {
    _cfg = cfg;
  },
  setSendTransport: (fn) => {
    _sendTransport = fn;
  },
};
`;

  const execStub = async (cmd) => {
    log.push({ kind: 'exec', cmd });
    const res = opts.exec ? await opts.exec(cmd) : { exitCode: 0, stdout: '', stderr: '' };
    return res;
  };

  const stubs = {
    // Node's fs (slicc-jsh, SLICC 7; SLICC 6 serves it too): existsSync and
    // fs.promises; the SLICC 6 promise dialect is absent (ai-ecoverse/skills#487).
    fs: {
      existsSync: (file) => files.has(file),
      promises: {
        readFile: async (file, encoding) => {
          if (!files.has(file))
            throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
          const data = files.get(file);
          return encoding ? data : Buffer.from(data);
        },
        writeFile: async (file, data, options) => {
          log.push({ kind: 'writeFile', file, options });
          if (opts.onWriteFile) opts.onWriteFile(file, data);
          files.set(file, data);
        },
        chmod: async (file, mode) => {
          log.push({ kind: 'chmod', file, mode });
        },
        rm: async (file) => {
          log.push({ kind: 'rm', file });
          files.delete(file);
        },
        mkdir: async (dir, options) => {
          log.push({ kind: 'mkdir', dir, options });
        },
        readdir: async () => [...files.keys()].map((f) => path.basename(f)),
      },
    },
    os: { homedir: () => '/home/test' },
    path,
    'sliccy:cli': {
      die: (message) => {
        const err = new Error(String(message));
        err.name = 'NodeExitError';
        throw err;
      },
      help: () => {},
      out: (payload) => {
        out.push(payload);
      },
    },
    'sliccy:color': new Proxy({}, { get: () => (s) => String(s) }),
    'sliccy:fmt': {
      trunc: (s, n) => (String(s).length > n ? `${String(s).slice(0, n)}…` : String(s)),
      date: () => '',
    },
    'sliccy:http': { client: () => ({}) },
    'sliccy:exec': { exec: execStub },
  };

  const requireStub = (id) => {
    if (id in stubs) return stubs[id];
    throw new Error(`unexpected require(${id})`);
  };

  const argv = ['node', SCRIPT, 'status'];
  argv.parseFlags = () => ({ subcommand: 'status', positional: ['status'], flags: {} });
  const proc = {
    argv,
    env: { BLUEBUBBLES_WATCH_DIR: '/home/test/.bluebubbles-watches' },
    exit: () => {},
    cwd: () => '/workspace',
  };
  const consoleStub = {
    log: (...args) => {
      stdout.push(args.join(' '));
    },
    error: (...args) => {
      stdout.push(args.join(' '));
    },
  };

  const factory = new AsyncFunction('require', 'process', 'console', 'URL', source);
  const mod = await factory(requireStub, proc, consoleStub, URL);

  const api = async (method, apiPath, o) => {
    log.push({ kind: 'api', method, apiPath, body: o && o.body });
    return opts.api(method, apiPath, o);
  };
  mod.setApi(api);

  return {
    ...mod,
    log,
    out,
    stdout,
    files,
    text: () => stdout.join('\n'),
    execCommands: () => log.filter((e) => e.kind === 'exec').map((e) => e.cmd),
    apiCalls: () => log.filter((e) => e.kind === 'api').map((e) => `${e.method} ${e.apiPath}`),
  };
}

export { load, SCRIPT };
