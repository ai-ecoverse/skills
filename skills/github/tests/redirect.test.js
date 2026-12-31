import test, { is, ok } from 'tst';
import { answer, away, network, REASONS } from './redirects.js';
import { pull, runGh, stateFile, text, world } from './watch-world.js';

const API = 'https://api.github.com';
const NAME = 'pr-octo-repo-42';
const WATCH = ['pr', 'watch', '42', '-R', 'octo/repo'];
const unsigned = () => ({
  gatewayHooks: [
    { name: NAME, topic: NAME, url: 'https://ntfy.sliccy.ai/hook/old', signed: false },
  ],
  githubHooks: [
    { id: 7, active: true, events: [], config: { url: 'https://ntfy.sliccy.ai/hook/old' } },
  ],
});
const secretOf = (w) =>
  w.spawned.find(({ argv }) => argv.includes('--secret-file'))?.stdin ?? 'no secret was made';

test('the webhook secret goes to GitHub with a fetch that fails at a redirect', async () => {
  for (const [seed, method, path] of [
    [{}, 'POST', '/repos/octo/repo/hooks'],
    [unsigned(), 'PATCH', '/repos/octo/repo/hooks/7'],
  ]) {
    const w = world(seed);
    const r = await runGh(w, WATCH);
    is(r.exitCode, 0, r.stderr);
    is(
      w.githubCalls.map((c) => [c.method, c.url, c.redirect, c.body.includes(secretOf(w))]),
      [[method, API + path, 'error', true]]
    );
    is(w.githubCalls[0].headers.Authorization, 'Bearer fake');
  }
});

test('a renamed repo gets the hook under its new name, which needs no redirect', async () => {
  const w = world({ pulls: { 42: pull(42, { base: { repo: { full_name: 'octo/new-name' } } }) } });
  const r = await runGh(w, WATCH);
  is(r.exitCode, 0, r.stderr);
  is(
    w.githubCalls.map((c) => c.url),
    [`${API}/repos/octo/new-name/hooks`]
  );
});

test('a redirect ends pr watch with exit 1, and no other host is asked', async () => {
  for (const kind of Object.keys(REASONS)) {
    for (const seed of [{}, unsigned()]) {
      const w = world({ ...seed, redirect: kind });
      const r = await runGh(w, WATCH);
      is([r.exitCode, r.stdout], [1, ''], kind);
      is(
        w.githubCalls.map((c) => new URL(c.url).origin),
        [API]
      );
      ok(r.stderr.includes(REASONS[kind](API)), r.stderr);
      ok(r.stderr.includes('no other host got the webhook secret'), r.stderr);
      ok(!r.stderr.includes(secretOf(w)));
      is([...w.gateway.keys()], [], 'the new gateway hook is removed again');
      is(text(w, stateFile(NAME)), undefined);
    }
  }
});

test('the hook request is tried three times when GitHub is busy', async () => {
  const w = world({ githubBusy: 2 });
  is((await runGh(w, WATCH)).exitCode, 0);
  is(w.githubCalls.length, 3);
  const down = world({ githubBusy: 9 });
  const r = await runGh(down, WATCH);
  is([r.exitCode, down.githubCalls.length], [1, 3]);
  ok(r.stderr.includes('pr watch failed: HTTP 503'), r.stderr);
});

const BROKER = 'https://broker.example';
const CODE = 'made-up-device-code';
const FLOW = {
  device_code: CODE,
  user_code: 'AB-CD',
  verification_uri: `${BROKER}/device`,
  interval: 0.001,
};
const attributed = (poll, kind) => {
  const w = world();
  const web = network((url) => {
    if (url === `${BROKER}/user-token/start`) return answer(FLOW);
    if (url === `${BROKER}/user-token/poll`) return poll();
    return answer({ made: true });
  }, kind);
  w.fetch = web.fetch;
  const words = ['api', '-i', '-X', 'POST', '/repos/octo/repo/issues', '-f', 'title=x'];
  return runGh(w, words, { CLAUDECODE: '1', AS_A_BOT_URL: BROKER }).then((r) => ({ ...r, web }));
};

test('the device code goes to the broker with a fetch that fails at a redirect', async () => {
  const r = await attributed(() => answer({ access_token: 'bot' }));
  is(r.exitCode, 0, r.stderr);
  is(
    r.web.calls.filter((c) => String(c.body).includes(CODE)).map((c) => [c.url, c.redirect]),
    [[`${BROKER}/user-token/poll`, 'error']]
  );
  is(r.web.calls.at(-1).headers.Authorization, 'Bearer bot');
});

test('a redirect of the broker ends the command, and nothing is written as the user', async () => {
  for (const kind of Object.keys(REASONS)) {
    const r = await attributed(away, kind);
    is([r.exitCode, r.stdout], [1, ''], kind);
    is(
      r.web.calls.map((c) => c.url),
      [`${BROKER}/user-token/start`, `${BROKER}/user-token/poll`]
    );
    ok(r.stderr.includes(REASONS[kind](BROKER)), r.stderr);
    ok(r.stderr.includes('no other host got the device code'), r.stderr);
    ok(!r.stderr.includes(CODE));
  }
});
