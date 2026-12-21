export function httpUrl(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Use an HTTP(S) URL without embedded credentials.');
  }
  return url;
}

export async function anonymousFetch(input, { method, signal }, send = fetch) {
  if (method !== 'GET' && method !== 'HEAD')
    throw new Error('TinyBrowser supports read-only requests.');
  const url = httpUrl(input);
  url.hash = '';
  const init = { method, signal, credentials: 'omit', cache: 'no-store' };
  try {
    return await send(url.href, { ...init, redirect: 'manual' });
  } catch (error) {
    const cause = error.cause;
    if (cause?.code !== 'ENOTSUP' || !/^redirect:\s*manual\b/i.test(cause.message)) throw error;
  }
  const response = await send(url.href, { ...init, redirect: 'follow' });
  if (response.redirected || response.url !== url.href || response.type === 'opaqueredirect') {
    await response.body?.cancel();
    throw new Error(
      'The transport followed or hid a redirect. Select a linked slicc CLI as the network exit.'
    );
  }
  return response;
}

export function refuseWebSocket() {
  throw new Error('TinyBrowser supports read-only requests.');
}
