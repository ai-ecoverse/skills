// Minimal emulation of the SLICC `.jsh` runtime, enough to exercise
// scripts/search.jsh under `tst`:
//
//   • the script body is compiled as an AsyncFunction (top-level await is legal)
//   • require('sliccy:cli' | 'sliccy:color') resolve to stubs
//   • fetch is scriptable, and every request is recorded for assertions
//   • relative script siblings are pre-loaded via static ESM imports (tst's
//     createRequire shim resolves node: builtins but not relative VFS paths)
//
// It is a stand-in for the real runtime, not a replica: it proves argument
// handling, provider payloads, normalization and exit codes, and it does NOT
// prove anything about the live Brave/Exa/Tavily responses.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as _htmlMod from '../scripts/html.js';

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const htmlModule = _htmlMod.default || _htmlMod;

class ProgramExit extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.name = 'ProgramExit';
    this.code = code;
  }
}

function stripShebang(source) {
  if (!source.startsWith('#!')) return source;
  const newline = source.indexOf('\n');
  return newline === -1 ? '' : `\n${source.slice(newline + 1)}`;
}

/**
 * Run a .jsh file. Returns { exitCode, stdout, stderr }.
 * stdout/stderr are captured as strings, exactly as the runtime buffers them.
 */
export async function runJsh(scriptPath, argv, env, fetchImpl) {
  const src = stripShebang(readFileSync(scriptPath, 'utf8'));
  const stdout = [];
  const stderr = [];
  let exited = null;
  const end = (code) => {
    if (exited === null) exited = code;
    throw new ProgramExit(exited);
  };
  const toOut = (line) => {
    if (exited === null) stdout.push(line);
  };
  const toErr = (line) => {
    if (exited === null) stderr.push(line);
  };
  const fmtArg = (v) => (typeof v === 'string' ? v : JSON.stringify(v));

  const proc = {
    argv: ['node', scriptPath, ...argv],
    env: { ...env },
    cwd: () => '/home',
    exit(code = 0) {
      end(code);
    },
    stdout: { isTTY: false },
    stderr: { isTTY: false },
  };

  const cons = {
    log: (...a) => toOut(a.map(fmtArg).join(' ')),
    info: (...a) => toOut(a.map(fmtArg).join(' ')),
    warn: (...a) => toErr(a.map(fmtArg).join(' ')),
    error: (...a) => toErr(a.map(fmtArg).join(' ')),
  };

  // Non-TTY: sliccy:color is a set of identity functions.
  const color = new Proxy({}, { get: () => (s) => String(s) });

  const cli = {
    die(msg, opts = {}) {
      const prefix = opts.prefix === undefined ? 'Error' : opts.prefix;
      toErr(prefix === '' ? String(msg) : `${prefix}: ${msg}`);
      end(opts.exitCode === undefined ? 1 : opts.exitCode);
    },
    out(value) {
      toOut(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    },
    warn(msg) {
      toErr(`Warning: ${msg}`);
    },
    help(text) {
      toOut(text);
      end(0);
    },
  };

  const relativeModules = {
    './html.js': () => htmlModule,
  };

  const req = (name) => {
    if (name === 'sliccy:cli') return cli;
    if (name === 'sliccy:color') return color;
    if (Object.hasOwn(relativeModules, name)) return relativeModules[name]();
    throw new Error(`jsh-runtime: unsupported require(${name})`);
  };

  const body = new AsyncFunction('require', 'process', 'console', 'fetch', '__dirname', src);

  let exitCode = 0;
  try {
    const liveFetch = (...args) => {
      if (exited !== null) throw new ProgramExit(exited);
      return fetchImpl(...args);
    };
    await body(req, proc, cons, liveFetch, path.dirname(scriptPath));
  } catch (err) {
    if (exited !== null) {
      exitCode = exited;
    } else {
      // Any uncaught throw is exit 1 with the stack on stderr.
      exitCode = 1;
      stderr.push(String(err && err.stack ? err.stack : err));
    }
  }
  return { exitCode, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
}

function abortError() {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Scriptable fetch. `handler(url, init, callNumber)` may return:
 *   • a plain JSON payload            → 200 with that body
 *   • { status, headers, body }       → full control (body may be a string)
 *   • { __hang: true }                → never resolves until aborted
 *   • an Error instance               → thrown as a network error
 * The returned function exposes `.calls` — every { url, init } seen.
 */
export function mockFetch(handler) {
  const calls = [];
  const impl = async (url, init = {}) => {
    if (init.signal && init.signal.aborted) throw abortError();
    calls.push({ url: String(url), init });
    const raw = await handler(String(url), init, calls.length);

    if (raw && raw.__hang) {
      return await new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(abortError()));
      });
    }
    // Headers arrive, then the body stalls — the case that distinguishes a timer
    // cleared when fetch() resolves from one held until the body is consumed.
    if (raw && raw.__hangBody) {
      const status = raw.status === undefined ? 200 : raw.status;
      return {
        ok: status >= 200 && status < 300,
        status,
        statusText: raw.statusText || '',
        headers: { get: () => null },
        text: () =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(abortError()));
          }),
      };
    }
    if (raw instanceof Error) throw raw;

    const res = raw && ('body' in raw || 'status' in raw || 'headers' in raw) ? raw : { body: raw };
    const status = res.status === undefined ? 200 : res.status;
    const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? {});
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: res.statusText || '',
      headers: { get: (k) => (res.headers || {})[k.toLowerCase()] ?? null },
      text: async () => text,
    };
  };
  impl.calls = calls;
  return impl;
}

export default { runJsh, mockFetch };
