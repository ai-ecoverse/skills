import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { mermaid } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs mermaid from a shipped jsh script', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/mermaid');
  is(manifest.bin, { mermaid: 'scripts/mermaid.jsh' });
  is(manifest.private, true);
  is(manifest.files, ['scripts', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
});

test('sliccy:browser and the mermaid library are pinned dependencies', () => {
  const deps = pkg().dependencies;
  is(Object.keys(deps).sort(), ['@ai-ecoverse/sliccy-browser', 'mermaid']);
  for (const [name, version] of Object.entries(deps))
    ok(/^\d+\.\d+\.\d+$/.test(version), `${name} is pinned exactly`);
  ok(read('scripts/mermaid.jsh').includes("require('sliccy:browser')"));
  ok(read('scripts/mermaid.jsh').includes("'mermaid/dist/mermaid.min.js'"));
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read(pkg().bin.mermaid).startsWith('#!/usr/bin/env jsh\n'));
});

test('the script keeps no SLICC 6 path: no esbuild, ipk, /shared, open or playwright-cli', () => {
  const code = read('scripts/mermaid.jsh') + read('scripts/render-page.js');
  for (const gone of [
    'esbuild',
    'ipk',
    '/shared',
    'playwright-cli',
    'sliccy:exec',
    'targetId',
    'NodeExitError',
    'stdin.read(',
  ])
    ok(!code.includes(gone), `no ${gone}`);
});

test('the installed command answers --help and exits 0', async () => {
  const r = await mermaid(['--help']);
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('mermaid — render a Mermaid diagram to SVG\n'));
  is(r.stderr, '');
});

test('SKILL.md documents the package install and drops the SLICC 6 wording', () => {
  const md = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(md)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(md.includes('## Install (SLICC 7)'));
  ok(md.includes("cd /opt/user && pnpm add <this skill's folder>"));
  for (const gone of ['ipk', 'esbuild', '/shared', 'leader browser'])
    ok(!md.includes(gone), `no ${gone}`);
});
