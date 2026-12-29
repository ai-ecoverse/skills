import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json installs pptx2pdf with the libraries it loads', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/pptx2pdf');
  is(manifest.private, true);
  is(manifest.bin, { pptx2pdf: 'scripts/pptx2pdf.jsh' });
  is(manifest.files, ['scripts', 'SKILL.md']);
  is(Object.keys(manifest.dependencies).sort(), [
    '@ai-ecoverse/slicc-open',
    '@pdf-lib/fontkit',
    'jszip',
    'pdf-lib',
  ]);
  for (const [name, version] of Object.entries(manifest.dependencies))
    ok(/^\d+\.\d+\.\d+$/.test(version), `${name} is pinned exactly`);
});

test('the command has the jsh hashbang, and --help, -h and no arguments print help', async () => {
  ok(read('scripts/pptx2pdf.jsh').startsWith('#!/usr/bin/env jsh\n'));
  for (const words of [['--help'], ['-h'], []]) {
    const r = await run('scripts/pptx2pdf.jsh', words);
    is(r.exitCode, 0);
    ok(r.stdout.startsWith('pptx2pdf — convert a PowerPoint file to PDF\n'));
    is(r.stderr, '');
  }
});

test('nothing shipped names a SLICC 6 path or imports from a CDN', () => {
  for (const file of ['scripts/pptx2pdf.jsh', 'scripts/pptx2pdf-lib.js', 'SKILL.md']) {
    for (const gone of ['/workspace', '/shared', '/mnt', 'esm.sh', 'new Function'])
      ok(!read(file).includes(gone), `${file}: ${gone}`);
  }
  ok(read('SKILL.md').includes("cd /opt/user && pnpm add <this skill's folder>"));
});
