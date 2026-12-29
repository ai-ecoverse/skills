import { readdirSync, readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json installs pptx, with open and no library', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/pptx');
  is(manifest.private, true);
  is(manifest.bin, { pptx: 'scripts/pptx.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(Object.keys(manifest.dependencies), ['@ai-ecoverse/slicc-open']);
  ok(/^\d+\.\d+\.\d+$/.test(manifest.dependencies['@ai-ecoverse/slicc-open']));
});

test('the command has the jsh hashbang, and --help, -h, help and no arguments print help', async () => {
  ok(read('scripts/pptx.jsh').startsWith('#!/usr/bin/env jsh\n'));
  for (const words of [['--help'], ['-h'], ['help'], [], ['read', '--help']]) {
    const r = await run('scripts/pptx.jsh', words, { modules: { 'sliccy:exec': () => {} } });
    is(r.exitCode, 0);
    ok(r.stdout.startsWith('pptx — build, read and edit PowerPoint files\n'));
    is(r.stderr, '');
  }
});

test('the docs use the installed command, not a SLICC 6 path, Python or a fixed temp file', () => {
  const references = readdirSync(new URL('../references', import.meta.url));
  for (const doc of ['SKILL.md', ...references.map((name) => `references/${name}`)]) {
    const text = read(doc);
    for (const gone of ['/workspace', '/shared', '/mnt', '/tmp/', 'python3', 'curl', 'B64'])
      ok(!text.includes(gone), `${doc}: ${gone}`);
  }
  ok(read('SKILL.md').includes("cd /opt/user && pnpm add <this skill's folder>"));
});
