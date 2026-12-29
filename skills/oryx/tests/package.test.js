import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('package.json bin installs oryx from the shipped jsh script', () => {
  is(pkg.name, '@ai-ecoverse/oryx');
  is(pkg.bin, { oryx: 'scripts/oryx.jsh' });
  is(pkg.files, ['scripts', 'references', 'assets', 'SKILL.md']);
  is(Object.keys(pkg.dependencies), ['@ai-ecoverse/sliccy-browser']);
  ok(read(pkg.bin.oryx).startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md and --help document the install and no SLICC 6 path', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes("cd /opt/user && pnpm add <this skill's folder>"));
  for (const text of [skill, read(pkg.bin.oryx)]) {
    ok(!/\/workspace|\/shared|curl/.test(text));
    ok(text.includes('$XDG_STATE_HOME/oryx/config.json'));
  }
});
