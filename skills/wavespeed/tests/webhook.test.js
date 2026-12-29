import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { gateway, HOOK_URL, posts, SIGNING, wavespeed } from './world.js';

const SECRET = { 'GET /webhook/secret': { data: { secret: SIGNING } } };
const LICK = '/home/tester/.slicc/webhooks/wavespeed.json';
const HOOK = { name: 'wavespeed', topic: 'wavespeed', url: HOOK_URL, signed: true };
const SUBSCRIBE = `ntfy sub wavespeed 'agent send cone --lick=webhook --source wavespeed "$NTFY_RAW"'`;
const silent = (r) =>
  ok(![HOOK_URL, SIGNING].some((s) => `${r.stdout}${r.stderr}`.includes(s)), 'no secret printed');

test('webhook create makes a hook signed with the WaveSpeed secret, passed on stdin', async () => {
  const r = await wavespeed(['webhook', 'create'], { routes: SECRET });
  is(r.exitCode, 0, r.stderr);
  is(
    r.slicc.ran.map(({ argv, stdin }) => [argv.join(' '), stdin]),
    [
      ['slicc ntfy setup', undefined],
      ['slicc ntfy hook list --json', undefined],
      ['slicc ntfy hook add wavespeed --secret-file -', SIGNING],
    ]
  );
  is(JSON.parse(r.fs.text(LICK)).target, 'cone');
  ok(r.stdout.includes(SUBSCRIBE), r.stdout);
  silent(r);
});

test('webhook create again reuses the hook and keeps an edited lick file', async () => {
  const fs = nodeFs({ [LICK]: '{"target":"cone","message":"mine"}' });
  const r = await wavespeed(['webhook', 'create', '--json'], {
    fs,
    slicc: gateway({ hooks: [{ ...HOOK }] }),
  });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), {
    name: 'wavespeed',
    topic: 'wavespeed',
    signed: true,
    created: false,
    lick_file: LICK,
    subscribe: SUBSCRIBE,
  });
  is(fs.text(LICK), '{"target":"cone","message":"mine"}');
  is(r.calls, []);
  silent(r);
});

test('webhook create passes on what root has to add', async () => {
  const r = await wavespeed(['webhook', 'create'], {
    routes: SECRET,
    slicc: gateway({ setupNote: 'slicc: the token is sealed; add this policy\n' }),
  });
  ok(r.stderr.includes('add this policy'), r.stderr);
});

test('webhook create refuses an unsigned hook, a bad name and --scoop', async () => {
  const unsigned = await wavespeed(['webhook', 'create'], {
    slicc: gateway({ hooks: [{ ...HOOK, signed: false }] }),
  });
  is(unsigned.exitCode, 1);
  ok(unsigned.stderr.includes('slicc ntfy hook rm wavespeed'), unsigned.stderr);
  for (const name of ['a b', '../x', 'Upper', "x'y"]) {
    const bad = await wavespeed(['webhook', 'create', '--name', name], { routes: SECRET });
    is(bad.exitCode, 1);
    is(bad.slicc.ran, []);
    is(bad.fs.ops, []);
  }
  const scoop = await wavespeed(['webhook', 'create', '--scoop', 'mine'], { routes: SECRET });
  is(scoop.exitCode, 1);
  ok(scoop.stderr.includes('--scoop is gone'), scoop.stderr);
  is(scoop.slicc.ran, []);
});

test('webhook list names the hooks without their URLs', async () => {
  const slicc = gateway({ hooks: [{ ...HOOK }] });
  const text = await wavespeed(['webhook', 'list'], { slicc, env: {} });
  is(text.exitCode, 0, text.stderr);
  ok(text.stdout.includes('wavespeed'));
  silent(text);
  const r = await wavespeed(['webhook', 'list', '--json'], { slicc, env: {} });
  is(JSON.parse(r.stdout), [{ name: 'wavespeed', topic: 'wavespeed', signed: true }]);
});

test('webhook secret is masked unless --reveal is given', async () => {
  const masked = await wavespeed(['webhook', 'secret'], { routes: SECRET });
  is(masked.stdout, 'whsec_c2…OQ==\n');
  const asJson = await wavespeed(['webhook', 'secret', '--json'], { routes: SECRET });
  is(JSON.parse(asJson.stdout), { secret: 'whsec_c2…OQ==', revealed: false });
  const full = await wavespeed(['webhook', 'secret', '--reveal'], { routes: SECRET });
  is(full.stdout, `${SIGNING}\n`);
});

test('run --webhook asks for Standard Webhooks callbacks and never prints the URL', async () => {
  const slicc = gateway({ hooks: [{ ...HOOK }] });
  const preview = await wavespeed(
    ['run', 'acme/paint', '--input', 'prompt=x', '--webhook', '--json'],
    { slicc }
  );
  is(JSON.parse(preview.stdout).webhook, { name: 'wavespeed', topic: 'wavespeed', signed: true });
  is(posts(preview), []);
  silent(preview);
  const r = await wavespeed(
    ['run', 'acme/paint', '--input', 'prompt=x', '--webhook', '--confirm', '--json'],
    { slicc, routes: { 'POST /acme/paint': { data: { id: 't1', webhook: HOOK_URL } } } }
  );
  is(r.exitCode, 0, r.stderr);
  is(posts(r)[0].query, { standard_webhook: HOOK_URL });
  is(JSON.parse(r.stdout).data.webhook, '<redacted-webhook-url>');
  silent(r);
});

test('a refused submit with a webhook fails without the hook URL in the error', async () => {
  const r = await wavespeed(['run', 'acme/paint', '--webhook', '--confirm'], {
    slicc: gateway({ hooks: [{ ...HOOK }] }),
    routes: { 'POST /acme/paint': [400, { message: 'prompt is required' }] },
  });
  is(r.exitCode, 1);
  ok(r.stderr.includes('prompt is required'), r.stderr);
  ok(!r.stderr.includes(encodeURIComponent(HOOK_URL)), r.stderr);
  silent(r);
});

test('run --webhook without the hook, or without slicc, submits nothing', async () => {
  const none = await wavespeed(['run', 'acme/paint', '--webhook', 'jobs', '--confirm']);
  is(none.exitCode, 1);
  ok(none.stderr.includes('wavespeed webhook create --name jobs'), none.stderr);
  is(posts(none), []);
  const bare = await wavespeed(['run', 'acme/paint', '--webhook', '--confirm'], {
    slicc: gateway({ missing: true }),
  });
  is(bare.exitCode, 1);
  ok(bare.stderr.includes('Use --wait'), bare.stderr);
  is(posts(bare), []);
});
