import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const require = createRequire(import.meta.url);
export const SKILL = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = path.join(SKILL, 'scripts/slicc-demo.jsh');
const SOURCE = fs.readFileSync(SCRIPT, 'utf8').replace(/^#!.*/, '');

class Exited extends Error {
  constructor(code) {
    super(`exited ${code}`);
    this.code = code;
  }
}

export function home() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slicc-demo-'));
  return { dir, panel: path.join(dir, 'sprinkles/slicc-demo') };
}

export async function run(dir, positional, { flags = {}, stdin = '' } = {}) {
  let stdout = '';
  let stderr = '';
  const print = (text) => {
    stdout += `${text}\n`;
  };
  const stop = (code) => {
    throw new Exited(code);
  };
  const cli = {
    out: (value) => print(typeof value === 'string' ? value : JSON.stringify(value, null, 2)),
    help(text) {
      print(text);
      stop(0);
    },
    die(message, { prefix = 'Error', exitCode = 1 } = {}) {
      stderr += `${prefix}: ${message}\n`;
      stop(exitCode);
    },
  };
  const modules = {
    fs: {
      ...fs,
      readFileSync: (file, ...rest) => (file === 0 ? stdin : fs.readFileSync(file, ...rest)),
    },
    os: { ...os, homedir: () => dir },
    'sliccy:cli': cli,
  };
  const argv = Object.assign(['jsh', SCRIPT], { parseFlags: () => ({ positional, flags }) });
  const script = new AsyncFunction('require', 'process', 'console', '__dirname', SOURCE);
  let exitCode = 0;
  try {
    await script(
      (name) => modules[name] ?? require(name),
      { argv, pid: process.pid },
      { log: print },
      path.dirname(SCRIPT)
    );
  } catch (error) {
    if (!(error instanceof Exited)) throw error;
    exitCode = error.code;
  }
  return { exitCode, stdout, stderr };
}
