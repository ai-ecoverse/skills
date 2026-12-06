import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { packFilename } from '../../tools/npm-pack.mjs';
import { BASE, bootKernel, launchKernel, PNPM, packUrl, REPO_ROOT } from './kernel.mjs';

test('the installed tinybrowser command renders text and a PNG on Seven', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tinybrowser-package-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = packFilename(
    execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dir], {
      cwd: join(REPO_ROOT, 'skills/tinybrowser'),
      encoding: 'utf8',
    })
  );
  const chrome = await launchKernel({ pack: dir + '/' });
  t.after(() => chrome.close());
  const k = await bootKernel(chrome, t, {
    modules: [...BASE, PNPM],
    append: ['/opt/user/node_modules'],
  });
  const result = await k.bash(
    'mkdir -p /opt/user && cd /opt/user && echo "{}" > package.json && echo "packages: []" > pnpm-workspace.yaml'
  );
  assert.equal(result.status, 0, result.stderr);
  const base = packUrl(chrome);
  const installed = await k.run(['pnpm', 'add', base + file], { cwd: '/opt/user' });
  assert.equal(installed.status, 0, installed.stderr);
  const fixture = `
    const server = require('node:http').createServer((req, res) => {
      if (req.url === '/start') res.writeHead(302, { location: '/page' }).end();
      else if (req.url === '/page') res.writeHead(200, { 'content-type': 'text/html' })
        .end('<!doctype html><title>Fixture</title><p>Inside Seven</p>');
      else res.writeHead(404).end();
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
  const site = `http://127.0.0.1:${port}`;
  const url = site + '/page';
  const text = await k.run(['tinybrowser', 'text', site + '/start', '--json']);
  assert.equal(text.status, 0, text.stderr);
  assert.deepEqual(JSON.parse(text.stdout), {
    url,
    status: 200,
    title: 'Fixture',
    text: 'Inside Seven',
  });
  const png = await k.run(['tinybrowser', 'screenshot', url, '/tmp/page.png']);
  assert.equal(png.status, 0, png.stderr);
  const header = await k.run([
    'node',
    '-e',
    "const b = require('fs').readFileSync('/tmp/page.png'); console.log(b.subarray(0,8).toString('hex'), b.readUInt32BE(16), b.readUInt32BE(20))",
  ]);
  assert.equal(header.status, 0, header.stderr);
  assert.equal(header.stdout.trim(), '89504e470d0a1a0a 800 600');
  const absent = await k.run(['tinybrowser', 'text', site + '/missing', '--json']);
  assert.notEqual(absent.status, 0);
  assert.match(absent.stderr, /404/);
});
