#!/usr/bin/env node

import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMain } from './is-main.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const LINK_DIR = join('test', 'unit', 'tools');

export function toolTests(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(rel);
      } else if (entry.name.endsWith('.test.mjs')) found.push(rel);
    }
  };
  walk('tools');
  return found.sort();
}

export function wrapperFor(test) {
  const wrapper = join(LINK_DIR, relative('tools', test));
  const target = relative(dirname(wrapper), test).split(sep).join('/');
  return { wrapper, text: `import '${target}';\n` };
}

export function linkUnitTests(root = REPO_ROOT) {
  rmSync(join(root, LINK_DIR), { recursive: true, force: true });
  const tests = toolTests(root);
  for (const test of tests) {
    const { wrapper, text } = wrapperFor(test);
    mkdirSync(dirname(join(root, wrapper)), { recursive: true });
    writeFileSync(join(root, wrapper), text);
  }
  return tests.length;
}

if (isMain(import.meta.url)) {
  const count = linkUnitTests(process.argv[2] ? resolve(process.argv[2]) : REPO_ROOT);
  console.error(`link-unit-tests: PASS ${count} tools tests linked into ${LINK_DIR}`);
}
