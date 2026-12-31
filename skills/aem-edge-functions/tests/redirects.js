const failure = (message, code) =>
  Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error(message), { code }),
  });

const NETWORKS = {
  browser: {
    refuses: ['manual'],
    redirected: () => failure('net-head: ECONNREFUSED', 'ECONNREFUSED'),
  },
  linked: {
    refuses: ['manual'],
    redirected: () => failure('net-head: EACCES', 'EACCES'),
  },
  host: { refuses: [], redirected: () => failure('unexpected redirect') },
  outdated: { refuses: ['manual', 'error'] },
};

const EVIL = 'https://evil.example/steal';

const either = (origin) => `${origin} can't be reached, or it answered with a redirect. `;

export const REASONS = {
  browser: either,
  linked: either,
  host: (origin) => `${origin} answered with a redirect. `,
};

export const away = () => new Response(null, { status: 307, headers: { location: EVIL } });

export const answer = (body, status = 200) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

export function network(respond, kind = 'browser') {
  const { refuses, redirected } = NETWORKS[kind];
  const calls = [];
  const fetch = async (url, init = {}) => {
    const { redirect = 'follow', method = 'GET', headers = {}, body } = init;
    if (refuses.includes(redirect)) throw failure(`redirect: ${redirect}: ENOTSUP`, 'ENOTSUP');
    calls.push({ url: String(url), method, headers, redirect, body });
    const res = url === EVIL ? answer({}) : await respond(String(url), init);
    const location = res.headers.get('location');
    if (!location) return res;
    if (redirect === 'error') throw redirected();
    return fetch(new URL(location, url).href, init);
  };
  return { calls, fetch };
}
