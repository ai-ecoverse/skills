import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('package.json bin installs servicenow from the shipped jsh script', () => {
  is(pkg.name, '@ai-ecoverse/servicenow');
  is(pkg.bin, { servicenow: 'scripts/servicenow.jsh' });
  is(pkg.files, ['scripts', 'references', 'SKILL.md']);
  is(Object.keys(pkg.dependencies), ['@ai-ecoverse/sliccy-browser']);
  ok(read(pkg.bin.servicenow).startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the install and the state file, and no SLICC 6 path', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes("cd /opt/user && pnpm add <this skill's folder>"));
  ok(skill.includes('$XDG_STATE_HOME/servicenow/config.json'));
  for (const text of [skill, read(pkg.bin.servicenow)])
    ok(!/\/shared|\/workspace|playwright-cli/.test(text));
});
