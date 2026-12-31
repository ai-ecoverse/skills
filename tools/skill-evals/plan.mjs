#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { isMain } from '../is-main.mjs';
import { changedSkills, loadTasks, skillsWithTasks, versionKey } from './tasks.mjs';

const RUNNERS = {
  cpu: { runner: 'ubuntu-latest', lanes: 2 },
  gpu: { runner: 'cloud-run-gpu', lanes: 1 },
};

export function planJobs(skills, { total, perSkill, key, gpu = () => false }) {
  const share = Math.floor((100 * total) / skills.length) / 100;
  const budget = Math.min(perSkill, share);
  return skills.map((skill) => ({
    skill,
    budget,
    key: key(skill),
    ...RUNNERS[gpu(skill) ? 'gpu' : 'cpu'],
  }));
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
  const runsAlone = (skill) => loadTasks(skill, { root }).some(({ slicc }) => !slicc.onRequest);
  const skills = values.changed ? changedSkills(values.changed, root).filter(runsAlone) : asked;
  const tasks = new Map(skills.map((skill) => [skill, loadTasks(skill, { root })]));
  const include = planJobs(skills, {
    total: Number(values.total),
    perSkill: Number(values['per-skill']),
    key: (skill) => versionKey(skill, root),
    gpu: (skill) => tasks.get(skill)[0].gpu,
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
