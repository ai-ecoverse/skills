#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';

import { isMain } from './is-main.mjs';

export const MAX_DESCRIPTION = 1024;
const SKILL_MD = /^skills\/([^/]+)\/SKILL\.md$/;
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export function skillFiles(paths) {
  return paths
    .map((path) => SKILL_MD.exec(path))
    .filter(Boolean)
    .map(([path, name]) => ({ path, name }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export function checkFrontmatter({ path, name }, text) {
  const block = FRONTMATTER.exec(String(text ?? ''));
  if (!block) return [`${path}: no YAML frontmatter between --- lines at the top of the file`];
  let data;
  try {
    data = load(block[1]);
  } catch (error) {
    return [
      `${path}: frontmatter is not valid YAML (${error.message.split('\n')[0]}); quote a value that contains ": " or " #"`,
    ];
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return [`${path}: frontmatter must be a YAML mapping`];
  }
  const problems = [];
  if (data.name !== name) {
    problems.push(`${path}: frontmatter name is ${JSON.stringify(data.name)}, expected "${name}"`);
  }
  const { description } = data;
  if (typeof description !== 'string' || !description.trim()) {
    problems.push(`${path}: frontmatter description must be a non-empty string`);
  } else if (description.length > MAX_DESCRIPTION) {
    problems.push(
      `${path}: description is ${description.length} characters, tessl-lint allows at most ${MAX_DESCRIPTION}`
    );
  }
  return problems;
}

export function checkSkills(paths, read) {
  const skills = skillFiles(paths);
  const problems = skills.flatMap((skill) => checkFrontmatter(skill, read(skill.path)));
  return { count: skills.length, problems };
}

async function main() {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += chunk;
  const paths = input.split(/\r?\n/).filter(Boolean);
  const { count, problems } = checkSkills(paths, (path) =>
    readFileSync(join(process.cwd(), path), 'utf8')
  );
  for (const problem of problems)
    console.error(`::error title=check-skill-frontmatter::${problem}`);
  if (problems.length) throw new Error(`${problems.length} problem(s)`);
  console.error(`check-skill-frontmatter: PASS ${count} SKILL.md frontmatter blocks`);
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    console.error(`check-skill-frontmatter: ${error.message}`);
    process.exitCode = 1;
  });
}
