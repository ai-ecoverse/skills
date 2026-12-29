import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json installs xlsx and excel, and SheetJS 0.20.2 or later as a pinned dependency', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/xlsx');
  is(manifest.private, true);
  is(manifest.bin, { xlsx: 'scripts/xlsx.jsh', excel: 'scripts/excel.jsh' });
  is(manifest.files, ['scripts', 'SKILL.md']);
  is(Object.keys(manifest.dependencies), ['@e965/xlsx']);
  const pinned = manifest.dependencies['@e965/xlsx'];
  ok(/^\d+\.\d+\.\d+$/.test(pinned), `pinned ${pinned}`);
  const [major, minor, patch] = pinned.split('.').map(Number);
  ok(major > 0 || minor > 20 || (minor === 20 && patch >= 2), `pinned ${pinned}`);
});

test('both commands have the jsh hashbang and answer --help, -h and help', async () => {
  for (const [command, target] of Object.entries(pkg().bin)) {
    ok(read(target).startsWith('#!/usr/bin/env jsh\n'), target);
    for (const words of [['--help'], ['-h'], ['help'], []]) {
      const r = await run(target, words, { modules: { 'sliccy:exec': {} } });
      is(r.exitCode, 0);
      ok(r.stdout.startsWith(`${command} — `), r.stdout.slice(0, 80));
      is(r.stderr, '');
    }
  }
});

test('nothing shipped names a SLICC 6 path or module, a bundle, or curl', () => {
  for (const file of ['scripts/xlsx.jsh', 'scripts/excel.jsh', 'SKILL.md']) {
    const text = read(file);
    for (const gone of ['/workspace', '/shared', '/tmp/', 'curl', 'esbuild', 'ipk', 'SLICC 6'])
      ok(!text.includes(gone), `${file}: ${gone}`);
  }
  ok(read('SKILL.md').includes("cd /opt/user && pnpm add <this skill's folder>"));
});
