import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { withWorld } from './world.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('package.json bin installs kev and cua-s1, with their models pinned', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/decide-quickly');
  is(manifest.bin, { 'cua-s1': 'scripts/cua-s1.jsh', kev: 'scripts/kev.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(Object.keys(manifest.dependencies), [
    '@ai-ecoverse/cua-s1.js',
    '@ai-ecoverse/kev.js',
    'onnxruntime-web',
  ]);
  for (const version of Object.values(manifest.dependencies)) ok(/^\d+\.\d+\.\d+$/.test(version));
});

test('SKILL.md documents the package install', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
});

for (const name of ['kev', 'cua-s1']) {
  test(`${name} starts with the jsh hashbang and prints its help without a download`, async () => {
    ok(read(`scripts/${name}.jsh`).startsWith('#!/usr/bin/env jsh\n'));
    await withWorld({}, async (world) => {
      const sub = name === 'kev' ? 'ask' : 'plan';
      for (const words of [['--help'], ['-h'], ['help'], [], [sub, '--help']]) {
        const r = await world.run(name, words);
        is([r.exitCode, r.stderr], [0, ''], words.join(' '));
        ok(r.stdout.startsWith(`${name} — `), r.stdout.slice(0, 40));
      }
      is(world.requests, []);
    });
  });
}
