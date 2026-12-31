const API = 'https://admin.da.live';
const APP = 'https://da.live/';
const LIMIT = 8 * 1024 * 1024;
const TYPES = {
  html: 'text/html',
  json: 'application/json',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  mp4: 'video/mp4',
  pdf: 'application/pdf',
};
const NAME = /^[^\s/\\?#%:*"<>|]+$/;

function typeOf(path) {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  if (!Object.hasOwn(TYPES, ext ?? ''))
    throw new Error(`${path}: DA stores ${Object.keys(TYPES).join(', ')} files`);
  return TYPES[ext];
}

function parseTarget(text, { file = false } = {}) {
  const page = /^https:\/\/da\.live\/(edit|sheet)?[^#]*#\/(.+)$/.exec(text);
  let plain = page ? page[2] : text.replace(/^\/+|\/+$/g, '');
  if (page?.[1] === 'edit' && !/\.html$/.test(plain)) plain += '.html';
  if (page?.[1] === 'sheet' && !/\.json$/.test(plain)) plain += '.json';
  const parts = plain.split('/');
  if (parts.some((part) => !NAME.test(part) || part === '.' || part === '..'))
    throw new Error(`not a DA path: ${text} (use <org>/<site>/<path>)`);
  if (file && (parts.length < 3 || !/\.[a-z0-9]+$/i.test(plain)))
    throw new Error(`not a file: ${text} (use <org>/<site>/<path>.<ext>, such as .html or .json)`);
  return { org: parts[0], path: parts.slice(1).join('/') };
}

const urlOf = (verb, { org, path }) =>
  `${API}/${verb}/${[org, ...path.split('/')].filter(Boolean).map(encodeURIComponent).join('/')}`;

async function requestInPage({ url, method, headers, file }) {
  const token = globalThis.adobeIMS?.getAccessToken?.()?.token;
  if (!token) return { signedOut: true };
  let body;
  if (file) {
    const bytes = Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0));
    body = new FormData();
    body.append('data', new Blob([bytes], { type: file.type }), file.name);
  }
  const response = await fetch(url, {
    method,
    headers: { ...headers, authorization: `Bearer ${token}` },
    body,
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 32768)
    binary += String.fromCharCode(...bytes.subarray(at, at + 32768));
  return {
    status: response.status,
    etag: response.headers.get('etag'),
    more: response.headers.get('da-continuation-token'),
    problem: response.headers.get('x-error'),
    base64: btoa(binary),
  };
}

const SIGN_IN = 'sign in to https://da.live in your browser, then retry';

function createSource({ token, fetch, browser }) {
  let tab = null;

  async function inTab(request) {
    const { findTab, evalAsync } = browser();
    tab ??= await findTab({ urlMatch: /^https:\/\/da\.live\// });
    if (!tab) throw new Error(`no tab is on ${APP}: open it and ${SIGN_IN}`);
    const answer = await evalAsync(tab, `(${requestInPage})(${JSON.stringify(request)})`);
    if (answer?.signedOut) throw new Error(`the da.live tab is signed out: ${SIGN_IN}`);
    return { ...answer, bytes: Buffer.from(answer.base64, 'base64') };
  }

  async function direct({ url, method, headers, file }) {
    let body;
    if (file) {
      body = new FormData();
      const bytes = Buffer.from(file.base64, 'base64');
      body.append('data', new Blob([bytes], { type: file.type }), file.name);
    }
    const response = await fetch(url, {
      method,
      headers: { ...headers, authorization: `Bearer ${token}` },
      body,
    });
    return {
      status: response.status,
      etag: response.headers.get('etag'),
      more: response.headers.get('da-continuation-token'),
      problem: response.headers.get('x-error'),
      bytes: Buffer.from(await response.arrayBuffer()),
    };
  }

  async function request(method, verb, target, { file, headers = {} } = {}) {
    const url = urlOf(verb, target);
    const answer = await (token ? direct : inTab)({ url, method, headers, file });
    const { status } = answer;
    if (status >= 200 && status < 300) return answer;
    const where = [target.org, target.path].filter(Boolean).join('/');
    if (status === 401)
      throw new Error(
        token ? 'DA_TOKEN is invalid or expired' : `DA refused the session: ${SIGN_IN}`
      );
    if (status === 403) throw new Error(`you have no access to ${where} (403)`);
    if (status === 404) throw new Error(`${where} does not exist`);
    if (status === 412)
      throw new Error(`${where} changed while this ran. Nothing was written; run it again.`);
    const detail = answer.problem || answer.bytes.toString('utf8').slice(0, 200);
    throw new Error(`DA answered ${status} for ${where}${detail ? `: ${detail}` : ''}`);
  }

  return {
    async list(target) {
      const items = [];
      let more = null;
      do {
        const headers = more ? { 'da-continuation-token': more } : {};
        const answer = await request('GET', 'list', target, { headers });
        items.push(...JSON.parse(answer.bytes.toString('utf8') || '[]'));
        more = answer.more;
      } while (more);
      return items;
    },
    get: (target) => request('GET', 'source', target),
    async put(target, bytes, { etag } = {}) {
      if (bytes.length > LIMIT)
        throw new Error(`the file has ${bytes.length} bytes; da-live sends at most ${LIMIT}`);
      const file = {
        name: target.path.split('/').pop(),
        type: typeOf(target.path),
        base64: bytes.toString('base64'),
      };
      const headers = etag ? { 'if-match': etag } : {};
      const answer = await request('PUT', 'source', target, { file, headers });
      try {
        return JSON.parse(answer.bytes.toString('utf8'));
      } catch {
        return {};
      }
    },
    remove: (target) => request('DELETE', 'source', target),
  };
}

module.exports = { createSource, parseTarget, requestInPage, typeOf };
