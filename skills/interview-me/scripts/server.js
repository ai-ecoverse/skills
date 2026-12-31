const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const PAGE = path.join(__dirname, '..', 'assets', 'page');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};
const NOTES = /\.(md|txt)$/i;
const BODY_LIMIT = 1024 * 1024;
const RELOAD_MS = 10_000;
const LINGER_MS = 1000;
const ID = '[A-Za-z0-9_-]+';
const XAI = [
  ['POST', /^\/realtime\/client_secrets$/],
  ['GET', /^\/tts\/voices$/],
  ['POST', /^\/tts$/],
  ['GET', /^\/collections$/],
  ['POST', /^\/collections$/],
  ['POST', new RegExp(`^/collections/${ID}/documents/${ID}$`)],
  ['POST', /^\/documents\/search$/],
  ['POST', /^\/files$/],
];

const refuse = (status, message) => Object.assign(new Error(message), { status });
const inside = (root, file) => file === root || file.startsWith(`${root}${path.sep}`);

function createFiles({ dataDir, home = os.homedir() }) {
  const real = async (file) => {
    const wanted = path.resolve(file);
    for (let known = wanted; ; known = path.dirname(known)) {
      try {
        return path.join(await fs.promises.realpath(known), path.relative(known, wanted));
      } catch (error) {
        if (error.code !== 'ENOENT' || known === path.dirname(known)) throw error;
      }
    }
  };
  const roots = async (...names) =>
    Promise.all(names.map((name) => real(path.join(dataDir, name))));
  const given = (file) => {
    if (typeof file !== 'string' || !path.isAbsolute(file))
      throw refuse(400, 'the path must be absolute');
    return real(file);
  };
  return {
    async writable(file) {
      const target = await given(file);
      const own = await roots('sessions', 'parts');
      if (!own.some((root) => inside(root, target) && target !== root))
        throw refuse(403, `the page may not write ${file}`);
      return target;
    },
    async readable(file, { folder = false } = {}) {
      const target = await given(file);
      if ((await roots('sessions', 'parts')).some((root) => inside(root, target))) return target;
      const hidden = target.split(path.sep).some((part) => part.startsWith('.'));
      const allowed = inside(await real(home), target) || inside(await real(dataDir), target);
      if (!allowed || hidden || !(folder || NOTES.test(target)))
        throw refuse(403, `the page may only read .md and .txt files in your home: ${file}`);
      return target;
    },
  };
}

async function textOf(request) {
  let text = '';
  for await (const chunk of request) {
    text += chunk;
    if (text.length > BODY_LIMIT) throw refuse(413, 'the request is too large');
  }
  return text;
}

async function changedAt(file) {
  return (await fs.promises.stat(file)).mtimeMs;
}

