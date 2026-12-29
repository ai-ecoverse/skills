import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('package.json bin installs sharepoint from the shipped jsh script', () => {
  is(pkg.name, '@ai-ecoverse/sharepoint');
  is(pkg.bin, { sharepoint: 'scripts/sharepoint.jsh' });
  is(pkg.files, ['scripts', 'references', 'SKILL.md']);
  is(Object.keys(pkg.dependencies), ['@ai-ecoverse/sliccy-browser']);
  ok(read(pkg.bin.sharepoint).startsWith('#!/usr/bin/env jsh\n'));
});

test('the docs cover the install and the token file, and no SLICC 6 path', () => {
  ok(read('SKILL.md').includes('## Install (SLICC 7)'));
  ok(read('SKILL.md').includes("cd /opt/user && pnpm add <this skill's folder>"));
  ok(read('references/COMMANDS.md').includes('$XDG_STATE_HOME/sharepoint/token'));
  for (const file of ['SKILL.md', 'references/COMMANDS.md', pkg.bin.sharepoint])
    ok(!/\/shared|\/workspace|openWindow/.test(read(file)), file);
});
