import { serveCdp } from '@tinybrowser/wasm/promise';
import { createAnonymousBrowser } from '../scripts/engine.mjs';
import { anonymousFetch, httpUrl } from '../scripts/request.mjs';

const [input, ...extra] = process.argv.slice(2);
if (extra.length) throw new Error('Usage: node serve-cdp.mjs [http(s)-url]');
const url = input && httpUrl(input);
const browser = await createAnonymousBrowser(anonymousFetch);
let server;
try {
  const tab = browser.createUserContext().createTab();
  if (url) {
    const result = await tab.navigate(url.href);
    if (!result.ok) throw new Error(`Navigation failed: ${result.error ?? result.reason}`);
  }
  server = await serveCdp(browser, { host: '127.0.0.1', port: 0 });
  console.log(server.url);
  await new Promise((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
} finally {
  await server?.close();
  await browser.close();
}
