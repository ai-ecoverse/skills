const API = 'https://api.x.ai/v1';

function problem(bytes, status) {
  const text = Buffer.from(bytes).toString('utf8');
  let detail = text;
  try {
    const { error, message } = JSON.parse(text);
    detail = message ?? error?.message ?? error ?? text;
  } catch {}
  return `xAI answered ${status}: ${String(detail).slice(0, 300) || 'no details'}`;
}

function createXai({ token, fetch }) {
  let key;
  return async function xai({ method, path, body, upload }) {
    key ??= await token();
    const headers = { authorization: `Bearer ${key}` };
    let payload;
    if (upload) {
      payload = new FormData();
      const type = /\.md$/i.test(upload.name) ? 'text/markdown' : 'text/plain';
      payload.append('file', new Blob([upload.bytes], { type }), upload.name);
      payload.append('purpose', 'assistants');
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await fetch(`${API}${path}`, { method, headers, body: payload });
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!response.ok) throw new Error(problem(bytes, response.status));
    return bytes.length ? bytes : Buffer.from('{}');
  };
}

module.exports = { createXai };
