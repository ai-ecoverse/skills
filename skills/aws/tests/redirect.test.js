import test, { is, ok } from 'tst';
import { answer, away, network, REASONS } from './redirects.js';
import { run } from './run.js';

const SESSION = 'made-up-session-token';
const env = {
  AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE',
  AWS_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  AWS_SESSION_TOKEN: SESSION,
};
const COMMANDS = [
  [['sts', 'get-caller-identity'], 'https://sts.amazonaws.com'],
  [['ce', 'get-cost-and-usage'], 'https://ce.us-east-1.amazonaws.com'],
];
const aws = (words, web) =>
  run('scripts/aws.jsh', words, {
    env,
    fetch: web.fetch,
    modules: { 'sliccy:skill': { config: async () => ({}) } },
  });
const origins = (web) => web.calls.map((c) => new URL(c.url).origin);

test('every signed request asks fetch to fail at a redirect', async () => {
  for (const [words, origin] of COMMANDS) {
    const web = network(() => answer({ ResultsByTime: [] }));
    const r = await aws([...words, '--json'], web);
    is(r.exitCode, 0, r.stderr);
    is(origins(web), [origin]);
    is(
      web.calls.map((c) => [c.headers['x-amz-security-token'], c.redirect]),
      [[SESSION, 'error']]
    );
  }
});

test('a redirect ends every command with exit 1, and no other host is asked', async () => {
  for (const kind of Object.keys(REASONS)) {
    for (const [words, origin] of COMMANDS) {
      for (const extra of [[], ['--json']]) {
        const web = network(away, kind);
        const r = await aws([...words, ...extra], web);
        is([r.exitCode, r.stdout], [1, ''], `${kind} ${words}`);
        is(origins(web), [origin]);
        ok(r.stderr.includes(REASONS[kind](origin)), r.stderr);
        ok(r.stderr.includes('no other host got the credentials'), r.stderr);
        ok(!r.stderr.includes(SESSION));
      }
    }
  }
});

test('a SLICC that cannot refuse redirects sends nothing and says to update it', async () => {
  const web = network(() => answer({}), 'outdated');
  const r = await aws(['sts', 'get-caller-identity', '--json'], web);
  is([r.exitCode, r.stdout, web.calls], [1, '', []]);
  ok(r.stderr.includes('nothing was sent. Reload it'), r.stderr);
});
