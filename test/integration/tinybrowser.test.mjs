import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
    modules: [...BASE, PNPM, '@ai-ecoverse/slicc-cdp'],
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

  await t.test('both SLICC clients discover the tab in the packaged CDP example', async () => {
    await k.page.evaluate((url) => {
      const argv = [
        'node',
        '/opt/user/node_modules/@ai-ecoverse/tinybrowser/references/serve-cdp.mjs',
        url,
      ];
      window.kernel
        .run(argv, {
          onStdout: (line) => {
            window.cdpReady = { url: line.trim() };
          },
        })
        .then(({ status, stderr }) => {
          window.cdpReady = { status, stderr };
        });
    }, url);
    const ready = await k.page.within(15000, () => window.cdpReady);
    assert.match(ready.url ?? '', /^http:\/\/127\.0\.0\.1:\d+$/, ready.stderr);
    const tabs = await k.run(['playwright-cli', '--cdp', ready.url, 'tab-list']);
    assert.equal(tabs.status, 0, tabs.stderr);
    assert.ok(tabs.stdout.includes(url));
    assert.match(tabs.stdout, /Fixture/);
    const js = await k.run(
      [
        'node',
        '--input-type=module',
        '-e',
        `
      import { connect } from '@ai-ecoverse/slicc-cdp';
      const client = await connect({ url: process.env.SLICC_CDP_URL });
      try {
        const { product } = await client.send('Browser.getVersion');
        const { targetInfos } = await client.send('Target.getTargets');
        console.log(JSON.stringify({ product, pages: targetInfos.filter(t => t.type === 'page').map(t => t.url) }));
      } finally { client.close(); }
    `,
      ],
      { cwd: '/opt/user', env: { SLICC_CDP_URL: ready.url } }
    );
    assert.equal(js.status, 0, js.stderr);
    const manifest = JSON.parse(
      await readFile(join(REPO_ROOT, 'skills/tinybrowser/package.json'), 'utf8')
    );
    const pinned = manifest.dependencies['@tinybrowser/wasm'];
    assert.deepEqual(JSON.parse(js.stdout), { product: `tinybrowser/${pinned}`, pages: [url] });
  });
});
