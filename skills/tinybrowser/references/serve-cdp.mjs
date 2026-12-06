import { createTinyBrowser } from '@tinybrowser/wasm';
import { instantiate } from '@tinybrowser/wasm/instantiate';
import {
  createNodeModuleLoader,
  createNodeTransport,
  createNodeWasi,
  serveCdp,
} from '@tinybrowser/wasm/node';
import { anonymousFetch, httpUrl } from '../scripts/request.mjs';

const [input, ...extra] = process.argv.slice(2);
if (extra.length) throw new Error('Usage: node serve-cdp.mjs [http(s)-url]');
const url = input && httpUrl(input);
const browser = await createTinyBrowser({
  instantiate,
  module: createNodeModuleLoader(import.meta.resolve('@tinybrowser/wasm/core.wasm')),
  wasi: createNodeWasi(),
  transport: createNodeTransport({ fetch: anonymousFetch }),
});
let server;
try {
  const tab = browser.createContext().openTab();
  if (url) {
    const result = await tab.goto(url.href);
    if (!result.ok) throw new Error(`Navigation failed: ${result.reason}`);
  }
  server = await serveCdp(browser, { hostname: '127.0.0.1', port: 0 });
  console.log(server.url);
  await new Promise((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
} finally {
  await server?.close();
  browser.dispose();
}
