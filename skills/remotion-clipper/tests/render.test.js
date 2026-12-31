import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok, rejects } from 'tst';

const require = createRequire(import.meta.url);
const { renderInBrowser, tabIn, tabIndex } = require('../scripts/render.js');

const TAB = 'AB12';
const footage = Buffer.alloc(300_000, 9);
const movie = Buffer.alloc(200_000, 3);

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remotion-test-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'assets', 'guest one.webm'), footage);
  const cfg = {
    id: 'clip',
    sources: { 'guest one.webm': { url: 'assets/guest%20one.webm', size: footage.length } },
  };
  return { dir, cfg, out: path.join(dir, 'clip.mp4') };
}

function browser(page) {
  const calls = [];
  return {
    calls,
    spawn: async (argv) => {
      calls.push(argv.slice(1));
      if (argv[1] === 'open') {
        page?.(argv[2]).catch((error) => calls.push(['page failed', error.message]));
        return { exitCode: 0, stdout: `Opened ${argv[2]} in new tab [targetId: ${TAB}]\n` };
      }
      return {
        exitCode: 0,
        stdout: argv[1] === 'tab-list' ? `1: [FF00] https://a "a"\n2: [${TAB}] http://b "b"\n` : '',
      };
    },
  };
}

const tell = (url, stage, message) =>
  fetch(`${url}status`, { method: 'POST', body: JSON.stringify({ stage, message }) });

const send = (url, size) =>
  fetch(`${url}out`, {
    method: 'POST',
    headers: { 'x-render': encodeURIComponent(JSON.stringify({ size, frames: 30 })) },
    body: movie,
  });

async function withLoopback(work) {
  const before = process.env.SLICC_PAGE_LOOPBACK_URL;
  process.env.SLICC_PAGE_LOOPBACK_URL = 'http://127.0.0.1:{port}';
  try {
    return await work();
  } finally {
    if (before === undefined) delete process.env.SLICC_PAGE_LOOPBACK_URL;
    else process.env.SLICC_PAGE_LOOPBACK_URL = before;
  }
}

test('render hands the page its footage, brings the tab to the front and saves the movie', () =>
  withLoopback(async () => {
    const { dir, cfg, out } = setup();
    const seen = {};
    const exec = browser(async (url) => {
      seen.page = await (await fetch(url)).text();
      seen.guess = (await fetch(new URL('/cfg.json', url))).status;
      seen.outside = (await fetch(`${url}assets/other.webm`)).status;
      const config = await (await fetch(`${url}cfg.json`)).json();
      const asset = await fetch(url + config.sources['guest one.webm'].url);
      seen.same = Buffer.from(await asset.arrayBuffer()).equals(footage);
      await tell(url, 'ready');
      seen.go = await (await fetch(`${url}go`)).text();
      seen.before = exec.calls.map(([verb]) => verb);
      await send(url, movie.length);
    });
    const meta = await renderInBrowser({
      cfg,
      stagingDir: dir,
      outPath: out,
      timeoutMs: 5000,
      log() {},
      exec,
    });
    is(meta.frames, 30);
    ok(seen.page.includes('src="./harness.mjs"'));
    is([seen.guess, seen.outside, seen.same, seen.go], [404, 404, true, 'go']);
    is(seen.before, ['open', 'tab-list', 'tab-select']);
    is(exec.calls[2], ['tab-select', '2', '--foreground']);
    is(exec.calls.at(-1), ['tab-close', '--tab', TAB]);
    ok(fs.readFileSync(out).equals(movie));
    is(fs.readdirSync(dir).sort(), ['assets', 'clip.mp4']);
    fs.rmSync(dir, { recursive: true });
  }));

test('a truncated movie never replaces the output file', () =>
  withLoopback(async () => {
    const { dir, cfg, out } = setup();
    fs.writeFileSync(out, 'old');
    const exec = browser(async (url) => {
      await tell(url, 'ready');
      await fetch(`${url}go`);
      await send(url, movie.length + 1);
    });
    await rejects(
      () =>
        renderInBrowser({ cfg, stagingDir: dir, outPath: out, timeoutMs: 5000, log() {}, exec }),
      /incomplete: 200000 of 200001/
    );
    is(fs.readFileSync(out, 'utf8'), 'old');
    is(fs.readdirSync(dir).sort(), ['assets', 'clip.mp4']);
    fs.rmSync(dir, { recursive: true });
  }));

test('a page error, and a tab that never loads the page, end the render and close the tab', () =>
  withLoopback(async () => {
    const { dir, cfg, out } = setup();
    const options = { cfg, stagingDir: dir, outPath: out, timeoutMs: 5000, startMs: 50, log() {} };
    const failing = browser((url) => tell(url, 'error', 'no decoder'));
    await rejects(() => renderInBrowser({ ...options, exec: failing }), /failed: no decoder/);
    is(failing.calls.at(-1), ['tab-close', '--tab', TAB]);
    const deaf = browser();
    await rejects(() => renderInBrowser({ ...options, exec: deaf }), /Run `slicc` there/);
    is(deaf.calls.at(-1), ['tab-close', '--tab', TAB]);
    fs.rmSync(dir, { recursive: true });
  }));

test('tab ids and indexes come from playwright-cli output', () => {
  is(tabIn('Opened http://a/ in new tab [targetId: 0AF3]'), '0AF3');
  is(tabIn('no tab'), null);
  is(tabIndex('1: [AA] http://a "x"\n12: [BB] http://b "y" (active)\n', 'BB'), '12');
  is(tabIndex('1: [AA] http://a "x"\n', 'BB'), null);
});
