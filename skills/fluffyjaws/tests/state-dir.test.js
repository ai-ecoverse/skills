import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { readScript } from './script.js';

const FILE = path.join(process.cwd(), 'scripts/fj.jsh');
const SOURCE = readScript(FILE);
const INSTALLED = '/opt/skills/fluffyjaws/scripts';
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

function stateUnder(proc) {
  const names = ['SKILL_ROOT', 'JSH', 'STATE_DIR', 'MCP_SESSION_FILE'];
  const lines = SOURCE.split('\n').filter((l) =>
    names.some((n) => new RegExp(`^const ${n} = `).test(l))
  );
  return new Function(
    '__dirname',
    'process',
    `${lines.join('\n')}\nreturn { ${names.join(', ')} };`
  )(INSTALLED, proc);
}

const jsh = (env) => ({ versions: { jsh: '0.64.0' }, env });

test('under jsh, FJ_STATE_DIR wins over XDG_STATE_HOME and HOME', () => {
  const s = stateUnder(jsh({ FJ_STATE_DIR: '/s/fj', XDG_STATE_HOME: '/x', HOME: '/h' }));
  is(s.JSH, true);
  is(s.STATE_DIR, '/s/fj');
  is(s.MCP_SESSION_FILE, '/s/fj/.mcp-session');
});

test('under jsh, XDG_STATE_HOME wins over HOME', () => {
  is(stateUnder(jsh({ XDG_STATE_HOME: '/x', HOME: '/h' })).STATE_DIR, '/x/fj');
});

test('under jsh, HOME is the fallback, then /tmp', () => {
  is(stateUnder(jsh({ HOME: '/h' })).STATE_DIR, '/h/.local/state/fj');
  is(stateUnder(jsh({})).STATE_DIR, '/tmp/.local/state/fj');
});

test('outside jsh, state stays in the skill folder', () => {
  is(
    stateUnder({ versions: {}, env: { FJ_STATE_DIR: '/s/fj', HOME: '/h' } }).STATE_DIR,
    '/opt/skills/fluffyjaws'
  );
});

class Exited extends Error {}

async function runFj(words, env, sessionId) {
  const out = [];
  const err = [];
  let code = null;
  const write = (sink) => (text) => {
    if (code === null) sink.push(text);
  };
  const toOut = write(out);
  const toErr = write(err);
  const exit = (n = 0) => {
    code ??= Number(n) || 0;
    throw new Exited();
  };
  const identity = new Proxy((s) => String(s ?? ''), { get: () => identity });
  const browser = {
    findTab: async () => 'tab-1',
    ensureTab: async () => 'tab-1',
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { 'Mcp-Session-Id': sessionId },
      body: '{"jsonrpc":"2.0","id":1,"result":{}}',
    }),
  };
  const cli = {
    help: (text) => {
      toOut(text);
      exit(0);
    },
    die: (msg) => {
      toErr(String(msg));
      exit(1);
    },
  };
  const modules = { 'sliccy:cli': cli, 'sliccy:color': identity, 'sliccy:browser': browser, fs };
  const proc = {
    argv: ['node', FILE, ...words],
    versions: { jsh: '0.64.0' },
    env,
    exit,
    stdout: { write: (s) => toOut(String(s)) },
    stderr: { write: (s) => toErr(String(s)) },
  };
  const cons = { log: (...a) => toOut(a.join(' ')), error: (...a) => toErr(a.join(' ')) };
  const run = new AsyncFunction('require', 'process', 'console', '__dirname', '__filename', SOURCE);
  try {
    await run((n) => modules[n], proc, cons, path.dirname(FILE), FILE);
  } catch (e) {
    if (code === null) throw e;
  }
  return { code: code ?? 0, stdout: out.join('\n'), stderr: err.join('\n') };
}

test('mcp init creates the state folder and mcp session reads the id back', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fj-state-'));
  const dir = path.join(root, 'not', 'yet', 'there');
  try {
    const env = { FJ_STATE_DIR: dir, HOME: root };
    const init = await runFj(['mcp', 'init'], env, 'sid-42');
    is(init.code, 0);
    is(fs.readFileSync(path.join(dir, '.mcp-session'), 'utf8'), 'sid-42');
    ok(!fs.existsSync(path.join(path.dirname(FILE), '..', '.mcp-session')));
    const session = await runFj(['mcp', 'session'], env, 'unused');
    is(session.code, 0);
    is(session.stdout.trim(), 'sid-42');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
