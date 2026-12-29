import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fillText } from '../harness-evals/placeholders.mjs';

export const TASKS = 'evals/tasks.json';
const UNSHIPPED = /^skills\/[^/]+\/(evals|tests)\//;
const NO_EFFECT =
  /^skills\/[^/]+\/(tests\/|(.*\/)?(package(-lock)?\.json|pnpm-lock\.yaml|LICENSE|README\.md|CHANGELOG\.md|\.gitignore)$)/;

export function loadTasks(skill, { root = process.cwd(), now = new Date(), validate }) {
  const file = join(root, 'skills', skill, TASKS);
  const envelope = JSON.parse(readFileSync(file, 'utf8'));
  const problems = validate(envelope);
  if (envelope.benchmark !== `ecoverse-${skill}`)
    problems.push(`benchmark must be ecoverse-${skill}, not ${envelope.benchmark}`);
  for (const task of envelope.tasks ?? [])
    if (task.slicc?.skills?.join() !== skill)
      problems.push(`${task.id}: slicc.skills must be ["${skill}"]`);
  if (problems.length) throw new Error(`${file}: ${problems.join('; ')}`);
  const fill = (text) => fillText(text, { now });
  return envelope.tasks.map((task) => ({
    ...task,
    benchmark: envelope.benchmark,
    skill,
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

export function schedule(tasks, { repeats, conditions = ['none', 'skill'] }) {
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

export function changedSkills(base, root = process.cwd()) {
  const paths = git(root, 'diff', '--name-only', '--no-renames', '-z', `${base}...HEAD`);
  return skillsToRun(paths, (skill) => existsSync(join(root, 'skills', skill, TASKS)));
}