function createInterviewServer({ dataDir, configFile, stateFile, readConfig, xai, home }) {
  const token = crypto.randomBytes(16).toString('hex');
  const files = createFiles({ dataDir, home });
  const streams = new Set();
  const recordings = new Set();
  let settle;
  const outcome = new Promise((resolve) => {
    settle = resolve;
  });
  let leaving = null;
  let seen = false;

  const partsDir = path.join(dataDir, 'parts');
  function remember(target) {
    const [name, below] = path.relative(fs.realpathSync(dataDir), target).split(path.sep);
    if (name === 'parts') recordings.add(path.join(partsDir, below));
  }
  const removeEmpty = (folder) =>
    fs.promises.rmdir(folder).then(
      () => true,
      (error) => error.code === 'ENOENT'
    );

  const entry = (item) => ({
    name: item.name,
    type: item.isDirectory() ? 'directory' : item.isFile() ? 'file' : 'other',
  });
  const operations = {
    async readDir({ path: folder }) {
      const items = await fs.promises.readdir(await files.readable(folder, { folder: true }), {
        withFileTypes: true,
      });
      return items.map(entry);
    },
    async stat({ path: file }) {
      const { size } = await fs.promises.stat(await files.readable(file, { folder: true }));
      return { size };
    },
    async mkdir({ path: folder }) {
      const target = await files.writable(folder);
      await fs.promises.mkdir(target, { recursive: true, mode: 0o700 });
      remember(target);
      return {};
    },
    async assemble({ from, to }) {
      const folder = await files.writable(from);
      const target = await files.writable(to);
      const parts = (await fs.promises.readdir(folder)).filter((name) => name.endsWith('.part'));
      const output = await fs.promises.open(target, 'w', 0o600);
      try {
        for (const name of parts.sort())
          await output.writeFile(await fs.promises.readFile(path.join(folder, name)));
      } finally {
        await output.close();
      }
      return { size: (await fs.promises.stat(target)).size };
    },
    async removeParts({ path: folder }) {
      await fs.promises.rm(await files.writable(folder), { recursive: true, force: true });
      return {};
    },
    readConfig,
    async getState() {
      try {
        return JSON.parse(await fs.promises.readFile(stateFile, 'utf8'));
      } catch {
        return null;
      }
    },
    async setState({ state }) {
      await fs.promises.writeFile(stateFile, JSON.stringify(state ?? null), { mode: 0o600 });
      return {};
    },
    async finished({ data }) {
      setTimeout(() => settle({ saved: true, ...data }), LINGER_MS);
      return {};
    },
  };

  function follow(response) {
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    response.write(':\n\n');
    seen = true;
    clearTimeout(leaving);
    streams.add(response);
    response.on('close', () => {
      streams.delete(response);
      if (streams.size) return;
      clearTimeout(leaving);
      leaving = setTimeout(() => settle({ saved: false, reason: 'the tab was closed' }), RELOAD_MS);
    });
  }

  async function serveFile(request, response, file) {
    if (request.method === 'PUT') {
      const target = await files.writable(file);
      await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      remember(target);
      const output = await fs.promises.open(target, 'w', 0o600);
      try {
        for await (const chunk of request) await output.writeFile(chunk);
      } finally {
        await output.close();
      }
      response.writeHead(204).end();
      return;
    }
    const target = await files.readable(file);
    response.writeHead(200, { 'content-type': 'application/octet-stream' });
    response.end(await fs.promises.readFile(target));
  }

  async function callXai(request, response) {
    const asked = JSON.parse(await textOf(request));
    const known = XAI.some(
      ([method, pattern]) => asked.method === method && pattern.test(asked.path)
    );
    if (!known) throw refuse(403, `the page may not call ${asked.method} ${asked.path}`);
    if (asked.path === '/files') {
      const file = await files.readable(asked.file);
      asked.upload = { name: path.basename(file), bytes: await fs.promises.readFile(file) };
    }
    const bytes = await xai(asked);
    response.writeHead(200, {
      'content-type': asked.binary ? 'application/octet-stream' : 'application/json',
      'cache-control': 'no-store',
    });
    response.end(bytes);
  }

  async function answer(request, response) {
    const url = new URL(request.url, 'http://localhost');
    const [, given, ...rest] = url.pathname.split('/');
    if (given !== token) throw refuse(404, 'not found');
    const name = rest.join('/');
    const json = (value) => {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify(value ?? null));
    };
    if (name === 'events' && request.method === 'GET') follow(response);
    else if (name === 'file' && ['GET', 'PUT'].includes(request.method))
      await serveFile(request, response, url.searchParams.get('path'));
    else if (name === 'xai' && request.method === 'POST') await callXai(request, response);
    else if (rest[0] === 'api' && request.method === 'POST' && Object.hasOwn(operations, rest[1]))
      json(await operations[rest[1]](JSON.parse((await textOf(request)) || '{}')));
    else if (name === 'boot.js') {
      response.writeHead(200, { 'content-type': TYPES['.js'] });
      response.end(`globalThis.__IM_BASE_DIR__ = ${JSON.stringify(dataDir)};\n`);
    } else if (request.method === 'GET' && /^(lib\/)?[\w-]*(\.(html|js|css))?$/.test(name)) {
      const file = path.join(PAGE, name || 'index.html');
      const type = TYPES[path.extname(file)];
      if (!type || !fs.existsSync(file)) throw refuse(404, 'not found');
      response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
      response.end(await fs.promises.readFile(file));
    } else throw refuse(404, 'not found');
  }

  const server = http.createServer((request, response) => {
    answer(request, response).catch((error) => {
      if (!response.headersSent) response.writeHead(error.status ?? 500);
      response.end(error.message);
    });
  });
  let configAt = null;
  const watcher = setInterval(async () => {
    const at = await changedAt(configFile).catch(() => null);
    if (configAt !== null && at !== configAt)
      for (const stream of streams) stream.write('data: {"type":"reloadconfig"}\n\n');
    configAt = at ?? 0;
  }, 1000);

  return {
    token,
    outcome,
    reached: () => seen,
    async listen() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      return server.address().port;
    },
    stop: (result) => settle(result),
    async close() {
      clearInterval(watcher);
      clearTimeout(leaving);
      server.close();
      server.closeAllConnections?.();
      let left = null;
      for (const folder of recordings) {
        for (const name of await fs.promises.readdir(folder).catch(() => []))
          await removeEmpty(path.join(folder, name));
        if (!(await removeEmpty(folder))) left = folder;
      }
      await removeEmpty(partsDir);
      return left;
    },
  };
}

module.exports = { createFiles, createInterviewServer };
