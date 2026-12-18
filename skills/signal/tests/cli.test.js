import test, { is, ok } from 'tst';
import { SIGNAL_URL, shell, signal, signalApp } from './fixtures.js';

test('tabs finds the Signal Desktop tab through sliccy:browser and probes it', async () => {
  const app = signalApp();
  const sh = shell();
  const r = await signal(['tabs'], { app, sh });
  is(r.exitCode, 0, r.stderr);
  is(r.stdout, `SIG-1\n  url:    ${SIGNAL_URL}\n  title:  Signal\n  live:   yes (Signal (1))\n`);
  is(app.queries.length, 1);
  ok(app.queries[0].urlMatch.test(SIGNAL_URL));
  ok(!app.queries[0].urlMatch.test('https://signal.org/download/'));
  is(app.evals[0].target, app.tab);
  is(sh.calls, []);
});

test('tabs --json reports the tab it found', async () => {
  const r = await signal(['tabs', '--json']);
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), {
    ok: true,
    count: 1,
    tabs: [{ id: 'SIG-1', url: SIGNAL_URL, title: 'Signal' }],
  });
});

test('tabs without a Signal tab says how to start it and exits 1', async () => {
  const sh = shell();
  const r = await signal(['tabs'], { app: signalApp({ tab: null }), sh });
  is(r.exitCode, 1);
  ok(
    r.stdout.startsWith('No Signal Desktop tabs found.\nStart Signal Desktop with remote debugging')
  );
  ok(r.stdout.includes('SLICC_CDP_URL'));
  is(sh.calls, []);
});

test('a command without a reachable CDP browser dies with the reason and the setup', async () => {
  const app = signalApp();
  app.browser.findTab = async () => {
    throw new Error('no debugger is connected\n');
  };
  const r = await signal(['chats'], { app });
  is(r.exitCode, 1);
  ok(r.stderr.startsWith('signal: could not reach a browser over CDP: no debugger is connected\n'));
  ok(r.stderr.includes('slicc launch --browser'));
  is(r.stdout, '');
});

test('a command without a Signal tab dies before any eval', async () => {
  const app = signalApp({ tab: null });
  const r = await signal(['chats'], { app });
  is(r.exitCode, 1);
  ok(r.stderr.startsWith('signal: No Signal Desktop tab found.\n'));
  is(app.evals, []);
});

test('chats lists the rows the page reports, evaluated in the Signal tab', async () => {
  const app = signalApp();
  const r = await signal(['chats', '--json'], { app });
  is(r.exitCode, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  is(out.count, 2);
  is(
    out.chats.map((c) => c.name),
    ['Book Club', 'Weekend Hikers']
  );
  ok(app.evals.every((e) => e.target === app.tab));
});

test('chats --unread keeps only chats with unread messages', async () => {
  const r = await signal(['chats', '--unread', '--json']);
  is(
    JSON.parse(r.stdout).chats.map((c) => c.name),
    ['Weekend Hikers']
  );
});

test('send refuses without --yes before touching the tab', async () => {
  const app = signalApp();
  const r = await signal(['send', 'Book Club', 'hi'], { app });
  is(r.exitCode, 1);
  ok(r.stderr.startsWith('signal: refusing to send without --yes\n'));
  is(app.queries, []);
  is(app.evals, []);
});

test('an unknown subcommand prints the usage and dies', async () => {
  const r = await signal(['frobnicate']);
  is(r.exitCode, 1);
  ok(r.stdout.startsWith('signal — Signal Desktop CLI'));
  is(r.stderr, 'signal: unknown subcommand: frobnicate\n');
});
