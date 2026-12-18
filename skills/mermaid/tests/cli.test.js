import test, { is, ok } from 'tst';
import { BUNDLE, BUNDLE_PATH, leader, mermaid } from './run.js';

const DIAGRAM = 'flowchart LR\n  A[Start] --> B[End]\n';
const kinds = (b) => b.events.map((e) => e[0]);

test('--help, `help`, and --help after a usage error all print help', async () => {
  for (const argv of [['--help'], ['help'], ['a.mmd', 'b.mmd', '--help']]) {
    const b = leader();
    const r = await mermaid(argv, { browser: b });
    is(r.exitCode, 0, argv.join(' '));
    ok(r.stdout.includes('A browser that sliccy:browser reaches'));
    ok(!r.stdout.includes('ipk'), 'no SLICC 6 install line');
    is(b.events, []);
  }
});

test('bare mermaid with nothing piped prints help; with -o it is an error, not success', async () => {
  const tty = await mermaid([], { tty: true });
  is(tty.exitCode, 0);
  ok(tty.stdout.includes('USAGE'));
  const empty = await mermaid([], { stdin: '' });
  is(empty.exitCode, 0);
  ok(empty.stdout.includes('USAGE'));
  const withOut = await mermaid(['-o', '/w/out.svg'], { tty: true });
  is(withOut.exitCode, 1);
  ok(withOut.stderr.includes('no diagram'));
});

test('a piped diagram renders in a new about:blank tab that is closed afterwards', async () => {
  const b = leader();
  const r = await mermaid(['-o', '/w/out.svg'], { stdin: DIAGRAM, browser: b });
  is(r.exitCode, 0, r.stderr);
  is(r.vfs['/w/out.svg'], `<svg><text>${DIAGRAM}</text></svg>`);
  is(r.stdout, '/w/out.svg');
  is(kinds(b), ['ensureTab', 'write', 'evalAsync', 'close']);
  const [, url, matchUrl] = b.events[0];
  is(url, 'about:blank');
  ok(matchUrl instanceof RegExp, 'matchUrl is a RegExp');
  for (const existing of ['about:blank', '', 'https://example.com/', 'file:///x.html'])
    ok(!matchUrl.test(existing), `an open ${existing || 'empty'} tab is never reused`);
  ok(b.html.includes(BUNDLE), 'the installed mermaid.min.js is the page script');
  ok(b.html.includes("securityLevel: 'strict'"));
  is(r.afterExit, []);
});

test('a UTF-8 diagram file reaches the page as text, labels intact', async () => {
  const text = 'flowchart LR\n  A[Café — ✓] --> B[日本]\n';
  const r = await mermaid(['/w/d.mmd'], { files: { '/w/d.mmd': text } });
  is(r.exitCode, 0, r.stderr);
  is(r.stdout, `<svg><text>${text}</text></svg>`);
});

test("a diagram Mermaid rejects exits 1 with Mermaid's message after the tab is closed", async () => {
  const b = leader({ render: () => ({ status: 'err', text: 'Parse error on line 2' }) });
  const r = await mermaid(['render', '-'], { stdin: 'flowchart LR\n  ][\n', browser: b });
  is(r.exitCode, 1);
  is(r.stderr, 'mermaid: Parse error on line 2');
  is(kinds(b), ['ensureTab', 'write', 'evalAsync', 'close']);
  is(r.afterExit, []);
});

test('a page that never finishes is a timeout error, and anything but a whole SVG is refused', async () => {
  const hb = leader({ render: () => null });
  const hung = await mermaid(['render', '-'], { stdin: DIAGRAM, browser: hb });
  is(hung.exitCode, 1);
  ok(hung.stderr.includes('did not finish rendering within 20s'), hung.stderr);
  is(kinds(hb).at(-1), 'close');
  is(hung.afterExit, []);
  const cut = await mermaid(['render', '-', '-o', '/w/x.svg'], {
    stdin: DIAGRAM,
    browser: leader({ render: () => ({ status: 'ok', text: '<svg><g>' }) }),
  });
  is(cut.exitCode, 1);
  ok(cut.stderr.includes('no complete SVG'));
  ok(!Object.hasOwn(cut.vfs, '/w/x.svg'), 'no output file');
});

test('a browser that refuses the page still has its tab closed before the command fails', async () => {
  const b = leader({ writeFails: 'surface.protected' });
  const r = await mermaid(['render', '-'], { stdin: DIAGRAM, browser: b });
  is(r.exitCode, 1);
  is(r.stderr, 'mermaid: surface.protected');
  is(kinds(b), ['ensureTab', 'write', 'close']);
  is(r.afterExit, []);
});

test('no reachable browser exits 1 and says so', async () => {
  const b = leader({ openFails: 'no Chrome DevTools endpoint found' });
  const r = await mermaid(['render', '-'], { stdin: DIAGRAM, browser: b });
  is(r.exitCode, 1);
  is(r.stderr, 'mermaid: could not open a browser tab: no Chrome DevTools endpoint found');
  is(kinds(b), ['ensureTab']);
});

test('the bundle is mermaid/dist/mermaid.min.js from the package; missing, it opens no tab', async () => {
  const b = leader();
  const r = await mermaid(['render', '-'], { stdin: DIAGRAM, bundle: null, browser: b });
  is(r.exitCode, 1);
  is(
    r.stderr,
    "mermaid: mermaid/dist/mermaid.min.js is missing. Reinstall this skill's package with pnpm add."
  );
  is(b.events, []);
  ok(!BUNDLE_PATH.includes('/shared/'));
});

test('nothing is written outside the -o path: no page file, no bundle cache', async () => {
  const r = await mermaid(['render', '-', '-o', '/w/o.svg'], { stdin: DIAGRAM });
  is(r.exitCode, 0, r.stderr);
  is(Object.keys(r.vfs).sort(), [BUNDLE_PATH, '/w/o.svg'].sort());
});

test('usage errors: unknown or empty theme exits 2; a missing file exits 1', async () => {
  const d = { '/w/d.mmd': DIAGRAM };
  const theme = await mermaid(['/w/d.mmd', '--theme', 'neon'], { files: d });
  is(theme.exitCode, 2);
  ok(theme.stderr.includes('unknown theme: neon'));
  is((await mermaid(['/w/d.mmd', '--theme='], { files: d })).exitCode, 2);
  is((await mermaid(['/w/d.mmd', '--output='], { files: d })).exitCode, 2);
  is((await mermaid(['a', 'b'])).exitCode, 2);
  const missing = await mermaid(['missing.mmd']);
  is(missing.exitCode, 1);
  is(missing.stderr, 'mermaid: no such file: missing.mmd');
});
