#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { isMain } from '../is-main.mjs';
import { changedSkills, loadTasks, skillsWithTasks, versionKey } from './tasks.mjs';

export function planJobs(skills, { total, perSkill, key }) {
  const share = Math.floor((100 * total) / skills.length) / 100;
  const budget = Math.min(perSkill, share);
  return skills.map((skill) => ({ skill, budget, key: key(skill) }));
}

export function main(argv = process.argv.slice(2), root = process.cwd()) {
  const { values } = parseArgs({
    args: argv,
    options: {
      changed: { type: 'string' },
      skills: { type: 'string', default: 'all' },
      total: { type: 'string', default: '6' },
      'per-skill': { type: 'string', default: '2' },
    },
  });
  const known = skillsWithTasks(root);
  const asked = values.skills === 'all' ? known : values.skills.split(',');
  const unknown = asked.filter((skill) => !known.includes(skill));
  if (unknown.length) throw new Error(`no evals/tasks.json in: ${unknown.join(', ')}`);
  const skills = values.changed ? changedSkills(values.changed, root) : asked;
  for (const skill of skills) loadTasks(skill, { root });
  const include = planJobs(skills, {
    total: Number(values.total),
    perSkill: Number(values['per-skill']),
    key: (skill) => versionKey(skill, root),
  });
  console.log(JSON.stringify({ include }));
}

if (isMain(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`skill-evals plan: ${error.message}`);
    process.exit(1);
  }
}
