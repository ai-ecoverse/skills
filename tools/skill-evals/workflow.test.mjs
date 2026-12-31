import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { load } from 'js-yaml';
import test, { is } from 'tst';

const { jobs } = load(readFileSync(resolve('.github/workflows/skill-evals.yml'), 'utf8'));
const chrome = jobs.eval.steps.find(({ name }) => name === 'Chrome').run;

function commandsOn(runner) {
  const dir = mkdtempSync(join(tmpdir(), 'skill-evals-workflow-'));
  try {
    const log = join(dir, 'log');
    for (const name of ['npx', 'sudo']) {
      writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n`);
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
  is(commandsOn('github-hosted'), [
    'npx slicc-cdp install-browser --with-deps',
    'sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0',
  ]);
  is(commandsOn('self-hosted'), ['npx slicc-cdp install-browser']);
});
