import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs intent and intent-arm, with their dependencies pinned', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/intent');
  is(manifest.bin, { intent: 'scripts/intent.jsh', 'intent-arm': 'scripts/intent-arm.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(Object.keys(manifest.dependencies), [
    '@ai-ecoverse/kev.js',
    '@ai-ecoverse/sliccy-browser',
    'onnxruntime-web',
  ]);
  for (const version of Object.values(manifest.dependencies)) ok(/^\d+\.\d+\.\d+$/.test(version));
});

test('SKILL.md documents the package install and nothing of SLICC 6', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes("cd /opt/user && pnpm add file:<this skill's folder>"));
  for (const gone of ['ipk', '/workspace', '/shared', '/tmp/intent', 'leader'])
    ok(!skill.includes(gone), `SKILL.md still mentions ${gone}`);
});

for (const name of ['intent', 'intent-arm']) {
  test(`${name} starts with the jsh hashbang and prints its help without a browser`, async () => {
    ok(read(`scripts/${name}.jsh`).startsWith('#!/usr/bin/env jsh\n'));
    const modules = { 'sliccy:browser': {}, 'sliccy:exec': {} };
    const r = await run(`scripts/${name}.jsh`, ['--help'], { modules });
    is([r.exitCode, r.stderr], [0, '']);
    ok(r.stdout.startsWith(`${name} — `), r.stdout.slice(0, 40));
    ok(!/\/shared|\/workspace|VFS|leader/.test(r.stdout));
  });
}
