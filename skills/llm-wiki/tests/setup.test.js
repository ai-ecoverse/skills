import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { withBox } from './run.js';

function slicc(box, { settings, mounts = 'opfs / opfs rw 0 0\n' } = {}) {
  const root = path.join(box.dir, 'slicc');
  const bin = path.join(box.dir, 'usr-bin');
  const agent = path.join(root, 'etc', 'slicc', 'agent');
  fs.mkdirSync(agent, { recursive: true });
  fs.mkdirSync(path.join(root, 'proc'), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(root, 'proc', 'mounts'), mounts);
  fs.writeFileSync(path.join(bin, 'wiki'), '');
  if (settings !== undefined)
    fs.writeFileSync(path.join(agent, 'settings.json'), JSON.stringify(settings));
  return { WIKI_SLICC_ROOT: root, PATH: `${process.env.PATH}:${bin}` };
}

function setup(box, env, words = []) {
  const r = box.run(['setup', '--json', ...words], env);
  return { ...r, report: r.stdout ? JSON.parse(r.stdout) : null };
}

const states = (report) =>
  Object.fromEntries(Object.entries(report.checks).map(([name, { state }]) => [name, state]));

test('wiki setup without a path reports what is missing and changes nothing', async () => {
  await withBox(async (box) => {
    const env = { ...slicc(box), OKF_BIN: path.join(box.dir, 'no-okf') };
    const { exitCode, report } = setup(box, env);
    is(exitCode, 1);
    is(states(report), { commands: 'missing', root: 'missing' });
    ok(report.checks.commands.text.startsWith('okf'), report.checks.commands.text);
    ok(
      /^umask 022 && cd \/opt\/user && (sudo )?pnpm add 'file:.*llm-wiki'$/.test(
        report.checks.commands.fix
      ),
      report.checks.commands.fix
    );
    is(report.checks.root.fix, 'wiki setup ~/kb');
    is(fs.existsSync(box.config), false, 'no config is written');
    is(fs.readdirSync(box.home), [], 'nothing is created in the home');
    const text = box.run(['setup'], env);
    is(text.exitCode, 1);
    ok(
      /^commands\s+missing\s+okf not installed\n\s+fix: umask 022 && cd /.test(text.stdout),
      text.stdout
    );
  });
});

test('wiki setup <path> creates a bundle, makes it the root and links the dreams', async () => {
  await withBox(async (box) => {
    const env = slicc(box);
    const kb = path.join(box.home, 'notes', 'kb');
    const { exitCode, report, stderr } = setup(box, env, [kb]);
    is(exitCode, 0, stderr);
    is(states(report), { commands: 'ok', root: 'ok', bundle: 'ok', dreams: 'ok' });
    ok(report.checks.dreams.text.includes('after 8 hours'), report.checks.dreams.text);
    is(box.run(['config', 'get', 'root']).stdout, `${kb}\n`, 'the root is where SLICC reads it');
    is(box.okfCalls()[0], ['init', kb]);
    is(setup(box, env, [kb]).exitCode, 0, 'a second run keeps the bundle');
    is(box.okfCalls().filter(([cmd]) => cmd === 'init').length, 1, 'and does not init again');
    const empty = path.join(box.home, 'empty');
    fs.mkdirSync(empty);
    is(box.run(['setup', empty], { ...env, FAKE_OKF_STATUS: '2' }).exitCode, 1);
    is(fs.existsSync(empty), true, 'a failed init leaves the empty folder');
    is(setup(box, env, [empty]).exitCode, 0, 'an empty folder becomes a bundle');
  });
});

test('wiki setup takes an existing bundle and refuses a folder that is none, or the home', async () => {
  await withBox(async (box) => {
    const env = slicc(box);
    const docs = path.join(box.home, 'docs');
    fs.mkdirSync(docs);
    fs.writeFileSync(path.join(docs, 'tax.pdf'), 'x');
    for (const bad of [docs, box.home, box.dir, path.join(docs, 'tax.pdf')]) {
      const r = box.run(['setup', bad], env);
      is(r.exitCode, 1, bad);
      is(r.stdout, '');
    }
    is(fs.existsSync(box.config), false, 'a refused folder is not the root');
    fs.writeFileSync(path.join(docs, 'a.md'), '---\ntype: Note\ntitle: A\n---\n\nText.\n');
    is(setup(box, env, [docs]).exitCode, 0, 'concepts without an index.md are a bundle');
    is(box.run(['setup', docs, 'more'], env).exitCode, 2);
    is(box.run(['setup', '--root', docs], env).exitCode, 2);
    is(
      box.run(['setup', path.join(box.home, 'new')], { ...env, OKF_BIN: '/no/okf' }).exitCode,
      127
    );
    is(fs.existsSync(path.join(box.home, 'new')), false);
  });
});

