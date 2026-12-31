import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fillText } from './dates.mjs';
import { validateTasks } from './format.mjs';

export const TASKS = 'evals/tasks.json';
const UNSHIPPED = /^skills\/[^/]+\/(evals|tests)\//;
const NO_EFFECT =
  /^skills\/[^/]+\/(tests\/|(.*\/)?(package(-lock)?\.json|pnpm-lock\.yaml|LICENSE|README\.md|CHANGELOG\.md|\.gitignore)$)/;

export function loadTasks(skill, { root = process.cwd(), now = new Date() } = {}) {
  const file = join(root, 'skills', skill, TASKS);
  const envelope = JSON.parse(readFileSync(file, 'utf8'));
  const problems = validateTasks(envelope, skill);
  if (problems.length) throw new Error(`${file}: ${problems.join('; ')}`);
  const fill = (text) => fillText(text, { now });
  return envelope.tasks.map((task) => ({
    ...task,
    benchmark: envelope.benchmark,
    skill,
    setup: envelope.setup,
    gpu: envelope.gpu === true,
    task: fill(task.task),
    rubric: fill(task.rubric),
    source: { task: task.task, rubric: task.rubric },
  }));
}

export function shippedFiles(paths, skill) {
  return paths.filter((path) => path.startsWith(`skills/${skill}/`) && !UNSHIPPED.test(path));
}

export function skillsToRun(paths, hasTasks) {
  const touched = paths
    .filter((path) => !NO_EFFECT.test(path))
    .map((path) => /^skills\/([^/]+)\//.exec(path)?.[1])
    .filter(Boolean);
  return [...new Set(touched)].filter(hasTasks).sort();
}

export const CONDITIONS = ['none', 'skill'];

export function schedule(tasks, { repeats, conditions = CONDITIONS }) {
  const unknown = conditions.filter((condition) => !CONDITIONS.includes(condition));
  if (unknown.length)
    throw new Error(`conditions are ${CONDITIONS.join(' and ')}, not ${unknown.join(', ')}`);
  const runs = [];
  for (let repeat = 1; repeat <= repeats; repeat += 1)
    for (const task of tasks)
      for (const condition of repeat % 2 ? conditions : conditions.toReversed())
        runs.push({ task, condition, repeat });
  return runs;
}

const git = (root, ...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);

export function trackedSkillFiles(skill, root = process.cwd()) {
  return shippedFiles(git(root, 'ls-files', '-z', '--', `skills/${skill}`), skill);
}

export const skillsWithTasks = (root = process.cwd()) =>
  readdirSync(join(root, 'skills')).filter((skill) =>
    existsSync(join(root, 'skills', skill, TASKS))
  );

const packageOf = (skill) => `skills/${skill}/package.json`;
const commandsIn = (text) => JSON.stringify(JSON.parse(text).bin ?? null);

function commands(skill, root) {
  const file = join(root, packageOf(skill));
  return commandsIn(existsSync(file) ? readFileSync(file, 'utf8') : '{}');
}

export function commandNames(skill, root = process.cwd()) {
  const bin = JSON.parse(commands(skill, root)) ?? {};
  return Object.entries(bin).flatMap(([name, path]) => [name, path.split('/').at(-1)]);
}

function commandsBefore(base, skill, root) {
  const [fork] = git(root, 'merge-base', base, 'HEAD').map((sha) => sha.trim());
  const [entry] = git(root, 'ls-tree', '-z', fork, '--', packageOf(skill));
  return commandsIn(entry ? git(root, 'show', `${fork}:${packageOf(skill)}`)[0] : '{}');
}

export function changedSkills(base, root = process.cwd()) {
  const paths = git(root, 'diff', '--name-only', '--no-renames', '-z', `${base}...HEAD`);
  const known = skillsWithTasks(root);
  const commandsChanged = known.filter(
    (skill) =>
      paths.includes(packageOf(skill)) &&
      commandsBefore(base, skill, root) !== commands(skill, root)
  );
  const touched = skillsToRun(paths, (skill) => known.includes(skill));
  return [...new Set([...touched, ...commandsChanged])].sort();
}

export function versionKey(skill, root = process.cwd()) {
  const folders = [`skills/${skill}`, 'tools/skill-evals'];
  const entries = git(root, 'ls-files', '-s', '-z', '--', ...folders).filter((entry) => {
    const path = entry.split('\t')[1];
    return !NO_EFFECT.test(path) && !path.endsWith('.test.mjs');
  });
  entries.push(commands(skill, root));
  return createHash('sha256').update(entries.join('\n')).digest('hex').slice(0, 16);
}
