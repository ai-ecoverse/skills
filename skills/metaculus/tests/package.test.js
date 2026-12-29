import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('package.json bin installs both commands from shipped jsh scripts', () => {
  is(pkg.name, '@ai-ecoverse/metaculus');
  is(pkg.bin, {
    metaculus: 'scripts/metaculus.jsh',
    'metaculus-ext': 'scripts/metaculus-ext.jsh',
  });
  is(pkg.files, ['scripts', 'references', 'SKILL.md']);
  is(Object.keys(pkg.dependencies), ['@ai-ecoverse/sliccy-browser']);
  for (const target of Object.values(pkg.bin))
    ok(read(target).startsWith('#!/usr/bin/env jsh\n'), target);
});

test('SKILL.md documents the install and where the token goes', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes("cd /opt/user && pnpm add <this skill's folder>"));
  ok(skill.includes('$XDG_STATE_HOME/metaculus/auth.json'));
  ok(read(pkg.bin.metaculus).includes('$XDG_STATE_HOME/metaculus/auth.json'));
});