test('dreams are missing for a bundle SLICC would refuse, and the fix says what helps', async () => {
  await withBox(async (box) => {
    box.write('index.md', '# KB\n');
    const outside = setup(box, slicc(box), [box.kb]);
    is(outside.exitCode, 1);
    is(states(outside.report).dreams, 'missing', "outside the cone's home");
    ok(outside.report.checks.dreams.fix.includes('"bundles"'), outside.report.checks.dreams.fix);

    const listed = setup(box, slicc(box, { settings: { dream: { bundles: [box.kb] } } }));
    is(states(listed.report).dreams, 'ok', 'the owner listed it');
    const other = setup(box, slicc(box, { settings: { dream: { bundles: ['/srv/kb'] } } }));
    is(states(other.report).dreams, 'missing', 'the owner listed another one');

    const real = fs.realpathSync(box.kb);
    const mounts = `opfs / opfs rw 0 0\nfsa:1 ${real} fsa rw 0 0\n`;
    const list = { dream: { bundles: [box.kb] } };
    const env = slicc(box, { settings: list, mounts });
    const agent = path.join(
      env.WIKI_SLICC_ROOT,
      'opt/agent/node_modules/@ai-ecoverse/slicc-agent/package.json'
    );
    const unknown = setup(box, env).report.checks.dreams;
    is(unknown.state, 'missing', 'an agent whose version is unknown');
    ok(unknown.text.includes('this is unknown'), unknown.text);
    fs.mkdirSync(path.dirname(agent), { recursive: true });
    for (const [version, state] of [
      ['10.15.9', 'missing'],
      ['9.9.0', 'missing'],
      ['10.16.0', 'ok'],
      ['11.0.0', 'ok'],
    ]) {
      fs.writeFileSync(agent, JSON.stringify({ version }));
      is(states(setup(box, env).report).dreams, state, version);
    }

    const inHome = path.join(box.home, 'mounted');
    fs.mkdirSync(inHome);
    fs.writeFileSync(path.join(inHome, 'index.md'), '# KB\n');
    const unlisted = slicc(box, {
      mounts: `opfs / opfs rw 0 0\nfsa:1 ${fs.realpathSync(inHome)} fsa rw 0 0\n`,
    });
    fs.rmSync(path.join(unlisted.WIKI_SLICC_ROOT, 'etc/slicc/agent/settings.json'));
    const asked = setup(box, unlisted, [inHome]).report.checks.dreams;
    is(asked.state, 'missing', 'a mounted folder only the cone chose');
    ok(asked.fix.includes('"bundles"'), asked.fix);
  });
});

test('dreams the owner turned off are off, not missing; unreadable settings are missing', async () => {
  await withBox(async (box) => {
    const kb = path.join(box.home, 'kb');
    is(setup(box, slicc(box), [kb]).exitCode, 0);
    for (const dream of [{ bundles: [] }, { idleMinutes: 0 }]) {
      const { exitCode, report } = setup(box, slicc(box, { settings: { dream } }));
      is(exitCode, 0);
      is(states(report).dreams, 'off', JSON.stringify(dream));
    }
    const soon = setup(box, slicc(box, { settings: { dream: { idleMinutes: 90 } } }));
    ok(soon.report.checks.dreams.text.includes('after 90 minutes'));
    const env = slicc(box);
    fs.writeFileSync(
      path.join(env.WIKI_SLICC_ROOT, 'etc', 'slicc', 'agent', 'settings.json'),
      '{not json'
    );
    is(setup(box, env).report.checks.dreams.state, 'missing');
  });
});

test("commands only in the user's home are missing: the dream's user can't run them", async () => {
  await withBox(async (box) => {
    const env = slicc(box);
    const kb = path.join(box.home, 'kb');
    is(setup(box, env, [kb]).exitCode, 0);
    const own = path.join(box.home, 'bin');
    fs.mkdirSync(own);
    fs.copyFileSync(box.okf, path.join(own, 'okf'));
    fs.chmodSync(path.join(own, 'okf'), 0o755);
    const { report } = setup(box, { ...env, OKF_BIN: path.join(own, 'okf') });
    is(report.checks.commands.state, 'missing');
    ok(report.checks.commands.text.startsWith('okf only in your home'));
  });
});

test('packages only root can read are missing, with the chmod that opens them', async () => {
  await withBox(async (box) => {
    const env = slicc(box);
    const scope = path.join(env.WIKI_SLICC_ROOT, 'opt', 'user', 'node_modules', '@ai-ecoverse');
    const okf = path.join(scope, 'wasi-okf');
    fs.mkdirSync(okf, { recursive: true });
    fs.chmodSync(scope, 0o755);
    fs.chmodSync(okf, 0o755);
    is(setup(box, env).report.checks.commands.state, 'ok');
    fs.chmodSync(okf, 0o700);
    const { report } = setup(box, env);
    is(report.checks.commands.state, 'missing');
    is(report.checks.commands.fix, `sudo chmod -R go+rX ${scope}`);
  });
});

test('outside SLICC, setup checks okf and the bundle and says nothing about dreams', async () => {
  await withBox(async (box) => {
    const env = { WIKI_SLICC_ROOT: path.join(box.dir, 'none') };
    const { exitCode, report } = setup(box, env, [path.join(box.dir, 'fresh')]);
    is(exitCode, 0);
    is(states(report), { commands: 'ok', root: 'ok', bundle: 'ok' });
  });
});
