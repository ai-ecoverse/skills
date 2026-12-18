import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { exitStub, load } from './extract.js';
import { runHelp } from './help.js';
import { nodeFs } from './node-fs.js';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const PIN = JSON.parse(read('scripts/package.json')).dependencies['pandoc-wasm'];
const SOURCE = read('scripts/pandoc.jsh');
const PKG = '/workspace/node_modules/pandoc-wasm/package.json';
const OTHERS = {
  '/workspace/node_modules/typst-wasm/package.json': '{"version":"0.0.0"}',
  '/workspace/node_modules/@typst-wasm/fonts/package.json': '{"version":"0.0.0"}',
};

function constants(source) {
  const lines = ['PANDOC_WASM_VERSION', 'DEPS'].map((name) => {
    const m = new RegExp(`^const ${name} = .*;$`, 'm').exec(source);
    if (!m) throw new Error(`not found: const ${name}`);
    return m[0];
  });
  return new Function(`${lines.join('\n')}\nreturn { PANDOC_WASM_VERSION, DEPS };`)();
}

function install(installed, afterIpk = PIN) {
  const vfs = nodeFs({
    ...OTHERS,
    ...(installed ? { [PKG]: JSON.stringify({ version: installed }) } : {}),
  });
  const spawned = [];
  const out = [];
  const warns = [];
  const exit = exitStub();
  const scope = {
    ...constants(SOURCE),
    fs: vfs,
    cli: { die: exit.die, warn: (m) => warns.push(String(m)) },
    color: { green: (s) => s },
    console: { log: (s) => out.push(String(s)) },
    exec: {
      spawn: async (argv) => {
        spawned.push(argv);
        await vfs.promises.writeFile(PKG, JSON.stringify({ version: afterIpk }));
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    },
  };
  const fns = load(SOURCE, ['depsInstalled', 'pandocWasmVersion', 'cmdInstall'], scope);
  return { ...fns, spawned, out, warns, dies: exit.dies };
}

test('scripts/package.json pins pandoc-wasm to an exact version', () => {
  ok(/^\d+\.\d+\.\d+$/.test(PIN), `exact pin, got ${PIN}`);
});

test('the runtime installs the pandoc-wasm that pandoc-core.cjs is built from', () => {
  const { PANDOC_WASM_VERSION, DEPS } = constants(SOURCE);
  is(PANDOC_WASM_VERSION, PIN);
  is(DEPS[0], `pandoc-wasm@${PIN}`);
});

test('install upgrades an older pandoc-wasm to the pin', async () => {
  const run = install('1.1.0');
  await run.cmdInstall();
  is(run.spawned, [['ipk', 'add', `pandoc-wasm@${PIN}`, 'typst-wasm', '@typst-wasm/fonts']]);
  is(run.out, [`✓ installed pandoc-wasm@${PIN}, typst-wasm, @typst-wasm/fonts`]);
});

test('install leaves the pinned pandoc-wasm alone', async () => {
  const run = install(PIN);
  await run.cmdInstall();
  is(run.spawned, []);
  ok(run.out[0].includes('already installed'));
});

test('install fails when ipk leaves another pandoc-wasm behind', async () => {
  const run = install('1.1.0', '1.1.0');
  let name;
  try {
    await run.cmdInstall();
  } catch (e) {
    name = e.name;
  }
  is(name, 'NodeExitError');
  ok(run.dies[0].includes(`not ${PIN}`), run.dies[0]);
  is(run.out, []);
});

test('conversions warn while an older pandoc-wasm is installed', async () => {
  for (const [installed, warned] of [
    ['1.1.0', true],
    [PIN, false],
  ]) {
    const warns = [];
    const { getPandoc } = load(SOURCE, ['pandocWasmVersion', 'getPandoc'], {
      ...constants(SOURCE),
      fs: nodeFs({ [PKG]: JSON.stringify({ version: installed }) }),
      cli: { warn: (m) => warns.push(String(m)) },
      ensureDeps: async () => {},
      loadWasmBytes: async () => new ArrayBuffer(0),
      require: () => ({ createPandocInstance: async () => 'pandoc' }),
    });
    is(await getPandoc(), 'pandoc');
    is(warns.length, warned ? 1 : 0, `${installed}: ${warns}`);
    if (warned) ok(warns[0].includes(`expects ${PIN}`), warns[0]);
  }
});

test('--help names the pinned pandoc-wasm', async () => {
  const r = await runHelp('scripts/pandoc.jsh', ['--help'], { denyFs: true });
  is(r.exitCode, 0);
  ok(r.stdout.includes(`ipk add pandoc-wasm@${PIN} typst-wasm @typst-wasm/fonts`), r.stdout);
});

test('docs name only the pinned pandoc-wasm', () => {
  const docs = [
    'SKILL.md',
    ...fs.readdirSync(path.join(root, 'references')).map((f) => `references/${f}`),
  ];
  for (const doc of docs) {
    for (const m of read(doc).matchAll(/pandoc-wasm@(\d+\.\d+\.\d+)/g))
      is(m[1], PIN, `${doc}: ${m[0]}`);
  }
  for (const doc of ['SKILL.md', 'references/licensing.md'])
    ok(read(doc).includes(`pandoc-wasm@${PIN}`), `${doc} names pandoc-wasm@${PIN}`);
});
