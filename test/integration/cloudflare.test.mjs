import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { packFilename } from '../../tools/npm-pack.mjs';
import { BASE, bootKernel, launchKernel, PNPM, packUrl, REPO_ROOT } from './kernel.mjs';

const SKILL = join(REPO_ROOT, 'skills/cloudflare');
const WRAPPER = '/opt/user/node_modules/@ai-ecoverse/cloudflare/assets/cf-slicc/cf-wrapper.sh';
const TOKEN = 'cf-test-token-0123456789abcdef0123456789';
const ZONES = [{ id: 'z1', name: 'example.com', status: 'active', account: { name: 'Acct' } }];

test('the cloudflare package brings the cf it pins, and cf runs on Seven', async (t) => {
  const pinned = JSON.parse(await readFile(join(SKILL, 'package.json'), 'utf8')).dependencies.cf;
  const dir = await mkdtemp(join(tmpdir(), 'cloudflare-package-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = packFilename(
    execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dir], {
      cwd: SKILL,
      encoding: 'utf8',
    })
  );
  const chrome = await launchKernel({ pack: dir + '/' });
  t.after(() => chrome.close());
  const k = await bootKernel(chrome, t, {
    modules: [...BASE, PNPM],
    append: ['/opt/user/node_modules'],
  });
  const setup = await k.bash(
    'mkdir -p /opt/user && cd /opt/user && echo "{}" > package.json && echo "packages: []" > pnpm-workspace.yaml'
  );
  assert.equal(setup.status, 0, setup.stderr);
  const installed = await k.run(['pnpm', 'add', packUrl(chrome) + file], { cwd: '/opt/user' });
  assert.equal(installed.status, 0, installed.stderr);

  const env = { NO_COLOR: '1', HOME: '/home' };
  const version = await k.run(['cf', '--version'], { env });
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), pinned);

  const search = await k.run(['cf', 'cli', 'search', 'purge cache by url'], { env });
  assert.equal(search.status, 0, search.stderr);
  assert.ok(
    JSON.parse(search.stdout).some((hit) => hit.command === 'cf cache purge'),
    search.stdout
  );

  const fixture = `
    const zones = ${JSON.stringify(ZONES)};
    const server = require('node:http').createServer((req, res) => {
      const ok = req.url === '/client/v4/zones' && req.headers.authorization === 'Bearer ${TOKEN}';
      const body = ok
        ? { success: true, errors: [], messages: [], result: zones,
            result_info: { page: 1, per_page: 20, count: 1, total_count: 1 } }
        : { success: false, errors: [{ code: 10000, message: 'Authentication error' }], messages: [], result: null };
      res.writeHead(ok ? 200 : 403, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    server.listen(0, '127.0.0.1', () => console.log(server.address().port));
  `;
  await k.page.evaluate((script) => {
    window.kernel.run(['node', '-e', script], {
      onStdout: (line) => {
        window.fixturePort = Number(line.trim());
      },
    });
  }, fixture);
  const port = await k.page.within(15000, () => window.fixturePort);
  const api = {
    ...env,
    CLOUDFLARE_API_TOKEN: TOKEN,
    CLOUDFLARE_API_BASE_URL: `http://127.0.0.1:${port}/client/v4`,
  };

  const zones = await k.run(['sh', WRAPPER, 'zones', 'list'], { env: api });
  assert.equal(zones.status, 0, zones.stderr);
  assert.deepEqual(JSON.parse(zones.stdout), ZONES);
  assert.match(zones.stderr, /result_info/);

  const refused = await k.run(['sh', WRAPPER, 'zones', 'list'], {
    env: { ...api, CLOUDFLARE_API_TOKEN: 'not-the-token-0123456789abcdef0123456789' },
  });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Authentication error/);
});

test('install.sh run by a non-root user with umask 077 leaves cf usable on a fresh /opt/user', async (t) => {
  const pinned = JSON.parse(await readFile(join(SKILL, 'package.json'), 'utf8')).dependencies.cf;
  const chrome = await launchKernel();
  t.after(() => chrome.close());
  const k = await bootKernel(chrome, t, {
    modules: [...BASE, PNPM],
    skills: ['cloudflare'],
    append: ['/opt/user/node_modules'],
  });
  await k.page.evaluate(() =>
    window.kernel.users.add({ name: 'cone', groups: ['sudo'], umask: 0o077 })
  );
  const setup = await k.bash(
    [
      'mkdir -p /opt/user && chmod 755 /opt/user',
      'printf "NOPASSWD cone Cmnd *\\n" > /etc/sudoers.d/cone && chmod 440 /etc/sudoers.d/cone',
      'chmod -R a+rX /home/skills',
    ].join(' && ')
  );
  assert.equal(setup.status, 0, setup.stderr);
  const cone = { user: 'cone', cwd: '/tmp', env: { NO_COLOR: '1' } };
  const umask = await k.run(['sh', '-c', 'umask'], cone);
  assert.equal(umask.stdout.trim(), '0077');

  const installed = await k.run(['sh', '/home/skills/cloudflare/assets/cf-slicc/install.sh'], cone);
  assert.equal(installed.status, 0, `${installed.stdout}\n${installed.stderr}`);
  assert.equal(installed.stdout.trim().split('\n').at(-1), pinned);

  const modes = await k.bash(
    'stat -c "%a %U %n" /opt/user/node_modules /opt/user/node_modules/cf/bin/cf /usr/local/bin/cf'
  );
  assert.equal(modes.status, 0, modes.stderr);
  for (const line of modes.stdout.trim().split('\n')) {
    assert.match(line, /^(755|644) root /, modes.stdout);
  }
  const version = await k.run(['cf', '--version'], cone);
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), pinned);
});
