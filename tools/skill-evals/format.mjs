import { createHash } from 'node:crypto';

const TASK_ID = /^[a-z0-9][a-z0-9-]*$/;
const ITEM_ID = /^[A-Za-z][A-Za-z0-9_]*$/;

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

export const taskDigests = (task) => ({
  task_sha: sha256(task.task),
  rubric_sha: sha256(task.rubric),
  weights_sha: sha256(JSON.stringify(task.weights)),
});

export function outcome(score) {
  if (score >= 1) return 'pass';
  return score > 0 ? 'partial' : 'fail';
}

function validateTask(task, skill) {
  const errors = [];
  const { id, weights, slicc } = task ?? {};
  if (!TASK_ID.test(id)) errors.push(`task id ${JSON.stringify(id)} must be lowercase a-z0-9-`);
  for (const field of ['task', 'rubric'])
    if (typeof task?.[field] !== 'string' || !task[field].trim())
      errors.push(`${id}: ${field} is missing`);
  if (slicc?.skills?.join() !== skill) errors.push(`${id}: slicc.skills must be ["${skill}"]`);
  const { timeoutSeconds, onRequest = false } = slicc ?? {};
  if (typeof onRequest !== 'boolean') errors.push(`${id}: slicc.onRequest must be true or false`);
  if (!(Number.isInteger(timeoutSeconds) && timeoutSeconds > 0 && timeoutSeconds <= 1800))
    errors.push(`${id}: slicc.timeoutSeconds must be a whole number up to 1800`);
  let total = 0;
  for (const [item, weight] of Object.entries(weights ?? {})) {
    if (!ITEM_ID.test(item)) errors.push(`${id}: item id ${item} is not an identifier`);
    if (!String(task.rubric).includes(`${item} — `))
      errors.push(`${id}: the rubric doesn't define item ${item}`);
    if (Number.isInteger(weight) && weight > 0) total += weight;
    else errors.push(`${id}: the weight of ${item} must be a positive whole number`);
  }
  if (total !== 100) errors.push(`${id}: weights add up to ${total}, not 100`);
  return errors;
}

export function validateTasks(envelope, skill) {
  if (!Array.isArray(envelope?.tasks) || !envelope.tasks.length)
    return ['a task file is { benchmark, tasks: [...] } with at least one task'];
  const errors = envelope.tasks.flatMap((task) => validateTask(task, skill));
  const { setup = 'true', gpu = false } = envelope;
  if (typeof setup !== 'string' || !setup.trim()) errors.push('setup must be a shell command');
  if (typeof gpu !== 'boolean') errors.push('gpu must be true or false');
  if (envelope.benchmark !== `ecoverse-${skill}`)
    errors.push(`benchmark must be ecoverse-${skill}, not ${envelope.benchmark}`);
  const ids = envelope.tasks.map((task) => task?.id);
  for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i)))
    errors.push(`duplicate task id ${id}`);
  return errors;
}
