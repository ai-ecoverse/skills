import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkFrontmatter,
  checkSkills,
  MAX_DESCRIPTION,
  skillFiles,
} from './check-skill-frontmatter.mjs';

const skill = { path: 'skills/s/SKILL.md', name: 's' };
const md = (front) => `---\n${front}\n---\n\n# s\n`;

test('only skills/<name>/SKILL.md paths are checked, in a stable order', () => {
  assert.deepEqual(
    skillFiles([
      'skills/b/SKILL.md',
      'skills/a/SKILL.md',
      'skills/a/references/SKILL.md',
      'README.md',
      'skills/c/skill.md',
    ]),
    [
      { path: 'skills/a/SKILL.md', name: 'a' },
      { path: 'skills/b/SKILL.md', name: 'b' },
    ]
  );
});

test('well-formed frontmatter passes, including folded and quoted descriptions', () => {
  assert.deepEqual(checkFrontmatter(skill, md('name: s\ndescription: Does s things.')), []);
  assert.deepEqual(checkFrontmatter(skill, md('name: s\ndescription: "Use it when: x"')), []);
  assert.deepEqual(
    checkFrontmatter(
      skill,
      md('name: s\ndescription: >-\n  Use it when: x\n  or y\nallowed-tools: bash')
    ),
    []
  );
});

test('an unquoted ": " in a value is invalid YAML, as tessl-lint reports it', () => {
  const [problem, ...rest] = checkFrontmatter(skill, md('name: s\ndescription: Use it when: x'));
  assert.deepEqual(rest, []);
  assert.match(
    problem,
    /^skills\/s\/SKILL\.md: frontmatter is not valid YAML \(.+\); quote a value/
  );
});

test('a description longer than 1024 characters fails, and exactly 1024 passes', () => {
  assert.equal(MAX_DESCRIPTION, 1024);
  const at = 'a'.repeat(1024);
  assert.deepEqual(checkFrontmatter(skill, md(`name: s\ndescription: ${at}`)), []);
  assert.deepEqual(checkFrontmatter(skill, md(`name: s\ndescription: ${at}b`)), [
    'skills/s/SKILL.md: description is 1025 characters, tessl-lint allows at most 1024',
  ]);
});

test('a missing or empty description, a wrong name and missing frontmatter fail', () => {
  assert.deepEqual(checkFrontmatter(skill, md('name: s')), [
    'skills/s/SKILL.md: frontmatter description must be a non-empty string',
  ]);
  assert.deepEqual(checkFrontmatter(skill, md('name: s\ndescription: "  "')), [
    'skills/s/SKILL.md: frontmatter description must be a non-empty string',
  ]);
  assert.deepEqual(checkFrontmatter(skill, md('name: t\ndescription: x')), [
    'skills/s/SKILL.md: frontmatter name is "t", expected "s"',
  ]);
  assert.deepEqual(checkFrontmatter(skill, '# s\n\nno frontmatter\n'), [
    'skills/s/SKILL.md: no YAML frontmatter between --- lines at the top of the file',
  ]);
  assert.deepEqual(checkFrontmatter(skill, md('- a\n- b')), [
    'skills/s/SKILL.md: frontmatter must be a YAML mapping',
  ]);
});

test('checkSkills reads each SKILL.md and collects every problem', () => {
  const files = {
    'skills/a/SKILL.md': md('name: a\ndescription: fine'),
    'skills/b/SKILL.md': md('name: b\ndescription: Use it when: x'),
  };
  const { count, problems } = checkSkills(Object.keys(files), (path) => files[path]);
  assert.equal(count, 2);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^skills\/b\/SKILL\.md: frontmatter is not valid YAML/);
});

test('the CLI passes on the repo and prints ::error lines for a broken SKILL.md', () => {
  const tool = fileURLToPath(new URL('./check-skill-frontmatter.mjs', import.meta.url));
  const repo = fileURLToPath(new URL('..', import.meta.url));
  const tracked = spawnSync('git', ['ls-files'], { cwd: repo, encoding: 'utf8' }).stdout;
  const clean = spawnSync('node', [tool], { cwd: repo, input: tracked, encoding: 'utf8' });
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stderr, /^check-skill-frontmatter: PASS \d+ SKILL\.md frontmatter blocks$/m);
  const root = mkdtempSync(join(tmpdir(), 'check-skill-frontmatter-'));
  try {
    mkdirSync(join(root, 'skills', 'b'), { recursive: true });
    writeFileSync(
      join(root, 'skills', 'b', 'SKILL.md'),
      md('name: b\ndescription: Use it when: x')
    );
    const broken = spawnSync('node', [tool], {
      cwd: root,
      input: 'skills/b/SKILL.md\n',
      encoding: 'utf8',
    });
    assert.equal(broken.status, 1);
    assert.match(
      broken.stderr,
      /^::error title=check-skill-frontmatter::skills\/b\/SKILL\.md: frontmatter is not valid YAML/m
    );
    assert.match(broken.stderr, /^check-skill-frontmatter: 1 problem\(s\)$/m);
    assert.doesNotMatch(broken.stderr, /PASS/);
    const missing = spawnSync('node', [tool], {
      cwd: root,
      input: 'skills/no-such-skill-here/SKILL.md\n',
      encoding: 'utf8',
    });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /^check-skill-frontmatter: ENOENT/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
