import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('package.json bin installs both commands from shipped jsh scripts', () => {
  is(pkg.name, '@ai-ecoverse/monday');
  is(pkg.bin, { monday: 'scripts/monday.jsh', 'monday-dip': 'scripts/monday-dip.jsh' });
  is(pkg.files, ['scripts', 'references', 'SKILL.md']);
  for (const target of Object.values(pkg.bin))
    ok(read(target).startsWith('#!/usr/bin/env jsh\n'), target);
});

test('the docs cover the install and no SLICC 6 path or command', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes("cd /opt/user && pnpm add <this skill's folder>"));
  ok(skill.includes('`$XDG_STATE_HOME/monday`'));
  for (const file of ['SKILL.md', 'references/SOURCE_PROTOCOL.md', ...Object.values(pkg.bin)])
    ok(!/\/shared|\/workspace|\/tmp\/|`which|cost --json/.test(read(file)), file);
});
