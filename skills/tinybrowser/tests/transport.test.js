import assert from 'node:assert/strict';
import test, { is } from 'tst';
import { anonymousFetch, refuseWebSocket } from '../scripts/request.mjs';

const url = 'https://example.test/article';
const signal = new AbortController().signal;
const options = { method: 'GET', signal, headers: { cookie: 'private', referer: url } };
const manualUnsupported = () =>
  Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('redirect: manual: ENOTSUP'), { code: 'ENOTSUP' }),
  });

test('manual-capable transports receive one anonymous read and the caller signal', async () => {
  const calls = [];
  const response = { status: 200 };
  const result = await anonymousFetch(url + '#intro', options, async (href, init) => {
    calls.push([
      href,
      init.method,
      init.redirect,
      init.credentials,
      init.headers,
      init.signal === signal,
    ]);
    return response;
  });
  is(calls, [[url, 'GET', 'manual', 'omit', undefined, true]]);
  assert.equal(result, response);
});

test('the linked exit can deliver a real 302 for TinyBrowser to resolve', async () => {
  const modes = [];
  const redirect = {
    status: 302,
    url,
    redirected: false,
    headers: new Headers({ location: '../next' }),
  };
  const result = await anonymousFetch(url, options, async (_href, init) => {
    modes.push(init.redirect);
    if (init.redirect === 'manual') throw manualUnsupported();
    assert.equal(init.credentials, 'omit');
    assert.equal(init.headers, undefined);
    return redirect;
  });
  is(modes, ['manual', 'follow']);
  is(result.status, 302);
  is(result.headers.get('location'), '../next');
});

test('discard bodies when the platform hides a hop or reports a different final URL', async () => {
  for (const meta of [
    { redirected: true },
    { url: url + '/other' },
    { url: '' },
    { type: 'opaqueredirect' },
  ]) {
    let cancelled = false;
    await assert.rejects(
      anonymousFetch(url, options, async (_href, init) => {
        if (init.redirect === 'manual') throw manualUnsupported();
        return {
          url,
          ...meta,
          body: {
            cancel() {
              cancelled = true;
            },
          },
        };
      }),
      /redirect/
    );
    is(cancelled, true);
  }
});

test('connection errors and other refusals propagate without retry', async () => {
  for (const cause of [
    { code: 'ECONNREFUSED' },
    { code: 'ENOTSUP', message: 'forbidden-header' },
  ]) {
    let attempts = 0;
    const failure = Object.assign(new Error('fetch failed'), { cause });
    await assert.rejects(
      anonymousFetch(url, options, async () => {
        attempts++;
        throw failure;
      }),
      (error) => error === failure
    );
    is(attempts, 1);
  }
});

test('writes, embedded credentials and non-HTTP resources never reach the transport', async () => {
  for (const [target, method] of [
    [url, 'POST'],
    ['https://me:password@example.test', 'GET'],
    ['file:///private', 'GET'],
  ]) {
    let sent = false;
    await assert.rejects(
      anonymousFetch(target, { method, signal }, () => {
        sent = true;
      })
    );
    is(sent, false);
  }
});

test('page WebSockets are refused before a handshake carries an origin or cookie', () => {
  assert.throws(
    () =>
      refuseWebSocket('wss://example.test/socket', {
        protocols: [],
        origin: 'https://example.test',
        cookie: 'private',
      }),
    /read-only/
  );
});
