import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

// Runs the real printful.jsh with a token stored in ~/.local/state/printful and
// the runtime's output surface. No network: `auth token` must not need one,
// and any fetch here fails the test.
const TOKEN = 'pf_live_abcdefghijklmnopqrstuvwxyz0123456789';

async function printful(args, config) {
  const r = await run('scripts/printful.jsh', args, {
    modules: {
      'sliccy:skill': { config: async () => null },
      'sliccy:browser': {},
      'sliccy:exec': async () => ({ exitCode: 1 }),
      fs: nodeFs({ '/home/tester/.local/state/printful/auth.json': JSON.stringify(config) }),
    },
  });
  return { code: r.exitCode, stdout: r.stdout.replace(/\n$/, ''), stderr: r.stderr };
}

const stored = { token: TOKEN, token_source: 'private-token', token_expires_at: null };

test('auth token prints the stored token, and only it, on one line', async () => {
  const r = await printful(['auth', 'token'], stored);
  is(r.code, 0, r.stderr);
  is(r.stdout, TOKEN);
});

test('auth token --json carries the token with its source and expiry', async () => {
  const exp = new Date(Date.now() + 86400000).toISOString();
  const r = await printful(['auth', 'token', '--json'], {
    ...stored,
    token_source: 'graphql-mint',
    token_expires_at: exp,
  });
  is(r.code, 0, r.stderr);
  is(JSON.parse(r.stdout), { token: TOKEN, source: 'graphql-mint', expires_at: exp });
});

test('auth token ignores --token: it never echoes an unchecked override', async () => {
  const r = await printful(['auth', 'token', '--token', 'pf_someone_else'], stored);
  is(r.stdout, TOKEN);
});

test('an expired or missing token is exit 3 with what to run, never printed', async () => {
  const expired = await printful(['auth', 'token'], {
    ...stored,
    token_expires_at: '2020-01-01T00:00:00Z',
  });
  is(expired.code, 3);
  ok(expired.stderr.includes('expired at 2020-01-01T00:00:00Z'), expired.stderr);
  ok(expired.stderr.includes('printful auth login'));
  ok(!`${expired.stdout}${expired.stderr}`.includes(TOKEN), 'expired token not printed');
  const none = await printful(['auth', 'token'], {});
  is(none.code, 3);
  ok(none.stderr.includes('Not authenticated'));
});

test('auth status (the agent-facing command) never prints the token', async () => {
  const r = await printful(['auth', 'status'], {
    ...stored,
    token_expires_at: '2020-01-01T00:00:00Z',
  });
  ok(!`${r.stdout}${r.stderr}`.includes(TOKEN), r.stdout);
});
