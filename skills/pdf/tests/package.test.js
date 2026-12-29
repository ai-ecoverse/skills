import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json installs pdf-text and create-pdf with poppler, qpdf, open and pdf-lib', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/pdf');
  is(manifest.private, true);
  is(manifest.bin, {
    'pdf-text': 'scripts/pdf-text.jsh',
    'create-pdf': 'scripts/create-pdf.jsh',
  });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(Object.keys(manifest.dependencies).sort(), [
    '@ai-ecoverse/slicc-open',
    '@ai-ecoverse/wasm-poppler',
    '@ai-ecoverse/wasm-qpdf',
    'pdf-lib',
  ]);
  for (const [name, version] of Object.entries(manifest.dependencies))
    ok(/^\d+\.\d+\.\d+(-\d+)?$/.test(version), `${name} is pinned exactly`);
});

test('both bin targets start with the jsh hashbang and answer --help and -h', async () => {
  for (const [command, target] of Object.entries(pkg().bin)) {
    ok(read(target).startsWith('#!/usr/bin/env jsh\n'), target);
    for (const flag of ['--help', '-h']) {
      const r = await run(target, [flag], { modules: { 'sliccy:exec': {}, child_process: {} } });
      is(r.exitCode, 0);
      ok(r.stdout.toLowerCase().includes(`usage: ${command}`), r.stdout);
      is(r.stderr, '');
    }
  }
});

test('nothing shipped names a SLICC 6 tool or path', () => {
  const shipped = [...Object.values(pkg().bin), 'SKILL.md', 'references/text-extraction.md'];
  for (const file of shipped) {
    const text = read(file);
    for (const gone of [/pdftk/, /\/shared/, /\/workspace/, /esm\.sh/, /ipk/, /follower/, /ssh/])
      ok(!gone.test(text), `${file}: ${gone}`);
  }
});

test('SKILL.md documents the package install', () => {
  ok(read('SKILL.md').includes("cd /opt/user && pnpm add <this skill's folder>"));
});
