import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test, { is, rejects } from 'tst';
import { createTools } from './tools.js';

const { createRecorder } = createRequire(import.meta.url)('../scripts/recorder.js');

test('stop signals the running recorder and returns its manifest', async () => {
  const tools = createTools();
  const root = path.join(tools.home, 'recordings');
  const recorder = createRecorder({ fs, spawn: tools.spawn, env: {}, say() {} });
  is(recorder.running(root), null);
  const folder = path.join(root, '2026-01-01T10-00-00');
  const session = recorder.record({ folder, lead: 0, pid: 42 });
  while (!tools.running.size) await new Promise((resolve) => setTimeout(resolve, 5));
  is(recorder.running(root), folder);
  const signals = [];
  const stopped = await recorder.stop(folder, (...args) => {
    signals.push(args);
    session.stop();
  });
  is(signals, [[42, 'SIGINT']]);
  is(stopped, await session.done);
  is(stopped.stopReason, 'stopped');
  is(recorder.running(root), null);
  await rejects(() => recorder.stop(folder, () => {}), /no recording is running/);
  tools.clean();
});

test('stop clears the state of a recorder that was killed', async () => {
  const tools = createTools();
  const folder = path.join(tools.home, 'recordings', 'a');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'recording.json'), '{"pid":7}');
  const recorder = createRecorder({ fs, spawn: tools.spawn, env: {}, say() {} });
  const kill = () => {
    throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
  };
  await rejects(() => recorder.stop(folder, kill), /already ended/);
  is(fs.readdirSync(folder), []);
  tools.clean();
});
