import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test, { is, ok } from 'tst';
import { runHelp } from './help.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs pandoc from a shipped jsh script', () => {
  const manifest = pkg();
  is(manifest.bin, { pandoc: 'scripts/pandoc.jsh' });
  is(manifest.private, true);
  for (const file of ['scripts/pandoc.jsh', 'scripts/pandoc-core.cjs', 'references', 'SKILL.md'])
    ok(manifest.files.includes(file), `${file} is in files`);
  ok(!manifest.files.includes('scripts'), 'build tooling stays out of the package');
  is(manifest.dependencies, undefined);
});

test('the bin target starts with the jsh hashbang', () => {
  const [, target] = Object.entries(pkg().bin)[0];
  ok(read(target).startsWith('#!/usr/bin/env jsh\n'));
});

test('the installed command answers --help and exits 0', async () => {
  const [, target] = Object.entries(pkg().bin)[0];
  const r = await runHelp(target, ['--help'], { denyFs: true });
  is(r.exitCode, 0);
  ok(r.stdout.includes('pandoc convert -f <from> -t <to> <input> [-o out]'));
  is(r.stderr, '');
});

test('SKILL.md drops the SLICC 6 command and script keys', () => {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(read('SKILL.md'))[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
});

test('the shipped pandoc-core.cjs loads and exports createPandocInstance', () => {
  const core = createRequire(import.meta.url)('../scripts/pandoc-core.cjs');
  is(typeof core.createPandocInstance, 'function');
});
