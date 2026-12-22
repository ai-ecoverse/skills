import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { BASE, bootKernel, launchKernel, PNPM } from './kernel.mjs';

const SKILL = '/home/skills/llm-wiki';
const env = { HOME: '/home/cone', NO_COLOR: '1' };
let chrome;

before(async () => {
  chrome = await launchKernel();
});

after(async () => {
  await chrome?.close();
});

test('the copied llm-wiki skill says how to install its commands, and that command and wiki setup link the dreams', async (t) => {
  const k = await bootKernel(chrome, t, {
    modules: [...BASE, PNPM],
    skills: ['llm-wiki'],
    append: ['/opt/user/node_modules'],
  });
  const prepared = await k.bash(
    `mkdir -p /home/cone /etc/slicc/agent /opt/user && cd /opt/user && printf '{ "private": true }\\n' > package.json && printf 'packages: []\\n' > pnpm-workspace.yaml`
  );
  assert.equal(prepared.status, 0, prepared.stderr);

  const first = await k.run(['jsh', `${SKILL}/scripts/wiki.jsh`, 'setup', '--json'], { env });
  assert.equal(first.status, 1, first.stderr);
  const { checks } = JSON.parse(first.stdout);
  assert.equal(checks.commands.text, 'okf and wiki not installed');
  assert.equal(checks.commands.fix, `umask 022 && cd /opt/user && pnpm add 'file:${SKILL}'`);

  const add = await k.bash(`umask 077; ${checks.commands.fix}`);
  assert.equal(add.status, 0, `${add.stdout}\n${add.stderr}`);

  const done = await k.run(['wiki', 'setup', '/home/cone/kb', '--json'], { env });
  assert.equal(done.status, 0, `${done.stdout}\n${done.stderr}`);
  const report = JSON.parse(done.stdout);
  assert.deepEqual(
    Object.entries(report.checks).map(([name, { state }]) => [name, state]),
    [
      ['commands', 'ok'],
      ['root', 'ok'],
      ['bundle', 'ok'],
      ['dreams', 'ok'],
    ]
  );
  const root = await k.run(['wiki', 'config', 'get', 'root'], { env });
  assert.equal(root.stdout, '/home/cone/kb\n');
  const valid = await k.run(['wiki', 'okf', 'validate'], { env });
  assert.equal(JSON.parse(valid.stdout).valid, true);
});
