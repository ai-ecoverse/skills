import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { load } from 'js-yaml';
import test, { is } from 'tst';

const { jobs } = load(readFileSync(resolve('.github/workflows/skill-evals.yml'), 'utf8'));
const chrome = jobs.eval.steps.find(({ name }) => name === 'Chrome').run;

function commandsOn(runner, { sudo }) {
  const dir = mkdtempSync(join(tmpdir(), 'skill-evals-workflow-'));
  try {
    const log = join(dir, 'log');
    const stubs = { npx: 'exit 0', sudo: `exit ${sudo ? 0 : 1}`, id: 'echo 1000' };
    for (const [name, then] of Object.entries(stubs)) {
      writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n${then}\n`);
      chmodSync(join(dir, name), 0o755);
    }
    execFileSync('bash', ['-e', '-c', chrome], {
      env: { PATH: `${dir}${delimiter}${process.env.PATH}`, RUNNER_ENVIRONMENT: runner },
    });
    return readFileSync(log, 'utf8').trim().split('\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('Chrome gets its system packages where there is sudo, and only there', () => {
  is(commandsOn('github-hosted', { sudo: true }), [
    'id -u',
    'sudo -n true',
    'npx slicc-cdp install-browser --with-deps',
    'sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0',
  ]);
  is(commandsOn('self-hosted', { sudo: false }), [
    'id -u',
    'sudo -n true',
    'npx slicc-cdp install-browser',
  ]);
});
