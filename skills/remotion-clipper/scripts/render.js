const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { pipeline } = require('stream/promises');

const HARNESS = path.join(__dirname, '..', 'assets', 'remotion-harness');
const PAGE_FILES = {
  '': ['index.html', 'text/html; charset=utf-8'],
  'harness.mjs': ['harness.mjs', 'text/javascript'],
  'composition.mjs': ['composition.mjs', 'text/javascript'],
};
const START_MS = 30_000;

const pageUrl = (port) =>
  (process.env.SLICC_PAGE_LOOPBACK_URL || 'http://{port}.kernel.localhost').replace(
    '{port}',
    String(port)
  );

function within(ms, message) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  late.catch(() => {});
  return { late, clear: () => clearTimeout(timer) };
}

function signal() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  promise.catch(() => {});
  return { promise, resolve, reject };
}

async function textOf(request) {
  let text = '';
  for await (const chunk of request) text += chunk;
  return text;
}

function createHarnessServer({ cfg, stagingDir, outPath, token, log = () => {} }) {
  const reached = signal();
  const ready = signal();
  const go = signal();
  const done = signal();
  const partial = `${outPath}.part`;
  const assets = new Map(
    Object.keys(cfg.sources).map((name) => [
      cfg.sources[name].url,
      path.join(stagingDir, 'assets', name),
    ])
  );
  let lastLine = '';

  function report(status) {
    reached.resolve();
    if (status.stage === 'error') {
      const error = new Error(`the render page failed: ${status.message}`);
      for (const step of [ready, done]) step.reject(error);
      return;
    }
    if (status.stage === 'ready') ready.resolve(status);
    const line = [status.stage, status.detail].filter(Boolean).join(' ');
    if (line !== lastLine) log(line);
    lastLine = line;
  }

  async function answer(request, response) {
    const [, given, ...rest] = new URL(request.url, 'http://localhost').pathname.split('/');
    const name = rest.join('/');
    if (given !== token) {
      response.writeHead(404).end('not found');
      return;
    }
    const send = (type, body) => {
      response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
      response.end(body);
    };
    if (request.method === 'GET' && Object.hasOwn(PAGE_FILES, name)) {
      const [file, type] = PAGE_FILES[name];
      send(type, await fs.promises.readFile(path.join(HARNESS, file)));
    } else if (request.method === 'GET' && name === 'cfg.json')
      send('application/json', JSON.stringify(cfg));
    else if (request.method === 'GET' && name === 'go') {
      await go.promise;
      send('text/plain', 'go');
    } else if (request.method === 'GET' && assets.has(name)) {
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      await pipeline(fs.createReadStream(assets.get(name)), response);
    } else if (request.method === 'POST' && name === 'status') {
      report(JSON.parse(await textOf(request)));
      response.writeHead(204).end();
    } else if (request.method === 'POST' && name === 'out') {
      const meta = JSON.parse(decodeURIComponent(request.headers['x-render'] ?? '{}'));
      await pipeline(request, fs.createWriteStream(partial));
      const { size } = await fs.promises.stat(partial);
      if (size !== meta.size)
        throw new Error(`the render arrived incomplete: ${size} of ${meta.size} bytes`);
      await fs.promises.rename(partial, outPath);
      response.writeHead(204).end();
      done.resolve(meta);
    } else response.writeHead(404).end('not found');
  }

  const server = http.createServer((request, response) => {
    answer(request, response).catch((error) => {
      if (request.method === 'POST') done.reject(error);
      if (!response.headersSent) response.writeHead(500);
      response.end(error.message);
    });
  });
  return { server, partial, reached, ready, go, done };
}

function createBrowser(exec) {
  const run = async (...args) => {
    const result = await exec.spawn(['playwright-cli', ...args]);
    if (result.exitCode)
      throw new Error(`playwright-cli ${args[0]}: ${(result.stderr || result.stdout).trim()}`);
    return result.stdout;
  };
  return {
    open: async (url) => tabIn(await run('open', url)),
    close: (tab) => run('tab-close', '--tab', tab).catch(() => {}),
    async foreground(tab) {
      const index = tabIndex(await run('tab-list'), tab);
      if (!index) throw new Error('the render tab was closed');
      await run('tab-select', index, '--foreground');
    },
  };
}

const tabIn = (text) => /\[targetId: ([0-9A-F]+)\]/i.exec(text)?.[1] ?? null;

function tabIndex(list, tab) {
  for (const line of list.split('\n')) {
    const match = /^\s*(\d+): \[([0-9A-F]+)\]/i.exec(line);
    if (match?.[2] === tab) return match[1];
  }
  return null;
}

async function renderInBrowser({
  cfg,
  stagingDir,
  outPath,
  timeoutMs,
  log,
  exec,
  startMs = START_MS,
}) {
  const browser = createBrowser(exec);
  const token = crypto.randomBytes(16).toString('hex');
  const { server, partial, reached, ready, go, done } = createHarnessServer({
    cfg,
    stagingDir,
    outPath,
    token,
    log,
  });
  let tab = null;
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    if (tab) await browser.close(tab);
    server.close();
    server.closeAllConnections?.();
    await fs.promises.rm(partial, { force: true });
  };
  const stop = (code) => () => void close().then(() => process.exit(code));
  process.on('SIGINT', stop(130));
  process.on('SIGTERM', stop(143));
  let start;
  const limit = within(timeoutMs, `the render took longer than ${Math.round(timeoutMs / 1000)}s`);
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    tab = await browser.open(`${pageUrl(server.address().port)}/${token}/`);
    if (!tab) throw new Error('playwright-cli open did not say which tab it opened');
    start = within(
      startMs,
      'the browser tab could not load the render page.\n' +
        '  It comes from this command at http://<port>.kernel.localhost/, which a tab reaches only\n' +
        '  while a slicc CLI on this computer is linked to SLICC. Run `slicc` there, then retry.'
    );
    await Promise.race([reached.promise, start.late]);
    await Promise.race([ready.promise, limit.late]);
    await browser.foreground(tab);
    go.resolve();
    return await Promise.race([done.promise, limit.late]);
  } finally {
    start?.clear();
    limit.clear();
    await close();
  }
}

module.exports = { renderInBrowser, tabIn, tabIndex };
