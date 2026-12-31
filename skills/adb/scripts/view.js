const TYPES = { 'view.html': 'text/html; charset=utf-8', 'view.js': 'text/javascript' };
const KEYS = new Set(['KEYCODE_HOME', 'KEYCODE_BACK', 'KEYCODE_APP_SWITCH']);
const LIMIT = 4096;

function screenSize(text) {
  const match = /Override size: (\d+)x(\d+)/.exec(text) ?? /(\d+)x(\d+)/.exec(text);
  if (!match) throw new Error(`could not read the screen size from "wm size": ${text.trim()}`);
  const deviceWidth = Number(match[1]);
  const deviceHeight = Number(match[2]);
  const scale = deviceWidth > 800 ? 0.5 : 1;
  const even = (value) => Math.round((value * scale) / 16) * 16;
  return { width: even(deviceWidth), height: even(deviceHeight), deviceWidth, deviceHeight };
}

async function bodyOf(request) {
  let text = '';
  for await (const chunk of request) {
    text += chunk;
    if (text.length > LIMIT) throw new Error('request too large');
  }
  return JSON.parse(text || '{}');
}

function inputCommand(action, body) {
  if (action === 'key') {
    if (!KEYS.has(body.name)) throw new Error('unknown key');
    return `input keyevent ${body.name}`;
  }
  if (![body.x, body.y].every((value) => Number.isInteger(value) && value >= 0))
    throw new Error('x and y must be whole numbers');
  return `input tap ${body.x} ${body.y}`;
}

function createView({ transport, features, info, token, readAsset }) {
  let finish;
  const finished = new Promise((resolve, reject) => {
    finish = (error) => (error ? reject(error) : resolve());
  });
  let streaming = false;

  function stream(response) {
    if (streaming) {
      response.writeHead(409).end('the screen is already streaming in another tab');
      return;
    }
    streaming = true;
    response.writeHead(200, { 'content-type': 'video/h264', 'cache-control': 'no-store' });
    response.flushHeaders?.();
    const service = `exec:screenrecord --output-format=h264 --time-limit 0 --size ${info.width}x${info.height} -`;
    response.on('close', () => finish());
    transport
      .stream(service, (data) => response.write(Buffer.from(data)), { patient: true })
      .then(
        () => response.end(),
        (error) => {
          response.destroy(error);
          finish(error);
        }
      );
  }

  async function answer(request, response) {
    const [, given, name = ''] = new URL(request.url, 'http://localhost').pathname.split('/');
    if (given !== token) {
      response.writeHead(404).end('not found');
      return;
    }
    if (request.method === 'GET' && (name === '' || name === 'view.js')) {
      const asset = name || 'view.html';
      response.writeHead(200, { 'content-type': TYPES[asset], 'cache-control': 'no-store' });
      response.end(await readAsset(asset));
    } else if (request.method === 'GET' && name === 'info') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(info));
    } else if (request.method === 'GET' && name === 'stream') stream(response);
    else if (request.method === 'POST' && name === 'stop') {
      response.writeHead(204).end();
      finish();
    } else if (request.method === 'POST' && (name === 'key' || name === 'tap')) {
      const command = inputCommand(name, await bodyOf(request));
      const result = await transport.run(features, command);
      if (result.exitCode) throw new Error(result.stderr.toString('utf8').trim() || 'input failed');
      response.writeHead(204).end();
    } else response.writeHead(404).end('not found');
  }

  return {
    finished,
    handle: (request, response) =>
      answer(request, response).catch((error) => {
        if (!response.headersSent) response.writeHead(400);
        response.end(error.message);
      }),
  };
}

module.exports = { createView, inputCommand, screenSize };
