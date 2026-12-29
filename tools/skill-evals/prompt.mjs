import { spawn } from 'node:child_process';
import { hostEnv, screenshotTabs, spentSoFar, stopAgents } from './seven.mjs';

const MAX_SHOTS = 20;

export const promptArgs = (port, quiet) => [
  'prompt',
  '--cdp',
  `http://127.0.0.1:${port}`,
  '--allsettled',
  quiet,
  '--json',
  '-',
];

export function readEvents(text) {
  return text
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

export function limitHit({ cost, elapsed }, { runCap, timeoutMs }) {
  if (cost >= runCap) return 'cost';
  if (elapsed >= timeoutMs) return 'time';
  return null;
}

export function keepShots(shots, max = MAX_SHOTS) {
  const distinct = shots.filter((shot, i) => shot.base64 !== shots[i - 1]?.base64);
  if (distinct.length <= max) return distinct;
  const step = (distinct.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => distinct[Math.round(i * step)]);
}

export async function runPrompt(
  seven,
  text,
  { runCap, timeoutMs, quiet = '15s', every = 4000, graceMs = 60_000 }
) {
  const started = Date.now();
  const child = spawn(seven.slicc, promptArgs(seven.port, quiet), {
    env: hostEnv(seven.home),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  let endedAt = null;
  child.stdout.on('data', (data) => {
    out += data;
    if (/"t":"end"/.test(String(data))) endedAt = Date.now();
  });
  child.stderr.on('data', (data) => {
    err = `${err}${data}`.slice(-2000);
  });
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (status) => resolve({ status }));
  });
  child.stdin.end(text);
  const shots = [];
  let stopped = null;
  let result = null;
  while (!result) {
    result = await Promise.race([
      done,
      new Promise((resolve) => setTimeout(() => resolve(null), every)),
    ]);
    if (result) break;
    const elapsed = Date.now() - started;
    const at = `${Math.round(elapsed / 1000)} s`;
    for (const shot of await screenshotTabs(seven).catch(() => []))
      shots.push({ label: `${at} ${shot.url}`, base64: shot.base64, format: shot.format });
    const cost = await spentSoFar(seven).catch(() => 0);
    stopped ??= limitHit({ cost, elapsed }, { runCap, timeoutMs });
    if (stopped) await stopAgents(seven).catch(() => {});
    if (elapsed > timeoutMs + graceMs) child.kill('SIGTERM');
  }
  const events = readEvents(out);
  return {
    status: result.status,
    stopped,
    settled: events.some((event) => event.t === 'settled'),
    seconds: ((endedAt ?? Date.now()) - started) / 1000,
    screenshots: keepShots(shots),
    stderr: err,
  };
}
