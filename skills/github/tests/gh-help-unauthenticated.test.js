import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { fail, is, ok } from 'tst';
import * as _assignFieldMod from '../scripts/assign-field.js';
import * as _prEditMod from '../scripts/pr-edit.js';
import * as _prWatchFilterMod from '../scripts/pr-watch-filter.js';
import * as _prWatchNtfyMod from '../scripts/pr-watch-ntfy.js';
import { exitGate, readScript } from './seven.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const target = path.resolve(__dirname, '../scripts/gh.jsh');
const source = readScript(target);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

class NodeExitError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'NodeExitError';
    this.exitCode = exitCode;
  }
}

async function runGh(args, scenario = {}) {
  const calls = [];
  const tokenCalls = [];
  const stdout = [];
  const stderr = [];
  const gate = exitGate(
    (message, exitCode) => new NodeExitError(message, exitCode),
    () => [calls, stdout, stderr]
  );
  const api = {
    get: async (requestPath, options) => {
      calls.push({ method: 'get', path: requestPath, options });
      if (requestPath === '/user') return { login: 'viewer' };
      if (/\/repos\/[^/]+\/[^/]+\/pulls$/.test(requestPath)) return scenario.pulls || [];
      return {};
    },
    patch: async () => fail('unexpected PATCH'),
    post: async () => fail('unexpected POST'),
    delete: async () => fail('unexpected DELETE'),
    put: async () => fail('unexpected PUT'),
  };
  const cli = {
    die: (message, options) => {
      gate.exit(String(message), options?.exitCode ?? 1);
    },
    help: (message) => {
      stdout.push(String(message));
      gate.exit('help', 0);
    },
    out: (value) => stdout.push(JSON.stringify(value)),
    warn: (message) => stderr.push(String(message)),
  };
  const color = new Proxy({}, { get: () => (value) => String(value) });
  const fmt = new Proxy(
    { date: (value) => String(value) },
    { get: (object, key) => object[key] || ((value) => String(value)) }
  );
  const exec = async () => ({ stdout: '', stderr: '', exitCode: 1 });
  exec.spawn = exec;
  exec.start = exec;
  const mocks = {
    'sliccy:skill': {
      token: async (provider) => {
        tokenCalls.push(provider);
        if (scenario.tokenError) throw scenario.tokenError;
        if (Object.hasOwn(scenario, 'token')) return scenario.token;
        return 'fake';
      },
    },
    'sliccy:cli': cli,
    'sliccy:fmt': fmt,
    'sliccy:color': color,
    'sliccy:http': { client: () => api },
    'sliccy:exec': exec,
    'sliccy:time': {},
    fs: { readFile: async () => '', writeFile: async () => {} },
  };
  // Relative script siblings are pre-loaded via static ESM imports (tst's
  // createRequire shim resolves node: builtins but not relative VFS paths).
  const relativeModules = {
    './pr-watch-filter.js': () => _prWatchFilterMod.default || _prWatchFilterMod,
    './pr-watch-ntfy.js': () => _prWatchNtfyMod.default || _prWatchNtfyMod,
    './assign-field.js': () => _assignFieldMod.default || _assignFieldMod,
    './pr-edit.js': () => _prEditMod.default || _prEditMod,
  };
  const realRequire = createRequire(target);
  const mockRequire = (id) => {
    if (Object.hasOwn(mocks, id)) return mocks[id];
    if (Object.hasOwn(relativeModules, id)) return relativeModules[id]();
    return realRequire(id);
  };
  const mockProcess = {
    argv: ['node', target, ...args],
    env: scenario.env || {},
    stdin: { read: async () => '' },
    exit: (code) => {
      gate.exit('exit', code);
    },
  };
  const mockConsole = {
    log: (message) => stdout.push(String(message)),
    info: (message) => stdout.push(String(message)),
    warn: (message) => stderr.push(String(message)),
    error: (message) => stderr.push(String(message)),
  };

  try {
    await new AsyncFunction('require', 'process', 'console', 'fetch', source)(
      mockRequire,
      mockProcess,
      mockConsole,
      async () => fail('unexpected fetch')
    );
    return { error: gate.settle(), calls, tokenCalls, stdout, stderr };
  } catch (error) {
    return { error: gate.settle(error), calls, tokenCalls, stdout, stderr };
  }
}

const NO_TOKEN = { tokenError: new Error('no usable token for github') };

test('help flags print usage without calling skill.token', async () => {
  const cases = [
    [],
    ['--help'],
    ['-h'],
    ['-?'],
    ['help'],
    ['help', 'pr'],
    ['pr', '--help'],
    ['pr', '-h'],
    ['pr', 'view', '--help'],
    ['pr', 'view', '-h'],
    ['issue', 'create', '--help'],
    ['pr', 'merge', '42', '--squash', '--help'],
  ];

  for (const args of cases) {
    const result = await runGh(args, NO_TOKEN);
    is(result.error?.exitCode, 0, `expected exit 0 for ${JSON.stringify(args)}`);
    is(result.tokenCalls.length, 0, `skill.token must not run for ${JSON.stringify(args)}`);
    ok(/USAGE|SUBCOMMANDS|gh\.jsh/.test(result.stdout.join('\n')));
    ok(!/No GitHub token/.test(result.error?.message || ''));
  }
});

test('gh version and --version work without a token', async () => {
  for (const args of [['version'], ['--version']]) {
    const result = await runGh(args, NO_TOKEN);
    is(result.error?.exitCode, 0, `expected exit 0 for ${JSON.stringify(args)}`);
    is(result.tokenCalls.length, 0, `skill.token must not run for ${JSON.stringify(args)}`);
    ok(/gh\.jsh \(SLICC GitHub CLI\)/.test(result.stdout.join('\n')));
  }
});

test('a missing token still fails a real gh pr list', async () => {
  const result = await runGh(['pr', 'list', '-R', 'octo/repo'], NO_TOKEN);
  is(result.error?.exitCode, 1);
  ok(result.tokenCalls.length >= 1);
  is(result.tokenCalls[0], 'github');
  ok(/No GitHub token available/.test(result.error.message));
  is(result.calls.length, 0);
});

test('the missing-token error names the SLICC 7 sign-in, jerk github create', async () => {
  const result = await runGh(['pr', 'list', '-R', 'octo/repo'], NO_TOKEN);
  is(result.error?.exitCode, 1);
  ok(result.error.message.includes('Run `jerk github create` to sign in'), result.error.message);
  ok(!result.error.message.includes('oauth-token'), 'SLICC 6 had oauth-token; SLICC 7 does not');
  is(result.stdout, []);
  is(result.stderr, []);
});

test('does not swallow --help as a flag value', async () => {
  const asValue = await runGh(['issue', 'create', '--body', '-h', '-R', 'octo/repo'], NO_TOKEN);
  is(asValue.error?.exitCode, 1);
  ok(asValue.tokenCalls.length >= 1);
  ok(/No GitHub token available/.test(asValue.error.message));
  ok(!/USAGE/.test(asValue.stdout.join('\n')));

  const withToken = await runGh(['issue', 'create', '--body', '-h', '-R', 'octo/repo']);
  is(withToken.error?.exitCode, 1);
  ok(withToken.tokenCalls.length >= 1);
  ok(/title required|usage: gh issue create/i.test(withToken.error.message));
  ok(!/USAGE/.test(withToken.stdout.join('\n')));
});
